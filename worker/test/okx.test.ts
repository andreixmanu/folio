import { describe, expect, test } from 'vitest';

import { createApp } from '../src/app';
import { TtlCache } from '../src/cache';
import type { Env } from '../src/env';
import {
  eurQuotes,
  loadOkxBook,
  mergeBalances,
  okxSign,
  toPositions,
  type OkxBook,
} from '../src/okx';
import type { FetchImpl } from '../src/wallets/types';
import { ticker } from './fixtures';
import { MemoryKv } from './memory-kv';

const NOW = Date.UTC(2020, 11, 8, 9, 8, 57, 715);
const APP_TOKEN = 'local-dev-token';
const KEY = 'test-key';
const SECRET = '22582BD0CFF14C41EDBF1AB98506286D';
const PASSPHRASE = 'test-passphrase';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function envOf(extra: Partial<Env> = {}, kv: MemoryKv = new MemoryKv()): Env {
  return { XAI_AUTH: kv as unknown as KVNamespace, APP_CHAT_TOKEN: APP_TOKEN, ...extra };
}

function okxEnv(kv = new MemoryKv()): Env {
  return envOf({ OKX_API_KEY: KEY, OKX_API_SECRET: SECRET, OKX_API_PASSPHRASE: PASSPHRASE }, kv);
}

describe('okxSign', () => {
  test('matches the fixed OKX v5 prehash vector', async () => {
    const timestamp = '2020-12-08T09:08:57.715Z';
    const secret = '22582BD0CFF14C41EDBF1AB98506286D';
    expect(await okxSign(secret, timestamp, 'GET', '/api/v5/account/balance')).toBe(
      'AkD5YszBhggtIyjDlmTy/9PpNVntel+1Lff8wh0qpQw=',
    );
    expect(await okxSign(secret, timestamp, 'get', '/api/v5/account/balance?ccy=BTC')).toBe(
      'HiZhvSfMtWJA3uUIVXV3a/bSXNPCWvYFXoGCVS8V4zY=',
    );
  });
});

describe('mergeBalances', () => {
  test('sums one currency across accounts and drops empties', () => {
    expect(
      mergeBalances([
        [
          { ccy: 'BTC', quantity: 0.01 },
          { ccy: 'eth', quantity: 0 },
        ],
        [{ ccy: 'btc', quantity: 0.02 }],
        [
          { ccy: 'USDT', quantity: 5 },
          { ccy: '', quantity: 3 },
          { ccy: 'SOL', quantity: -1 },
        ],
      ]),
    ).toEqual([
      { symbol: 'BTC', quantity: 0.03 },
      { symbol: 'USDT', quantity: 5 },
    ]);
  });
});

