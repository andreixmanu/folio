import { describe, expect, test, vi } from 'vitest';

import { createApp } from '../src/app';
import type { Env } from '../src/env';
import {
  carryCloses,
  coverWindow,
  eurPerUnit,
  instrumentKey,
  quantitySteps,
  sameInstrument,
  toEur,
} from '../src/market/series';
import { parseFx } from '../src/market/fx';
import { parseYahooSpark, pickSearchHit, priceScale, yahooSymbol } from '../src/market/yahoo';
import { yahooPeriodStart } from '../src/ibkr/history';
import { buildQuoteBook, quoteTiming, scaleHit, type QuoteHit } from '../src/ibkr/quotes';
import type { IbkrPosition } from '../src/ibkr/parse';

import { candle } from './fixtures';
import { MemoryKv } from './memory-kv';

const DAY = 86_400;
const FRIDAY = Date.UTC(2026, 10, 13, 16, 0, 0) / 1000;
const SATURDAY = Date.UTC(2026, 10, 14, 12, 0, 0) / 1000;
const MONDAY = Date.UTC(2026, 10, 16, 15, 0, 0) / 1000;

describe('EUR conversion and carry-forward', () => {
  test('converts with the ECB rate and reuses Friday across the weekend', () => {
    const fx = new Map<string, number>([['2026-11-13', 1.25]]);
    expect(eurPerUnit(fx, '2026-11-13')).toBeCloseTo(0.8, 10);
    expect(eurPerUnit(fx, '2026-11-15')).toBeCloseTo(0.8, 10);
    expect(eurPerUnit(new Map(), '2026-11-15')).toBeUndefined();

    const eur = toEur(
      [
        { t: FRIDAY, close: 100 },
        { t: SATURDAY, close: 110 },
      ],
      'USD',
      fx,
    );
    expect(eur.map((p) => p.close)).toEqual([80, 88]);

    // A hole in the rate book keeps the previous EUR close. It is not a sale at 0.
    const gappy = toEur([{ t: FRIDAY, close: 100 }, { t: SATURDAY + 20 * DAY, close: 50 }], 'USD', fx);
    expect(gappy.map((p) => p.close)).toEqual([80, 80]);
  });

  test('carries the last close across a missing print and into a closed market', () => {
    expect(carryCloses([
      { t: 1, close: 10 },
      { t: 2, close: null },
      { t: 3, close: 12 },
    ]).map((p) => p.close)).toEqual([10, 10, 12]);
    expect(carryCloses([{ t: 1, close: null }, { t: 2, close: 4 }])).toEqual([{ t: 2, close: 4 }]);

    const saturday = Date.UTC(2026, 10, 14, 0, 0, 0) / 1000;
    const covered = coverWindow([{ t: FRIDAY, close: 80 }], saturday, saturday + DAY);
    expect(covered).toEqual([{ t: saturday, close: 80 }]);
  });

  test('EUR listings are not converted', () => {
    expect(toEur([{ t: FRIDAY, close: 50.5 }], 'EUR', new Map()).map((p) => p.close)).toEqual([50.5]);
  });
});

describe('quantity and instrument identity', () => {
  test('rebuilds the share count from the trades that are actually in the statement', () => {
    // Held 10 now. Bought 4, then sold 1. Before the first trade the holding was 7.
    const steps = quantitySteps(10, [
      { t: 200, qty: -1 },
      { t: 100, qty: 4 },
    ]);
    expect(steps).toEqual([
      { t: 0, qty: 7 },
      { t: 100, qty: 11 },
      { t: 200, qty: 10 },
    ]);
  });

  test('resolves conid, then ISIN, then venue + currency + symbol', () => {
    const base = { symbol: 'VOD', isin: 'IE00', listingExchange: 'LSE', currency: 'GBP', conid: null as string | null };
    expect(instrumentKey({ ...base, conid: '9' })).toBe('c:9');
    expect(instrumentKey(base)).toBe('i:IE00');
    expect(instrumentKey({ ...base, isin: null })).toBe('x:LSE:GBP:VOD');
    expect(sameInstrument({ ...base, conid: '1' }, { ...base, conid: '2', isin: 'IE00' })).toBe(false);
    expect(sameInstrument({ ...base, conid: null }, { ...base, conid: null })).toBe(true);
    expect(yahooSymbol({ symbol: 'VWCE', listingExchange: 'IBIS2', currency: 'EUR' })).toBe('VWCE.DE');
    expect(yahooSymbol({ symbol: 'ACME', listingExchange: 'NASDAQ', currency: 'USD' })).toBe('ACME');
    expect(yahooSymbol({ symbol: '7203', listingExchange: 'TSE', currency: 'JPY' })).toBe('7203.T');
    expect(yahooSymbol({ symbol: 'SHOP', listingExchange: 'TSE', currency: 'CAD' })).toBe('SHOP.TO');
    expect(priceScale('GBp', 'GBP')).toBe(0.01);
    expect(priceScale('USD', 'EUR')).toBeNull();
    // A different listing of the same ISIN (VWRA.L for VWCE) is not this line.
    expect(pickSearchHit([{ symbol: 'VWRA.L', quoteType: 'ETF' }, { symbol: 'VWCE.DE', quoteType: 'ETF' }], 'VWCE')).toBe('VWCE.DE');
  });
});

