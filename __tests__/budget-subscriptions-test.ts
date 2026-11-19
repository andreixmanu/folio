import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, waitFor } from '@testing-library/react-native';

import { recurringMonthlyTotal } from '@/features/budget/budgets-view';
import { money, type ManualSubscription, type RecurringPayment, type Transaction } from '@/features/budget/model';
import { upcomingPayments } from '@/features/budget/recurring';
import { blankSubscriptionState, useBudgetStore } from '@/features/budget/store';
import {
  buildSubscriptionOverride,
  mergeSubscriptions,
  nextMonthlyDay,
  subscriptionFormSchema,
  toSubscriptionDraft,
  type SubscriptionBase,
  type SubscriptionFormValues,
} from '@/features/budget/subscriptions';

const KEY = 'folio-budget';
const NOW = new Date('2026-06-15T12:00:00.000Z');
const CATEGORIES = ['subscriptions', 'home', 'custom-streaming-1'] as const;

function series(partial: Partial<RecurringPayment> & Pick<RecurringPayment, 'merchantKey'>): RecurringPayment {
  return {
    displayName: partial.merchantKey,
    categoryId: 'subscriptions',
    averageAmount: 10,
    cadence: 'monthly',
    lastDate: '2026-05-15',
    nextDate: '2026-06-15',
    occurrences: 3,
    isSubscription: true,
    accountId: 'acc-1',
    ...partial,
  };
}

function manual(partial: Partial<ManualSubscription> & Pick<ManualSubscription, 'id' | 'name'>): ManualSubscription {
  return {
    amount: 10,
    cadence: 'monthly',
    nextDate: '2026-06-20',
    categoryId: 'subscriptions',
    ...partial,
  };
}

function charge(partial: Partial<Transaction> & Pick<Transaction, 'id' | 'bookingDate'>): Transaction {
  return {
    accountId: 'acc-1',
    amount: money(-10),
    status: 'booked',
    creditorName: 'VIRGIN ACTIVE',
    ...partial,
  };
}

function baseOf(payment: RecurringPayment): SubscriptionBase {
  return {
    displayName: payment.displayName,
    averageAmount: payment.averageAmount,
    cadence: payment.cadence,
    categoryId: payment.categoryId,
    nextDate: payment.nextDate,
  };
}

function validForm(partial: Partial<SubscriptionFormValues> = {}): SubscriptionFormValues {
  return {
    name: 'Palestra',
    amount: '25,50',
    cadence: 'monthly',
    schedule: 'date',
    nextDate: '20/06/2026',
    dayOfMonth: '',
    categoryId: 'subscriptions',
    matchText: '',
    ...partial,
  };
}

function reset(): void {
  useBudgetStore.setState({
    userRules: [],
    categoryOverrides: {},
    overrideMerchants: {},
    budgets: [],
    customCategories: [],
    ...blankSubscriptionState(),
  });
}

beforeEach(async () => {
  await AsyncStorage.clear();
  reset();
  await act(async () => {
    await useBudgetStore.persist.rehydrate();
  });
  reset();
});

