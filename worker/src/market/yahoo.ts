import type { FetchImpl } from '../wallets/types';

import { carryCloses, type Point } from './series';

const CHART = 'https://query1.finance.yahoo.com/v8/finance/chart';
const SEARCH = 'https://query1.finance.yahoo.com/v1/finance/search';

/** IBKR `listingExchange` → Yahoo suffix. Empty string is a US listing. */
const SUFFIX: Record<string, string> = {
  NASDAQ: '',
  NYSE: '',
  AMEX: '',
  ARCA: '',
  BATS: '',
  IEX: '',
  NYSEMKT: '',
  NYSEAMERICAN: '',
  IBIS: '.DE',
  IBIS2: '.DE',
  FWB: '.DE',
  XETRA: '.DE',
  GETTEX: '.DE',
  TGATE: '.DE',
  LSE: '.L',
  LSEETF: '.L',
  AEB: '.AS',
  AMS: '.AS',
  SBF: '.PA',
  PAR: '.PA',
  BVME: '.MI',
  MIL: '.MI',
  BIT: '.MI',
  EBS: '.SW',
  SWX: '.SW',
  VTX: '.SW',
  BM: '.MC',
  MCE: '.MC',
  SIBE: '.MC',
  ASX: '.AX',
  SEHK: '.HK',
  TSX: '.TO',
  VENTURE: '.V',
};

export type YahooChart = { currency: string; points: Point[] };

/** Yahoo ticker from the listing. `null` when the venue is unknown (try the ISIN search). */
export function yahooSymbol(p: { symbol: string; listingExchange: string | null; currency: string }): string | null {
  const sym = p.symbol.trim().toUpperCase().replace(/\s+/g, '-');
  if (!/^[A-Z0-9.-]{1,15}$/.test(sym)) return null;
  const ex = (p.listingExchange ?? '').toUpperCase();
  const ccy = p.currency.toUpperCase();
  // IBKR uses TSE for Tokyo and, with CAD, for Toronto.
  if (ex === 'TSE') return `${sym}${ccy === 'CAD' ? '.TO' : '.T'}`;
  if (Object.prototype.hasOwnProperty.call(SUFFIX, ex)) {
    const suffix = SUFFIX[ex] ?? '';
    return suffix ? `${sym}${suffix}` : sym;
  }
  if (!ex && ccy === 'USD') return sym;
  return null;
}

/**
 * 1 when the Yahoo listing currency matches the instrument.
 * London pence (`GBp`) become pounds. A different currency is a different listing.
 */
export function priceScale(yahooCcy: string, instrumentCcy: string): number | null {
  if (yahooCcy === 'GBp' || yahooCcy === 'GBX') return instrumentCcy.toUpperCase() === 'GBP' ? 0.01 : null;
  return yahooCcy.toUpperCase() === instrumentCcy.toUpperCase() ? 1 : null;
}

/** Prefer the listing whose ticker is the IBKR symbol (or `SYMBOL.VENUE`). Skip funds and other hits. */
export function pickSearchHit(
  quotes: readonly { symbol?: string; quoteType?: string }[],
  symbol: string,
): string | null {
  const want = symbol.trim().toUpperCase();
  const hits = quotes.filter((q) => {
    const type = (q.quoteType ?? '').toUpperCase();
    if (type && type !== 'EQUITY' && type !== 'ETF') return false;
    const s = (q.symbol ?? '').toUpperCase();
    return s === want || s.startsWith(`${want}.`);
  });
  const exact = hits.find((q) => (q.symbol ?? '').toUpperCase() === want);
  return (exact ?? hits[0])?.symbol ?? null;
}

export function parseYahooChart(body: unknown): YahooChart | null {
  const result = (body as { chart?: { result?: unknown[] | null } } | null)?.chart?.result?.[0] as
    | {
        meta?: { currency?: string };
        timestamp?: number[];
        indicators?: { quote?: { close?: (number | null)[] }[] };
      }
    | undefined;
  if (!result?.timestamp || !result.meta?.currency) return null;
  const closes = result.indicators?.quote?.[0]?.close ?? [];
  const points = carryCloses(result.timestamp.map((t, i) => ({ t, close: closes[i] })));
  return points.length ? { currency: result.meta.currency, points } : null;
}

async function getJson(fetchImpl: FetchImpl, url: string, timeoutMs: number): Promise<unknown | null> {
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': 'folio-worker/0.1', Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchYahooSearch(fetchImpl: FetchImpl, isin: string, timeoutMs: number): Promise<{ symbol?: string; quoteType?: string }[]> {
  const body = await getJson(
    fetchImpl,
    `${SEARCH}?q=${encodeURIComponent(isin)}&quotesCount=6&newsCount=0`,
    timeoutMs,
  );
  const quotes = (body as { quotes?: { symbol?: string; quoteType?: string }[] } | null)?.quotes;
  return Array.isArray(quotes) ? quotes : [];
}

export async function fetchYahooChart(
  fetchImpl: FetchImpl,
  symbol: string,
  interval: '15m' | '1d',
  period1: number,
  period2: number,
  timeoutMs: number,
): Promise<YahooChart | null> {
  const url = `${CHART}/${encodeURIComponent(symbol)}?interval=${interval}&period1=${period1}&period2=${period2}`;
  return parseYahooChart(await getJson(fetchImpl, url, timeoutMs));
}
