/**
 * Budget analytics. Every sum is accumulated in cents and converted back once.
 * Spending is outflows excluding transfers and custom income categories.
 * Income is inflows in a built-in income category or a custom income category.
 */

import { isContoDepositoMove } from './categorize';
import { addDays, addMonths, civilDate, dayOfMonth, daysBetween, daysInMonth, endOfMonth, startOfMonth, toISODate, yearMonth } from './dates';
import { displayMerchant } from './merchant';
import {
  INCOME_CATEGORY_IDS,
  fromCents,
  sumAmounts,
  toCents,
  type Budget,
  type CategoryId,
  type Transaction,
} from './model';

export type BudgetPeriod = '1W' | '1M' | '3M' | '6M' | '1Y';

export type DateRange = {
  /** Inclusive civil start, `YYYY-MM-DD`. */
  from: string;
  /** Inclusive civil end, `YYYY-MM-DD`. */
  to: string;
};

const PERIOD_DAYS: Record<BudgetPeriod, number> = {
  '1W': 7,
  '1M': 30,
  '3M': 90,
  '6M': 180,
  '1Y': 365,
};

/**
 * Window ending on `now`'s Rome calendar day, inclusive. `1M` is the calendar
 * month to date, like Panoramica and Budget; the others are rolling windows.
 */
export function periodRange(period: BudgetPeriod, now: Date): DateRange {
  const to = toISODate(now);
  if (period === '1M') return { from: startOfMonth(to), to };
  const from = addDays(to, -(PERIOD_DAYS[period] - 1));
  return { from, to };
}

function inRange(date: string, range: DateRange): boolean {
  return date >= range.from && date <= range.to;
}

function resolveIncomeIds(incomeIds?: ReadonlySet<CategoryId>): ReadonlySet<CategoryId> {
  return incomeIds ?? INCOME_CATEGORY_IDS;
}

/** Custom income categories are in `incomeIds` and not in the built-in set. Their outflows are not spending. */
function isCustomIncome(tx: Transaction, incomeIds: ReadonlySet<CategoryId>): boolean {
  return tx.categoryId != null && incomeIds.has(tx.categoryId) && !INCOME_CATEGORY_IDS.has(tx.categoryId);
}

function isSpent(tx: Transaction, incomeIds: ReadonlySet<CategoryId>): boolean {
  return tx.amount.amount < 0 && tx.categoryId !== 'transfers' && !isCustomIncome(tx, incomeIds);
}

function isIncome(tx: Transaction, incomeIds: ReadonlySet<CategoryId>): boolean {
  return tx.amount.amount > 0 && tx.categoryId != null && incomeIds.has(tx.categoryId);
}

export type CategorySpend = {
  categoryId: CategoryId;
  /** Positive euros. */
  total: number;
  count: number;
};

export function spendingByCategory(
  txs: readonly Transaction[],
  range: DateRange,
  incomeIds?: ReadonlySet<CategoryId>,
): CategorySpend[] {
  const ids = resolveIncomeIds(incomeIds);
  const cents = new Map<CategoryId, { cents: number; count: number }>();
  for (const tx of txs) {
    if (!isSpent(tx, ids) || !inRange(tx.bookingDate, range)) continue;
    const categoryId = tx.categoryId ?? 'other';
    const bucket = cents.get(categoryId) ?? { cents: 0, count: 0 };
    bucket.cents += Math.abs(toCents(tx.amount.amount));
    bucket.count += 1;
    cents.set(categoryId, bucket);
  }
  return [...cents.entries()]
    .map(([categoryId, bucket]) => ({
      categoryId,
      total: fromCents(bucket.cents),
      count: bucket.count,
    }))
    .sort((a, b) => b.total - a.total || a.categoryId.localeCompare(b.categoryId));
}

/** Positive euros spent in the range (outflows, transfers and custom income categories excluded). */
export function totalSpent(txs: readonly Transaction[], range: DateRange, incomeIds?: ReadonlySet<CategoryId>): number {
  const ids = resolveIncomeIds(incomeIds);
  return sumAmounts(
    txs.filter((tx) => isSpent(tx, ids) && inRange(tx.bookingDate, range)).map((tx) => Math.abs(tx.amount.amount)),
  );
}

/** Positive euros of income in the range. */
export function totalIncome(txs: readonly Transaction[], range: DateRange, incomeIds?: ReadonlySet<CategoryId>): number {
  const ids = resolveIncomeIds(incomeIds);
  return sumAmounts(
    txs.filter((tx) => isIncome(tx, ids) && inRange(tx.bookingDate, range)).map((tx) => tx.amount.amount),
  );
}

