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
import { pickSearchHit, priceScale, yahooSymbol } from '../src/market/yahoo';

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
