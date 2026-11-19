import { RANGE_SPECS } from './ranges';
import type {
  Holding,
  PortfolioSnapshot,
  Position,
  PriceQuote,
  PriceSeries,
  Source,
  TimeRange,
  ValueHistory,
  ValuePoint,
} from './types';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Quote lookup key. An instrument id beats the ticker when two lines share a symbol. */
function priceKey(row: { symbol: string; instrumentId?: string }): string {
  return row.instrumentId ?? row.symbol;
}

/**
 * Today's euro move for one holding: `value − value / (1 + changePct/100)`.
 * That is `quantity × (last − previous)` when `changePct` is `(last − previous) / previous`.
 * A change of −100% or worse has no finite previous price.
 * Portfolio percent is the summed euro move divided by `(total − move)`, the previous value.
 * Crypto `changePct` is versus today's 00:00 UTC open. A stock's is versus the previous
 * close (same FX). The 1D chip uses this sum; the line still draws the candle path.
 */
function dayDelta(value: number, changePct: number): number {
  const factor = 1 + changePct / 100;
  if (!(factor > 0) || !Number.isFinite(value)) return 0;
  return value - value / factor;
}

/** Cent-rounded day move for one row. The portfolio total rounds the sum, not each row. */
export function holdingDayChange(value: number, changePct: number): number {
  return round2(dayDelta(value, changePct));
}

/** Values positions with the given quotes. Unpriced positions are excluded and listed. */
export function buildSnapshot(
  sources: Source[],
  positions: Position[],
  quotes: PriceQuote[],
  updatedAt: string,
): PortfolioSnapshot {
  const byKey = new Map(quotes.map((q) => [priceKey(q), q]));
  const holdings: Holding[] = [];
  const unpriced: string[] = [];
  for (const p of positions) {
    const q = byKey.get(priceKey(p));
    if (!q) {
      if (!unpriced.includes(p.symbol)) unpriced.push(p.symbol);
      continue;
    }
    holdings.push({ ...p, price: q.price, changePct: q.changePct, value: round2(p.quantity * q.price) });
  }
  const totalValue = round2(holdings.reduce((s, h) => s + h.value, 0));
  const dayChange = round2(holdings.reduce((s, h) => s + dayDelta(h.value, h.changePct), 0));
  const base = totalValue - dayChange;
  return {
    baseCurrency: 'EUR',
    totalValue,
    dayChange,
    dayChangePct: base > 0 ? (dayChange / base) * 100 : 0,
    sources,
    holdings,
    unpriced,
    updatedAt,
  };
}

