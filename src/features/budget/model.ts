/**
 * Provider-agnostic budget model shaped like a PSD2 / Berlin Group account
 * and transaction, so a real open-banking payload can map onto it 1:1.
 * Amounts are signed euros (negative = outflow) stored at 2 decimal places.
 * The module stays free of React: icon names are Lucide keys for the UI to resolve.
 */

export type Money = {
  /** Signed. Negative means money left the account. */
  amount: number;
  currency: string;
};

export type AccountKind = 'current' | 'card' | 'savings';

export type Account = {
  id: string;
  /** Known values: `'revolut'` and `'bank'`. Other provider ids are allowed. */
  provider: string;
  name: string;
  /**
   * Normalised bank-provided holder label, kept so own-account transfers still match
   * after `name` is replaced with a safe institution label. Never render this.
   */
  holderKey?: string;
  institutionName: string;
  /** Masked, fictional IBAN such as `IT•• •••• 4821`. */
  iban?: string;
  currency: 'EUR';
  balance: Money;
  /** ISO-8601 timestamp of the balance snapshot. */
  balanceUpdatedAt: string;
  kind: AccountKind;
};

export type TransactionStatus = 'booked' | 'pending';

export type BuiltinCategoryId =
  | 'groceries'
  | 'restaurants'
  | 'transport'
  | 'shopping'
  | 'home'
  | 'subscriptions'
  | 'health'
  | 'leisure'
  | 'travel'
  | 'income'
  | 'interest'
  | 'transfers'
  | 'other';

/** Ids of categories Andrei creates. Always `custom-` plus a lowercase slug. */
export type CustomCategoryId = `custom-${string}`;

export type CategoryId = BuiltinCategoryId | CustomCategoryId;

/**
 * Who picked the category.
 * `user` is a manual override or a saved merchant rule.
 * `rule` is the same family, reserved so a future feed can tell them apart.
 */
export type CategorySource = 'user' | 'rule' | 'builtin' | 'mcc' | 'fallback';

export type CategoryIconName =
  | 'ShoppingBasket'
  | 'UtensilsCrossed'
  | 'TrainFront'
  | 'ShoppingBag'
  | 'House'
  | 'Repeat'
  | 'HeartPulse'
  | 'Ticket'
  | 'Plane'
  | 'Banknote'
  | 'ArrowLeftRight'
  | 'Ellipsis'
  | 'PiggyBank'
  | 'Gift'
  | 'Car'
  | 'Baby'
  | 'Dog'
  | 'GraduationCap'
  | 'Dumbbell'
  | 'Shirt'
  | 'Wrench'
  | 'Smartphone'
  | 'Coffee'
  | 'Briefcase'
  | 'Music'
  | 'Gamepad2'
  | 'BookOpen'
  | 'Heart'
  | 'Star'
  | 'Tag';

/** Custom categories only. Missing means expense, including ones saved before the choice existed. */
export type CategoryFlow = 'expense' | 'income';

export type Category = {
  id: CategoryId;
  /** Italian label shown in the UI. */
  label: string;
  /** Lucide icon name. The UI maps it to a component; this file does not. */
  icon: CategoryIconName;
  color: { dark: string; light: string };
  /** True for categories Andrei created. Built-ins leave it unset. */
  custom?: boolean;
  /**
   * Custom categories only. `income` inflows count as income and never as spending.
   * Missing means expense.
   */
  flow?: CategoryFlow;
};

/**
 * Harmonised with the chart palette in `src/theme/colors.ts`.
 * Subscriptions use the budget accent `#2EC4A6` / `#0E9F84`.
 */
export const CATEGORIES: readonly Category[] = [
  { id: 'groceries', label: 'Alimentari', icon: 'ShoppingBasket', color: { dark: '#2FD08A', light: '#12A86B' } },
  { id: 'restaurants', label: 'Ristoranti', icon: 'UtensilsCrossed', color: { dark: '#FF6B8B', light: '#E04568' } },
  { id: 'transport', label: 'Trasporti', icon: 'TrainFront', color: { dark: '#35C2FF', light: '#0B8EC4' } },
  { id: 'shopping', label: 'Shopping', icon: 'ShoppingBag', color: { dark: '#B98CFF', light: '#7A52D6' } },
  { id: 'home', label: 'Casa e bollette', icon: 'House', color: { dark: '#FFB547', light: '#C4840F' } },
  { id: 'subscriptions', label: 'Abbonamenti', icon: 'Repeat', color: { dark: '#2EC4A6', light: '#0E9F84' } },
  { id: 'health', label: 'Salute', icon: 'HeartPulse', color: { dark: '#FF8A4C', light: '#D4652A' } },
  { id: 'leisure', label: 'Svago', icon: 'Ticket', color: { dark: '#F7D154', light: '#B8920A' } },
  { id: 'travel', label: 'Viaggi', icon: 'Plane', color: { dark: '#8CA3FF', light: '#4C63D6' } },
  { id: 'income', label: 'Stipendio/Entrate', icon: 'Banknote', color: { dark: '#4DE1C1', light: '#0F8F78' } },
  { id: 'interest', label: 'Interessi', icon: 'PiggyBank', color: { dark: '#7FE3A0', light: '#2E9E57' } },
  { id: 'transfers', label: 'Trasferimenti', icon: 'ArrowLeftRight', color: { dark: '#7C6CFF', light: '#5B4BFF' } },
  { id: 'other', label: 'Altro', icon: 'Ellipsis', color: { dark: '#9A9AA8', light: '#6B6B78' } },
];