export type CategoryShare = CategorySpend & {
  /** Fraction of the month-to-date spend, from 0 to 1. */
  share: number;
};

/** Largest month-to-date categories, each with its share of all spending. */
export function topCategoryShares(
  txs: readonly Transaction[],
  now: Date,
  limit = 5,
  incomeIds?: ReadonlySet<CategoryId>,
): CategoryShare[] {
  const ids = resolveIncomeIds(incomeIds);
  const today = toISODate(now);
  const range: DateRange = { from: startOfMonth(today), to: today };
  const total = totalSpent(txs, range, ids);
  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
  return spendingByCategory(txs, range, ids)
    .slice(0, cap)
    .map((row) => ({
      ...row,
      share: total > 0 ? row.total / total : 0,
    }));
}

export type CumulativePoint = {
  day: number;
  /** Running spend this month. Null after the cutoff day. */
  current: number | null;
  /** Running spend on that day-of-month last month. Null when that month is shorter. */
  previous: number | null;
};

export type MonthCumulative = {
  /** `YYYY-MM` of the month under the cursor. */
  month: string;
  previousMonth: string;
  /** Day-of-month of `month` (inclusive). Later days are not yet "to date". */
  cutoffDay: number;
  points: CumulativePoint[];
};

function spendByDay(
  txs: readonly Transaction[],
  ym: string,
  incomeIds: ReadonlySet<CategoryId>,
): Map<number, number> {
  const days = new Map<number, number>();
  for (const tx of txs) {
    if (!isSpent(tx, incomeIds) || yearMonth(tx.bookingDate) !== ym) continue;
    const day = dayOfMonth(tx.bookingDate);
    days.set(day, (days.get(day) ?? 0) + Math.abs(toCents(tx.amount.amount)));
  }
  return days;
}

function running(byDay: ReadonlyMap<number, number>, length: number): number[] {
  const points: number[] = [];
  let total = 0;
  for (let day = 1; day <= length; day += 1) {
    total += byDay.get(day) ?? 0;
    points.push(total);
  }
  return points;
}

/**
 * Daily cumulative spend for the chart: this month against the previous one,
 * aligned by day-of-month. A shorter previous month leaves `previous` null
 * past its last day (March 31 vs February 28). Days after the cursor are null
 * on the current series.
 */
export function monthToDateCumulative(
  txs: readonly Transaction[],
  month: Date,
  incomeIds?: ReadonlySet<CategoryId>,
): MonthCumulative {
  const ids = resolveIncomeIds(incomeIds);
  const cursor = toISODate(month);
  const currentYm = yearMonth(cursor);
  const previousYm = yearMonth(startOfMonth(addDays(startOfMonth(cursor), -1)));
  const currentLength = daysInMonth(Number(currentYm.slice(0, 4)), Number(currentYm.slice(5, 7)) - 1);
  const previousLength = daysInMonth(Number(previousYm.slice(0, 4)), Number(previousYm.slice(5, 7)) - 1);
  const currentRun = running(spendByDay(txs, currentYm, ids), currentLength);
  const previousRun = running(spendByDay(txs, previousYm, ids), previousLength);
  const cutoffDay = dayOfMonth(cursor);

  const points: CumulativePoint[] = [];
  for (let day = 1; day <= currentLength; day += 1) {
    points.push({
      day,
      current: day <= cutoffDay ? fromCents(currentRun[day - 1] ?? 0) : null,
      previous: day <= previousLength ? fromCents(previousRun[day - 1] ?? 0) : null,
    });
  }
  return { month: currentYm, previousMonth: previousYm, cutoffDay, points };
}

export type MonthSpendComparison = {
  /** Positive euros spent this month, through today. */
  spent: number;
  /** Positive euros spent on the same day-of-month last month. */
  previous: number;
  /** `spent - previous`. Positive means more was spent. */
  delta: number;
  /**
   * Percent change versus the same day last month.
   * Null when that calendar day does not exist, or when last month was 0 and this month is not.
   */
  changePct: number | null;
};

/** This month's spend against last month, aligned on the day of month. */
export function monthSpendComparison(
  txs: readonly Transaction[],
  now: Date,
  incomeIds?: ReadonlySet<CategoryId>,
): MonthSpendComparison {
  return comparisonFromCumulative(monthToDateCumulative(txs, now, incomeIds));
}

