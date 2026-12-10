/**
 * Manual anchor for the Conto deposito the bank does not list.
 * `amount` is the balance Andrei confirmed. `baselineEstimate` is the
 * giroconto estimate at that moment. Later transfers move the estimate,
 * and the shown balance follows by the same delta, never below 0.
 */

import { fromCents, toCents } from './model';

export type DepositCalibration = {
  amount: number;
  baselineEstimate: number;
};

/** Shown deposit: `max(0, estimate + (amount - baselineEstimate))`, in cents. */
export function calibratedDepositBalance(
  estimate: number,
  calibration: DepositCalibration | null | undefined,
): number {
  const base = Number.isFinite(estimate) ? estimate : 0;
  if (!calibration) return base;
  const cents = toCents(base) + toCents(calibration.amount) - toCents(calibration.baselineEstimate);
  return fromCents(Math.max(0, cents));
}

/** Finite, non-negative euros rounded to cents. Anything else is dropped. */
export function normalizeCalibration(amount: number, baselineEstimate: number): DepositCalibration | null {
  if (!Number.isFinite(amount) || !Number.isFinite(baselineEstimate)) return null;
  if (amount < 0 || baselineEstimate < 0) return null;
  return { amount: fromCents(toCents(amount)), baselineEstimate: fromCents(toCents(baselineEstimate)) };
}

/** Reads a stored anchor. A bad payload is ignored so the automatic estimate stays. */
export function readDepositCalibration(value: unknown): DepositCalibration | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as { amount?: unknown; baselineEstimate?: unknown };
  if (typeof raw.amount !== 'number' || typeof raw.baselineEstimate !== 'number') return null;
  return normalizeCalibration(raw.amount, raw.baselineEstimate);
}

/**
 * Euro amount from a field. Comma or dot is the decimal mark; when both appear,
 * the last one is the decimal mark and the other is grouping (`12.450,50`).
 * Spaces and `€` / `EUR` are ignored. More than two decimals is rejected.
 */
export function parseEuroInput(raw: string): number | null {
  let text = raw.replace(/€/g, '').replace(/\s/g, '').replace(/eur/gi, '');
  if (!text) return null;
  const lastComma = text.lastIndexOf(',');
  const lastDot = text.lastIndexOf('.');
  if (lastComma !== -1 && lastDot !== -1) {
    text = lastComma > lastDot ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '');
  } else if (lastComma !== -1) {
    text = text.replace(',', '.');
  }
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  return fromCents(toCents(value));
}

/** Field text for a euro amount: Italian comma, no grouping (`12450,50`). */
export function formatEuroInput(amount: number): string {
  const cents = Math.max(0, toCents(amount));
  const whole = Math.floor(cents / 100);
  const frac = cents % 100;
  if (frac === 0) return String(whole);
  return `${whole},${String(frac).padStart(2, '0')}`;
}
