import type { Env } from '../env';
import { dayUTC, eurPerUnit, instrumentKey } from '../market/series';
import { fetchYahooQuote, fetchYahooSpark, priceScale, type YahooQuote } from '../market/yahoo';
import { FlexError, getPositions } from './index';
import type { IbkrPosition } from './parse';
import {
  cacheYahooSymbol,
  fresh,
  fxBook,
  kvGet,
  kvNamespace,
  kvPut,
  mapPool,
  symbolCandidates,
  type MarketDeps,
} from './history';

/**
 * Latest EUR price for each IBKR stock and ETF.
 *
 * Yahoo's spark meta (one batched call) is `regularMarketPrice`, which is the
 * last regular close once the session ends — pre/post prints are not used.
 * Day move is that price against `chartPreviousClose` on a 1d range, both
 * converted with the latest ECB rate so FX does not invent a gain.
 * A miss keeps the statement mark and flags `partial`. A missing mark is left
 * out: it is never booked at 0.
 *
 * shortcut: a failed refresh keeps the last Yahoo book for up to 36h, then the
 * statement mark. Upgrade when a quote needs a tighter staleness bound.
 */

const DAY = 86_400;
const TTL_OPEN_SEC = 90;
const TTL_CLOSED_SEC = 15 * 60;
const DELAY_SEC = 120;
const KV_KEEP_SEC = 36 * 3600;
const SPARK_CHUNK = 30;

export type IbkrLiveQuote = {
  symbol: string;
  instrumentId: string;
  /** EUR per share. */
  price: number;
  /** `(last − previous close) / previous close`, FX cancelled. */
  changePct: number;
  /** True when `price` is the statement mark, not a market print. */
  fallback: boolean;
};

export type IbkrQuoteBook = {
  source: 'yahoo';
  fx: 'ecb';
  partial: boolean;
  /** Set only when every live print is outside its session, or a session print is late. */
  hint: 'closed' | 'delayed' | null;
  ttlSec: number;
  updatedAt: string;
  quotes: IbkrLiveQuote[];
};

export type QuoteHit = {
  /** Listing currency, London pence already scaled to pounds. */
  price: number;
  previous: number;
  time: number;
  sessionStart: number;
  sessionEnd: number;
};

type CachedBook = { at: number; ttlSec: number; book: IbkrQuoteBook };

export function marketOpen(nowSec: number, start: number, end: number): boolean {
  return start > 0 && end > start && nowSec >= start && nowSec < end;
}

/** Open session → 90s. Every listing closed → 15 min. No print yet → retry soon. */
export function quoteTiming(
  nowSec: number,
  rows: readonly { sessionStart: number; sessionEnd: number; time: number }[],
): { hint: 'closed' | 'delayed' | null; ttlSec: number } {
  if (rows.length === 0) return { hint: null, ttlSec: TTL_OPEN_SEC };
  const open = rows.filter((row) => marketOpen(nowSec, row.sessionStart, row.sessionEnd));
  if (open.length === 0) return { hint: 'closed', ttlSec: TTL_CLOSED_SEC };
  const delayed = open.some((row) => row.time > 0 && nowSec - row.time > DELAY_SEC);
  return { hint: delayed ? 'delayed' : null, ttlSec: TTL_OPEN_SEC };
}

export function scaleHit(quote: YahooQuote, currency: string): QuoteHit | null {
  const scale = priceScale(quote.currency, currency);
  if (scale === null || !(quote.price > 0)) return null;
  return {
    price: quote.price * scale,
    previous: quote.previousClose > 0 ? quote.previousClose * scale : 0,
    time: quote.marketTime,
    sessionStart: quote.sessionStart,
    sessionEnd: quote.sessionEnd,
  };
}

/**
 * EUR quote per share. `eurPer` is the latest units of EUR for 1 unit of the
 * listing currency (1 for EUR). No rate and no positive mark → omitted.
 */
