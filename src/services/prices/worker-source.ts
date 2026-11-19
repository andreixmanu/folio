import { getAppToken } from '../auth/token';
import { ApiError, getJson } from '../api/client';
import type { HistoryResult, PriceSeries, PriceSource, QuotesResult, TimeRange } from '../types';

type WorkerQuotes = {
  source: string;
  updatedAt: string;
  quotes: { symbol: string; price: number; changePct: number }[];
  unsupported: string[];
};

type WorkerBar = { symbol: string; instrumentId?: string; points: { t: number; close: number }[]; quantities?: { t: number; qty: number }[] };

type WorkerHistory = {
  source: string;
  range: TimeRange;
  series: WorkerBar[];
  unsupported: string[];
  ibkr?: { partial: boolean; series: WorkerBar[] };
};

function mapSeries(series: WorkerBar[]): PriceSeries[] {
  return series.map((s) => ({
    symbol: s.symbol,
    ...(s.instrumentId ? { instrumentId: s.instrumentId } : {}),
    // Worker uses seconds (like Kraken); the app uses milliseconds.
    points: s.points.map((p) => ({ t: p.t * 1000, close: p.close })),
    ...(s.quantities ? { quantities: s.quantities.map((q) => ({ t: q.t * 1000, qty: q.qty })) } : {}),
  }));
}

/** Price source backed by the Folio Worker (`/prices`, `/history`), which proxies Kraken. */
export function createWorkerPriceSource(baseUrl: string | null): PriceSource {
  const url = (path: string) => {
    if (!baseUrl) throw new ApiError('API non configurata (EXPO_PUBLIC_API_URL)');
    return `${baseUrl}${path}`;
  };
  return {
    id: 'kraken',
    async getQuotes(symbols, signal): Promise<QuotesResult> {
      if (symbols.length === 0) return { source: 'kraken', quotes: [], unsupported: [], updatedAt: new Date().toISOString() };
      const body = await getJson<WorkerQuotes>(url(`/prices?symbols=${symbols.join(',')}`), { signal });
      return {
        source: body.source,
        updatedAt: body.updatedAt,
        unsupported: body.unsupported,
        quotes: body.quotes.map((q) => ({ symbol: q.symbol, price: q.price, changePct: q.changePct })),
      };
    },
    async getHistory(symbols, range, signal): Promise<HistoryResult> {
      const token = await getAppToken().catch(() => '');
      // No coins and no token: nothing to ask. Stocks then stay on the statement mark.
      if (symbols.length === 0 && !token) return { source: 'kraken', range, series: [], unsupported: [] };
      const query = symbols.length ? `symbols=${symbols.join(',')}&` : '';
      const body = await getJson<WorkerHistory>(url(`/history?${query}range=${range}`), {
        signal,
        // A cold IBKR history fans out to Yahoo. The cached path is a few KV reads.
        timeoutMs: 20_000,
        headers: token ? { 'X-Folio-Token': token } : undefined,
      });
      return {
        source: body.source,
        range: body.range,
        unsupported: body.unsupported,
        series: mapSeries(body.series),
        ...(body.ibkr ? { ibkr: { partial: body.ibkr.partial, series: mapSeries(body.ibkr.series) } } : {}),
      };
    },
  };
}
