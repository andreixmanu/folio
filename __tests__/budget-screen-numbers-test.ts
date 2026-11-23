import {
  budgetScreenNumbers,
  categoryBreakdown,
  monthSpendComparison,
  monthToDateCumulative,
  monthlyTrend,
  periodComparison,
  periodRange,
  recentTransactions,
  topCategoryShares,
  type BudgetPeriod,
} from '@/features/budget/analytics';
import { msUntilNextRomeMidnight, toISODate } from '@/features/budget/dates';
import { money, type Transaction } from '@/features/budget/model';

function tx(partial: Omit<Partial<Transaction>, 'amount'> & { amount: number }): Transaction {
  const { amount, ...rest } = partial;
  return {
    id: rest.id ?? `tx-${rest.bookingDate ?? 'x'}-${amount}`,
    accountId: 'acc',
    bookingDate: '2026-11-10',
    status: 'booked',
    ...rest,
    amount: money(amount),
  };
}

const PERIODS: BudgetPeriod[] = ['1W', '1M', '3M', '6M', '1Y'];

function book(): Transaction[] {
  return [
    tx({ id: 'old-shop', bookingDate: '2025-11-02', amount: -8, categoryId: 'shopping' }),
    tx({ id: 'feb', bookingDate: '2026-02-28', amount: -4, categoryId: 'groceries' }),
    tx({ id: 'mar-early', bookingDate: '2026-03-01', amount: -3, categoryId: 'restaurants' }),
    tx({ id: 'mar-end', bookingDate: '2026-03-31', amount: -10, categoryId: 'groceries' }),
    tx({ id: 'salary', bookingDate: '2026-11-01', amount: 1800, categoryId: 'income' }),
    tx({ id: 'interest', bookingDate: '2026-11-02', amount: 1.37, categoryId: 'interest' }),
    tx({ id: 'transfer', bookingDate: '2026-11-03', amount: -500, categoryId: 'transfers' }),
    tx({ id: 'shop-a', bookingDate: '2026-11-04', amount: -12.5, categoryId: 'shopping' }),
    tx({ id: 'shop-b', bookingDate: '2026-11-04', amount: -2, categoryId: 'shopping' }),
    tx({ id: 'groceries', bookingDate: '2026-11-10', amount: -40, categoryId: 'groceries' }),
    tx({
      id: 'deposit',
      bookingDate: '2026-11-16',
      amount: -200,
      categoryId: 'groceries',
      remittanceInformation: 'to conto deposito',
    }),
    tx({ id: 'today', bookingDate: '2026-11-16', amount: -6, categoryId: 'restaurants' }),
    tx({ id: 'future', bookingDate: '2026-11-20', amount: -9, categoryId: 'health' }),
    tx({ id: 'bare', bookingDate: '2026-11-12', amount: -1.1 }),
  ];
}

function expectSameNumbers(txs: readonly Transaction[], now: Date) {
  const today = toISODate(now);
  const numbers = budgetScreenNumbers(txs, today);
  expect(numbers.comparison).toEqual(monthSpendComparison(txs, now));
  expect(numbers.cumulative).toEqual(monthToDateCumulative(txs, now));
  expect(numbers.categories).toEqual(topCategoryShares(txs, now, 5));
  expect(numbers.recent.map((row) => row.id)).toEqual(recentTransactions(txs, 5).map((row) => row.id));
  expect(numbers.trend).toEqual(monthlyTrend(txs, 6, now));
  for (const period of PERIODS) {
    const range = periodRange(period, now);
    expect(numbers.periods[period].range).toEqual(range);
    expect(numbers.periods[period].comparison).toEqual(periodComparison(txs, period, now));
    expect(numbers.periods[period].breakdown).toEqual(categoryBreakdown(txs, range));
  }
  expect(budgetScreenNumbers(txs, today)).toBe(numbers);
}

describe('budgetScreenNumbers', () => {
  const txs = book();

  test('matches the per-screen helpers for a mid-month day and a short February', () => {
    expectSameNumbers(txs, new Date('2026-11-16T12:00:00.000Z'));
    expectSameNumbers(txs, new Date('2026-03-31T12:00:00.000Z'));
    expect(budgetScreenNumbers([], '2026-11-16').trend).toHaveLength(6);
    expect(budgetScreenNumbers([], '2026-11-16').recent).toEqual([]);
  });

  test('keeps the deposit giroconto out of the five recent rows', () => {
    const recent = budgetScreenNumbers(txs, '2026-11-16').recent.map((row) => row.id);
    expect(recent).not.toContain('deposit');
    expect(recent[0]).toBe('future');
  });
});

describe('Rome midnight', () => {
  test('the delay lands just after the next civil day', () => {
    const now = new Date('2026-11-23T22:30:00.000Z');
    const delay = msUntilNextRomeMidnight(now);
    expect(toISODate(new Date(now.getTime() + delay))).toBe('2026-11-24');
    expect(toISODate(new Date(now.getTime() + delay - 1000))).toBe('2026-11-23');
  });

  test('a clock change across the spring-forward still crosses midnight once', () => {
    const now = new Date('2026-03-28T22:00:00.000Z');
    const delay = msUntilNextRomeMidnight(now);
    expect(toISODate(now)).toBe('2026-03-28');
    expect(toISODate(new Date(now.getTime() + delay))).toBe('2026-03-29');
  });
});
