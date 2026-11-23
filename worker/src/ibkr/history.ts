import type { Env } from '../env';
import { dayUTC, changingSteps, coverWindow, historySpanSec, instrumentKey, sameInstrument, toEur, windowStart, type Point, type QtyStep } from '../market/series';
import { fetchFx } from '../market/fx';
import { fetchYahooChart, fetchYahooSearch, pickSearchHit, priceScale, yahooSymbol } from '../market/yahoo';
import { FlexError, getPositions, type FlexDeps } from './index';
import type { FlexTrade, IbkrPosition } from './parse';

/**
 * Historical EUR value of IBKR stocks and ETFs.
 *
 * Prices: Yahoo Finance chart (no key). 15-minute bars for 1D, daily bars otherwise.
 * FX: ECB reference rates via Frankfurter (no key), carried across weekends and the session.
 * Both are cached in the `XAI_AUTH` KV. A miss is a flat statement mark, flagged `partial`,
 * never a zero that would look like a sale.
 *
 * shortcut: quantity is today's holding for the whole range unless the Flex statement
 * includes trades. Trades before the statement's fromDate are not in the file, so the
 * quantity before the first visible trade stays constant. Splits and transfers are not
 * applied. Flex timestamps have no zone and are read as UTC. ECB publishes one rate per
 * business day, so 1D bars share that day's rate.
 */

const DAY = 86_400;
/** Extra daily bars so the prior session can seed the drawn window. */
const RANGE_PAD_DAYS = 7;
const RAW_TTL: Record<'15m' | '1d', number> = { '15m': 300, '1d': 6 * 3600 };

export type HistoryRange = '1D' | '1W' | '1M' | '1Y' | 'ALL';

/**
 * Yahoo `period1` for the chart range. `ALL` keeps the ten-year daily pull.
 * Shorter ranges ask only for the window plus a few days. 1D stays on the
 * existing six-day 15-minute pull. `/history` still returns the same JSON,
 * so the current app works against this worker and the one already deployed.
 */
export function yahooPeriodStart(nowSec: number, range: HistoryRange): number {
  if (range === 'ALL') return nowSec - (10 * 365 + RANGE_PAD_DAYS) * DAY;
  if (range === '1D') return nowSec - 6 * DAY;
  const span = historySpanSec(range);
  return nowSec - (span ?? 0) - RANGE_PAD_DAYS * DAY;
}

const SYM_TTL_SEC = 7 * 86_400;
const SYM_MISS_TTL_SEC = 6 * 3600;
const FX_TTL_SEC = 12 * 3600;
const KV_KEEP_SEC = 30 * 86_400;

export type IbkrHistorySeries = {
  symbol: string;
  instrumentId: string;
  /** EUR per share. `t` is epoch seconds, same clock as Kraken. */
  points: Point[];
  /** Share-count steps. Omitted when the count does not change. `t` in seconds. */
  quantities?: QtyStep[];
};

export type IbkrHistory = {
  source: 'yahoo';
  fx: 'ecb';
  partial: boolean;
  missing: string[];
  series: IbkrHistorySeries[];
};

export type MarketDeps = FlexDeps & {
  waitUntil?: (promise: Promise<unknown>) => void;
};

type Deps = MarketDeps;

type RawCache = { at: number; points: Point[] };
type SymCache = { at: number; symbol: string | null };
type FxCache = { at: number; start: string; rates: Record<string, Record<string, number>> };

export function kvNamespace(env: Env): KVNamespace | undefined {
  const kv = env.XAI_AUTH as KVNamespace | undefined;
  return kv && typeof kv.get === 'function' && typeof kv.put === 'function' ? kv : undefined;
}

