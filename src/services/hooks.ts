import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import {
  fetchIbkrPositions,
  fetchIbkrQuotes,
  ibkrSource,
  ibkrStatusNote,
  mergeIbkrQuotes,
  mapIbkrToPositions,
  type IbkrLiveQuotes,
} from './ibkr';
import { fetchOkx, mapOkxToPositions, okxHistoryPartial, okxStatusNote, overlayOkxQuotes } from './okx';
import { assembleValueHistory, buildSnapshot } from './portfolio';
import { queryKeys } from './query-keys';
import { RANGE_SPECS } from './ranges';
import { newsSource, OKX_SOURCE, priceSources, TANGEM_SOURCE } from './sources';
import type { AssetClass, NewsCategory, Position, PriceSeries, Source, TimeRange } from './types';
import { fetchWallets, mapWalletsToPositions, walletStatusNote } from './wallets';

/** Crypto tickers refresh every 30s while the app is focused (the Worker caches for 30s too). */
export const QUOTE_REFRESH_MS = 30_000;
/** Stock prints: the Worker keeps them 90s while a market is open, longer when it is closed. */
const STOCK_QUOTE_MS = 90_000;
const WALLETS_STALE_MS = 60_000;
/** IBKR Flex is an end-of-day statement; the Worker caches it for ~8h. */
const IBKR_STALE_MS = 30 * 60_000;

export type PriceStatus = 'loading' | 'live' | 'stale' | 'error' | 'partial';

function symbolsOf(positions: Position[] | undefined, assetClass: AssetClass): string[] {
  return [...new Set((positions ?? []).filter((p) => p.assetClass === assetClass).map((p) => p.symbol))].sort();
}

function useWallets() {
  return useQuery({
    queryKey: queryKeys.wallets,
    queryFn: ({ signal }) => fetchWallets(signal),
    staleTime: WALLETS_STALE_MS,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
    // A failed fetch has no data, so the chart's observer would refetch, clear the error, and unmount.
    retryOnMount: false,
  });
}

export function useIbkrPositions() {
  return useQuery({
    queryKey: queryKeys.ibkr,
    queryFn: ({ signal }) => fetchIbkrPositions(signal),
    staleTime: IBKR_STALE_MS,
    refetchOnWindowFocus: true,
    retry: 1,
    retryOnMount: false,
  });
}

function useOkx() {
  return useQuery({
    queryKey: queryKeys.okx,
    queryFn: ({ signal }) => fetchOkx(signal),
    staleTime: WALLETS_STALE_MS,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
    retryOnMount: false,
  });
}

function usePositions() {
  const wallets = useWallets();
  const ibkr = useIbkrPositions();
  const okx = useOkx();
  const okxOn = okx.data?.configured === true;
  const sources = useMemo<Source[]>(
    () => [ibkrSource(ibkr.data), TANGEM_SOURCE, ...(okxOn ? [OKX_SOURCE] : [])],
    [ibkr.data, okxOn],
  );
  const positions = useMemo(
    () => [
      ...(ibkr.data ? mapIbkrToPositions(ibkr.data) : []),
      ...(wallets.data ? mapWalletsToPositions(wallets.data) : []),
      ...mapOkxToPositions(okx.data),
    ],
    [ibkr.data, wallets.data, okx.data],
  );
  const settled =
    (wallets.isSuccess || wallets.isError) &&
    (ibkr.isSuccess || ibkr.isError) &&
    (okx.isSuccess || okx.isError);
  return { sources, positions, wallets, ibkr, okx, settled };
}

function useStockQuotes(ids: string[], enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.quotes('stocks', ids),
    queryFn: ({ signal }) => fetchIbkrQuotes(signal),
    enabled: enabled && ids.length > 0,
    staleTime: STOCK_QUOTE_MS - 15_000,
    refetchInterval: STOCK_QUOTE_MS,
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    retry: 1,
    retryOnMount: false,
  });
}

function useCryptoQuotes(symbols: string[], enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.quotes('crypto', symbols),
    queryFn: ({ signal }) => priceSources.crypto.getQuotes(symbols, signal),
    enabled: enabled && symbols.length > 0,
    staleTime: QUOTE_REFRESH_MS - 5_000,
    refetchInterval: QUOTE_REFRESH_MS,
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    retry: 2,
    // A failed fetch has no data, so the chart's observer would refetch, clear the error, and unmount.
    retryOnMount: false,
  });
}