export type MonthTrend = {
  /** `YYYY-MM`. */
  month: string;
  spent: number;
  income: number;
};

/** `months` calendar months ending at `now`, oldest first. */
export function monthlyTrend(
  txs: readonly Transaction[],
  months: number,
  now: Date = new Date(),
  incomeIds?: ReadonlySet<CategoryId>,
): MonthTrend[] {
  if (months <= 0) return [];
  const ids = resolveIncomeIds(incomeIds);
  const end = yearMonth(toISODate(now));
  let cursor = yearMonth(addMonths(`${end}-01`, -(months - 1)));
  const points: MonthTrend[] = [];
  for (let i = 0; i < months; i += 1) {
    const from = `${cursor}-01`;
    const to = endOfMonth(from);
    points.push({
      month: cursor,
      spent: totalSpent(txs, { from, to }, ids),
      income: totalIncome(txs, { from, to }, ids),
    });
    cursor = yearMonth(addMonths(from, 1));
  }
  return points;
}

export type MerchantSpend = {
  merchantKey: string;
  displayName: string;
  total: number;
  count: number;
};

/** Merchants inside one category, largest total first. */
export function merchantsForCategory(
  txs: readonly Transaction[],
  categoryId: CategoryId,
  range: DateRange,
  incomeIds?: ReadonlySet<CategoryId>,
): MerchantSpend[] {
  const ids = resolveIncomeIds(incomeIds);
  const buckets = new Map<string, { cents: number; count: number }>();
  for (const tx of txs) {
    if (isContoDepositoMove(tx)) continue;
    if (!isSpent(tx, ids) || tx.categoryId !== categoryId || !inRange(tx.bookingDate, range)) continue;
    const key = tx.merchantKey?.trim() || '';
    if (!key) continue;
    const bucket = buckets.get(key) ?? { cents: 0, count: 0 };
    bucket.cents += Math.abs(toCents(tx.amount.amount));
    bucket.count += 1;
    buckets.set(key, bucket);
  }
  return [...buckets.entries()]
    .map(([merchantKey, bucket]) => ({
      merchantKey,
      displayName: displayMerchant(merchantKey),
      total: fromCents(bucket.cents),
      count: bucket.count,
    }))
    .sort((a, b) => b.total - a.total || a.merchantKey.localeCompare(b.merchantKey));
}

export type BudgetState = 'ok' | 'warning' | 'over';

export type BudgetProgress = {
  categoryId: CategoryId;
  spent: number;
  limit: number;
  /** `spent / limit`. Zero when the limit is zero and nothing was spent. */
  ratio: number;
  state: BudgetState;
};

/**
 * `warning` from 80% inclusive, `over` strictly above 100%.
 * 100% on the nose stays a warning: the cap has been reached, not passed.
 */
export function budgetState(spentCents: number, limitCents: number): BudgetState {
  if (limitCents <= 0) return spentCents > 0 ? 'over' : 'ok';
  if (spentCents > limitCents) return 'over';
  if (spentCents * 5 >= limitCents * 4) return 'warning';
  return 'ok';
}

export function budgetProgress(
  budgets: readonly Budget[],
  txs: readonly Transaction[],
  month: Date,
  incomeIds?: ReadonlySet<CategoryId>,
): BudgetProgress[] {
  const ids = resolveIncomeIds(incomeIds);
  const cursor = toISODate(month);
  const range: DateRange = { from: startOfMonth(cursor), to: endOfMonth(cursor) };
  // Progress is month-to-date: only days up to the cursor count.
  range.to = cursor;
  return budgets.map((budget) => {
    const spentCents = txs.reduce((sum, tx) => {
      if (!isSpent(tx, ids) || tx.categoryId !== budget.categoryId || !inRange(tx.bookingDate, range)) return sum;
      return sum + Math.abs(toCents(tx.amount.amount));
    }, 0);
    const limitCents = toCents(budget.monthlyLimit);
    const ratio = limitCents <= 0 ? (spentCents > 0 ? Number.POSITIVE_INFINITY : 0) : spentCents / limitCents;
    return {
      categoryId: budget.categoryId,
      spent: fromCents(spentCents),
      limit: fromCents(limitCents),
      ratio,
      state: budgetState(spentCents, limitCents),
    };
  });
}

export type DaySection = {
  date: string;
  /** `Oggi`, `Ieri`, or a short Italian date such as `16 nov`. */
  label: string;
  /** Signed net of every transaction that day, in euros. */
  net: number;
  transactions: Transaction[];
};

