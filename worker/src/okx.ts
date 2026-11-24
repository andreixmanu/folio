import type { TtlCache } from './cache';
import type { Env } from './env';
import { fetchQuotes, type Fetcher } from './kraken';
import { normalizeSymbol, type SupportedSymbol } from './symbols';
import { fetchUsdEur } from './wallets/price';
import type { FetchImpl } from './wallets/types';

const OKX_ORIGIN = 'https://www.okx.com';
const FRESH_MS = 60_000;
const KV_TTL_SEC = 120;
const KV_KEY = 'okx:book:v1';
const TICKER_TTL_MS = 30_000;
const CALL_TIMEOUT_MS = 5_000;
/** Priced balances under this are dropped. They are not "unpriced". */
export const DUST_EUR = 0.5;

const TRADING_PATH = '/api/v5/account/balance';
const FUNDING_PATH = '/api/v5/asset/balances';
const SAVINGS_PATH = '/api/v5/finance/savings/balance';

const STABLES = new Set(['USDT', 'USDC']);

const NAMES: Record<string, string> = {
  BTC: 'Bitcoin',
  ETH: 'Ethereum',
  SOL: 'Solana',
  XRP: 'XRP',
  LTC: 'Litecoin',
  XLM: 'Stellar',
  DOGE: 'Dogecoin',
  ADA: 'Cardano',
  DOT: 'Polkadot',
  LINK: 'Chainlink',
  AVAX: 'Avalanche',
  ATOM: 'Cosmos',
  POL: 'Polygon',
  TRX: 'TRON',
  UNI: 'Uniswap',
  AAVE: 'Aave',
  NEAR: 'NEAR',
  ARB: 'Arbitrum',
  OP: 'Optimism',
  TON: 'Toncoin',
  SUI: 'Sui',
  BCH: 'Bitcoin Cash',
  USDC: 'USD Coin',
  USDT: 'Tether USD',
  EUR: 'Euro',
  USD: 'US Dollar',
};

export type OkxPosition = {
  symbol: string;
  name: string;
  quantity: number;
  priceEur: number;
  valueEur: number;
  changePct: number;
};

export type OkxBook = {
  source: 'okx';
  configured: true;
  updatedAt: string;
  /** Trading or funding failed, or a non-dust coin has no EUR price. */
  partial: boolean;
  /** All three balance endpoints failed. */
  unreachable?: boolean;
  positions: OkxPosition[];
};

type Creds = { key: string; secret: string; passphrase: string };
type Row = { ccy: string; quantity: number };
type Quote = { price: number; changePct: number };

export type OkxDeps = {
  fetch: FetchImpl;
  fetchJson: Fetcher;
  cache: TtlCache;
  now: () => number;
};

function coinName(symbol: string): string {
  return NAMES[symbol] ?? symbol;
}

