/**
 * User subscriptions laid over auto-detection.
 * A manual item replaces the detected series it matches, so the monthly total
 * counts that charge once. Dismissed series stay hidden across syncs.
 */

import { z } from 'zod';

import { addDays, addMonths, daysBetween, daysInMonth, toISODate } from './dates';
import { containsPhrase, foldLight, merchantKeyFor, normalizeMerchant } from './merchant';
import {
  fromCents,
  isBuiltinCategoryId,
  isCategoryId,
  toCents,
  type CategoryId,
  type ManualCadence,
  type ManualSubscription,
  type RecurringCadence,
  type RecurringPayment,
  type SubscriptionOverride,
  type Transaction,
} from './model';

export const SUBSCRIPTION_NAME_MAX = 48;
export const MATCH_TEXT_MAX = 64;
const AMOUNT_MAX = 1_000_000;

export type SubscriptionLedger = {
  manual: readonly ManualSubscription[];
  overrides: Readonly<Record<string, SubscriptionOverride>>;
  dismissed: readonly string[];
};

/** Detected row plus enough of the raw series to edit it again without losing earlier overrides. */
export type ManagedSubscription = RecurringPayment & {
  origin: 'manual' | 'detected';
  manualId?: string;
  base?: SubscriptionBase;
};

export type SubscriptionBase = {
  displayName: string;
  averageAmount: number;
  cadence: RecurringCadence;
  categoryId: CategoryId;
  nextDate: string;
};

export type SubscriptionDraft = {
  name: string;
  amount: number;
  cadence: RecurringCadence;
  nextDate?: string;
  dayOfMonth?: number;
  categoryId: CategoryId;
  matchText?: string;
};

export type SubscriptionFormValues = {
  name: string;
  amount: string;
  cadence: RecurringCadence;
  schedule: 'date' | 'day';
  nextDate: string;
  dayOfMonth: string;
  categoryId: string;
  matchText: string;
};

const CADENCES = ['weekly', 'monthly', 'quarterly', 'yearly'] as const;

export function cleanSubscriptionName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, SUBSCRIPTION_NAME_MAX);
}

export function cleanMatchText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MATCH_TEXT_MAX);
}

/** `12,5` and `12.50` are euros. Grouped thousands and extra decimals are rejected. */
export function parseEuroAmount(raw: string): number | null {
  const trimmed = raw.trim().replace(/\s/g, '');
  if (!trimmed) return null;
  const normalized = trimmed.replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const value = Number(normalized);
  if (!Number.isFinite(value)) return null;
  return fromCents(toCents(value));
}

export function parseSubscriptionDate(raw: string): string | null {
  const trimmed = raw.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  const italian = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(trimmed);
  let year: number;
  let month: number;
  let day: number;
  if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
  } else if (italian) {
    day = Number(italian[1]);
    month = Number(italian[2]);
    year = Number(italian[3]);
  } else {
    return null;
  }
  if (!isRealDate(year, month, day)) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseDayOfMonth(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return null;
  const day = Number(trimmed);
  if (day < 1 || day > 31) return null;
  return day;
}

function isRealDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(year, month - 1);
}

function isIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  return isRealDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

export function formatItalianDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return '';
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function formatEuroInput(amount: number): string {
  const [whole, frac] = (Math.round(amount * 100) / 100).toFixed(2).split('.');
  if (!whole) return '0';
  if (!frac || frac === '00') return whole;
  return `${whole},${frac}`;
}

function euroAmountError(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return 'Inserisci un importo';
  const parsed = parseEuroAmount(trimmed);
  if (parsed == null) return 'Inserisci un importo';
  if (parsed <= 0) return "L'importo deve essere maggiore di zero";
  if (parsed > AMOUNT_MAX) return 'Importo troppo alto';
  return null;
}