describe('EUR pricing', () => {
  function deps(fetchJson: (url: string) => Promise<unknown>, fetchImpl: FetchImpl) {
    return { fetchJson, fetch: fetchImpl, cache: new TtlCache(() => NOW) };
  }

  test('Kraken first, then OKX EUR, then USDT converted with EUR/USD; stables use EUR/USD; dust drops', async () => {
    const fetchJson = async (url: string) => {
      if (url.includes('pair=EURUSD')) return { error: [], result: { ZEURZUSD: ticker('1.25', '1.25') } };
      if (url.includes('/Ticker')) {
        return { error: [], result: { XXBTZEUR: ticker('60000', '59000'), XETHZEUR: ticker('2000', '2000') } };
      }
      throw new Error(url);
    };
    const fetchImpl: FetchImpl = async (input) => {
      const url = urlOf(input);
      if (url.includes('/market/tickers')) {
        return json({
          code: '0',
          data: [
            { instId: 'BTC-EUR', last: '1', sodUtc0: '1' },
            { instId: 'PEPE-EUR', last: '2', sodUtc0: '1' },
            { instId: 'BONK-USDT', last: '0.5', sodUtc0: '0.4' },
            { instId: 'EDGE-EUR', last: '1', sodUtc0: '1' },
            { instId: 'DUST-EUR', last: '1', sodUtc0: '1' },
          ],
        });
      }
      throw new Error(url);
    };
    const rows = [
      { symbol: 'BTC', quantity: 0.03 },
      { symbol: 'ETH', quantity: 0.0000001 },
      { symbol: 'USDT', quantity: 10 },
      { symbol: 'PEPE', quantity: 1 },
      { symbol: 'BONK', quantity: 4 },
      { symbol: 'EDGE', quantity: 0.5 },
      { symbol: 'DUST', quantity: 0.49 },
      { symbol: 'FOO', quantity: 3 },
      { symbol: 'EUR', quantity: 1 },
    ];
    const quotes = await eurQuotes(rows.map((r) => r.symbol), deps(fetchJson, fetchImpl));
    expect(quotes.get('BTC')?.price).toBe(60000);
    expect(quotes.get('USDT')?.price).toBeCloseTo(0.8, 10);
    expect(quotes.get('PEPE')).toMatchObject({ price: 2, changePct: 100 });
    expect(quotes.get('BONK')?.price).toBeCloseTo(0.4, 10);
    expect(quotes.get('BONK')?.changePct).toBeCloseTo(25, 8);
    expect(quotes.get('EUR')).toEqual({ price: 1, changePct: 0 });
    expect(quotes.has('FOO')).toBe(false);

    const { positions, unpriced } = toPositions(rows, quotes);
    expect(unpriced).toEqual(['FOO']);
    expect(positions.map((p) => p.symbol)).toEqual(['BTC', 'USDT', 'PEPE', 'BONK', 'EUR', 'EDGE']);
    expect(positions.find((p) => p.symbol === 'BTC')).toMatchObject({ name: 'Bitcoin', valueEur: 1800 });
    expect(positions.find((p) => p.symbol === 'ETH')).toBeUndefined();
    expect(positions.find((p) => p.symbol === 'DUST')).toBeUndefined();
  });

  test('a Kraken miss falls through to the OKX ticker; stables still use EUR/USD', async () => {
    const fetchJson = async (url: string) => {
      if (url.includes('pair=EURUSD')) return { error: [], result: { ZEURZUSD: ticker('1.25', '1.25') } };
      throw new Error('kraken down');
    };
    const fetchImpl: FetchImpl = async () =>
      json({ code: '0', data: [{ instId: 'BTC-EUR', last: '9', sodUtc0: '9' }] });
    const quotes = await eurQuotes(['BTC', 'USDT'], deps(fetchJson, fetchImpl));
    expect(quotes.get('BTC')?.price).toBe(9);
    expect(quotes.get('USDT')?.price).toBeCloseTo(0.8, 10);
  });
});

describe('loadOkxBook', () => {
  test('a failed endpoint is skipped and the others are merged', async () => {
    const fetchImpl: FetchImpl = async (input, init) => {
      const url = urlOf(input);
      const headers = new Headers(init?.headers);
      expect(headers.get('OK-ACCESS-KEY')).toBe(KEY);
      expect(headers.get('OK-ACCESS-PASSPHRASE')).toBe(PASSPHRASE);
      expect(headers.get('OK-ACCESS-TIMESTAMP')).toBe('2020-12-08T09:08:57.715Z');
      const path = new URL(url).pathname;
      expect(headers.get('OK-ACCESS-SIGN')).toBe(await okxSign(SECRET, '2020-12-08T09:08:57.715Z', 'GET', path));
      if (path.endsWith('/account/balance')) return json({ code: '50115', msg: 'no permission', data: [] }, 200);
      if (path.endsWith('/asset/balances')) return json({ code: '0', data: [{ ccy: 'ETH', bal: '1', availBal: '1', frozenBal: '0' }] });
      if (path.endsWith('/savings/balance')) return new Response('no', { status: 403 });
      if (url.includes('/market/tickers')) return json({ code: '0', data: [] });
      throw new Error(url);
    };
    const fetchJson = async (url: string) => {
      if (url.includes('/Ticker')) return { error: [], result: { XETHZEUR: ticker('2000', '2000') } };
      throw new Error(url);
    };
    const book = await loadOkxBook(
      { key: KEY, secret: SECRET, passphrase: PASSPHRASE },
      { fetch: fetchImpl, fetchJson, cache: new TtlCache(() => NOW), now: () => NOW },
    );
    expect(book.partial).toBe(true);
    expect(book.unreachable).toBeUndefined();
    expect(book.positions.map((p) => [p.symbol, p.quantity, p.priceEur])).toEqual([['ETH', 1, 2000]]);
    expect(JSON.stringify(book)).not.toContain(SECRET);
    expect(JSON.stringify(book)).not.toContain(PASSPHRASE);
  });

  test('savings is optional: a miss there does not flag the book partial', async () => {
    const fetchImpl: FetchImpl = async (input) => {
      const path = new URL(urlOf(input)).pathname;
      if (path.endsWith('/account/balance')) {
        return json({ code: '0', data: [{ details: [{ ccy: 'EUR', eq: '10', cashBal: '10' }] }] });
      }
      if (path.endsWith('/asset/balances')) return json({ code: '0', data: [] });
      if (path.endsWith('/savings/balance')) return json({ code: '404', data: [] });
      throw new Error(path);
    };
    const book = await loadOkxBook(
      { key: KEY, secret: SECRET, passphrase: PASSPHRASE },
      { fetch: fetchImpl, fetchJson: async () => { throw new Error('no kraken'); }, cache: new TtlCache(() => NOW), now: () => NOW },
    );
    expect(book.partial).toBe(false);
    expect(book.positions).toEqual([
      expect.objectContaining({ symbol: 'EUR', quantity: 10, priceEur: 1, valueEur: 10 }),
    ]);
  });
});

