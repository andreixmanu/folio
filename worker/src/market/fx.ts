import type { FetchImpl } from '../wallets/types';

/** ECB reference rates via Frankfurter. No key. One row per business day, foreign currency per 1 EUR. */
const FX_BASE = 'https://api.frankfurter.dev/v1';

export function fxUrl(currencies: readonly string[], start: string, end: string): string {
  const symbols = [...new Set(currencies.map((c) => c.toUpperCase()).filter((c) => c && c !== 'EUR'))].sort();
  return `${FX_BASE}/${start}..${end}?base=EUR&symbols=${symbols.join(',')}`;
}

/** Currency → date → foreign units per 1 EUR. */
export function parseFx(body: unknown): Map<string, Map<string, number>> {
  const rates = (body as { rates?: Record<string, Record<string, number>> } | null)?.rates ?? {};
  const out = new Map<string, Map<string, number>>();
  for (const [day, row] of Object.entries(rates)) {
    if (!row || typeof row !== 'object') continue;
    for (const [ccy, v] of Object.entries(row)) {
      if (typeof v !== 'number' || !(v > 0)) continue;
      let book = out.get(ccy);
      if (!book) {
        book = new Map();
        out.set(ccy, book);
      }
      book.set(day, v);
    }
  }
  return out;
}

export async function fetchFx(
  fetchImpl: FetchImpl,
  currencies: readonly string[],
  start: string,
  end: string,
  timeoutMs: number,
): Promise<Map<string, Map<string, number>> | null> {
  const symbols = currencies.filter((c) => c.toUpperCase() !== 'EUR');
  if (symbols.length === 0) return new Map();
  try {
    const res = await fetchImpl(fxUrl(symbols, start, end), {
      headers: { 'User-Agent': 'folio-worker/0.1', Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return parseFx(await res.json());
  } catch {
    return null;
  }
}