export async function kvGet<T>(kv: KVNamespace | undefined, key: string): Promise<T | null> {
  if (!kv) return null;
  try {
    const raw = await kv.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export async function kvPut(kv: KVNamespace | undefined, deps: Deps, key: string, value: unknown, expirationTtl: number): Promise<void> {
  if (!kv) return;
  const put = kv.put(key, JSON.stringify(value), { expirationTtl }).catch(() => undefined);
  try {
    deps.waitUntil?.(put);
    if (!deps.waitUntil) await put;
  } catch {
    await put;
  }
}

export function fresh(at: number, now: number, ttlSec: number): boolean {
  return now - at < ttlSec * 1000;
}

function mapOf(record: Record<string, number> | undefined): Map<string, number> {
  return new Map(Object.entries(record ?? {}));
}

export async function fxBook(
  env: Env,
  deps: Deps,
  currencies: string[],
  start: string,
  end: string,
  now: number,
): Promise<Map<string, Map<string, number>>> {
  const needed = [...new Set(currencies.map((c) => c.toUpperCase()).filter((c) => c !== 'EUR'))].sort();
  const out = new Map<string, Map<string, number>>();
  if (needed.length === 0) return out;
  const kv = kvNamespace(env);
  const key = `fx:v1:${needed.join(',')}`;
  const cached = await kvGet<FxCache>(kv, key);
  if (cached && fresh(cached.at, now, FX_TTL_SEC) && cached.start <= start) {
    for (const ccy of needed) out.set(ccy, mapOf(cached.rates[ccy]));
    return out;
  }
  const fetched = await fetchFx(deps.fetch, needed, start, end, 4_000);
  if (!fetched) {
    if (cached) for (const ccy of needed) out.set(ccy, mapOf(cached.rates[ccy]));
    return out;
  }
  const rates: Record<string, Record<string, number>> = {};
  for (const [ccy, book] of fetched) {
    rates[ccy] = Object.fromEntries(book);
    out.set(ccy, book);
  }
  await kvPut(kv, deps, key, { at: now, start, rates } satisfies FxCache, KV_KEEP_SEC);
  return out;
}

/** Remember a ticker that returned a price, so the next pass skips the ISIN search. */
export async function cacheYahooSymbol(env: Env, deps: Deps, id: string, symbol: string, nowMs: number): Promise<void> {
  await kvPut(kvNamespace(env), deps, `ysym:v1:${id}`, { at: nowMs, symbol } satisfies SymCache, KV_KEEP_SEC);
}

/** conid's cached ticker, then an ISIN hit, then exchange + currency + symbol. */
export async function symbolCandidates(env: Env, deps: Deps, position: IbkrPosition, id: string, now: number): Promise<string[]> {
  const kv = kvNamespace(env);
  const cached = await kvGet<SymCache>(kv, `ysym:v1:${id}`);
  if (cached && !cached.symbol && fresh(cached.at, now, SYM_MISS_TTL_SEC)) return [];
  const list: string[] = [];
  if (cached?.symbol && fresh(cached.at, now, SYM_TTL_SEC)) list.push(cached.symbol);
  // Yahoo has no conid. The cache above is the conid (or ISIN, or venue) key.
  if (position.isin && list.length === 0) {
    const hit = pickSearchHit(await fetchYahooSearch(deps.fetch, position.isin, 4_000), position.symbol);
    if (hit) list.push(hit);
  }
  const built = yahooSymbol(position);
  if (built && !list.includes(built)) list.push(built);
  return list;
}

async function rawBars(
  env: Env,
  deps: Deps,
  position: IbkrPosition,
  id: string,
  range: HistoryRange,
  nowSec: number,
): Promise<Point[] | null> {
  const interval: '15m' | '1d' = range === '1D' ? '15m' : '1d';
  const kv = kvNamespace(env);
  // The range is part of the key so a 1W fill is not served as 1Y.
  const key = `yraw:v1:${id}:${range}`;
  const cached = await kvGet<RawCache>(kv, key);
  if (cached && fresh(cached.at, nowSec * 1000, RAW_TTL[interval]) && cached.points.length) return cached.points;

  const symbols = await symbolCandidates(env, deps, position, id, nowSec * 1000);
  const period2 = nowSec;
  const period1 = yahooPeriodStart(nowSec, range);
  for (const symbol of symbols) {
    const chart = await fetchYahooChart(deps.fetch, symbol, interval, period1, period2, 4_000);
    const scale = chart ? priceScale(chart.currency, position.currency) : null;
    if (!chart || scale === null) continue;
    const points = chart.points.map((p) => ({ t: p.t, close: p.close * scale }));
    await kvPut(kv, deps, `ysym:v1:${id}`, { at: nowSec * 1000, symbol } satisfies SymCache, KV_KEEP_SEC);
    await kvPut(kv, deps, key, { at: nowSec * 1000, points } satisfies RawCache, KV_KEEP_SEC);
    return points;
  }
  if (!cached?.points.length) {
    await kvPut(kv, deps, `ysym:v1:${id}`, { at: nowSec * 1000, symbol: null } satisfies SymCache, SYM_MISS_TTL_SEC);
  }
  return cached?.points.length ? cached.points : null;
}

function tradesFor(position: IbkrPosition, trades: readonly FlexTrade[]): { t: number; qty: number }[] {
  return trades.filter((tr) => sameInstrument(position, tr)).map((tr) => ({ t: tr.t, qty: tr.qty }));
}

export async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function loadIbkrHistory(
  env: Env,
  deps: Deps,
  range: HistoryRange,
): Promise<IbkrHistory | undefined> {
  let positions;
  try {
    positions = await getPositions(env, deps);
  } catch (e) {
    if (e instanceof FlexError && e.code === 'not_configured') return undefined;
    return { source: 'yahoo', fx: 'ecb', partial: true, missing: [], series: [] };
  }
  const stocks = positions.positions.filter((p) => p.assetCategory === 'STK' && p.quantity !== 0);
  if (stocks.length === 0) return { source: 'yahoo', fx: 'ecb', partial: false, missing: [], series: [] };

  const nowSec = Math.floor(deps.now() / 1000);
  const fromSec = windowStart(nowSec, range);
  const fxStart = dayUTC(fromSec - 14 * DAY);
  const fxEnd = dayUTC(nowSec);
  const fx = await fxBook(env, deps, stocks.map((p) => p.currency), fxStart, fxEnd, deps.now());
  const trades = positions.trades ?? [];

  const series = await mapPool(stocks, 4, async (position) => {
    const id = instrumentKey(position);
    const quantities = changingSteps(position.quantity, tradesFor(position, trades));
    const raw = await rawBars(env, deps, position, id, range, nowSec);
    const book = position.currency.toUpperCase() === 'EUR' ? new Map<string, number>() : fx.get(position.currency.toUpperCase());
    const eur = raw && (position.currency.toUpperCase() === 'EUR' || book) ? toEur(raw, position.currency, book ?? new Map()) : [];
    const points = coverWindow(eur, fromSec, nowSec);
    if (points.length === 0) {
      // No price history: the statement mark, flat. Quantity steps are left off so a
      // buy is not booked as a gain while the price itself is unknown.
      const mark = position.markPriceBase;
      const flat = mark > 0 ? [{ t: fromSec, close: mark }, { t: nowSec, close: mark }] : [];
      return { symbol: position.symbol, instrumentId: id, points: flat, missing: true as const, quantities: undefined };
    }
    return { symbol: position.symbol, instrumentId: id, points, missing: false as const, quantities };
  });

  const missing = series.filter((s) => s.missing).map((s) => s.symbol);
  return {
    source: 'yahoo',
    fx: 'ecb',
    partial: missing.length > 0,
    missing,
    series: series.map(({ missing: _m, ...row }) => ({
      symbol: row.symbol,
      instrumentId: row.instrumentId,
      points: row.points,
      ...(row.quantities ? { quantities: row.quantities } : {}),
    })),
  };
}

