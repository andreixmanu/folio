import {
  budgetScreenNumbers,
  categoryBreakdown,
  groupByDay,
  merchantsForCategory,
  monthSpendComparison,
  monthlyTrend,
  recentTransactions,
  spendingByCategory,
  totalIncome,
  totalSpent,
  transactionsForCategory,
} from '@/features/budget/analytics';
import {
  applyCategories,
  categorize,
  estimatedDepositBalance,
  isContoDepositoMove,
  isInterestCredit,
  isRevolutOwnCurrencyMove,
  isSavingsMove,
} from '@/features/budget/categorize';
import { money, type Transaction } from '@/features/budget/model';
import { detectRecurring } from '@/features/budget/recurring';
import { EMPTY_FILTERS, filterTransactions } from '@/features/budget/transactions-view';

/** Synthetic rows shaped like the Revolut open-banking feed. No real data. */
function tx(partial: Partial<Transaction> = {}): Transaction {
  return {
    id: partial.id ?? 'tx-1',
    accountId: 'acc-revolut',
    bookingDate: '2026-11-03',
    amount: money(-100),
    status: 'booked',
    bankTransactionCode: 'TRANSFER',
    ...partial,
  };
}

const RANGE = { from: '2026-01-01', to: '2026-12-31' };

describe('Revolut deposit account (conto deposito)', () => {
  test('single-leg moves to and from the deposit are transfers', () => {
    const out = tx({ remittanceInformation: 'To Conto deposito senza vincoli' });
    const back = tx({ amount: money(250), remittanceInformation: 'From Conto deposito senza vincoli' });
    const noted = tx({ amount: money(80), remittanceInformation: 'Rata macchina From Conto deposito senza vincoli' });
    for (const row of [out, back, noted]) {
      expect(isSavingsMove(row)).toBe(true);
      expect(categorize(row, { userRules: [] })).toEqual({ categoryId: 'transfers', source: 'builtin' });
    }
  });

  test('prefixed and truncated conto deposito notes are giroconti, anywhere in the text', () => {
    const shapes = [
      { id: 'to', amount: -100, remittanceInformation: 'To Conto deposito senza vincoli' },
      { id: 'from', amount: 40, remittanceInformation: 'From Conto deposito senza vincoli' },
      { id: 'investimento', amount: 25, remittanceInformation: 'Investimento from Conto deposito senza vincoli' },
      { id: 'rata', amount: 10, remittanceInformation: 'Rata macchina from Conto deposito senza vincoli' },
      { id: 'inviato', amount: 8, remittanceInformation: 'Inviato da Revolut from Conto deposito ...' },
      { id: 'regalo', amount: 5, remittanceInformation: 'Regalo X from Conto deposito senza vincoli' },
      { id: 'trunc', amount: 3, remittanceInformation: 'ABC123 from Conto deposito senz...' },
      { id: 'mid-to', amount: -2, remittanceInformation: 'nota TO Conto Deposito fine mese' },
      { id: 'mid-from', amount: 1, remittanceInformation: 'xxx FROM conto deposito yyy' },
    ];
    const rows = applyCategories(
      [
        ...shapes.map((shape) =>
          tx({ id: shape.id, amount: money(shape.amount), remittanceInformation: shape.remittanceInformation, bankTransactionCode: 'TRANSFER' }),
        ),
        tx({ id: 'interest', amount: money(1.37), remittanceInformation: 'Interessi Conto deposito', bankTransactionCode: 'TRANSFER' }),
        tx({ id: 'pocket', amount: money(-50), remittanceInformation: 'To EUR MB:00000000-0000-4000-8000-000000000000' }),
        tx({ id: 'shop', amount: money(-12), creditorName: 'ESSELUNGA', bankTransactionCode: 'CARD_PAYMENT' }),
      ],
      [],
    );

    for (const shape of shapes) {
      expect(rows.find((row) => row.id === shape.id)?.categoryId).toBe('transfers');
    }
    expect(rows.find((row) => row.id === 'interest')?.categoryId).toBe('interest');
    expect(totalSpent(rows, RANGE)).toBe(12);
    expect(totalIncome(rows, RANGE)).toBe(1.37);
    expect(spendingByCategory(rows, RANGE).map((row) => row.categoryId)).toEqual(['groceries']);
    expect(monthlyTrend(rows, 1, new Date('2026-11-15T12:00:00Z'))[0]?.spent).toBe(12);
    // Outflows 100+2, inflows 40+25+10+8+5+3+1. Interest, the pocket and the shop stay out.
    expect(estimatedDepositBalance(rows)).toBe(100 + 2 - 40 - 25 - 10 - 8 - 5 - 3 - 1);
  });

  test('the deposit estimate ignores interest and never goes below zero', () => {
    expect(
      estimatedDepositBalance([
        tx({ amount: money(-10), remittanceInformation: 'To Conto deposito senza vincoli' }),
        tx({ amount: money(40), remittanceInformation: 'From Conto deposito senza vincoli' }),
        tx({ amount: money(1.5), remittanceInformation: 'Interessi Conto deposito' }),
      ]),
    ).toBe(0);
    expect(
      estimatedDepositBalance([
        tx({ amount: money(-4, 'USD'), remittanceInformation: 'To Conto deposito senza vincoli' }),
      ]),
    ).toBe(0);
  });

  test('English savings, vault and pocket wording is recognised', () => {
    const cases = [
      'To Instant Access Savings',
      'From Savings Account',
      'To Savings vault',
      'Pocket top up',
      'To EUR',
      'To EUR MB:0a1b2c3d-0000-4000-8000-123456789abc',
      'From EUR',
    ];
    for (const remittanceInformation of cases) {
      expect(categorize(tx({ remittanceInformation }), { userRules: [] }).categoryId).toBe('transfers');
    }
  });

  test('shops and landlords that only share a word are left alone', () => {
    const cafe = tx({ creditorName: 'POCKET CAFE', bankTransactionCode: 'CARD_PAYMENT', merchantCategoryCode: '5812' });
    expect(isSavingsMove(cafe)).toBe(false);
    expect(categorize(cafe, { userRules: [] }).categoryId).toBe('restaurants');

    const caution = tx({ creditorName: 'Mario Rossi', remittanceInformation: 'Deposito cauzionale appartamento' });
    expect(isSavingsMove(caution)).toBe(false);
    expect(categorize(caution, { userRules: [] }).categoryId).toBe('other');

    const anonymousCaution = tx({ remittanceInformation: 'Deposito cauzionale' });
    expect(isSavingsMove(anonymousCaution)).toBe(false);
  });

  test('interest credited is income in its own category; outgoing interest is not', () => {
    const interest = tx({ amount: money(1.37), remittanceInformation: 'Interessi Conto deposito' });
    expect(isInterestCredit(interest)).toBe(true);
    expect(categorize(interest, { userRules: [] })).toEqual({ categoryId: 'interest', source: 'builtin' });

    const english = tx({ amount: money(0.92), remittanceInformation: 'Interest earned' });
    expect(categorize(english, { userRules: [] }).categoryId).toBe('interest');

    const loan = tx({ amount: money(-12), creditorName: 'Finanziaria Sud', remittanceInformation: 'Interessi rata' });
    expect(isInterestCredit(loan)).toBe(false);
    expect(categorize(loan, { userRules: [] }).categoryId).not.toBe('interest');
  });

  test('totals ignore principal moves and count interest as income', () => {
    const rows = applyCategories(
      [
        tx({ id: 'grocery', amount: money(-40), creditorName: 'ESSELUNGA', bankTransactionCode: 'CARD_PAYMENT' }),
        tx({ id: 'to-dep', amount: money(-500), remittanceInformation: 'To Conto deposito senza vincoli' }),
        tx({ id: 'from-dep', amount: money(200), remittanceInformation: 'From Conto deposito senza vincoli' }),
        tx({ id: 'pocket', amount: money(-0.6), remittanceInformation: 'To EUR MB:00000000-0000-4000-8000-000000000000' }),
        tx({ id: 'interest', amount: money(1.5), remittanceInformation: 'Interessi Conto deposito' }),
      ],
      [],
    );
    expect(totalSpent(rows, RANGE)).toBe(40);
    expect(totalIncome(rows, RANGE)).toBe(1.5);
    expect(rows.find((row) => row.id === 'to-dep')?.categoryId).toBe('transfers');
  });

  test('monthly deposit moves never show up as recurring payments', () => {
    const rows = applyCategories(
      ['2026-07-05', '2026-08-05', '2026-09-05', '2026-10-05', '2026-11-05'].map((bookingDate, index) =>
        tx({
          id: `dep-${index}`,
          bookingDate,
          amount: money(-300),
          remittanceInformation: 'To Conto deposito senza vincoli',
        }),
      ),
      [],
    );
    expect(detectRecurring(rows, new Date('2026-11-10T12:00:00Z'))).toEqual([]);
  });

  test('a manual choice still wins over deposit detection', () => {
    const row = tx({ id: 'manual', remittanceInformation: 'To Conto deposito senza vincoli' });
    const [result] = applyCategories([row], [], { manual: 'shopping' });
    expect(result?.categoryId).toBe('shopping');
    expect(result?.categorySource).toBe('user');
  });

  test('lists omit conto deposito giroconti and drop days that only had them', () => {
    const rows = applyCategories(
      [
        tx({ id: 'to', bookingDate: '2026-11-10', amount: money(-100), remittanceInformation: 'To Conto deposito senza vincoli' }),
        tx({ id: 'from', bookingDate: '2026-11-09', amount: money(40), remittanceInformation: 'From Conto deposito senza vincoli' }),
        tx({ id: 'investimento', bookingDate: '2026-11-09', amount: money(25), remittanceInformation: 'Investimento from Conto deposito senza vincoli' }),
        tx({ id: 'rata', bookingDate: '2026-11-06', amount: money(10), remittanceInformation: 'Rata macchina from Conto deposito senza vincoli' }),
        tx({ id: 'regalo', bookingDate: '2026-11-06', amount: money(5), remittanceInformation: 'Regalo X from Conto deposito senza vincoli' }),
        tx({ id: 'trunc', bookingDate: '2026-11-05', amount: money(3), remittanceInformation: 'ABC123 from Conto deposito senz...' }),
        tx({ id: 'only-day', bookingDate: '2026-11-01', amount: money(-7), remittanceInformation: 'To Conto deposito senza vincoli' }),
        tx({ id: 'interest', bookingDate: '2026-11-02', amount: money(1.37), remittanceInformation: 'Interessi Conto deposito' }),
        tx({ id: 'shop', bookingDate: '2026-11-08', amount: money(-12), creditorName: 'ESSELUNGA', bankTransactionCode: 'CARD_PAYMENT' }),
        tx({ id: 'person', bookingDate: '2026-11-07', amount: money(-9), creditorName: 'Marco B.', remittanceInformation: 'Regalo compleanno' }),
        tx({ id: 'own-out', bookingDate: '2026-11-04', amount: money(-60), creditorName: 'Revolut', remittanceInformation: 'Bonifico a Revolut' }),
        tx({ id: 'own-in', bookingDate: '2026-11-04', amount: money(60), debtorName: 'Banca Aurora', remittanceInformation: 'Ricarica Revolut' }),
        tx({ id: 'pocket', bookingDate: '2026-11-03', amount: money(-1), remittanceInformation: 'To EUR' }),
      ],
      [],
    );

    expect(rows.filter((row) => isContoDepositoMove(row)).map((row) => row.id)).toEqual([
      'to',
      'from',
      'investimento',
      'rata',
      'regalo',
      'trunc',
      'only-day',
    ]);
    expect(isContoDepositoMove(rows.find((row) => row.id === 'interest')!)).toBe(false);

    expect(filterTransactions(rows, EMPTY_FILTERS).map((row) => row.id)).toEqual([
      'interest',
      'shop',
      'person',
      'own-out',
      'own-in',
      'pocket',
    ]);
    expect(filterTransactions(rows, { ...EMPTY_FILTERS, query: 'conto deposito' }).map((row) => row.id)).toEqual([
      'interest',
    ]);
    expect(filterTransactions(rows, { ...EMPTY_FILTERS, query: 'marco' }).map((row) => row.id)).toEqual(['person']);
    expect(filterTransactions(rows, { ...EMPTY_FILTERS, direction: 'in' }).map((row) => row.id)).toEqual([
      'interest',
      'own-in',
    ]);
    expect(filterTransactions(rows, { ...EMPTY_FILTERS, categoryIds: ['transfers'] }).map((row) => row.id)).toEqual([
      'own-out',
      'own-in',
      'pocket',
    ]);

    const sections = groupByDay(rows, new Date('2026-11-16T12:00:00Z'));
    expect(sections.map((section) => section.date)).toEqual([
      '2026-11-08',
      '2026-11-07',
      '2026-11-04',
      '2026-11-03',
      '2026-11-02',
    ]);
    expect(sections.every((section) => section.transactions.length > 0)).toBe(true);
    expect(sections.find((section) => section.date === '2026-11-08')).toMatchObject({
      net: -12,
      transactions: [expect.objectContaining({ id: 'shop' })],
    });
    expect(sections.find((section) => section.date === '2026-11-02')?.net).toBe(1.37);

    expect(recentTransactions(rows, 3).map((row) => row.id)).toEqual(['shop', 'person', 'own-out']);
    expect(rows.map((row) => row.id)).toContain('to');

    const range = { from: '2026-11-01', to: '2026-11-30' };
    expect(transactionsForCategory(rows, 'transfers', range).map((row) => row.id)).toEqual(['own-out', 'pocket']);
    expect(transactionsForCategory(rows, 'groceries', range).map((row) => row.id)).toEqual(['shop']);
    expect(totalSpent(rows, range)).toBe(21);
    expect(totalIncome(rows, range)).toBe(1.37);
    expect(spendingByCategory(rows, range).map((row) => row.categoryId)).toEqual(['groceries', 'other']);
    expect(estimatedDepositBalance(rows)).toBe(24);
  });

  test('a recategorised deposito giroconto stays out of that category list', () => {
    const rows = applyCategories(
      [
        tx({
          id: 'manual',
          bookingDate: '2026-11-08',
          amount: money(-4),
          creditorName: 'ESSELUNGA',
          remittanceInformation: 'To Conto deposito senza vincoli',
        }),
      ],
      [],
      { manual: 'shopping' },
    );
    const range = { from: '2026-11-01', to: '2026-11-30' };
    expect(rows[0]?.categoryId).toBe('shopping');
    expect(filterTransactions(rows, EMPTY_FILTERS)).toEqual([]);
    expect(transactionsForCategory(rows, 'shopping', range)).toEqual([]);
    expect(merchantsForCategory(rows, 'shopping', range)).toEqual([]);
    expect(groupByDay(rows, new Date('2026-11-16T12:00:00Z'))).toEqual([]);
  });

  test('a note that names both directions is not a leg, so it stays listed', () => {
    const rows = applyCategories(
      [tx({ id: 'both', remittanceInformation: 'To Conto deposito from Conto deposito' })],
      [],
    );
    expect(isContoDepositoMove(rows[0]!)).toBe(false);
    expect(filterTransactions(rows, EMPTY_FILTERS).map((row) => row.id)).toEqual(['both']);
  });
});