export const CATEGORY_IDS: readonly BuiltinCategoryId[] = CATEGORIES.map(
  (category) => category.id as BuiltinCategoryId,
);

export const CATEGORY_BY_ID: Record<BuiltinCategoryId, Category> = Object.fromEntries(
  CATEGORIES.map((category) => [category.id, category]),
) as Record<BuiltinCategoryId, Category>;

export function isBuiltinCategoryId(value: unknown): value is BuiltinCategoryId {
  return typeof value === 'string' && (CATEGORY_IDS as readonly string[]).includes(value);
}

const CUSTOM_ID_RE = /^custom-[a-z0-9][a-z0-9-]{0,63}$/;

export function isCustomCategoryId(value: unknown): value is CustomCategoryId {
  return typeof value === 'string' && CUSTOM_ID_RE.test(value);
}

/** Built-in id, or a well-formed custom id (which may since have been deleted). */
export function isCategoryId(value: unknown): value is CategoryId {
  return isBuiltinCategoryId(value) || isCustomCategoryId(value);
}

/** Built-in categories whose inflows count as income in totals. */
export const INCOME_CATEGORY_IDS: ReadonlySet<CategoryId> = new Set<CategoryId>(['income', 'interest']);

/**
 * Built-in income categories plus custom categories Andrei marked as income.
 * Returns {@link INCOME_CATEGORY_IDS} itself when nothing custom counts, so a
 * caller can cache on the reference.
 */
export function incomeCategoryIds(custom: readonly Pick<Category, 'id' | 'flow'>[]): ReadonlySet<CategoryId> {
  let ids: Set<CategoryId> | undefined;
  for (const category of custom) {
    if (category.flow !== 'income') continue;
    if (!ids) ids = new Set(INCOME_CATEGORY_IDS);
    ids.add(category.id);
  }
  return ids ?? INCOME_CATEGORY_IDS;
}

/**
 * Category for an id. Custom ids look in `custom`; an unknown or deleted id
 * falls back to “Altro” so a stale reference never crashes a screen.
 */
export function resolveCategory(
  id: CategoryId | undefined,
  custom: readonly Category[] = [],
): Category {
  if (!id) return CATEGORY_BY_ID.other;
  if (isBuiltinCategoryId(id)) return CATEGORY_BY_ID[id];
  return custom.find((category) => category.id === id) ?? CATEGORY_BY_ID.other;
}

/** Icons offered when creating a custom category. */
export const CUSTOM_CATEGORY_ICONS: readonly CategoryIconName[] = [
  'Tag',
  'PiggyBank',
  'Gift',
  'Car',
  'Baby',
  'Dog',
  'GraduationCap',
  'Dumbbell',
  'Shirt',
  'Wrench',
  'Smartphone',
  'Coffee',
  'Briefcase',
  'Music',
  'Gamepad2',
  'BookOpen',
  'Heart',
  'Star',
  'House',
  'Plane',
  'ShoppingBag',
  'UtensilsCrossed',
  'HeartPulse',
  'Ticket',
];

/** Colour pairs offered for custom categories, in the same family as the built-ins. */
export const CUSTOM_CATEGORY_COLORS: readonly { dark: string; light: string }[] = [
  { dark: '#FF6B8B', light: '#E04568' },
  { dark: '#FF8A4C', light: '#D4652A' },
  { dark: '#FFB547', light: '#C4840F' },
  { dark: '#F7D154', light: '#B8920A' },
  { dark: '#2FD08A', light: '#12A86B' },
  { dark: '#4DE1C1', light: '#0F8F78' },
  { dark: '#35C2FF', light: '#0B8EC4' },
  { dark: '#8CA3FF', light: '#4C63D6' },
  { dark: '#B98CFF', light: '#7A52D6' },
  { dark: '#FF7AD9', light: '#C2449F' },
  { dark: '#C9A27E', light: '#8A6440' },
  { dark: '#9A9AA8', light: '#6B6B78' },
];

export function isCategoryIconName(value: unknown): value is CategoryIconName {
  return (
    typeof value === 'string' &&
    (CUSTOM_CATEGORY_ICONS as readonly string[]).concat(CATEGORIES.map((c) => c.icon)).includes(value)
  );
}