function numOrNull(v: unknown): number | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  if (typeof v === 'string' && v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function asRows(body: unknown): Record<string, unknown>[] | null {
  if (!body || typeof body !== 'object') return null;
  const rec = body as Record<string, unknown>;
  if (rec.code !== '0' && rec.code !== 0) return null;
  if (!Array.isArray(rec.data)) return null;
  return rec.data.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object');
}

/** Trading equity per currency. `eq` when OKX sends it, otherwise cash. */
export function parseTrading(body: unknown): Row[] | null {
  const data = asRows(body);
  if (!data) return null;
  if (data.length === 0) return [];
  const rows: Row[] = [];
  let sawDetails = false;
  for (const account of data) {
    if (!Array.isArray(account.details)) continue;
    sawDetails = true;
    for (const raw of account.details) {
      if (!raw || typeof raw !== 'object') continue;
      const d = raw as Record<string, unknown>;
      const ccy = typeof d.ccy === 'string' ? d.ccy : '';
      const eq = numOrNull(d.eq);
      const cash = numOrNull(d.cashBal);
      rows.push({ ccy, quantity: eq ?? cash ?? 0 });
    }
  }
  return sawDetails ? rows : null;
}

export function parseFunding(body: unknown): Row[] | null {
  const data = asRows(body);
  if (!data) return null;
  return data.map((d) => ({
    ccy: typeof d.ccy === 'string' ? d.ccy : '',
    quantity: numOrNull(d.bal) ?? numOrNull(d.availBal) ?? 0,
  }));
}

/** Simple Earn flexible. `amt` is the subscribed quantity. */
export function parseSavings(body: unknown): Row[] | null {
  const data = asRows(body);
  if (!data) return null;
  return data.map((d) => ({
    ccy: typeof d.ccy === 'string' ? d.ccy : '',
    quantity: numOrNull(d.amt) ?? 0,
  }));
}

/** Sum the same currency across trading, funding and earn. Non-positive rows drop out. */
export function mergeBalances(groups: readonly (readonly Row[])[]): { symbol: string; quantity: number }[] {
  const map = new Map<string, number>();
  for (const group of groups) {
    for (const row of group) {
      const symbol = row.ccy.trim().toUpperCase();
      if (!symbol || !(row.quantity > 0)) continue;
      map.set(symbol, (map.get(symbol) ?? 0) + row.quantity);
    }
  }
  return [...map.entries()].map(([symbol, quantity]) => ({ symbol, quantity }));
}

function pct(last: number, open: number): number {
  return open > 0 ? ((last - open) / open) * 100 : 0;
}

function fxOpen(quote: Quote): number {
  const factor = 1 + quote.changePct / 100;
  return factor > 0 ? quote.price / factor : quote.price;
}

/**
 * OK-ACCESS-SIGN = base64(HMAC-SHA256(timestamp + method + requestPath + body, secret)).
 * `requestPath` includes the query string. GET uses an empty body.
 */
export async function okxSign(
  secret: string,
  timestamp: string,
  method: string,
  requestPath: string,
  body = '',
): Promise<string> {
  const prehash = `${timestamp}${method.toUpperCase()}${requestPath}${body}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(prehash));
  const bytes = new Uint8Array(sig);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

async function fetchWithTimeout(fetchImpl: FetchImpl, url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function signedGet(path: string, creds: Creds, fetchImpl: FetchImpl, nowMs: number): Promise<unknown | null> {
  const timestamp = new Date(nowMs).toISOString();
  const sign = await okxSign(creds.secret, timestamp, 'GET', path);
  try {
    const res = await fetchWithTimeout(fetchImpl, `${OKX_ORIGIN}${path}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'folio-worker/0.1',
        'OK-ACCESS-KEY': creds.key,
        'OK-ACCESS-SIGN': sign,
        'OK-ACCESS-TIMESTAMP': timestamp,
        'OK-ACCESS-PASSPHRASE': creds.passphrase,
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

type SpotTicker = { last: number; open: number };

async function fetchSpotTickers(fetchImpl: FetchImpl): Promise<Map<string, SpotTicker>> {
  const res = await fetchWithTimeout(fetchImpl, `${OKX_ORIGIN}/api/v5/market/tickers?instType=SPOT`, {
    headers: { Accept: 'application/json', 'User-Agent': 'folio-worker/0.1' },
  });
  if (!res.ok) throw new Error('okx_tickers');
  const data = asRows(await res.json());
  if (!data) throw new Error('okx_tickers');
  const map = new Map<string, SpotTicker>();
  for (const row of data) {
    const instId = typeof row.instId === 'string' ? row.instId : '';
    const last = numOrNull(row.last);
    if (!instId || last == null || !(last > 0)) continue;
    const sod = numOrNull(row.sodUtc0);
    const open24 = numOrNull(row.open24h);
    const open = sod != null && sod > 0 ? sod : open24 != null && open24 > 0 ? open24 : last;
    map.set(instId, { last, open });
  }
  return map;
}

/**
 * EUR quote per symbol.
 * Kraken EUR when the symbol is listed there. Otherwise OKX `<CCY>-EUR`, else `<CCY>-USDT`
 * converted with the Kraken EUR/USD rate. USDT and USDC use that rate directly.
 */
export async function eurQuotes(
  symbols: readonly string[],
  deps: { fetchJson: Fetcher; fetch: FetchImpl; cache: TtlCache },
): Promise<Map<string, Quote>> {
  const unique = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))];
  const out = new Map<string, Quote>();
  const krakenSymbols: SupportedSymbol[] = [];
  for (const symbol of unique) {
    if (symbol === 'EUR' || symbol === 'USD') continue;
    const n = normalizeSymbol(symbol);
    if (n && !krakenSymbols.includes(n)) krakenSymbols.push(n);
  }

  let fxPromise: Promise<Quote | null> = Promise.resolve(null);
  if (unique.some((s) => s !== 'EUR')) {
    try {
      fxPromise = deps.cache.get('ticker:EURUSD', TICKER_TTL_MS, () => fetchUsdEur(deps.fetchJson)).catch(() => null);
    } catch {
      fxPromise = Promise.resolve(null);
    }
  }

  let kraken = new Map<string, Quote>();
  if (krakenSymbols.length > 0) {
    try {
      const key = `ticker:${[...krakenSymbols].sort().join(',')}`;
      const { quotes } = await deps.cache.get(key, TICKER_TTL_MS, () => fetchQuotes(deps.fetchJson, krakenSymbols));
      kraken = new Map(quotes.map((q) => [q.symbol, { price: q.price, changePct: q.changePct }]));
    } catch {
      kraken = new Map();
    }
  }
  const fx = await fxPromise;

  const needTicker: string[] = [];
  for (const symbol of unique) {
    if (symbol === 'EUR') {
      out.set(symbol, { price: 1, changePct: 0 });
      continue;
    }
    if (symbol === 'USD' || STABLES.has(symbol)) {
      if (fx) out.set(symbol, fx);
      else {
        const viaKraken = kraken.get(symbol);
        if (viaKraken && viaKraken.price > 0) out.set(symbol, viaKraken);
      }
      continue;
    }
    const viaKraken = kraken.get(symbol);
    if (viaKraken && viaKraken.price > 0) {
      out.set(symbol, viaKraken);
      continue;
    }
    needTicker.push(symbol);
  }
  if (needTicker.length === 0) return out;

  let tickers: Map<string, SpotTicker>;
  try {
    tickers = await deps.cache.get('okx:spot-tickers', FRESH_MS, () => fetchSpotTickers(deps.fetch));
  } catch {
    return out;
  }
  for (const symbol of needTicker) {
    const eur = tickers.get(`${symbol}-EUR`);
    if (eur) {
      out.set(symbol, { price: eur.last, changePct: pct(eur.last, eur.open) });
      continue;
    }
    const usdt = tickers.get(`${symbol}-USDT`);
    if (usdt && fx) {
      const last = usdt.last * fx.price;
      const open = usdt.open * fxOpen(fx);
      out.set(symbol, { price: last, changePct: pct(last, open) });
    }
  }
  return out;
}

