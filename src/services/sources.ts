import { resolveApiBaseUrl } from './api/config';
import { IBKR_SOURCE } from './ibkr';
import { workerNewsSource } from './news/worker-source';
import { createWorkerPriceSource } from './prices/worker-source';
import type { NewsDataSource, PriceSource, Source } from './types';

/**
 * Single switch point for data sources.
 * - Positions: IBKR stocks/ETFs (`GET /positions`) + Tangem (`/wallets`) + OKX (`/okx`,
 *   absent when the Worker has no OKX secrets).
 * - Crypto prices: REAL, Kraken via the Folio Worker. Coins Kraken does not list use the
 *   EUR price on the OKX book (OKX ticker, or EUR/USD for USDT/USDC).
 * - Stock prices: live Yahoo prints via `GET /ibkr/quotes` (EUR, previous close).
 *   A miss keeps the statement mark and the hero says the total is partial.
 *   The chart uses `/history` (Yahoo closes in EUR) and ends on the same total.
 * - News: REAL RSS/Atom headlines via the Worker (`GET /news`).
 */
export const apiBaseUrl = resolveApiBaseUrl();

export const TANGEM_SOURCE: Source = {
  id: 'tangem',
  name: 'Tangem',
  kind: 'wallet',
  detail: 'Bitcoin · Ethereum · sola lettura',
};

export const OKX_SOURCE: Source = {
  id: 'okx',
  name: 'OKX',
  kind: 'exchange',
  detail: 'API · sola lettura',
};

export const SOURCES: Source[] = [IBKR_SOURCE, TANGEM_SOURCE, OKX_SOURCE];

export const priceSources: { crypto: PriceSource } = {
  crypto: createWorkerPriceSource(apiBaseUrl),
};
export const newsSource: NewsDataSource = workerNewsSource;