/** Last close at or before `t` (forward fill). Assumes ascending points. */
function closeAt(series: PriceSeries, t: number): number | undefined {
  const pts = series.points;
  let lo = 0;
  let hi = pts.length - 1;
  let found: number | undefined;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid]!.t <= t) {
      found = pts[mid]!.close;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** Share count at `t`. Steps replace today's quantity. Before the first step, the opening quantity. */
function qtyAt(steps: readonly { t: number; qty: number }[] | undefined, fallback: number, t: number): number {
  if (!steps || steps.length === 0) return fallback;
  let lo = 0;
  let hi = steps.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (steps[mid]!.t <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found >= 0 ? steps[found]!.qty : steps[0]!.qty;
}

/**
 * Euro and percent move from the first point through `endIndex`.
 * `change = end − start`, `percent = change / start`. A zero or negative start has no percent.
 * The chart scrub uses the touched index; the hero chip uses the last index.
 */
export function valueChange(
  points: readonly ValuePoint[],
  endIndex = points.length - 1,
): { start: number; end: number; change: number; changePct: number } {
  if (points.length === 0) return { start: 0, end: 0, change: 0, changePct: 0 };
  const endAt = Math.min(points.length - 1, Math.max(0, endIndex));
  const start = points[0]!.value;
  const end = points[endAt]!.value;
  const change = round2(end - start);
  const changePct = start > 0 ? (change / start) * 100 : 0;
  return { start, end, change, changePct };
}

/** Time span the stock flat-line and any missing-history marks share with crypto. */
export function historyWindow(
  cryptoSeries: readonly PriceSeries[],
  liveT: number,
  range: TimeRange,
): { start: number; end: number } {
  const cryptoEnd = Math.max(0, ...cryptoSeries.map((s) => s.points.at(-1)?.t ?? 0));
  const end = Math.max(cryptoEnd, liveT);
  const spec = RANGE_SPECS[range];
  const start = cryptoEnd > 0 ? 0 : end > 0 ? end - (spec.points - 1) * spec.intervalMin * 60_000 : 0;
  return { start, end };
}

/**
 * Holdings with a live quote but no candles (a failed history, a new listing with no
 * candles yet) stay in the total as a flat mark. Same rule as IBKR: no past price means
 * no assumed move, and the euro amount is not a fake deposit of the whole position.
 */
export function flatMarkSeries(
  positions: readonly Position[],
  quotes: readonly PriceQuote[],
  existing: readonly PriceSeries[],
  startMs: number,
  endMs: number,
): PriceSeries[] {
  if (!(endMs > startMs)) return [];
  const have = new Set(existing.filter((s) => s.points.length > 0).map((s) => priceKey(s)));
  const byKey = new Map(quotes.map((q) => [priceKey(q), q]));
  const out: PriceSeries[] = [];
  const seen = new Set<string>();
  for (const p of positions) {
    const key = priceKey(p);
    if (p.quantity === 0 || have.has(key) || seen.has(key)) continue;
    const q = byKey.get(key);
    if (!q || !(q.price > 0)) continue;
    seen.add(key);
    out.push({
      symbol: p.symbol,
      ...(p.instrumentId ? { instrumentId: p.instrumentId } : {}),
      points: [
        { t: startMs, close: q.price },
        { t: endMs, close: q.price },
      ],
    });
  }
  return out;
}

/**
 * Pin the chart to the live total only when that total and the series are the same holdings.
 * Otherwise the last point would jump by the whole value of anything present on only one side.
 */
export function selectHistoryLive(
  positions: readonly Position[],
  series: readonly PriceSeries[],
  quotes: readonly PriceQuote[],
  live: { t: number; value: number } | undefined,
): { t: number; value: number } | undefined {
  if (!live || !(live.t > 0) || !(live.value > 0)) return undefined;
  const seriesKeys = new Set(series.filter((s) => s.points.length > 0).map((s) => priceKey(s)));
  const quoteKeys = new Set(quotes.filter((q) => q.price > 0).map((q) => priceKey(q)));
  if (seriesKeys.size === 0) return undefined;
  for (const p of positions) {
    if (p.quantity === 0) continue;
    const key = priceKey(p);
    if (quoteKeys.has(key) && !seriesKeys.has(key)) return undefined;
  }
  for (const key of seriesKeys) {
    const held = positions.some((p) => p.quantity !== 0 && priceKey(p) === key);
    if (held && !quoteKeys.has(key)) return undefined;
  }
  return live;
}

/**
 * One path for the hero chart. Values are EUR: Kraken EUR closes for crypto, and for
 * stocks either Yahoo closes already converted on the Worker or, when that history is
 * missing, the statement `markPriceBase`. A series with `quantities` uses the share
 * count held at each point; otherwise the quantity is today's (a deposit is not a
 * separate flow). The window starts when every series has a price, so a later listing
 * does not look like a buy at 0.
 */
export function assembleValueHistory(args: {
  positions: readonly Position[];
  cryptoSeries: readonly PriceSeries[];
  stockSeries: readonly PriceSeries[];
  quotes: readonly PriceQuote[];
  range: TimeRange;
  live?: { t: number; value: number };
  /** A holding had no market history and was kept flat. */
  partial?: boolean;
}): ValueHistory {
  const { start, end } = historyWindow(args.cryptoSeries, args.live?.t ?? 0, args.range);
  const base = [...args.cryptoSeries, ...args.stockSeries];
  const series = [...base, ...flatMarkSeries(args.positions, args.quotes, base, start, end)];
  const pinned = selectHistoryLive(args.positions, series, args.quotes, args.live);
  const history = alignDayWindow(
    buildValueHistory(args.positions, series, args.range, pinned),
    args.positions,
    args.quotes,
    args.range === '1D' && !!pinned,
  );
  return args.partial ? { ...history, partial: true } : history;
}

/**
 * 1D ends on the hero total. The first point becomes that total minus the sum of
 * the rows' day moves, so the chip (end − start) equals that sum.
 * shortcut: the first point is the previous close total, not the price 24h earlier.
 * Drop this when the 1D window itself opens on those previous closes.
 */
function alignDayWindow(
  history: ValueHistory,
  positions: readonly Position[],
  quotes: readonly PriceQuote[],
  enabled: boolean,
): ValueHistory {
  if (!enabled || history.points.length < 2) return history;
  const snap = buildSnapshot([], [...positions], [...quotes], '');
  const last = history.points[history.points.length - 1]!;
  if (last.value !== snap.totalValue || !(snap.totalValue > 0)) return history;
  const start = round2(snap.totalValue - snap.dayChange);
  if (!(start > 0)) return history;
  const points = history.points.map((point, index) => (index === 0 ? { ...point, value: start } : point));
  const move = valueChange(points);
  return { ...history, points, change: move.change, changePct: move.changePct };
}

/**
 * Portfolio value over time. Each series is multiplied by its quantity steps when it has
 * them, otherwise by the current quantity. The densest series is the time axis, limited
 * to the window where every held symbol has data (so e.g. SOL's later listing doesn't
 * distort `ALL`). A missing close carries the previous one. If `live` is given, it is
 * appended as the latest point so the chart ends at the live total.
 */
export function buildValueHistory(
  positions: readonly Position[],
  series: readonly PriceSeries[],
  range: TimeRange,
  live?: { t: number; value: number },
): ValueHistory {
  const qty = new Map<string, number>();
  for (const p of positions) {
    const key = priceKey(p);
    qty.set(key, (qty.get(key) ?? 0) + p.quantity);
  }
  const usable = series.filter((s) => qty.has(priceKey(s)) && s.points.length > 0);

  let points: ValuePoint[] = [];
  if (usable.length > 0) {
    const start = Math.max(...usable.map((s) => s.points[0]!.t));
    const axis = usable
      .reduce((a, b) => (b.points.length > a.points.length ? b : a))
      .points.map((p) => p.t)
      .filter((t) => t >= start);
    points = axis.map((t) => ({
      timestamp: t,
      value: round2(
        usable.reduce(
          (sum, s) => sum + (closeAt(s, t) ?? 0) * qtyAt(s.quantities, qty.get(priceKey(s)) ?? 0, t),
          0,
        ),
      ),
    }));
  }
  if (live && live.value > 0) {
    const last = points[points.length - 1];
    if (!last || live.t > last.timestamp) points.push({ timestamp: live.t, value: round2(live.value) });
    else last.value = round2(live.value);
  }
  const { change, changePct } = valueChange(points);
  return { range, points, change, changePct };
}