describe('GET /history IBKR block', () => {
  const NOW = MONDAY * 1000;
  const TOKEN = 'local-dev-token';
  const XML = `<FlexQueryResponse queryName="Folio" type="AF"><FlexStatements count="1">
    <FlexStatement accountId="U999" fromDate="20260101" toDate="20261116" whenGenerated="20261117;084623">
    <OpenPositions>
      <OpenPosition currency="USD" fxRateToBase="0.9" assetCategory="STK" symbol="ACME" description="ACME" conid="222" isin="US0000000002" listingExchange="NASDAQ" position="4" markPrice="100" positionValue="400" levelOfDetail="SUMMARY" />
      <OpenPosition currency="EUR" fxRateToBase="1" assetCategory="STK" symbol="XNAS" description="X" conid="111" isin="IE0000000001" listingExchange="IBIS2" position="10" markPrice="50.5" positionValue="505" levelOfDetail="SUMMARY" />
    </OpenPositions>
    <Trades>
      <Trade assetCategory="STK" symbol="ACME" conid="222" currency="USD" listingExchange="NASDAQ" dateTime="20261110;153000" quantity="4" buySell="BUY" transactionType="ExchTrade" levelOfDetail="EXECUTION" />
      <Trade assetCategory="STK" symbol="ACME" conid="222" currency="USD" dateTime="20261110;153000" quantity="4" buySell="BUY" levelOfDetail="ORDER" />
    </Trades>
    </FlexStatement></FlexStatements></FlexQueryResponse>`;
  const SEND = `<FlexStatementResponse><Status>Success</Status><ReferenceCode>999</ReferenceCode><Url>https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement</Url></FlexStatementResponse>`;

  function chart(points: [number, number][]) {
    return {
      chart: {
        result: [{
          meta: { currency: 'USD', symbol: 'ACME' },
          timestamp: points.map((p) => p[0]),
          indicators: { quote: [{ close: points.map((p) => p[1]) }] },
        }],
        error: null,
      },
    };
  }

  function setup() {
    const fetch = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes('SendRequest')) return new Response(SEND, { status: 200 });
      if (u.includes('GetStatement')) return new Response(XML, { status: 200 });
      if (u.includes('frankfurter')) {
        return new Response(JSON.stringify({
          base: 'EUR',
          rates: { '2026-11-13': { USD: 1.25 }, '2026-11-16': { USD: 1.25 } },
        }), { status: 200 });
      }
      if (u.includes('/v1/finance/search')) {
        const q = new URL(u).searchParams.get('q');
        const quotes = q === 'US0000000002' ? [{ symbol: 'ACME', quoteType: 'EQUITY' }] : [];
        return new Response(JSON.stringify({ quotes }), { status: 200 });
      }
      if (u.includes('/chart/ACME?')) {
        return new Response(JSON.stringify(chart([[FRIDAY, 100], [MONDAY - 3600, 110]])), { status: 200 });
      }
      if (u.includes('/chart/')) return new Response('missing', { status: 404 });
      return new Response('unexpected', { status: 500 });
    });
    const kv = new MemoryKv();
    const env = { XAI_AUTH: kv as unknown as KVNamespace, APP_CHAT_TOKEN: TOKEN, IBKR_FLEX_TOKEN: 'tok', IBKR_FLEX_QUERY_ID: '123' } as Env;
    const app = createApp({ fetch: fetch as never, now: () => NOW, sleep: async () => undefined, flexDelaysMs: [0] });
    return { app, fetch, env, kv };
  }

  test('prices the book in EUR, carries quantity, and flats a missing listing', async () => {
    const { app, fetch, env } = setup();
    const res = await app.request('/history?range=1W', { headers: { 'X-Folio-Token': TOKEN } }, env);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toMatch(/private/);
    const body = (await res.json()) as {
      series: unknown[];
      ibkr: {
        partial: boolean;
        missing: string[];
        source: string;
        series: { symbol: string; instrumentId: string; points: { t: number; close: number }[]; quantities?: { t: number; qty: number }[] }[];
      };
    };
    expect(body.series).toEqual([]);
    expect(body.ibkr.partial).toBe(true);
    expect(body.ibkr.missing).toEqual(['XNAS']);
    expect(body.ibkr.source).toBe('yahoo');
    const acme = body.ibkr.series.find((s) => s.symbol === 'ACME')!;
    const xnas = body.ibkr.series.find((s) => s.symbol === 'XNAS')!;
    expect(acme.instrumentId).toBe('c:222');
    expect(acme.points.map((p) => p.close)).toEqual([80, 88]);
    expect(acme.quantities).toEqual([
      { t: 0, qty: 0 },
      { t: Date.parse('2026-11-10T15:30:00Z') / 1000, qty: 4 },
    ]);
    expect(xnas.points.map((p) => p.close)).toEqual([50.5, 50.5]);
    expect(xnas.quantities).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('U999');
    expect(parseFx({ rates: { '2026-11-13': { USD: 1.25 } } }).get('USD')?.get('2026-11-13')).toBe(1.25);

    const calls = fetch.mock.calls.length;
    const again = await app.request('/history?range=1W', { headers: { 'X-Folio-Token': TOKEN } }, env);
    expect(again.status).toBe(200);
    expect(fetch.mock.calls.length).toBe(calls);
  });

  test('asks Yahoo for the range on screen and does not reuse a shorter cache', async () => {
    const { app, fetch, env, kv } = setup();
    const nowSec = NOW / 1000;
    await app.request('/history?range=1W', { headers: { 'X-Folio-Token': TOKEN } }, env);
    const weekUrls = fetch.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/chart/ACME'));
    expect(weekUrls.length).toBeGreaterThan(0);
    const week = new URL(weekUrls[0]!);
    expect(week.searchParams.get('interval')).toBe('1d');
    expect(Number(week.searchParams.get('period1'))).toBe(yahooPeriodStart(nowSec, '1W'));
    expect(nowSec - Number(week.searchParams.get('period1'))).toBeLessThan(40 * DAY);
    expect([...kv.store.keys()].filter((key) => key.startsWith('yraw:'))).toEqual(['yraw:v1:c:222:1W']);

    const afterWeek = fetch.mock.calls.length;
    await app.request('/history?range=1Y', { headers: { 'X-Folio-Token': TOKEN } }, env);
    expect(fetch.mock.calls.length).toBeGreaterThan(afterWeek);
    const yearUrls = fetch.mock.calls
      .slice(afterWeek)
      .map(([url]) => String(url))
      .filter((url) => url.includes('/chart/ACME'));
    expect(Number(new URL(yearUrls[0]!).searchParams.get('period1'))).toBe(yahooPeriodStart(nowSec, '1Y'));
    expect(kv.store.has('yraw:v1:c:222:1Y')).toBe(true);
    expect(kv.store.has('yraw:v1:c:222:1W')).toBe(true);

    const afterYear = fetch.mock.calls.length;
    await app.request('/history?range=ALL', { headers: { 'X-Folio-Token': TOKEN } }, env);
    const allUrls = fetch.mock.calls
      .slice(afterYear)
      .map(([url]) => String(url))
      .filter((url) => url.includes('/chart/ACME'));
    const allStart = Number(new URL(allUrls[0]!).searchParams.get('period1'));
    expect(allStart).toBe(yahooPeriodStart(nowSec, 'ALL'));
    expect(nowSec - allStart).toBeGreaterThan(9 * 365 * DAY);
    expect(kv.store.has('yraw:v1:c:222:1d')).toBe(false);
  });

  test('without a token the history stays public and does not fetch IBKR prices', async () => {
    const fetch = vi.fn(async () => new Response('no', { status: 500 }));
    const fetchJson = vi.fn(async () => ({ error: [], result: { XXBTZEUR: [candle(MONDAY - 3600, '1')], last: MONDAY } }));
    const app = createApp({ fetchJson, fetch: fetch as never, now: () => NOW, sleep: async () => undefined });
    const res = await app.request('/history?symbols=BTC&range=1D');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ibkr?: unknown; series: { symbol: string }[] };
    expect(body.ibkr).toBeUndefined();
    expect(body.series.map((s) => s.symbol)).toEqual(['BTC']);
    expect(fetch).not.toHaveBeenCalled();
  });
});