export function buildQuoteBook(
  positions: readonly IbkrPosition[],
  hits: ReadonlyMap<string, QuoteHit>,
  eurPer: (currency: string) => number | undefined,
  nowMs: number,
): IbkrQuoteBook {
  const quotes: IbkrLiveQuote[] = [];
  const live: QuoteHit[] = [];
  let partial = false;
  for (const position of positions) {
    if (position.assetCategory !== 'STK' || position.quantity === 0) continue;
    const id = instrumentKey(position);
    const hit = hits.get(id);
    const fx = position.currency.toUpperCase() === 'EUR' ? 1 : eurPer(position.currency);
    if (hit && hit.price > 0 && fx && fx > 0) {
      const changePct = hit.previous > 0 ? ((hit.price - hit.previous) / hit.previous) * 100 : 0;
      quotes.push({ symbol: position.symbol, instrumentId: id, price: hit.price * fx, changePct, fallback: false });
      live.push(hit);
      continue;
    }
    partial = true;
    if (position.markPriceBase > 0) {
      quotes.push({
        symbol: position.symbol,
        instrumentId: id,
        price: position.markPriceBase,
        changePct: 0,
        fallback: true,
      });
    }
  }
  const timing = quoteTiming(Math.floor(nowMs / 1000), live);
  return {
    source: 'yahoo',
    fx: 'ecb',
    partial,
    hint: timing.hint,
    ttlSec: timing.ttlSec,
    updatedAt: new Date(nowMs).toISOString(),
    quotes,
  };
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function sparkAll(deps: MarketDeps, symbols: readonly string[]): Promise<Map<string, YahooQuote>> {
  const book = new Map<string, YahooQuote>();
  for (const group of chunks([...new Set(symbols)], SPARK_CHUNK)) {
    for (const quote of await fetchYahooSpark(deps.fetch, group, 4_000)) book.set(quote.symbol, quote);
  }
  return book;
}

async function resolveHits(env: Env, deps: MarketDeps, stocks: readonly IbkrPosition[], nowMs: number): Promise<Map<string, QuoteHit>> {
  const rows = await mapPool(stocks, 4, async (position) => {
    const id = instrumentKey(position);
    return { position, id, symbols: await symbolCandidates(env, deps, position, id, nowMs) };
  });
  const yahoo = await sparkAll(deps, rows.map((row) => row.symbols[0] ?? '').filter(Boolean));
  const hits = new Map<string, QuoteHit>();

  const accept = async (id: string, symbol: string, currency: string, quote: YahooQuote | undefined): Promise<boolean> => {
    const hit = quote ? scaleHit(quote, currency) : null;
    if (!hit) return false;
    hits.set(id, hit);
    await cacheYahooSymbol(env, deps, id, symbol, nowMs);
    return true;
  };

  const missed: typeof rows = [];
  for (const row of rows) {
    const symbol = row.symbols[0];
    const quote = symbol ? yahoo.get(symbol) : undefined;
    if (symbol && (await accept(row.id, symbol, row.position.currency, quote))) continue;
    missed.push(row);
  }

  await mapPool(missed, 4, async (row) => {
    for (const symbol of row.symbols) {
      let quote = yahoo.get(symbol);
      if (!quote) {
        quote = (await fetchYahooQuote(deps.fetch, symbol, 4_000)) ?? undefined;
        if (quote) yahoo.set(quote.symbol, quote);
      }
      if (await accept(row.id, symbol, row.position.currency, quote)) return;
    }
  });
  return hits;
}

function eurLookup(fx: Map<string, Map<string, number>>, nowSec: number): (currency: string) => number | undefined {
  const day = dayUTC(nowSec);
  return (currency) => {
    const book = fx.get(currency.toUpperCase());
    return book ? eurPerUnit(book, day) : undefined;
  };
}

export async function loadIbkrQuotes(env: Env, deps: MarketDeps): Promise<IbkrQuoteBook | undefined> {
  let positions;
  try {
    positions = await getPositions(env, deps);
  } catch (e) {
    if (e instanceof FlexError && e.code === 'not_configured') return undefined;
    throw e;
  }
  const stocks = positions.positions.filter((p) => p.assetCategory === 'STK' && p.quantity !== 0);
  const nowMs = deps.now();
  if (stocks.length === 0) return buildQuoteBook([], new Map(), () => undefined, nowMs);

  const kv = kvNamespace(env);
  const key = `yq:v1:${stocks.map((p) => instrumentKey(p)).sort().join(',')}`;
  const cached = await kvGet<CachedBook>(kv, key);
  if (cached && fresh(cached.at, nowMs, cached.ttlSec)) return cached.book;

  try {
    const nowSec = Math.floor(nowMs / 1000);
    const hits = await resolveHits(env, deps, stocks, nowMs);
    const fx = await fxBook(env, deps, stocks.map((p) => p.currency), dayUTC(nowSec - 14 * DAY), dayUTC(nowSec), nowMs);
    const book = buildQuoteBook(stocks, hits, eurLookup(fx, nowSec), nowMs);
    const liveNow = book.quotes.some((q) => !q.fallback);
    const liveThen = cached?.book.quotes.some((q) => !q.fallback) ?? false;
    // A Yahoo blip must not replace a real print with the statement mark.
    if (!liveNow && liveThen && cached) return cached.book;
    await kvPut(kv, deps, key, { at: nowMs, ttlSec: book.ttlSec, book } satisfies CachedBook, KV_KEEP_SEC);
    return book;
  } catch (e) {
    if (cached) return cached.book;
    throw e;
  }
}