function joinNotes(...notes: (string | null)[]): string | null {
  const list = notes.filter((n): n is string => !!n);
  return list.length ? list.join(' · ') : null;
}

function stockIdsOf(positions: Position[]): string[] {
  return positions
    .filter((p) => p.assetClass === 'stocks')
    .map((p) => p.instrumentId ?? p.symbol)
    .sort();
}

type Book = {
  quotes: ReturnType<typeof mergeIbkrQuotes>['quotes'];
  stockPartial: boolean;
  hint: IbkrLiveQuotes['hint'] | null;
};

/**
 * Crypto from Kraken plus IBKR from `GET /ibkr/quotes`. While that feed is still
 * loading, stocks keep the statement mark (no partial flag yet) so a cold start
 * can paint the last book. A failed feed keeps the mark and flags the total partial.
 */
function useBook(
  positions: Position[],
  ibkrData: Parameters<typeof mergeIbkrQuotes>[0] | undefined,
  okxData: Parameters<typeof overlayOkxQuotes>[0],
  settled: boolean,
) {
  const cryptoSymbols = symbolsOf(positions, 'crypto');
  const stockIds = stockIdsOf(positions);
  const crypto = useCryptoQuotes(cryptoSymbols, settled);
  const stock = useStockQuotes(stockIds, settled);
  const liveFailed = stock.isError && !stock.data;
  const book = useMemo<Book>(() => {
    const merged = ibkrData ? mergeIbkrQuotes(ibkrData, stock.data, liveFailed) : { quotes: [], partial: false };
    return {
      quotes: [...overlayOkxQuotes(okxData, crypto.data?.quotes ?? []), ...merged.quotes],
      stockPartial: merged.partial,
      hint: stock.data?.hint ?? null,
    };
  }, [ibkrData, okxData, stock.data, liveFailed, crypto.data]);
  return { crypto, stock, cryptoSymbols, stockIds, ...book };
}

/**
 * Portfolio snapshot = IBKR stocks/ETFs at the latest EUR print + Tangem and OKX quantities ×
 * live Kraken prices (OKX's own EUR price when Kraken does not list the coin). Each source
 * fails on its own: a Kraken outage still shows the stocks, a Yahoo miss keeps the statement
 * mark, and the hero marks that total as partial. A later price failure keeps the previous
 * numbers (`stale`).
 */
export function usePortfolio() {
  const { sources, positions, wallets, ibkr, okx, settled } = usePositions();
  const { crypto, stock, cryptoSymbols, quotes, stockPartial, hint } = useBook(positions, ibkr.data, okx.data, settled);
  const cryptoPending = cryptoSymbols.length > 0 && !crypto.data && !crypto.isError;
  const ready = settled && !cryptoPending;
  const missingIbkr = ibkr.isError;
  const missingWallets = wallets.isError;
  const missingOkx = okx.isError || okx.data?.unreachable === true;
  const okxGap = okx.data?.configured === true && okx.data.partial === true;

  const snapshot = useMemo(() => {
    if (!ready) return undefined;
    const updatedAt =
      stock.data?.updatedAt ?? crypto.data?.updatedAt ?? okx.data?.updatedAt ?? ibkr.data?.fetchedAt ?? new Date().toISOString();
    return buildSnapshot(sources, positions, quotes, updatedAt);
  }, [ready, sources, positions, quotes, stock.data, crypto.data, okx.data, ibkr.data]);

  const cryptoGap = (snapshot?.unpriced ?? []).some((symbol) =>
    positions.some((p) => p.assetClass === 'crypto' && p.symbol === symbol),
  );
  const missingCrypto = cryptoSymbols.length > 0 && crypto.isError && !crypto.data && cryptoGap;
  const sourceGap = missingCrypto || missingIbkr || missingWallets || missingOkx;

  const failedEmpty = !!snapshot && snapshot.holdings.length === 0 && sourceGap;
  const data = snapshot && !failedEmpty ? snapshot : undefined;
  const totalNote = !data
    ? null
    : missingCrypto
      ? 'Totale parziale · prezzi crypto non disponibili'
      : missingIbkr || missingWallets || missingOkx || stockPartial || okxGap
        ? 'Totale parziale'
        : null;

  const stalePrices = (crypto.isError && !!crypto.data) || (stock.isError && !!stock.data);
  const status: PriceStatus = !ready
    ? 'loading'
    : stalePrices
      ? 'stale'
      : totalNote
        ? 'partial'
        : !data && (sourceGap || crypto.isError)
          ? 'error'
          : 'live';

  return {
    data,
    status,
    totalNote,
    /** "Mercato chiuso" or "Prezzi ritardati" when the live feed says so. */
    priceHint: hint === 'closed' ? 'Mercato chiuso' : hint === 'delayed' ? 'Prezzi ritardati' : null,
    error: crypto.error,
    walletNote: joinNotes(
      ibkrStatusNote(ibkr.data, ibkr.isError),
      walletStatusNote(wallets.data, wallets.isError),
      okxStatusNote(okx.data, okx.isError),
    ),
    /** IBKR statement date (`YYYY-MM-DD`), end-of-day values. */
    ibkrAsOf: ibkr.data?.asOf ?? null,
    /** Epoch ms of the last successful crypto or stock price fetch. */
    pricesUpdatedAt: Math.max(crypto.dataUpdatedAt || 0, stock.dataUpdatedAt || 0),
    isFetching: crypto.isFetching || stock.isFetching || wallets.isFetching || ibkr.isFetching || okx.isFetching,
    isRefetching:
      crypto.isRefetching || stock.isRefetching || wallets.isRefetching || ibkr.isRefetching || okx.isRefetching,
    refetch: () => Promise.all([wallets.refetch(), ibkr.refetch(), okx.refetch(), crypto.refetch(), stock.refetch()]),
    refetchWallets: () => Promise.all([wallets.refetch(), ibkr.refetch(), okx.refetch()]),
  };
}

