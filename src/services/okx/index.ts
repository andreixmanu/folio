import { getAppToken } from '../auth/token';
import { ApiError, getJson } from '../api/client';
import { resolveApiBaseUrl } from '../api/config';
import type { Position, PriceQuote } from '../types';

export type OkxPosition = {
  symbol: string;
  name: string;
  quantity: number;
  priceEur: number;
  valueEur: number;
  changePct: number;
};

export type OkxResponse = {
  source: 'okx';
  configured: boolean;
  updatedAt: string;
  /** Trading or funding failed, or a coin could not be priced. */
  partial: boolean;
  /** Every balance endpoint failed. */
  unreachable?: boolean;
  positions: OkxPosition[];
};

/** USDT/USDC (and USD) keep the worker's EUR/USD price instead of a Kraken stable pair. */
const FX_SYMBOLS = new Set(['USDT', 'USDC', 'USD']);

export async function fetchOkx(signal?: AbortSignal): Promise<OkxResponse> {
  const base = resolveApiBaseUrl();
  if (!base) throw new ApiError('API non configurata (EXPO_PUBLIC_API_URL)');
  return getJson<OkxResponse>(`${base}/okx`, {
    signal,
    timeoutMs: 15_000,
    headers: { 'X-Folio-Token': await getAppToken() },
  });
}

/** Quantities for the portfolio. The worker already dropped dust and unpriced coins. */
export function mapOkxToPositions(res: OkxResponse | undefined): Position[] {
  if (!res?.configured) return [];
  return res.positions
    .filter((p) => p.quantity > 0)
    .map((p) => ({
      id: `okx-${p.symbol.toLowerCase()}`,
      sourceId: 'okx',
      symbol: p.symbol,
      name: p.name,
      assetClass: 'crypto' as const,
      instrument: 'coin' as const,
      quantity: p.quantity,
    }));
}

/**
 * Kraken prices the coins it lists. OKX's own EUR price fills the rest.
 * Stables stay on the worker's EUR/USD rate.
 */
export function overlayOkxQuotes(res: OkxResponse | undefined, kraken: readonly PriceQuote[]): PriceQuote[] {
  if (!res?.configured) return [...kraken];
  const book = new Map(res.positions.filter((p) => p.priceEur > 0).map((p) => [p.symbol, p]));
  const have = new Set<string>();
  const quotes: PriceQuote[] = [];
  for (const quote of kraken) {
    const row = book.get(quote.symbol);
    if (row && FX_SYMBOLS.has(quote.symbol)) {
      quotes.push({ symbol: quote.symbol, price: row.priceEur, changePct: row.changePct });
      have.add(quote.symbol);
      continue;
    }
    quotes.push(quote);
    have.add(quote.symbol);
  }
  for (const row of book.values()) {
    if (have.has(row.symbol)) continue;
    quotes.push({ symbol: row.symbol, price: row.priceEur, changePct: row.changePct });
  }
  return quotes;
}

/** True when an OKX coin has no candle history. EUR cash is already priced at 1. */
export function okxHistoryPartial(
  positions: readonly { sourceId: string; symbol: string; quantity: number }[],
  series: readonly { symbol: string; points: readonly unknown[] }[],
): boolean {
  const have = new Set(series.filter((s) => s.points.length > 0).map((s) => s.symbol));
  return positions.some((p) => p.sourceId === 'okx' && p.quantity !== 0 && p.symbol !== 'EUR' && !have.has(p.symbol));
}

export function okxStatusNote(res: OkxResponse | undefined, isError: boolean): string | null {
  if (!isError && !res?.unreachable) return null;
  return 'OKX non raggiungibile · riprova';
}
