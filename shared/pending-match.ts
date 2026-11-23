/**
 * One pending card payment and its later booked copy count once.
 * Called from the worker (it deletes the stale row) and from the app
 * (rows already stored before that cleanup). Same window, same description
 * key, same ranking — deposit matching is a different rule and stays separate.
 */

export const PENDING_MATCH_DAYS = 5;

const HASH_ID_RE = /^h[0-9a-f]{24}$/;
const DAY_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export type PendingMatchRow = {
  id: string;
  accountId: string;
  bookingDate: string;
  amount: { amount: number; currency: string };
  status: string;
  creditorName?: string | null;
  debtorName?: string | null;
  remittanceInformation?: string | null;
  providerRefs?: readonly string[] | null;
};

function dayIndex(day: string): number | null {
  if (!DAY_ONLY_RE.test(day)) return null;
  const [year, month, date] = day.split('-').map(Number);
  if (year === undefined || month === undefined || date === undefined) return null;
  return Date.UTC(year, month - 1, date) / 86_400_000;
}

function refsOf(tx: PendingMatchRow): string[] {
  const prefix = `${tx.accountId}:`;
  const suffix = tx.id.startsWith(prefix) ? tx.id.slice(prefix.length) : '';
  const fromId = suffix && !HASH_ID_RE.test(suffix) ? [suffix] : [];
  return [...new Set([...(tx.providerRefs ?? []), ...fromId])];
}

/** Empty when the bank sent no counterparty and no remittance. Those rows are not soft-matched. */
function descriptionKey(tx: PendingMatchRow): string {
  return [tx.creditorName, tx.debtorName, tx.remittanceInformation]
    .map((part) => part?.toLowerCase().replace(/\s+/g, ' ').trim() ?? '')
    .filter(Boolean)
    .join('|');
}

function sameMoney(a: PendingMatchRow, b: PendingMatchRow): boolean {
  return a.amount.currency === b.amount.currency && Math.round(a.amount.amount * 100) === Math.round(b.amount.amount * 100);
}

function softMatch(pending: PendingMatchRow, booked: PendingMatchRow): boolean {
  if (pending.accountId !== booked.accountId || !sameMoney(pending, booked)) return false;
  const left = dayIndex(pending.bookingDate);
  const right = dayIndex(booked.bookingDate);
  if (left === null || right === null || Math.abs(left - right) > PENDING_MATCH_DAYS) return false;
  const text = descriptionKey(pending);
  return text.length > 0 && text === descriptionKey(booked);
}

/**
 * Pending ids replaced by a later booked copy of the same payment.
 * A shared bank transaction id or entry reference matches even if the text changed.
 * A pending row with only a content-hash id matches one booked row on amount,
 * a 5-day window and the description. Two booked payments are never merged.
 */
export function supersededPendingIds(rows: readonly PendingMatchRow[]): string[] {
  const pendingById = new Map<string, PendingMatchRow>();
  const bookedById = new Map<string, PendingMatchRow>();
  for (const row of rows) {
    if (row.status === 'pending' && !pendingById.has(row.id)) pendingById.set(row.id, row);
    if (row.status === 'booked' && !bookedById.has(row.id)) bookedById.set(row.id, row);
  }
  const pending = [...pendingById.values()];
  const booked = [...bookedById.values()].sort((a, b) =>
    a.bookingDate === b.bookingDate ? (a.id < b.id ? -1 : 1) : a.bookingDate < b.bookingDate ? -1 : 1,
  );
  const used = new Set<string>();
  const drop: string[] = [];
  for (const book of booked) {
    const bookRefs = refsOf(book);
    let best: PendingMatchRow | undefined;
    let bestRank = Number.POSITIVE_INFINITY;
    for (const row of pending) {
      if (used.has(row.id) || row.accountId !== book.accountId) continue;
      const rowRefs = refsOf(row);
      if (rowRefs.length > 0 && bookRefs.some((ref) => rowRefs.includes(ref))) {
        best = row;
        break;
      }
      if (rowRefs.length > 0 || !softMatch(row, book)) continue;
      const rank = Math.abs((dayIndex(row.bookingDate) ?? 0) - (dayIndex(book.bookingDate) ?? 0));
      if (rank < bestRank || (rank === bestRank && best !== undefined && row.id < best.id)) {
        best = row;
        bestRank = rank;
      }
    }
    if (best) {
      used.add(best.id);
      drop.push(best.id);
    }
  }
  return drop;
}

export function withoutSupersededPending<T extends PendingMatchRow>(rows: readonly T[]): T[] {
  const drop = new Set(supersededPendingIds(rows));
  return drop.size === 0 ? rows.slice() : rows.filter((row) => !drop.has(row.id));
}