describe('mergeSubscriptions', () => {
  const netflix = series({
    merchantKey: 'netflix',
    displayName: 'Netflix',
    averageAmount: 13.99,
    nextDate: '2026-06-20',
  });
  const enel = series({
    merchantKey: 'enel',
    displayName: 'Enel',
    categoryId: 'home',
    averageAmount: 90,
    nextDate: '2026-07-20',
    isSubscription: false,
  });

  test('keeps detected rows when Andrei has not changed anything', () => {
    const merged = mergeSubscriptions([netflix, enel], { manual: [], overrides: {}, dismissed: [] }, NOW);
    expect(merged.map((item) => item.merchantKey)).toEqual(['netflix', 'enel']);
    expect(merged[0]).toMatchObject({ origin: 'detected', isSubscription: true });
  });

  test('counts a manual subscription once when it matches the detected series', () => {
    const byName = manual({ id: 'manual-netflix-1', name: 'Netflix', amount: 10, nextDate: '2026-06-18' });
    const merged = mergeSubscriptions([netflix, enel], { manual: [byName], overrides: {}, dismissed: [] }, NOW);
    expect(merged.map((item) => item.merchantKey)).toEqual(['manual:manual-netflix-1', 'enel']);
    expect(recurringMonthlyTotal(merged)).toBe(10);

    const byRule = manual({
      id: 'manual-film-1',
      name: 'Film',
      amount: 8,
      matchText: 'NETFLIX.COM',
      nextDate: '2026-06-18',
    });
    const linked = mergeSubscriptions([netflix], { manual: [byRule], overrides: {}, dismissed: [] }, NOW);
    expect(linked.map((item) => item.displayName)).toEqual(['Film']);
    expect(recurringMonthlyTotal(linked)).toBe(8);
  });

  test('does not treat a short fragment or a noise word as the same merchant', () => {
    const item = manual({ id: 'manual-net-1', name: 'Note', matchText: 'net', nextDate: '2026-06-18' });
    const merged = mergeSubscriptions([netflix], { manual: [item], overrides: {}, dismissed: [] }, NOW);
    expect(merged.map((row) => row.merchantKey).sort()).toEqual(['manual:manual-net-1', 'netflix']);

    const noise = manual({ id: 'manual-pay-1', name: 'Nota', matchText: 'pagamento', nextDate: '2026-06-18' });
    const tx = charge({ id: 'n1', bookingDate: '2026-06-01', creditorName: 'NETFLIX.COM', remittanceInformation: 'Pagamento Netflix' });
    const kept = mergeSubscriptions([netflix], { manual: [noise], overrides: {}, dismissed: [] }, NOW, [tx]);
    expect(kept.map((row) => row.merchantKey).sort()).toEqual(['manual:manual-pay-1', 'netflix']);
    expect(kept.find((row) => row.origin === 'manual')?.occurrences).toBe(0);
  });

  test('links a bank row by description and hides that detected series', () => {
    const item = manual({
      id: 'manual-gym-1',
      name: 'Palestra',
      amount: 40,
      dayOfMonth: 15,
      nextDate: undefined,
      matchText: 'mensile palestra',
    });
    const virgin = series({ merchantKey: 'virgin', displayName: 'Virgin Active', averageAmount: 40, isSubscription: false, categoryId: 'leisure' });
    const tx = charge({
      id: 'gym-1',
      bookingDate: '2026-06-15',
      merchantKey: 'virgin',
      remittanceInformation: 'Abbonamento mensile palestra',
    });
    const merged = mergeSubscriptions([virgin], { manual: [item], overrides: {}, dismissed: [] }, NOW, [tx]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      origin: 'manual',
      displayName: 'Palestra',
      occurrences: 1,
      lastDate: '2026-06-15',
      accountId: 'acc-1',
      nextDate: '2026-07-15',
      isSubscription: true,
    });
  });

  test('a charge that has not happened yet stays on the chosen day', () => {
    const item = manual({ id: 'manual-gym-1', name: 'Palestra', dayOfMonth: 15, nextDate: undefined });
    const open = mergeSubscriptions([], { manual: [item], overrides: {}, dismissed: [] }, NOW);
    expect(open[0]?.nextDate).toBe('2026-06-15');
    expect(nextMonthlyDay(31, '2026-02-10')).toBe('2026-02-28');
    expect(nextMonthlyDay(31, '2026-02-28')).toBe('2026-02-28');
    expect(nextMonthlyDay(29, '2024-02-01')).toBe('2024-02-29');
    const february = mergeSubscriptions(
      [],
      { manual: [manual({ id: 'manual-rent-1', name: 'Affitto', dayOfMonth: 31, nextDate: undefined })], overrides: {}, dismissed: [] },
      new Date('2026-02-10T12:00:00.000Z'),
    );
    expect(february[0]?.nextDate).toBe('2026-02-28');
  });

  test('rolls a past anchor forward and keeps a future one', () => {
    const past = manual({ id: 'manual-past-1', name: 'Cloud', nextDate: '2026-01-15', cadence: 'monthly' });
    const future = manual({ id: 'manual-year-1', name: 'Dominio', nextDate: '2027-01-01', cadence: 'yearly', amount: 12 });
    const merged = mergeSubscriptions([], { manual: [past, future], overrides: {}, dismissed: [] }, NOW);
    expect(merged.find((item) => item.manualId === 'manual-past-1')?.nextDate).toBe('2026-06-15');
    expect(merged.find((item) => item.manualId === 'manual-year-1')).toMatchObject({
      nextDate: '2027-01-01',
      cadence: 'yearly',
    });
    expect(recurringMonthlyTotal(merged)).toBe(11);
  });

  test('applies overrides and drops dismissed series from the total and the upcoming list', () => {
    const overrides = {
      netflix: buildSubscriptionOverride(baseOf(netflix), {
        name: 'Netflix Casa',
        amount: 15.99,
        cadence: 'yearly',
        categoryId: 'custom-streaming-1',
        nextDate: '2026-08-01',
      }) ?? {},
      enel: { categoryId: 'subscriptions' as const },
    };
    const merged = mergeSubscriptions([netflix, enel], { manual: [], overrides, dismissed: [] }, NOW);
    expect(merged.find((item) => item.merchantKey === 'netflix')).toMatchObject({
      displayName: 'Netflix Casa',
      averageAmount: 15.99,
      cadence: 'yearly',
      categoryId: 'custom-streaming-1',
      nextDate: '2026-08-01',
      isSubscription: true,
    });
    expect(merged.find((item) => item.merchantKey === 'enel')?.isSubscription).toBe(true);

    const hidden = mergeSubscriptions([netflix, enel], { manual: [], overrides: {}, dismissed: ['netflix'] }, NOW);
    expect(hidden.map((item) => item.merchantKey)).toEqual(['enel']);
    expect(recurringMonthlyTotal(hidden)).toBe(0);
    expect(upcomingPayments(hidden, NOW, 40).map((item) => item.merchantKey)).toEqual(['enel']);

    const shown = mergeSubscriptions([netflix], { manual: [], overrides: {}, dismissed: [] }, NOW);
    expect(upcomingPayments(shown, NOW, 30).map((item) => item.merchantKey)).toEqual(['netflix']);
  });

  test('a second edit keeps the earlier override, and the original values clear it', () => {
    const first = buildSubscriptionOverride(baseOf(netflix), {
      name: 'Netflix',
      amount: 15,
      cadence: 'monthly',
      categoryId: 'subscriptions',
      nextDate: '2026-06-20',
    });
    expect(first).toEqual({ amount: 15 });
    const second = buildSubscriptionOverride(baseOf(netflix), {
      name: 'Netflix Casa',
      amount: 15,
      cadence: 'yearly',
      categoryId: 'leisure',
      nextDate: '2026-06-20',
    });
    expect(second).toEqual({ displayName: 'Netflix Casa', amount: 15, cadence: 'yearly', categoryId: 'leisure' });
    expect(
      buildSubscriptionOverride(baseOf(netflix), {
        name: 'Netflix',
        amount: 13.99,
        cadence: 'monthly',
        categoryId: 'subscriptions',
        nextDate: '2026-06-20',
      }),
    ).toBeNull();
  });

  test('moving a subscription to another category does not drop it from the monthly total', () => {
    const moved = mergeSubscriptions(
      [netflix],
      { manual: [], overrides: { netflix: { categoryId: 'groceries' } }, dismissed: [] },
      NOW,
    );
    expect(moved[0]).toMatchObject({ categoryId: 'groceries', isSubscription: true });
    expect(recurringMonthlyTotal(moved)).toBe(13.99);
  });
});