/** Drop dust. Coins with no EUR price are listed and left out of `positions`. */
export function toPositions(
  rows: readonly { symbol: string; quantity: number }[],
  quotes: ReadonlyMap<string, Quote>,
): { positions: OkxPosition[]; unpriced: string[] } {
  const positions: OkxPosition[] = [];
  const unpriced: string[] = [];
  for (const row of rows) {
    const quote = quotes.get(row.symbol);
    if (!quote || !(quote.price > 0)) {
      unpriced.push(row.symbol);
      continue;
    }
    const value = row.quantity * quote.price;
    if (!(value >= DUST_EUR)) continue;
    positions.push({
      symbol: row.symbol,
      name: coinName(row.symbol),
      quantity: row.quantity,
      priceEur: quote.price,
      valueEur: Math.round(value * 100) / 100,
      changePct: quote.changePct,
    });
  }
  positions.sort((a, b) => b.valueEur - a.valueEur || a.symbol.localeCompare(b.symbol));
  return { positions, unpriced };
}

function credsOf(env: Env): Creds | null {
  const key = env.OKX_API_KEY?.trim();
  const secret = env.OKX_API_SECRET?.trim();
  const passphrase = env.OKX_API_PASSPHRASE?.trim();
  if (!key || !secret || !passphrase) return null;
  return { key, secret, passphrase };
}

/** One read of each balance endpoint. A failure (permission, HTTP, timeout) does not drop the others. */
export async function loadOkxBook(creds: Creds, deps: OkxDeps): Promise<OkxBook> {
  const nowMs = deps.now();
  const [tradingBody, fundingBody, savingsBody] = await Promise.all([
    signedGet(TRADING_PATH, creds, deps.fetch, nowMs),
    signedGet(FUNDING_PATH, creds, deps.fetch, nowMs),
    signedGet(SAVINGS_PATH, creds, deps.fetch, nowMs),
  ]);
  const trading = tradingBody == null ? null : parseTrading(tradingBody);
  const funding = fundingBody == null ? null : parseFunding(fundingBody);
  const savings = savingsBody == null ? null : parseSavings(savingsBody);
  const groups = [trading, funding, savings].filter((g): g is Row[] => g != null);
  const rows = mergeBalances(groups);
  const quotes = rows.length > 0 ? await eurQuotes(rows.map((r) => r.symbol), deps) : new Map<string, Quote>();
  const { positions, unpriced } = toPositions(rows, quotes);
  // Earn is optional ("if available"). Trading or funding missing means the total can be short.
  const partial = trading == null || funding == null || unpriced.length > 0;
  const unreachable = trading == null && funding == null && savings == null;
  return {
    source: 'okx',
    configured: true,
    updatedAt: new Date(deps.now()).toISOString(),
    partial,
    ...(unreachable ? { unreachable: true } : {}),
    positions,
  };
}

type Stored = { at: number; book: OkxBook };

function kvOf(env: Env): KVNamespace | undefined {
  const kv = env.XAI_AUTH;
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') return undefined;
  return kv;
}

async function readStored(kv: KVNamespace | undefined): Promise<Stored | null> {
  if (!kv) return null;
  try {
    const raw = await kv.get(KV_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Stored;
    if (!parsed || typeof parsed.at !== 'number' || parsed.book?.source !== 'okx' || !Array.isArray(parsed.book.positions)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

let inflight: Promise<OkxBook> | null = null;

/**
 * Cached OKX book. `null` when the three secrets are unset (the source is absent).
 * Secrets are never logged or written to KV.
 */
export async function getOkxBook(env: Env, deps: OkxDeps): Promise<OkxBook | null> {
  const creds = credsOf(env);
  if (!creds) return null;
  const kv = kvOf(env);
  const cached = await readStored(kv);
  if (cached && deps.now() - cached.at < FRESH_MS && !cached.book.unreachable) return cached.book;

  if (!inflight) {
    inflight = loadOkxBook(creds, deps).finally(() => {
      inflight = null;
    });
  }
  const book = await inflight;
  if (kv && !book.unreachable) {
    await kv
      .put(KV_KEY, JSON.stringify({ at: deps.now(), book } satisfies Stored), { expirationTtl: KV_TTL_SEC })
      .catch(() => undefined);
  }
  return book;
}
