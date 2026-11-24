import { buildSnapshot } from '@/services/portfolio';
import { OKX_SOURCE } from '@/services/sources';
import {
  mapOkxToPositions,
  okxHistoryPartial,
  okxStatusNote,
  overlayOkxQuotes,
  type OkxResponse,
} from '@/services/okx';

const book: OkxResponse = {
  source: 'okx',
  configured: true,
  updatedAt: 't',
  partial: false,
  positions: [
    { symbol: 'BTC', name: 'Bitcoin', quantity: 0.5, priceEur: 50_000, valueEur: 25_000, changePct: 2 },
    { symbol: 'USDT', name: 'Tether USD', quantity: 10, priceEur: 0.9, valueEur: 9, changePct: 0.1 },
    { symbol: 'PEPE', name: 'PEPE', quantity: 4, priceEur: 0.2, valueEur: 0.8, changePct: 5 },
  ],
};

describe('OKX positions', () => {
  test('maps the book into the portfolio and ignores a missing secret', () => {
    const positions = mapOkxToPositions(book);
    expect(positions.map((p) => p.id)).toEqual(['okx-btc', 'okx-usdt', 'okx-pepe']);
    expect(positions.every((p) => p.sourceId === 'okx' && p.assetClass === 'crypto')).toBe(true);
    expect(mapOkxToPositions({ ...book, configured: false, positions: [] })).toEqual([]);
    expect(okxStatusNote(undefined, true)).toBe('OKX non raggiungibile · riprova');
    expect(okxStatusNote({ ...book, unreachable: true }, false)).toBe('OKX non raggiungibile · riprova');
    expect(okxStatusNote(book, false)).toBeNull();
  });

  test('Kraken wins except for stables, and an unlisted coin keeps the OKX price', () => {
    const quotes = overlayOkxQuotes(book, [
      { symbol: 'BTC', price: 60_000, changePct: 1 },
      { symbol: 'USDT', price: 0.92, changePct: 0 },
    ]);
    expect(quotes).toEqual([
      { symbol: 'BTC', price: 60_000, changePct: 1 },
      { symbol: 'USDT', price: 0.9, changePct: 0.1 },
      { symbol: 'PEPE', price: 0.2, changePct: 5 },
    ]);
    const snap = buildSnapshot([OKX_SOURCE], mapOkxToPositions(book), quotes, 't');
    expect(snap.totalValue).toBe(30_009.8);
    expect(snap.holdings.map((h) => h.sourceId)).toEqual(['okx', 'okx', 'okx']);
    expect(snap.dayChange).not.toBe(0);
  });

  test('missing OKX candles mark the history partial; EUR cash does not', () => {
    const positions = [
      { sourceId: 'okx', symbol: 'BTC', quantity: 1 },
      { sourceId: 'okx', symbol: 'EUR', quantity: 20 },
      { sourceId: 'tangem', symbol: 'ETH', quantity: 1 },
    ];
    expect(okxHistoryPartial(positions, [{ symbol: 'BTC', points: [{ t: 1 }] }])).toBe(false);
    expect(okxHistoryPartial(positions, [{ symbol: 'ETH', points: [{ t: 1 }] }])).toBe(true);
    expect(okxHistoryPartial([{ sourceId: 'okx', symbol: 'EUR', quantity: 5 }], [])).toBe(false);
  });
});