/**
 * Value history for a range. Crypto, including OKX, is current quantity × Kraken OHLC.
 * IBKR stocks/ETFs are the EUR series on `GET /history` (Yahoo × ECB). When that block is
 * missing, the line stays flat at the quote (live, or the statement mark). A quoted coin
 * with no candles is flat too, so it cannot show up as a deposit. An OKX coin without
 * candles is marked partial ("Storico parziale"). `live` pins the last point to the
 * portfolio total only when that total is the same set of holdings. On 1D that pin also
 * rebases the start so the chip equals the sum of the rows' day moves. The payload keeps
 * the range it was fetched for, so a range switch does not relabel the previous series.
 */
export function useValueHistory(range: TimeRange, live?: { t: number; value: number }) {
  const { positions, ibkr, okx, settled } = usePositions();
  const { cryptoSymbols, stockIds, quotes } = useBook(positions, ibkr.data, okx.data, settled);

  const query = useQuery({
    queryKey: queryKeys.history(range, [...cryptoSymbols, ...stockIds]),
    enabled: settled,
    queryFn: async ({ signal }) => {
      try {
        const body = await priceSources.crypto.getHistory(cryptoSymbols, range, signal);
        return { range: body.range, series: body.series, ibkr: body.ibkr };
      } catch (e) {
        // Stocks-only: a worker that does not know this request yet still draws the flat marks.
        if (cryptoSymbols.length === 0) return { range, series: [] as PriceSeries[], ibkr: undefined };
        throw e;
      }
    },
    staleTime: RANGE_SPECS[range].staleMs,
    placeholderData: keepPreviousData,
    retry: 1,
  });

  const liveT = live?.t;
  const liveValue = live?.value;
  const payload = query.data;
  const data = useMemo(() => {
    if (!payload) return undefined;
    const remote = payload.ibkr;
    const stockSeries = remote && remote.series.length > 0 ? remote.series : [];
    return assembleValueHistory({
      positions,
      cryptoSeries: payload.series,
      stockSeries,
      quotes,
      range: payload.range,
      live: liveT && liveValue ? { t: liveT, value: liveValue } : undefined,
      partial: remote?.partial === true || okxHistoryPartial(positions, payload.series),
    });
  }, [payload, positions, quotes, liveT, liveValue]);

  return {
    data,
    isError: query.isError,
    isPlaceholderData: query.isPlaceholderData,
    error: query.error,
    refetch: query.refetch,
  };
}

const NEWS_STALE_MS = 5 * 60_000;

/** Headlines for one chip. The query key includes the category; focus refetches. */
export function useNews(category: NewsCategory | 'all') {
  return useQuery({
    queryKey: queryKeys.news(category),
    queryFn: ({ signal }) => newsSource.getArticles(category === 'all' ? undefined : category, signal),
    staleTime: NEWS_STALE_MS,
    refetchOnWindowFocus: true,
    placeholderData: keepPreviousData,
  });
}