const MONTHS_SHORT = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'] as const;

export function formatDayLabel(iso: string, today: string): string {
  if (iso === today) return 'Oggi';
  if (iso === addDays(today, -1)) return 'Ieri';
  const day = Number(iso.slice(8, 10));
  const month = MONTHS_SHORT[Number(iso.slice(5, 7)) - 1] ?? '';
  if (iso.slice(0, 4) !== today.slice(0, 4)) return `${day} ${month} ${iso.slice(0, 4)}`;
  return `${day} ${month}`;
}

/** Sections newest-first. Conto deposito giroconti are left out, so a day that only had them is not a section. */
export function groupByDay(txs: readonly Transaction[], now: Date = new Date()): DaySection[] {
  const today = toISODate(now);
  const groups = new Map<string, Transaction[]>();
  for (const tx of txs) {
    if (isContoDepositoMove(tx)) continue;
    const bucket = groups.get(tx.bookingDate);
    if (bucket) bucket.push(tx);
    else groups.set(tx.bookingDate, [tx]);
  }
  return [...groups.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, transactions]) => ({
      date,
      label: formatDayLabel(date, today),
      net: sumAmounts(transactions.map((tx) => tx.amount.amount)),
      transactions,
    }));
}

/** Newest transactions first, skipping conto deposito giroconti. A non-positive `limit` returns an empty list. */
export function recentTransactions(txs: readonly Transaction[], limit = 5): Transaction[] {
  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
  return txs
    .filter((tx) => !isContoDepositoMove(tx))
    .sort((a, b) => b.bookingDate.localeCompare(a.bookingDate) || b.id.localeCompare(a.id))
    .slice(0, cap);
}

/** Inclusive window of the same length, ending the day before `range.from`. */
export function previousRange(range: DateRange): DateRange {
  const length = daysBetween(range.from, range.to) + 1;
  const to = addDays(range.from, -1);
  const from = addDays(to, -(length - 1));
  return { from, to };
}

export type PeriodComparison = {
  /** Positive euros spent in the selected period. */
  spent: number;
  /** Positive euros spent in the previous window. */
  previous: number;
  /** `spent - previous`. Positive means more was spent. */
  delta: number;
  /** Percent change versus the previous window. Null when that window is 0. */
  changePct: number | null;
};

/** The window of the same shape immediately before `current`. Month-to-date stays day-aligned. */
function priorPeriod(period: BudgetPeriod, current: DateRange): DateRange {
  if (period === '1M') return { from: startOfMonth(addMonths(current.from, -1)), to: addMonths(current.to, -1) };
  return previousRange(current);
}

/** Spend in `period` against the equal window immediately before it. */
export function periodComparison(
  txs: readonly Transaction[],
  period: BudgetPeriod,
  now: Date,
  incomeIds?: ReadonlySet<CategoryId>,
): PeriodComparison {
  const ids = resolveIncomeIds(incomeIds);
  const current = periodRange(period, now);
  const prior = priorPeriod(period, current);
  const spent = totalSpent(txs, current, ids);
  const previous = totalSpent(txs, prior, ids);
  const delta = fromCents(toCents(spent) - toCents(previous));
  const changePct = previous === 0 ? null : (delta / previous) * 100;
  return { spent, previous, delta, changePct };
}

export type CategoryBreakdown = CategorySpend & {
  /** Percent of spending in the range, from 0 to 100. */
  share: number;
};

/** Spending by category, largest first. `share` is 0–100. Transfers are excluded. */
export function categoryBreakdown(
  txs: readonly Transaction[],
  range: DateRange,
  incomeIds?: ReadonlySet<CategoryId>,
): CategoryBreakdown[] {
  const rows = spendingByCategory(txs, range, incomeIds);
  const totalCents = rows.reduce((sum, row) => sum + toCents(row.total), 0);
  return rows
    .map((row) => ({
      categoryId: row.categoryId,
      total: row.total,
      count: row.count,
      share: totalCents > 0 ? (toCents(row.total) / totalCents) * 100 : 0,
    }))
    .sort((a, b) => b.total - a.total || a.categoryId.localeCompare(b.categoryId));
}

/**
 * Spending movements in one category, newest first.
 * Transfers are included only when `categoryId` is `transfers`.
 */
