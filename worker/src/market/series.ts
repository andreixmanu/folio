/** Bars and FX math for IBKR history. Times are epoch seconds. */

export type Point = { t: number; close: number };
export type QtyStep = { t: number; qty: number };

const DAY = 86_400;

/** `YYYY-MM-DD` in UTC. */
export function dayUTC(epochSec: number): string {
  return new Date(epochSec * 1000).toISOString().slice(0, 10);
}

function shiftDay(day: string, delta: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const dt = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

/**
 * EUR for 1 unit of foreign currency. `foreignPerEur` is the ECB quote (foreign per 1 EUR).
 * Weekends and holidays have no print: walk back up to 10 days. Never returns 0.
 */
export function eurPerUnit(foreignPerEur: ReadonlyMap<string, number>, day: string): number | undefined {
  for (let i = 0; i < 10; i++) {
    const v = foreignPerEur.get(shiftDay(day, -i));
    if (v && v > 0) return 1 / v;
  }
  return undefined;
}

/** Fill null closes with the previous close. Leading gaps are dropped, never priced at 0. */
export function carryCloses(points: readonly { t: number; close: number | null | undefined }[]): Point[] {
  const out: Point[] = [];
  let last: number | undefined;
  for (const p of points) {
    if (typeof p.close === 'number' && Number.isFinite(p.close) && p.close > 0) last = p.close;
    if (last !== undefined) out.push({ t: p.t, close: last });
  }
  return out;
}

/**
 * Convert instrument-currency closes to EUR.
 * A bar with no FX keeps the previous EUR close (a missing rate is not a move).
 * Bars before the first convertible print are omitted.
 */
export function toEur(points: readonly Point[], currency: string, foreignPerEur: ReadonlyMap<string, number>): Point[] {
  const out: Point[] = [];
  let last: number | undefined;
  const eur = currency.toUpperCase() === 'EUR';
  for (const p of points) {
    const fx = eur ? 1 : eurPerUnit(foreignPerEur, dayUTC(p.t));
    if (fx && p.close > 0) last = p.close * fx;
    if (last !== undefined && last > 0) out.push({ t: p.t, close: last });
  }
  return out;
}

/**
 * Points inside `[fromSec, toSec]`. A close from before the window (Friday into a weekend,
 * or the prior session) is copied onto `fromSec` so the holding does not appear or vanish.
 */
export function coverWindow(points: readonly Point[], fromSec: number, toSec: number): Point[] {
  let prior: Point | undefined;
  const inside: Point[] = [];
  for (const p of points) {
    if (p.t < fromSec) prior = p;
    else if (p.t <= toSec) inside.push(p);
  }
  if (prior && (inside.length === 0 || inside[0]!.t > fromSec)) {
    return [{ t: fromSec, close: prior.close }, ...inside];
  }
  return inside;
}

/** How far back a range looks, in seconds. `null` = ten years (Yahoo daily cap). */
export function historySpanSec(range: '1D' | '1W' | '1M' | '1Y' | 'ALL'): number | null {
  switch (range) {
    case '1D':
      return DAY;
    case '1W':
      return 7 * DAY;
    case '1M':
      return 31 * DAY;
    case '1Y':
      return 366 * DAY;
    case 'ALL':
      return null;
  }
}

export function windowStart(nowSec: number, range: '1D' | '1W' | '1M' | '1Y' | 'ALL'): number {
  const span = historySpanSec(range);
  return span === null ? nowSec - 10 * 365 * DAY : nowSec - span;
}

/**
 * Quantity held over time from the current position and the trades we actually have.
 * The quantity before the first trade is `positionQty − net`, held constant: trades
 * outside the statement are not in the file.
 */
export function quantitySteps(positionQty: number, trades: readonly { t: number; qty: number }[]): QtyStep[] {
  const sorted = trades.filter((tr) => tr.qty !== 0 && Number.isFinite(tr.t)).sort((a, b) => a.t - b.t);
  let qty = positionQty - sorted.reduce((sum, tr) => sum + tr.qty, 0);
  const steps: QtyStep[] = [{ t: 0, qty }];
  for (const tr of sorted) {
    qty += tr.qty;
    const last = steps[steps.length - 1]!;
    if (last.t === tr.t) last.qty = qty;
    else steps.push({ t: tr.t, qty });
  }
  return steps;
}

/** Latest step at or before `t`. Before the first step, the opening quantity. */
export function qtyAt(steps: readonly QtyStep[] | undefined, fallback: number, t: number): number {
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

/** Omit the steps when the share count never changes: the app then uses today's quantity. */
export function changingSteps(positionQty: number, trades: readonly { t: number; qty: number }[]): QtyStep[] | undefined {
  const steps = quantitySteps(positionQty, trades);
  if (steps.length <= 1 && (steps[0]?.qty ?? positionQty) === positionQty) return undefined;
  return steps;
}

export type InstrumentId = {
  conid: string | null;
  isin: string | null;
  symbol: string;
  listingExchange: string | null;
  currency: string;
};

/** conid, else ISIN, else exchange + currency + symbol. Same order as the app's price key. */
export function instrumentKey(p: InstrumentId): string {
  if (p.conid) return `c:${p.conid}`;
  if (p.isin) return `i:${p.isin}`;
  return `x:${p.listingExchange ?? ''}:${p.currency}:${p.symbol}`;
}

/** Match a trade to a position: conid, then ISIN, then venue + currency + symbol. */
export function sameInstrument(a: InstrumentId, b: InstrumentId): boolean {
  if (a.conid && b.conid) return a.conid === b.conid;
  if (a.isin && b.isin) return a.isin === b.isin;
  return a.symbol === b.symbol && a.currency === b.currency && (a.listingExchange ?? '') === (b.listingExchange ?? '');
}