export type Transaction = {
  id: string;
  accountId: string;
  /** Civil booking day, `YYYY-MM-DD`. */
  bookingDate: string;
  valueDate?: string;
  amount: Money;
  status: TransactionStatus;
  creditorName?: string;
  debtorName?: string;
  remittanceInformation?: string;
  /** ISO 18245 merchant category code, when the bank sends one. */
  merchantCategoryCode?: string;
  /** Berlin Group bank transaction code, when present. */
  bankTransactionCode?: string;
  /** Bank transaction id and entry reference, when the payload still carries them. */
  providerRefs?: string[];
  /** Filled client-side. Raw bank payloads leave it empty. */
  categoryId?: CategoryId;
  categorySource?: CategorySource;
  /** Normalised counterparty. Filled client-side with the category. */
  merchantKey?: string;
};

export type CashDirection = 'in' | 'out';

/** Negative amounts leave the account. Zero is treated as an inflow. */
export function cashDirection(amount: number): CashDirection {
  return amount < 0 ? 'out' : 'in';
}

/**
 * Counterparty shown to the user: the creditor on an outflow, the debtor on an inflow.
 */
export function counterpartyRaw(
  tx: Pick<Transaction, 'amount' | 'creditorName' | 'debtorName'>,
): string {
  const name = tx.amount.amount < 0 ? tx.creditorName : tx.debtorName;
  return name?.trim() ?? '';
}

export type Rule = {
  id: string;
  merchantKey: string;
  categoryId: CategoryId;
  /** ISO-8601. */
  createdAt: string;
};

export type Budget = {
  categoryId: CategoryId;
  /** Positive monthly cap in major units (euros). */
  monthlyLimit: number;
  currency: string;
};

/** Starting caps. Tuned against the deterministic mock so the open month is not all "ok". */
export const DEFAULT_BUDGETS: readonly Budget[] = [
  { categoryId: 'groceries', monthlyLimit: 400, currency: 'EUR' },
  { categoryId: 'restaurants', monthlyLimit: 200, currency: 'EUR' },
  { categoryId: 'transport', monthlyLimit: 150, currency: 'EUR' },
  { categoryId: 'shopping', monthlyLimit: 200, currency: 'EUR' },
  { categoryId: 'home', monthlyLimit: 950, currency: 'EUR' },
  { categoryId: 'subscriptions', monthlyLimit: 50, currency: 'EUR' },
  { categoryId: 'health', monthlyLimit: 80, currency: 'EUR' },
  { categoryId: 'leisure', monthlyLimit: 100, currency: 'EUR' },
  { categoryId: 'travel', monthlyLimit: 300, currency: 'EUR' },
  { categoryId: 'other', monthlyLimit: 120, currency: 'EUR' },
];

export type RecurringCadence = 'weekly' | 'monthly' | 'quarterly' | 'yearly';

export type RecurringPayment = {
  merchantKey: string;
  displayName: string;
  categoryId: CategoryId;
  /** Positive average charge in major units. */
  averageAmount: number;
  cadence: RecurringCadence;
  /** Latest booking day, `YYYY-MM-DD`. */
  lastDate: string;
  /** Next expected day, rolled forward when a cycle was missed. */
  nextDate: string;
  occurrences: number;
  isSubscription: boolean;
  accountId: string;
};

/** Cadences Andrei can set by hand. Detection may still find a quarterly series. */
export type ManualCadence = 'weekly' | 'monthly' | 'yearly';

/**
 * A subscription Andrei added himself. `id` always starts with `manual-`.
 * `dayOfMonth` and `nextDate` are alternatives: monthly items may use either.
 */
export type ManualSubscription = {
  id: string;
  name: string;
  /** Positive euros. */
  amount: number;
  cadence: ManualCadence;
  /** Next charge anchor, `YYYY-MM-DD`. Rolled forward once it is in the past. */
  nextDate?: string;
  /** 1–31. Monthly only. The next charge is that day, clamped to the month. */
  dayOfMonth?: number;
  categoryId: CategoryId;
  /**
   * Optional description fragment. Bank rows and detected series that contain
   * it are the same subscription and are not counted twice.
   */
  matchText?: string;
};

/** Partial replacement of a detected series, keyed by `merchantKey`. */
export type SubscriptionOverride = {
  displayName?: string;
  /** Positive euros. */
  amount?: number;
  cadence?: RecurringCadence;
  categoryId?: CategoryId;
  nextDate?: string;
  /** 1–31. Wins over `nextDate` when both are present. */
  dayOfMonth?: number;
};

/** Integer cents. `Math.round` round-trips every 2-decimal amount we store. */
export function toCents(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100);
}

export function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

export function money(amount: number, currency = 'EUR'): Money {
  return { amount: fromCents(toCents(amount)), currency };
}

export function moneyFromCents(cents: number, currency = 'EUR'): Money {
  return { amount: fromCents(cents), currency };
}

/** Sum major-unit amounts in cents so `0.1 + 0.2` stays `0.3`. */
export function sumAmounts(amounts: readonly number[]): number {
  let cents = 0;
  for (const amount of amounts) cents += toCents(amount);
  return fromCents(cents);
}