/** Name, amount, cadence, schedule and category. Match text may be empty. */
export function subscriptionFormSchema(categoryIds: readonly CategoryId[]) {
  const allowed = new Set<string>(categoryIds);
  return z
    .object({
      name: z.string(),
      amount: z.string(),
      cadence: z.enum(CADENCES),
      schedule: z.enum(['date', 'day']),
      nextDate: z.string(),
      dayOfMonth: z.string(),
      categoryId: z.string(),
      matchText: z.string(),
    })
    .superRefine((values, ctx) => {
      const name = values.name.replace(/\s+/g, ' ').trim();
      if (!name) ctx.addIssue({ code: 'custom', path: ['name'], message: 'Scrivi un nome' });
      else if (name.length > SUBSCRIPTION_NAME_MAX) {
        ctx.addIssue({
          code: 'custom',
          path: ['name'],
          message: `Massimo ${SUBSCRIPTION_NAME_MAX} caratteri`,
        });
      }

      const amountError = euroAmountError(values.amount);
      if (amountError) ctx.addIssue({ code: 'custom', path: ['amount'], message: amountError });

      if (!isCategoryId(values.categoryId) || !allowed.has(values.categoryId)) {
        ctx.addIssue({ code: 'custom', path: ['categoryId'], message: 'Scegli una categoria' });
      }

      if (values.matchText.replace(/\s+/g, ' ').trim().length > MATCH_TEXT_MAX) {
        ctx.addIssue({
          code: 'custom',
          path: ['matchText'],
          message: `Massimo ${MATCH_TEXT_MAX} caratteri`,
        });
      }

      if (values.schedule === 'day') {
        if (values.cadence !== 'monthly') {
          ctx.addIssue({
            code: 'custom',
            path: ['dayOfMonth'],
            message: 'Per questa frequenza indica la data',
          });
        } else if (parseDayOfMonth(values.dayOfMonth) == null) {
          ctx.addIssue({ code: 'custom', path: ['dayOfMonth'], message: 'Giorno tra 1 e 31' });
        }
      } else if (!parseSubscriptionDate(values.nextDate)) {
        ctx.addIssue({ code: 'custom', path: ['nextDate'], message: 'Data non valida' });
      }
    });
}

export function toSubscriptionDraft(values: SubscriptionFormValues): SubscriptionDraft {
  const matchText = cleanMatchText(values.matchText);
  const schedule =
    values.schedule === 'day'
      ? { dayOfMonth: parseDayOfMonth(values.dayOfMonth) ?? undefined }
      : { nextDate: parseSubscriptionDate(values.nextDate) ?? undefined };
  return {
    name: cleanSubscriptionName(values.name),
    amount: parseEuroAmount(values.amount) ?? 0,
    cadence: values.cadence,
    categoryId: values.categoryId as CategoryId,
    ...schedule,
    ...(matchText ? { matchText } : {}),
  };
}

export function createSubscriptionDefaults(): SubscriptionFormValues {
  return {
    name: '',
    amount: '',
    cadence: 'monthly',
    schedule: 'date',
    nextDate: '',
    dayOfMonth: '',
    categoryId: 'subscriptions',
    matchText: '',
  };
}

export function subscriptionDefaultsFromManual(manual: ManualSubscription): SubscriptionFormValues {
  return {
    name: manual.name,
    amount: formatEuroInput(manual.amount),
    cadence: manual.cadence,
    schedule: manual.dayOfMonth ? 'day' : 'date',
    nextDate: manual.nextDate ? formatItalianDate(manual.nextDate) : '',
    dayOfMonth: manual.dayOfMonth ? String(manual.dayOfMonth) : '',
    categoryId: manual.categoryId,
    matchText: manual.matchText ?? '',
  };
}

export function subscriptionDefaultsFromPayment(
  payment: RecurringPayment,
  override?: SubscriptionOverride,
): SubscriptionFormValues {
  const day = override?.dayOfMonth;
  const anchor = override?.nextDate ?? payment.nextDate;
  return {
    name: payment.displayName,
    amount: formatEuroInput(payment.averageAmount),
    cadence: payment.cadence,
    schedule: day ? 'day' : 'date',
    nextDate: formatItalianDate(anchor),
    dayOfMonth: day ? String(day) : '',
    categoryId: payment.categoryId,
    matchText: '',
  };
}