function position(partial: Partial<IbkrPosition> & Pick<IbkrPosition, 'symbol' | 'currency' | 'markPriceBase'>): IbkrPosition {
  return {
    description: partial.symbol,
    isin: partial.isin ?? null,
    conid: partial.conid ?? '1',
    assetCategory: 'STK',
    subCategory: null,
    listingExchange: partial.listingExchange ?? 'NASDAQ',
    quantity: partial.quantity ?? 1,
    markPrice: partial.markPriceBase,
    positionValue: partial.markPriceBase,
    costBasisPrice: null,
    costBasisMoney: null,
    fxRateToBase: 1,
    unrealizedPnl: null,
    valueBase: partial.markPriceBase,
    reportDate: null,
    ...partial,
  };
}

describe('IBKR live quotes', () => {
  const NOW = MONDAY * 1000;

  test('FX, day move, fallback, and a missing mark is not zero', () => {
    const hits = new Map<string, QuoteHit>([
      ['c:222', { price: 110, previous: 100, time: MONDAY - 1_000, sessionStart: MONDAY - 3_600, sessionEnd: MONDAY + 3_600 }],
    ]);
    const book = buildQuoteBook(
      [
        position({ symbol: 'ACME', conid: '222', currency: 'USD', markPriceBase: 90, quantity: 4 }),
        position({ symbol: 'XNAS', conid: '111', currency: 'EUR', listingExchange: 'IBIS2', markPriceBase: 50.5 }),
        position({ symbol: 'GONE', conid: '0', currency: 'EUR', markPriceBase: 0 }),
      ],
      hits,
      (ccy) => (ccy.toUpperCase() === 'USD' ? 0.8 : undefined),
      NOW,
    );
    // 110 USD × 0.8 = 88 EUR. (110 − 100) / 100 = 10%. The FX cancels in the percent.
    expect(book.quotes.find((q) => q.symbol === 'ACME')).toMatchObject({ price: 88, changePct: 10, fallback: false });
    expect(book.quotes.find((q) => q.symbol === 'XNAS')).toMatchObject({ price: 50.5, changePct: 0, fallback: true });
    expect(book.quotes.find((q) => q.symbol === 'GONE')).toBeUndefined();
    expect(book.partial).toBe(true);
    expect(book.hint).toBe('delayed');
    expect(book.ttlSec).toBe(90);
    expect(book.quotes.reduce((sum, q) => sum + (q.price > 0 ? 0 : 1), 0)).toBe(0);

    expect(quoteTiming(MONDAY + 10_000, [{ sessionStart: MONDAY - 3_600, sessionEnd: MONDAY, time: MONDAY }])).toEqual({
      hint: 'closed',
      ttlSec: 15 * 60,
    });
    expect(quoteTiming(MONDAY, [{ sessionStart: MONDAY - 60, sessionEnd: MONDAY + 60, time: MONDAY }])).toEqual({
      hint: null,
      ttlSec: 90,
    });
    // London pence → pounds before FX. 10000 GBp × 0.01 = 100 GBP.
    expect(scaleHit({ symbol: 'VOD.L', currency: 'GBp', price: 10_000, previousClose: 9_900, marketTime: 1, sessionStart: 1, sessionEnd: 2 }, 'GBP')).toMatchObject({
      price: 100,
      previous: 99,
    });
    expect(scaleHit({ symbol: 'X', currency: 'USD', price: 1, previousClose: 1, marketTime: 0, sessionStart: 0, sessionEnd: 0 }, 'EUR')).toBeNull();
    expect(parseYahooSpark({ spark: { result: [{ symbol: 'ACME', response: [{ meta: { currency: 'USD', regularMarketPrice: 110, chartPreviousClose: 100, symbol: 'ACME' } }] }] } })).toEqual([
      { symbol: 'ACME', currency: 'USD', price: 110, previousClose: 100, marketTime: 0, sessionStart: 0, sessionEnd: 0 },
    ]);
  });

  test('GET /ibkr/quotes prices the book, falls back, and serves the cache', async () => {
    const XML = `<FlexQueryResponse queryName="Folio" type="AF"><FlexStatements count="1">
      <FlexStatement accountId="U999" fromDate="20260101" toDate="20261116" whenGenerated="20261117;084623">
      <OpenPositions>
        <OpenPosition currency="USD" fxRateToBase="0.9" assetCategory="STK" symbol="ACME" description="ACME" conid="222" isin="US0000000002" listingExchange="NASDAQ" position="4" markPrice="100" positionValue="400" levelOfDetail="SUMMARY" />
        <OpenPosition currency="EUR" fxRateToBase="1" assetCategory="STK" symbol="XNAS" description="X" conid="111" isin="IE0000000001" listingExchange="IBIS2" position="10" markPrice="50.5" positionValue="505" levelOfDetail="SUMMARY" />
      </OpenPositions>
      </FlexStatement></FlexStatements></FlexQueryResponse>`;
    const SEND = `<FlexStatementResponse><Status>Success</Status><ReferenceCode>999</ReferenceCode><Url>https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement</Url></FlexStatementResponse>`;
    const fetch = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes('SendRequest')) return new Response(SEND, { status: 200 });
      if (u.includes('GetStatement')) return new Response(XML, { status: 200 });
      if (u.includes('frankfurter')) {
        return new Response(JSON.stringify({ base: 'EUR', rates: { '2026-11-16': { USD: 1.25 } } }), { status: 200 });
      }
      if (u.includes('/v1/finance/search')) {
        const q = new URL(u).searchParams.get('q');
        const quotes = q === 'US0000000002' ? [{ symbol: 'ACME', quoteType: 'EQUITY' }] : [];
        return new Response(JSON.stringify({ quotes }), { status: 200 });
      }
      if (u.includes('/finance/spark')) {
        return new Response(JSON.stringify({
          spark: {
            result: [{
              symbol: 'ACME',
              response: [{
                meta: {
                  symbol: 'ACME',
                  currency: 'USD',
                  regularMarketPrice: 110,
                  chartPreviousClose: 100,
                  regularMarketTime: MONDAY - 1_000,
                  currentTradingPeriod: { regular: { start: MONDAY - 3_600, end: MONDAY + 3_600 } },
                },
              }],
            }],
          },
        }), { status: 200 });
      }
      if (u.includes('/chart/')) return new Response('missing', { status: 404 });
      return new Response('unexpected', { status: 500 });
    });
    const kv = new MemoryKv();
    const env = { XAI_AUTH: kv as unknown as KVNamespace, APP_CHAT_TOKEN: 'local-dev-token', IBKR_FLEX_TOKEN: 'tok', IBKR_FLEX_QUERY_ID: '123' } as Env;
    const app = createApp({ fetch: fetch as never, now: () => NOW, sleep: async () => undefined, flexDelaysMs: [0] });
    const denied = await app.request('/ibkr/quotes', {}, env);
    expect(denied.status).toBe(401);

    const res = await app.request('/ibkr/quotes', { headers: { 'X-Folio-Token': 'local-dev-token' } }, env);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toMatch(/private/);
    const body = (await res.json()) as {
      partial: boolean;
      hint: string | null;
      quotes: { symbol: string; instrumentId: string; price: number; changePct: number; fallback: boolean }[];
    };
    expect(body.partial).toBe(true);
    expect(body.hint).toBe('delayed');
    const acme = body.quotes.find((q) => q.symbol === 'ACME')!;
    const xnas = body.quotes.find((q) => q.symbol === 'XNAS')!;
    expect(acme).toMatchObject({ instrumentId: 'c:222', price: 88, changePct: 10, fallback: false });
    expect(xnas).toMatchObject({ instrumentId: 'c:111', price: 50.5, changePct: 0, fallback: true });
    expect(JSON.stringify(body)).not.toContain('U999');

    const calls = fetch.mock.calls.length;
    const again = await app.request('/ibkr/quotes', { headers: { 'X-Folio-Token': 'local-dev-token' } }, env);
    expect(again.status).toBe(200);
    expect(fetch.mock.calls.length).toBe(calls);

    // Past the open-session TTL, a dead Yahoo keeps the last print instead of the statement.
    const later = createApp({ fetch: fetch as never, now: () => NOW + 120_000, sleep: async () => undefined, flexDelaysMs: [0] });
    fetch.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u.includes('finance')) return new Response('down', { status: 500 });
      return new Response('no', { status: 500 });
    });
    const stale = await later.request('/ibkr/quotes', { headers: { 'X-Folio-Token': 'local-dev-token' } }, env);
    expect(stale.status).toBe(200);
    const staleBody = (await stale.json()) as { quotes: { symbol: string; price: number; fallback: boolean }[] };
    expect(staleBody.quotes.find((q) => q.symbol === 'ACME')).toMatchObject({ price: 88, fallback: false });
  });
});