describe('GET /okx', () => {
  test('missing secrets: absent, and nothing calls OKX', async () => {
    const fetchImpl: FetchImpl = async () => {
      throw new Error('should not fetch');
    };
    const app = createApp({ fetch: fetchImpl, now: () => NOW });
    const denied = await app.request('/okx', {}, envOf());
    expect(denied.status).toBe(401);

    const res = await app.request('/okx', { headers: { 'X-Folio-Token': APP_TOKEN } }, envOf());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, max-age=60');
    expect(await res.json()).toEqual({
      source: 'okx',
      configured: false,
      partial: false,
      positions: [],
      updatedAt: '2020-12-08T09:08:57.715Z',
    });

    const root = (await (await app.request('/')).json()) as { endpoints: string[] };
    expect(root.endpoints).toContain('/okx');
  });

  test('caches the book for 60s and never stores the secret', async () => {
    let calls = 0;
    const fetchImpl: FetchImpl = async (input) => {
      const url = urlOf(input);
      if (url.includes('/market/tickers')) return json({ code: '0', data: [] });
      calls += 1;
      const path = new URL(url).pathname;
      if (path.endsWith('/account/balance')) {
        return json({ code: '0', data: [{ details: [{ ccy: 'BTC', eq: '0.01', cashBal: '0.01' }] }] });
      }
      if (path.endsWith('/asset/balances')) return json({ code: '0', data: [{ ccy: 'BTC', bal: '0.02' }] });
      if (path.endsWith('/savings/balance')) return json({ code: '0', data: [] });
      throw new Error(url);
    };
    const fetchJson = async (url: string) => {
      if (url.includes('/Ticker')) return { error: [], result: { XXBTZEUR: ticker('60000', '60000') } };
      throw new Error(url);
    };
    const kv = new MemoryKv();
    let now = NOW;
    const app = createApp({ fetch: fetchImpl, fetchJson, now: () => now });
    const headers = { 'X-Folio-Token': APP_TOKEN };
    const first = await app.request('/okx', { headers }, okxEnv(kv));
    const body = (await first.json()) as OkxBook;
    expect(body.configured).toBe(true);
    expect(body.positions).toEqual([
      expect.objectContaining({ symbol: 'BTC', quantity: 0.03, priceEur: 60000, valueEur: 1800 }),
    ]);
    expect(calls).toBe(3);

    const second = await app.request('/okx', { headers }, okxEnv(kv));
    expect((await second.json()) as OkxBook).toMatchObject({ positions: [{ symbol: 'BTC', quantity: 0.03 }] });
    expect(calls).toBe(3);

    now += 61_000;
    await app.request('/okx', { headers }, okxEnv(kv));
    expect(calls).toBe(6);

    const stored = [...kv.store.values()].join('\n');
    expect(stored).not.toContain(SECRET);
    expect(stored).not.toContain(PASSPHRASE);
    expect(stored).not.toContain(KEY);
  });
});