/**
 * Diff against the detected series, not the row already on screen.
 * A second edit keeps earlier overrides, and saving the original values clears them.
 */
export function buildSubscriptionOverride(
  base: SubscriptionBase,
  draft: SubscriptionDraft,
): SubscriptionOverride | null {
  const override: SubscriptionOverride = {};
  const name = cleanSubscriptionName(draft.name);
  if (name && name !== base.displayName) override.displayName = name;
  const amount = fromCents(toCents(draft.amount));
  if (amount > 0 && toCents(amount) !== toCents(base.averageAmount)) override.amount = amount;
  if (draft.cadence !== base.cadence) override.cadence = draft.cadence;
  if (draft.categoryId !== base.categoryId) override.categoryId = draft.categoryId;
  if (draft.dayOfMonth != null && draft.cadence === 'monthly') override.dayOfMonth = draft.dayOfMonth;
  else if (draft.nextDate && draft.nextDate !== base.nextDate) override.nextDate = draft.nextDate;
  return Object.keys(override).length === 0 ? null : override;
}

let subscriptionSeq = 0;

export function newManualSubscriptionId(now: Date = new Date()): string {
  subscriptionSeq += 1;
  return `manual-${now.getTime().toString(36)}-${subscriptionSeq.toString(36)}`;
}

export function manualFromDraft(id: string, draft: SubscriptionDraft): ManualSubscription | null {
  const name = cleanSubscriptionName(draft.name);
  if (!name) return null;
  const amount = fromCents(toCents(draft.amount));
  if (!Number.isFinite(amount) || amount <= 0 || amount > AMOUNT_MAX) return null;
  if (draft.cadence !== 'weekly' && draft.cadence !== 'monthly' && draft.cadence !== 'yearly') return null;
  if (!isCategoryId(draft.categoryId)) return null;
  const matchText = draft.matchText ? cleanMatchText(draft.matchText) : '';
  const shared = {
    id,
    name,
    amount,
    cadence: draft.cadence,
    categoryId: draft.categoryId,
    ...(matchText ? { matchText } : {}),
  };
  if (draft.dayOfMonth != null && draft.cadence === 'monthly') {
    const day = Math.trunc(draft.dayOfMonth);
    if (day < 1 || day > 31) return null;
    return { ...shared, dayOfMonth: day };
  }
  if (!draft.nextDate || !isIsoDate(draft.nextDate)) return null;
  return { ...shared, nextDate: draft.nextDate };
}

function categoryOrOther(id: CategoryId, customIds: ReadonlySet<string>): CategoryId {
  if (isBuiltinCategoryId(id) || customIds.has(id)) return id;
  return 'other';
}

function isManualId(id: string): boolean {
  return /^manual-[a-z0-9-]{1,40}$/.test(id);
}

export function readStoredSubscriptions(
  stored: {
    manualSubscriptions?: unknown;
    subscriptionOverrides?: unknown;
    dismissedSubscriptions?: unknown;
  },
  customIds: ReadonlySet<string>,
  fallback: {
    manualSubscriptions: ManualSubscription[];
    subscriptionOverrides: Record<string, SubscriptionOverride>;
    dismissedSubscriptions: string[];
  },
): {
  manualSubscriptions: ManualSubscription[];
  subscriptionOverrides: Record<string, SubscriptionOverride>;
  dismissedSubscriptions: string[];
} {
  return {
    manualSubscriptions: sanitizeManualList(stored.manualSubscriptions, customIds) ?? fallback.manualSubscriptions,
    subscriptionOverrides:
      sanitizeOverrideMap(stored.subscriptionOverrides, customIds) ?? fallback.subscriptionOverrides,
    dismissedSubscriptions: sanitizeDismissed(stored.dismissedSubscriptions) ?? fallback.dismissedSubscriptions,
  };
}