describe('Revolut To EUR and exchange legs', () => {
  const NOW = new Date('2026-11-16T12:00:00Z');

  test('the note must start with the pocket or FX phrase', () => {
    expect(isRevolutOwnCurrencyMove(tx({ remittanceInformation: 'To EUR' }))).toBe(true);
    expect(isRevolutOwnCurrencyMove(tx({ remittanceInformation: 'to eur mb:pocket_42' }))).toBe(true);
    expect(isRevolutOwnCurrencyMove(tx({ remittanceInformation: 'EXCHANGED TO xau leftover' }))).toBe(true);
    expect(isRevolutOwnCurrencyMove(tx({ remittanceInformation: 'To Europe' }))).toBe(false);
    expect(isRevolutOwnCurrencyMove(tx({ remittanceInformation: 'To Eurospin' }))).toBe(false);
    expect(isRevolutOwnCurrencyMove(tx({ remittanceInformation: 'Payment to EUR' }))).toBe(false);
    expect(isRevolutOwnCurrencyMove(tx({ remittanceInformation: 'Note exchanged to EUR' }))).toBe(false);
    expect(isRevolutOwnCurrencyMove(tx({ remittanceInformation: 'Exchanged tomorrow' }))).toBe(false);
  });

  test('own-money legs stay in the list and out of every total', () => {
    const rows = applyCategories(
      [
        tx({
          id: 'pocket-out',
          bookingDate: '2026-11-04',
          amount: money(-300),
          creditorName: 'Holder',
          remittanceInformation: 'To EUR Mb:6f1c0a2e-1111-4222-8333-abcdefabcdef',
          bankTransactionCode: 'TRANSFER',
        }),
        tx({
          id: 'pocket-in',
          bookingDate: '2026-11-05',
          amount: money(80),
          debtorName: 'Holder',
          remittanceInformation: 'To EUR',
          bankTransactionCode: 'TRANSFER',
        }),
        tx({
          id: 'fx-eur',
          bookingDate: '2026-11-06',
          amount: money(40),
          remittanceInformation: 'Exchanged to EUR',
          bankTransactionCode: 'EXCHANGE',
        }),
        tx({
          id: 'fx-xau',
          bookingDate: '2026-11-07',
          amount: money(-15),
          remittanceInformation: 'Exchanged to XAU',
          bankTransactionCode: 'EXCHANGE',
        }),
        tx({
          id: 'fx-odd',
          bookingDate: '2026-11-08',
          amount: money(-2.5),
          remittanceInformation: 'to eur mb:pocket_42',
          bankTransactionCode: 'TRANSFER',
        }),
        tx({
          id: 'fx-oct',
          bookingDate: '2026-10-10',
          amount: money(-500),
          remittanceInformation: 'EXCHANGED TO xau leftover',
          bankTransactionCode: 'TRANSFER',
        }),
        tx({
          id: 'shop',
          bookingDate: '2026-11-08',
          amount: money(-12),
          creditorName: 'ESSELUNGA',
          bankTransactionCode: 'CARD_PAYMENT',
        }),
        tx({
          id: 'europe',
          bookingDate: '2026-11-09',
          amount: money(-20),
          creditorName: 'Ryanair',
          remittanceInformation: 'To Europe',
          bankTransactionCode: 'CARD_PAYMENT',
        }),
        tx({
          id: 'eurospin',
          bookingDate: '2026-11-09',
          amount: money(-9),
          creditorName: 'EUROSPIN',
          remittanceInformation: 'To Eurospin',
          bankTransactionCode: 'CARD_PAYMENT',
        }),
        tx({
          id: 'pay-eur',
          bookingDate: '2026-11-10',
          amount: money(-7),
          creditorName: 'Marco B.',
          remittanceInformation: 'Payment to EUR',
          bankTransactionCode: 'TRANSFER',
        }),
        tx({
          id: 'mid',
          bookingDate: '2026-11-11',
          amount: money(-4),
          remittanceInformation: 'Note exchanged to EUR',
          bankTransactionCode: 'TRANSFER',
        }),
        tx({
          id: 'salary',
          bookingDate: '2026-11-01',
          amount: money(1000),
          debtorName: 'ACME',
          remittanceInformation: 'Stipendio',
          bankTransactionCode: 'TRANSFER',
        }),
      ],
      [],
    );

    for (const id of ['pocket-out', 'pocket-in', 'fx-eur', 'fx-xau', 'fx-odd', 'fx-oct']) {
      const row = rows.find((item) => item.id === id);
      expect(row?.categoryId).toBe('transfers');
      expect(isContoDepositoMove(row!)).toBe(false);
    }
    expect(rows.find((row) => row.id === 'europe')?.categoryId).toBe('travel');
    expect(rows.find((row) => row.id === 'eurospin')?.categoryId).toBe('groceries');
    expect(rows.find((row) => row.id === 'pay-eur')?.categoryId).toBe('other');
    expect(rows.find((row) => row.id === 'mid')?.categoryId).toBe('other');
    expect(rows.find((row) => row.id === 'salary')?.categoryId).toBe('income');

    const visible = filterTransactions(rows, EMPTY_FILTERS).map((row) => row.id);
    for (const id of ['pocket-out', 'pocket-in', 'fx-eur', 'fx-xau', 'fx-odd']) {
      expect(visible).toContain(id);
    }
    const sections = groupByDay(rows, NOW);
    expect(sections.find((section) => section.date === '2026-11-04')?.transactions.map((row) => row.id)).toEqual([
      'pocket-out',
    ]);
    expect(sections.find((section) => section.date === '2026-11-05')?.transactions.map((row) => row.id)).toEqual([
      'pocket-in',
    ]);

    const range = { from: '2026-11-01', to: '2026-11-30' };
    expect(totalSpent(rows, range)).toBe(52);
    expect(totalIncome(rows, range)).toBe(1000);
    expect(spendingByCategory(rows, range).map((row) => [row.categoryId, row.total])).toEqual([
      ['groceries', 21],
      ['travel', 20],
      ['other', 11],
    ]);
    expect(categoryBreakdown(rows, range).map((row) => row.categoryId)).toEqual(['groceries', 'travel', 'other']);
    expect(monthSpendComparison(rows, NOW)).toMatchObject({ spent: 52, previous: 0, delta: 52 });
    expect(monthlyTrend(rows, 2, NOW)).toEqual([
      { month: '2026-10', spent: 0, income: 0 },
      { month: '2026-11', spent: 52, income: 1000 },
    ]);
    const numbers = budgetScreenNumbers(rows, '2026-11-16');
    expect(numbers.comparison.spent).toBe(52);
    expect(numbers.comparison.previous).toBe(0);
    expect(numbers.trend.find((point) => point.month === '2026-10')).toMatchObject({ spent: 0, income: 0 });
    expect(numbers.trend.find((point) => point.month === '2026-11')).toMatchObject({ spent: 52, income: 1000 });
    expect(numbers.periods['1M'].breakdown.map((row) => row.categoryId)).toEqual(['groceries', 'travel', 'other']);
    expect(numbers.categories.map((row) => row.categoryId)).not.toContain('transfers');
  });

  test('a manual choice still wins over a To EUR leg', () => {
    const [result] = applyCategories(
      [tx({ id: 'manual', remittanceInformation: 'To EUR Mb:abc', creditorName: 'Holder' })],
      [],
      { manual: 'shopping' },
    );
    expect(result?.categoryId).toBe('shopping');
    expect(result?.categorySource).toBe('user');
  });
});