export function transactionsForCategory(
  txs: readonly Transaction[],
  categoryId: CategoryId,
  range: DateRange,
  incomeIds?: ReadonlySet<CategoryId>,
): Transaction[] {
  const ids = resolveIncomeIds(incomeIds);
  return txs
    .filter((tx) => {
      if (isContoDepositoMove(tx)) return false;
      if (!inRange(tx.bookingDate, range)) return false;
      const id = tx.categoryId ?? 'other';
      if (id !== categoryId) return false;
      if (categoryId === 'transfers') return tx.amount.amount < 0;
      return isSpent(tx, ids);
    })
    .sort((a, b) => b.bookingDate.localeCompare(a.bookingDate) || b.id.localeCompare(a.id));
}

const SCREEN_PERIODS: readonly BudgetPeriod[] = ['1W', '1M', '3M', '6M', '1Y'];
const SCREEN_TOP_CATEGORIES = 5;
const SCREEN_RECENT = 5;
const SCREEN_TREND_MONTHS = 6;

export type PeriodNumbers = {
  range: DateRange;
  comparison: PeriodComparison;
  breakdown: CategoryBreakdown[];
};

/** Panoramica and Analisi figures, from one walk of the book. */
export type BudgetScreenNumbers = {
  comparison: MonthSpendComparison;
  cumulative: MonthCumulative;
  categories: CategoryShare[];
  recent: Transaction[];
  trend: MonthTrend[];
  periods: Record<BudgetPeriod, PeriodNumbers>;
};

type CentBucket = { cents: number; count: number };

function categoryRows(buckets: ReadonlyMap<CategoryId, CentBucket>): CategorySpend[] {
  return [...buckets.entries()]
    .map(([categoryId, bucket]) => ({
      categoryId,
      total: fromCents(bucket.cents),
      count: bucket.count,
    }))
    .sort((a, b) => b.total - a.total || a.categoryId.localeCompare(b.categoryId));
}

function breakdownOf(buckets: ReadonlyMap<CategoryId, CentBucket>): CategoryBreakdown[] {
  const rows = categoryRows(buckets);
  const totalCents = rows.reduce((sum, row) => sum + toCents(row.total), 0);
  return rows.map((row) => ({
    ...row,
    share: totalCents > 0 ? (toCents(row.total) / totalCents) * 100 : 0,
  }));
}

function considerRecent(best: Transaction[], tx: Transaction, limit: number): void {
  let index = best.length;
  for (let i = 0; i < best.length; i += 1) {
    const current = best[i];
    if (!current) continue;
    const byDate = tx.bookingDate.localeCompare(current.bookingDate);
    const newer = byDate > 0 || (byDate === 0 && tx.id.localeCompare(current.id) > 0);
    if (newer) {
      index = i;
      break;
    }
  }
  if (index >= limit) return;
  best.splice(index, 0, tx);
  if (best.length > limit) best.pop();
}

function cumulativeFromDays(
  today: string,
  currentByDay: ReadonlyMap<number, number>,
  previousByDay: ReadonlyMap<number, number>,
): MonthCumulative {
  const currentYm = yearMonth(today);
  const previousYm = yearMonth(startOfMonth(addDays(startOfMonth(today), -1)));
  const currentLength = daysInMonth(Number(currentYm.slice(0, 4)), Number(currentYm.slice(5, 7)) - 1);
  const previousLength = daysInMonth(Number(previousYm.slice(0, 4)), Number(previousYm.slice(5, 7)) - 1);
  const currentRun = running(currentByDay, currentLength);
  const previousRun = running(previousByDay, previousLength);
  const cutoffDay = dayOfMonth(today);
  const points: CumulativePoint[] = [];
  for (let day = 1; day <= currentLength; day += 1) {
    points.push({
      day,
      current: day <= cutoffDay ? fromCents(currentRun[day - 1] ?? 0) : null,
      previous: day <= previousLength ? fromCents(previousRun[day - 1] ?? 0) : null,
    });
  }
  return { month: currentYm, previousMonth: previousYm, cutoffDay, points };
}

function comparisonFromCumulative(series: MonthCumulative): MonthSpendComparison {
  const point = series.points[series.cutoffDay - 1];
  const spent = point?.current ?? 0;
  const sameDay = point?.previous;
  if (sameDay == null) return { spent, previous: 0, delta: spent, changePct: null };
  const delta = fromCents(toCents(spent) - toCents(sameDay));
  const changePct = sameDay > 0 ? (delta / sameDay) * 100 : spent === 0 ? 0 : null;
  return { spent, previous: sameDay, delta, changePct };
}

let screenNumbersCache:
  | { txs: readonly Transaction[]; today: string; incomeIds: ReadonlySet<CategoryId>; value: BudgetScreenNumbers }
  | undefined;