function sanitizeManualList(value: unknown, customIds: ReadonlySet<string>): ManualSubscription[] | null {
  if (value == null) return null;
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: ManualSubscription[] = [];
  for (const item of value) {
    const manual = sanitizeManual(item, customIds);
    if (!manual || seen.has(manual.id)) continue;
    seen.add(manual.id);
    out.push(manual);
  }
  return out;
}

function sanitizeManual(value: unknown, customIds: ReadonlySet<string>): ManualSubscription | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<ManualSubscription>;
  if (typeof raw.id !== 'string' || !isManualId(raw.id)) return null;
  const name = typeof raw.name === 'string' ? cleanSubscriptionName(raw.name) : '';
  if (!name) return null;
  if (typeof raw.amount !== 'number' || !Number.isFinite(raw.amount) || raw.amount <= 0 || raw.amount > AMOUNT_MAX) {
    return null;
  }
  if (raw.cadence !== 'weekly' && raw.cadence !== 'monthly' && raw.cadence !== 'yearly') return null;
  if (!isCategoryId(raw.categoryId)) return null;
  const matchText = typeof raw.matchText === 'string' ? cleanMatchText(raw.matchText) : '';
  const shared = {
    id: raw.id,
    name,
    amount: fromCents(toCents(raw.amount)),
    cadence: raw.cadence as ManualCadence,
    categoryId: categoryOrOther(raw.categoryId, customIds),
    ...(matchText ? { matchText } : {}),
  };
  if (typeof raw.dayOfMonth === 'number' && raw.cadence === 'monthly') {
    const day = Math.trunc(raw.dayOfMonth);
    if (day >= 1 && day <= 31) return { ...shared, dayOfMonth: day };
  }
  if (typeof raw.nextDate === 'string' && isIsoDate(raw.nextDate)) return { ...shared, nextDate: raw.nextDate };
  return null;
}

function sanitizeOverrideMap(
  value: unknown,
  customIds: ReadonlySet<string>,
): Record<string, SubscriptionOverride> | null {
  if (value == null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, SubscriptionOverride> = {};
  for (const [key, item] of Object.entries(value)) {
    const merchantKey = key.trim();
    if (!merchantKey || merchantKey.startsWith('manual:') || merchantKey.length > 80) continue;
    const override = sanitizeOverride(item, customIds);
    if (override) out[merchantKey] = override;
  }
  return out;
}

function sanitizeOverride(value: unknown, customIds: ReadonlySet<string>): SubscriptionOverride | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Partial<SubscriptionOverride>;
  const override: SubscriptionOverride = {};
  if (typeof raw.displayName === 'string') {
    const name = cleanSubscriptionName(raw.displayName);
    if (name) override.displayName = name;
  }
  if (typeof raw.amount === 'number' && Number.isFinite(raw.amount) && raw.amount > 0 && raw.amount <= AMOUNT_MAX) {
    override.amount = fromCents(toCents(raw.amount));
  }
  if (
    raw.cadence === 'weekly' ||
    raw.cadence === 'monthly' ||
    raw.cadence === 'quarterly' ||
    raw.cadence === 'yearly'
  ) {
    override.cadence = raw.cadence;
  }
  if (isCategoryId(raw.categoryId)) override.categoryId = categoryOrOther(raw.categoryId, customIds);
  if (typeof raw.dayOfMonth === 'number' && raw.dayOfMonth >= 1 && raw.dayOfMonth <= 31) {
    override.dayOfMonth = Math.trunc(raw.dayOfMonth);
  } else if (typeof raw.nextDate === 'string' && isIsoDate(raw.nextDate)) {
    override.nextDate = raw.nextDate;
  }
  return Object.keys(override).length === 0 ? null : override;
}