describe('subscription form validation', () => {
  const schema = subscriptionFormSchema([...CATEGORIES]);

  test('accepts a monthly date, a day of month, a custom category and an empty match rule', () => {
    const dated = schema.safeParse(validForm());
    expect(dated.success).toBe(true);
    if (!dated.success) return;
    expect(toSubscriptionDraft(dated.data)).toEqual({
      name: 'Palestra',
      amount: 25.5,
      cadence: 'monthly',
      nextDate: '2026-06-20',
      categoryId: 'subscriptions',
    });

    const byDay = schema.safeParse(validForm({ schedule: 'day', dayOfMonth: '31', nextDate: '', categoryId: 'custom-streaming-1', matchText: '  gym  ' }));
    expect(byDay.success).toBe(true);
    if (!byDay.success) return;
    expect(toSubscriptionDraft(byDay.data)).toMatchObject({
      dayOfMonth: 31,
      categoryId: 'custom-streaming-1',
      matchText: 'gym',
    });
    expect(toSubscriptionDraft(byDay.data).nextDate).toBeUndefined();

    expect(schema.safeParse(validForm({ nextDate: '2026-06-15', amount: '10.50' })).success).toBe(true);
    expect(schema.safeParse(validForm({ nextDate: '29/02/2024' })).success).toBe(true);
  });

  test('rejects an empty name, a bad amount, a bad date and a day that the cadence cannot use', () => {
    expect(schema.safeParse(validForm({ name: '   ' })).success).toBe(false);
    expect(schema.safeParse(validForm({ name: 'a'.repeat(49) })).success).toBe(false);
    const zero = schema.safeParse(validForm({ amount: '0' }));
    const junk = schema.safeParse(validForm({ amount: '12,345' }));
    const huge = schema.safeParse(validForm({ amount: '1000001' }));
    const badDate = schema.safeParse(validForm({ nextDate: '31/02/2026' }));
    const badDay = schema.safeParse(validForm({ schedule: 'day', dayOfMonth: '32' }));
    const weeklyDay = schema.safeParse(validForm({ cadence: 'weekly', schedule: 'day', dayOfMonth: '3' }));
    const unknown = schema.safeParse(validForm({ categoryId: 'custom-missing' }));
    for (const result of [zero, junk, huge, badDate, badDay, weeklyDay, unknown]) expect(result.success).toBe(false);
    if (
      zero.success ||
      junk.success ||
      huge.success ||
      badDate.success ||
      badDay.success ||
      weeklyDay.success ||
      unknown.success
    ) {
      return;
    }
    expect(zero.error.issues.map((issue) => issue.message)).toContain("L'importo deve essere maggiore di zero");
    expect(junk.error.issues.map((issue) => issue.message)).toContain('Inserisci un importo');
    expect(huge.error.issues.map((issue) => issue.message)).toContain('Importo troppo alto');
    expect(badDate.error.issues.map((issue) => issue.message)).toContain('Data non valida');
    expect(badDay.error.issues.map((issue) => issue.message)).toContain('Giorno tra 1 e 31');
    expect(weeklyDay.error.issues.map((issue) => issue.message)).toContain('Per questa frequenza indica la data');
    expect(unknown.error.issues.map((issue) => issue.message)).toContain('Scegli una categoria');
    expect(schema.safeParse(validForm({ name: 'a'.repeat(49) })).success).toBe(false);
    const longName = schema.safeParse(validForm({ name: 'a'.repeat(49) }));
    if (!longName.success) {
      expect(longName.error.issues.map((issue) => issue.message)).toContain('Massimo 48 caratteri');
    }
  });
});