/**
 * Spent, the month curve, the category split, the six-month trend, the five
 * recent rows, and every Analisi period. One walk. Cached on the array and
 * the civil day, so a second mounted screen does not walk the book again.
 */
export function budgetScreenNumbers(
  txs: readonly Transaction[],
  today: string,
  incomeIds?: ReadonlySet<CategoryId>,
): BudgetScreenNumbers {
  const ids = resolveIncomeIds(incomeIds);
  const hit = screenNumbersCache;
  if (hit && hit.txs === txs && hit.today === today && hit.incomeIds === ids) return hit.value;

  const currentYm = yearMonth(today);
  const previousYm = yearMonth(startOfMonth(addDays(startOfMonth(today), -1)));
  const currentByDay = new Map<number, number>();
  const previousByDay = new Map<number, number>();
  const windows = SCREEN_PERIODS.map((period) => {
    const current = periodRange(period, civilDate(today));
    return {
      period,
      current,
      prior: priorPeriod(period, current),
      spent: 0,
      previous: 0,
      categories: new Map<CategoryId, CentBucket>(),
    };
  });
  const end = yearMonth(today);
  let cursor = yearMonth(addMonths(`${end}-01`, -(SCREEN_TREND_MONTHS - 1)));
  const trend = [];
  for (let i = 0; i < SCREEN_TREND_MONTHS; i += 1) {
    const from = `${cursor}-01`;
    trend.push({ month: cursor, from, to: endOfMonth(from), spent: 0, income: 0 });
    cursor = yearMonth(addMonths(from, 1));
  }
  const recent: Transaction[] = [];

  for (const tx of txs) {
    if (!isContoDepositoMove(tx)) considerRecent(recent, tx, SCREEN_RECENT);
    if (isSpent(tx, ids)) {
      const cents = Math.abs(toCents(tx.amount.amount));
      const ym = yearMonth(tx.bookingDate);
      if (ym === currentYm) {
        const day = dayOfMonth(tx.bookingDate);
        currentByDay.set(day, (currentByDay.get(day) ?? 0) + cents);
      } else if (ym === previousYm) {
        const day = dayOfMonth(tx.bookingDate);
        previousByDay.set(day, (previousByDay.get(day) ?? 0) + cents);
      }
      const categoryId = tx.categoryId ?? 'other';
      for (const window of windows) {
        if (inRange(tx.bookingDate, window.current)) {
          window.spent += cents;
          const bucket = window.categories.get(categoryId) ?? { cents: 0, count: 0 };
          bucket.cents += cents;
          bucket.count += 1;
          window.categories.set(categoryId, bucket);
        }
        if (inRange(tx.bookingDate, window.prior)) window.previous += cents;
      }
      for (const month of trend) {
        if (tx.bookingDate >= month.from && tx.bookingDate <= month.to) month.spent += cents;
      }
    } else if (isIncome(tx, ids)) {
      const cents = toCents(tx.amount.amount);
      for (const month of trend) {
        if (tx.bookingDate >= month.from && tx.bookingDate <= month.to) month.income += cents;
      }
    }
  }

  const cumulative = cumulativeFromDays(today, currentByDay, previousByDay);
  const monthWindow = windows.find((window) => window.period === '1M');
  const monthRows = categoryRows(monthWindow?.categories ?? new Map());
  const monthSpent = fromCents(monthWindow?.spent ?? 0);
  const periods = {} as Record<BudgetPeriod, PeriodNumbers>;
  for (const window of windows) {
    const spent = fromCents(window.spent);
    const previous = fromCents(window.previous);
    const delta = fromCents(toCents(spent) - toCents(previous));
    periods[window.period] = {
      range: window.current,
      comparison: {
        spent,
        previous,
        delta,
        changePct: previous === 0 ? null : (delta / previous) * 100,
      },
      breakdown: breakdownOf(window.categories),
    };
  }

  const value: BudgetScreenNumbers = {
    comparison: comparisonFromCumulative(cumulative),
    cumulative,
    categories: monthRows.slice(0, SCREEN_TOP_CATEGORIES).map((row) => ({
      ...row,
      share: monthSpent > 0 ? row.total / monthSpent : 0,
    })),
    recent,
    trend: trend.map((month) => ({
      month: month.month,
      spent: fromCents(month.spent),
      income: fromCents(month.income),
    })),
    periods,
  };
  screenNumbersCache = { txs, today, incomeIds: ids, value };
  return value;
}