function sanitizeDismissed(value: unknown): string[] | null {
  if (value == null) return null;
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const key = item.trim();
    if (!key || key.startsWith('manual:') || key.length > 80 || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

function stepCadence(iso: string, cadence: RecurringCadence): string {
  if (cadence === 'weekly') return addDays(iso, 7);
  if (cadence === 'monthly') return addMonths(iso, 1);
  if (cadence === 'quarterly') return addMonths(iso, 3);
  return addMonths(iso, 12);
}

function rollChargeDate(anchor: string, cadence: RecurringCadence, today: string): string {
  if (!isIsoDate(anchor)) return today;
  if (anchor >= today) return anchor;
  // Weekly steps are exact days, so a date years ago does not need a loop.
  if (cadence === 'weekly') {
    const steps = Math.ceil(daysBetween(anchor, today) / 7);
    return addDays(anchor, Math.max(1, steps) * 7);
  }
  let next = anchor;
  let guard = 0;
  while (next < today && guard < 600) {
    next = stepCadence(next, cadence);
    guard += 1;
  }
  return next;
}

/** Next monthly day on or after today. Day 31 in February becomes the 28th or 29th. */
export function nextMonthlyDay(day: number, today: string): string {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const clamped = Math.min(day, daysInMonth(year, month - 1));
  const thisMonth = `${today.slice(0, 7)}-${String(clamped).padStart(2, '0')}`;
  if (thisMonth >= today) return thisMonth;
  const nextMonth = addMonths(`${today.slice(0, 7)}-01`, 1);
  const nextYear = Number(nextMonth.slice(0, 4));
  const nextMonthIndex = Number(nextMonth.slice(5, 7));
  const nextDay = Math.min(day, daysInMonth(nextYear, nextMonthIndex - 1));
  return `${nextMonth.slice(0, 7)}-${String(nextDay).padStart(2, '0')}`;
}

function rollPastCharges(next: string, lastDate: string, cadence: RecurringCadence): string {
  let cursor = next;
  let guard = 0;
  while (cursor <= lastDate && guard < 500) {
    cursor = stepCadence(cursor, cadence);
    guard += 1;
  }
  return cursor;
}

function phraseEither(a: string, b: string): boolean {
  const left = foldLight(a);
  const right = foldLight(b);
  if (!left || !right) return false;
  return containsPhrase(left, right) || containsPhrase(right, left);
}

/** True when this manual subscription is the same charge as a detected series. */
export function subscriptionMatchesSeries(
  manual: Pick<ManualSubscription, 'name' | 'matchText'>,
  series: Pick<RecurringPayment, 'merchantKey' | 'displayName'>,
): boolean {
  const rule = normalizeMerchant(manual.matchText ?? '');
  if (rule && (rule === series.merchantKey || phraseEither(rule, series.merchantKey))) return true;
  if (rule && manual.matchText && phraseEither(manual.matchText, series.displayName)) return true;
  const nameKey = normalizeMerchant(manual.name);
  return nameKey.length > 0 && nameKey === series.merchantKey;
}

export function transactionMatchesSubscription(
  tx: Pick<Transaction, 'amount' | 'creditorName' | 'debtorName' | 'remittanceInformation' | 'merchantKey'>,
  manual: Pick<ManualSubscription, 'name' | 'matchText'>,
): boolean {
  if (tx.amount.amount >= 0) return false;
  const key = merchantKeyFor(tx);
  const rule = normalizeMerchant(manual.matchText ?? '');
  if (rule && key && (rule === key || phraseEither(rule, key))) return true;
  // A rule made only of bank noise ("pagamento") would match almost every row.
  if (rule && manual.matchText) {
    const hay = [tx.creditorName, tx.debtorName, tx.remittanceInformation].filter(Boolean).join(' ');
    if (hay && phraseEither(manual.matchText, hay)) return true;
  }
  const nameKey = normalizeMerchant(manual.name);
  return nameKey.length > 0 && nameKey === key;
}

function suppressedKeys(
  detected: readonly RecurringPayment[],
  manual: readonly ManualSubscription[],
  transactions: readonly Transaction[],
): Set<string> {
  const suppressed = new Set<string>();
  for (const item of manual) {
    for (const series of detected) {
      if (subscriptionMatchesSeries(item, series)) suppressed.add(series.merchantKey);
    }
    if (!item.matchText) continue;
    for (const tx of transactions) {
      if (!transactionMatchesSubscription(tx, item)) continue;
      const key = merchantKeyFor(tx);
      if (key) suppressed.add(key);
    }
  }
  return suppressed;
}

function applyOverride(
  series: RecurringPayment,
  override: SubscriptionOverride | undefined,
  today: string,
): ManagedSubscription {
  const base: SubscriptionBase = {
    displayName: series.displayName,
    averageAmount: series.averageAmount,
    cadence: series.cadence,
    categoryId: series.categoryId,
    nextDate: series.nextDate,
  };
  if (!override) return { ...series, origin: 'detected', base };
  const cadence = override.cadence ?? series.cadence;
  let nextDate = series.nextDate;
  if (override.dayOfMonth != null && cadence === 'monthly') {
    nextDate = rollPastCharges(nextMonthlyDay(override.dayOfMonth, today), series.lastDate, cadence);
  } else if (override.nextDate) {
    nextDate = rollPastCharges(rollChargeDate(override.nextDate, cadence, today), series.lastDate, cadence);
  }
  const categoryId = override.categoryId ?? series.categoryId;
  return {
    ...series,
    displayName: override.displayName || series.displayName,
    averageAmount: override.amount ?? series.averageAmount,
    cadence,
    categoryId,
    nextDate,
    isSubscription: series.isSubscription || categoryId === 'subscriptions',
    origin: 'detected',
    base,
  };
}

function linkedCharges(manual: ManualSubscription, transactions: readonly Transaction[]): Transaction[] {
  return transactions.filter((tx) => transactionMatchesSubscription(tx, manual));
}

function manualToPayment(
  manual: ManualSubscription,
  today: string,
  transactions: readonly Transaction[],
): ManagedSubscription {
  const linked = linkedCharges(manual, transactions);
  const latest = linked.reduce<Transaction | undefined>((best, tx) => {
    if (!best || tx.bookingDate > best.bookingDate) return tx;
    return best;
  }, undefined);
  let nextDate =
    manual.dayOfMonth != null
      ? nextMonthlyDay(manual.dayOfMonth, today)
      : rollChargeDate(manual.nextDate ?? today, manual.cadence, today);
  if (latest) nextDate = rollPastCharges(nextDate, latest.bookingDate, manual.cadence);
  return {
    merchantKey: `manual:${manual.id}`,
    displayName: manual.name,
    categoryId: manual.categoryId,
    averageAmount: manual.amount,
    cadence: manual.cadence,
    lastDate: latest?.bookingDate ?? nextDate,
    nextDate,
    occurrences: linked.length,
    isSubscription: true,
    accountId: latest?.accountId ?? '',
    origin: 'manual',
    manualId: manual.id,
  };
}

export function mergeSubscriptions(
  detected: readonly RecurringPayment[],
  ledger: SubscriptionLedger,
  now: Date,
  transactions: readonly Transaction[] = [],
): ManagedSubscription[] {
  const today = toISODate(now);
  const dismissed = new Set(ledger.dismissed);
  const suppressed = suppressedKeys(detected, ledger.manual, transactions);
  const rows: ManagedSubscription[] = [];
  for (const series of detected) {
    if (dismissed.has(series.merchantKey) || suppressed.has(series.merchantKey)) continue;
    rows.push(applyOverride(series, ledger.overrides[series.merchantKey], today));
  }
  for (const manual of ledger.manual) {
    rows.push(manualToPayment(manual, today, transactions));
  }
  rows.sort((a, b) => a.nextDate.localeCompare(b.nextDate) || a.merchantKey.localeCompare(b.merchantKey));
  return rows;
}