describe('subscription store', () => {
  test('adds, edits and deletes a manual subscription, and ignores writes before hydration', () => {
    useBudgetStore.setState({ hasHydrated: false });
    expect(useBudgetStore.getState().addSubscription(toSubscriptionDraft(validForm()))).toBeNull();
    useBudgetStore.setState({ hasHydrated: true });

    const id = useBudgetStore.getState().addSubscription(toSubscriptionDraft(validForm()));
    expect(id).toMatch(/^manual-/);
    expect(useBudgetStore.getState().manualSubscriptions[0]).toMatchObject({ name: 'Palestra', amount: 25.5 });

    if (!id) return;
    useBudgetStore.getState().updateSubscription(id, toSubscriptionDraft(validForm({ name: 'Palestra centro', amount: '30' })));
    expect(useBudgetStore.getState().manualSubscriptions[0]).toMatchObject({ name: 'Palestra centro', amount: 30 });
    useBudgetStore.getState().removeSubscription(id);
    expect(useBudgetStore.getState().manualSubscriptions).toEqual([]);
  });

  test('dismiss is stored and restore keeps the override', async () => {
    useBudgetStore.getState().dismissSubscription('netflix');
    useBudgetStore.getState().dismissSubscription('netflix');
    useBudgetStore.getState().dismissSubscription('manual:manual-1');
    useBudgetStore.getState().setSubscriptionOverride('netflix', { displayName: 'Netflix Casa', amount: 15 });
    expect(useBudgetStore.getState().dismissedSubscriptions).toEqual(['netflix']);

    await waitFor(async () => {
      const raw = await AsyncStorage.getItem(KEY);
      expect(raw).toContain('netflix');
      expect(raw).toContain('Netflix Casa');
    });

    useBudgetStore.getState().restoreSubscription('netflix');
    expect(useBudgetStore.getState().dismissedSubscriptions).toEqual([]);
    expect(useBudgetStore.getState().subscriptionOverrides.netflix?.displayName).toBe('Netflix Casa');
  });

  test('a deleted custom category leaves the subscription in Altro', () => {
    const categoryId = useBudgetStore.getState().createCategory({
      label: 'Streaming',
      icon: 'Music',
      color: { dark: '#B98CFF', light: '#7A52D6' },
    });
    if (!categoryId) throw new Error('category missing');
    const id = useBudgetStore.getState().addSubscription(
      toSubscriptionDraft(validForm({ categoryId })),
    );
    useBudgetStore.getState().setSubscriptionOverride('netflix', { categoryId });
    if (!id) throw new Error('subscription missing');
    useBudgetStore.getState().deleteCategory(categoryId);
    expect(useBudgetStore.getState().manualSubscriptions[0]?.categoryId).toBe('other');
    expect(useBudgetStore.getState().subscriptionOverrides.netflix?.categoryId).toBe('other');
  });

  test('rehydrate drops broken rows and keeps a valid manual subscription', async () => {
    await AsyncStorage.setItem(
      KEY,
      JSON.stringify({
        state: {
          customCategories: [
            { id: 'custom-streaming-1', label: 'Streaming', icon: 'Music', color: { dark: '#B98CFF', light: '#7A52D6' } },
          ],
          manualSubscriptions: [
            { id: 'manual-ok-1', name: '  Cloud  ', amount: 9.9, cadence: 'monthly', dayOfMonth: 15, categoryId: 'custom-streaming-1', matchText: '  icloud  ' },
            { id: 'manual-ok-1', name: 'Duplicate', amount: 1, cadence: 'monthly', nextDate: '2026-07-01', categoryId: 'subscriptions' },
            { id: 'nope', name: 'Bad id', amount: 1, cadence: 'monthly', nextDate: '2026-07-01', categoryId: 'subscriptions' },
            { id: 'manual-empty', name: '   ', amount: 1, cadence: 'monthly', nextDate: '2026-07-01', categoryId: 'subscriptions' },
            { id: 'manual-quarter', name: 'Trimestre', amount: 1, cadence: 'quarterly', nextDate: '2026-07-01', categoryId: 'subscriptions' },
            { id: 'manual-gone', name: 'Vecchia', amount: 4, cadence: 'yearly', nextDate: '2026-12-01', categoryId: 'custom-deleted' },
          ],
          subscriptionOverrides: {
            netflix: { displayName: 'Netflix Casa', amount: -3, cadence: 'yearly', categoryId: 'custom-deleted', nextDate: '2026-02-31' },
            ' manual:nope ': { displayName: 'Nope' },
            enel: { amount: 12.345, categoryId: 'home' },
          },
          dismissedSubscriptions: ['netflix', 'netflix', 'manual:manual-ok-1', '', 4],
        },
        version: 0,
      }),
    );
    await act(async () => {
      await useBudgetStore.persist.rehydrate();
    });
    const state = useBudgetStore.getState();
    expect(state.manualSubscriptions.map((item) => [item.id, item.name, item.categoryId, item.amount])).toEqual([
      ['manual-ok-1', 'Cloud', 'custom-streaming-1', 9.9],
      ['manual-gone', 'Vecchia', 'other', 4],
    ]);
    expect(state.manualSubscriptions[0]).toMatchObject({ dayOfMonth: 15, matchText: 'icloud' });
    expect(state.subscriptionOverrides.netflix).toEqual({ displayName: 'Netflix Casa', cadence: 'yearly', categoryId: 'other' });
    expect(state.subscriptionOverrides.enel).toEqual({ amount: 12.35, categoryId: 'home' });
    expect(state.dismissedSubscriptions).toEqual(['netflix']);
  });
});
