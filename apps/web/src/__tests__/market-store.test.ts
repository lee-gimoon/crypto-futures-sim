import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CandleDto,
  MarketTickerDto,
  MarketTradeDto,
  OrderBookDto,
  SymbolCode,
} from '@crypto-futures-sim/shared';
import { ApiError, apiClient } from '../lib/api-client';
import { wsClient } from '../lib/ws-client';
import { useMarketStore } from '../stores/market-store';

function bar(time: number, close = 100): CandleDto {
  return { time, open: 100, high: 110, low: 90, close, volume: 1 };
}

function book(symbol: SymbolCode, ts = 1): OrderBookDto {
  return { symbol, bids: [[99, 1]], asks: [[101, 1]], ts };
}

function trade(id: string, symbol: SymbolCode = 'BTCUSDT'): MarketTradeDto {
  return { id, symbol, price: 100, quantity: 1, isBuyerMaker: false, time: 1 };
}

function ticker(symbol: SymbolCode, lastPrice: number): MarketTickerDto {
  return {
    symbol,
    lastPrice,
    markPrice: lastPrice,
    indexPrice: lastPrice,
    priceChange24h: 0,
    priceChangePercent24h: 0,
    high24h: lastPrice,
    low24h: lastPrice,
    volume24h: 1,
    quoteVolume24h: 1,
    fundingRate: 0.0001,
    nextFundingTime: 1,
    ts: 1,
  };
}

describe('useMarketStore', () => {
  const store = () => useMarketStore.getState();

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(wsClient, 'subscribeMarket').mockImplementation(() => undefined);
    store().resetStore();
  });

  it('applies snapshots and updates only to the symbol on screen', () => {
    store().handleWsMessage({
      type: 'MARKET_SNAPSHOT',
      feedSource: 'SIMULATED_FALLBACK',
      tickers: [ticker('BTCUSDT', 100), ticker('ETHUSDT', 10)],
      orderbook: book('BTCUSDT'),
      recentTrades: [trade('t1')],
    });
    expect(store().feedSource).toBe('SIMULATED_FALLBACK');
    expect(store().recentTrades).toHaveLength(1);

    // A late snapshot of the previous symbol updates tickers but not the panels.
    store().handleWsMessage({
      type: 'MARKET_SNAPSHOT',
      feedSource: 'BINANCE_LIVE',
      tickers: [ticker('ETHUSDT', 11)],
      orderbook: book('ETHUSDT', 2),
      recentTrades: [],
    });
    store().handleWsMessage({ type: 'ORDERBOOK_UPDATE', orderbook: book('ETHUSDT', 3) });
    store().handleWsMessage({ type: 'AGG_TRADE', trade: trade('e1', 'ETHUSDT') });
    expect(store().orderbook?.symbol).toBe('BTCUSDT');
    expect(store().recentTrades.map((t) => t.id)).toEqual(['t1']);
    expect(store().tickers.ETHUSDT?.lastPrice).toBe(11);
    expect(store().tickers.BTCUSDT?.lastPrice).toBe(100);

    store().handleWsMessage({ type: 'ORDERBOOK_UPDATE', orderbook: book('BTCUSDT', 4) });
    store().handleWsMessage({ type: 'AGG_TRADE', trade: trade('t2') });
    store().handleWsMessage({ type: 'AGG_TRADE', trade: trade('t2') });
    store().handleWsMessage({
      type: 'TICKERS_UPDATE',
      feedSource: 'BINANCE_LIVE',
      tickers: [ticker('BTCUSDT', 101)],
    });
    expect(store().orderbook?.ts).toBe(4);
    expect(store().recentTrades.map((t) => t.id)).toEqual(['t2', 't1']);
    expect(store().tickers.BTCUSDT?.lastPrice).toBe(101);
  });

  it('merges live candles in time order for the open chart only', () => {
    const kline = (candle: CandleDto, interval: '15m' | '1h' = '15m') =>
      store().handleWsMessage({
        type: 'KLINE_UPDATE',
        symbol: 'BTCUSDT',
        interval,
        candle,
      });
    kline(bar(900));
    kline(bar(900, 105));
    kline(bar(1800));
    kline(bar(900, 1));
    kline(bar(3600), '1h');
    expect(store().candles.map((c) => [c.time, c.close])).toEqual([
      [900, 105],
      [1800, 100],
    ]);
  });

  it('ignores candles of a chart the user has already left', async () => {
    const pending = new Map<string, () => void>();
    vi.spyOn(apiClient, 'getKlines').mockImplementation(
      ({ symbol, interval = '15m' }) =>
        new Promise((resolve) => {
          pending.set(interval, () =>
            resolve({ symbol, interval, candles: [bar(interval === '1h' ? 3600 : 60)] }),
          );
        }),
    );
    const hour = store().setInterval('1h');
    const minute = store().setInterval('1m');
    pending.get('1m')?.();
    await minute;
    pending.get('1h')?.();
    await hour;
    expect(store().candles.map((c) => c.time)).toEqual([60]);
    expect(store().isLoadingMarket).toBe(false);

    const reload = store().refreshCandles();
    store().resetStore();
    pending.get('1m')?.();
    await expect(reload).resolves.toBe(true);
    expect(store().candles).toEqual([]);
  });

  it('does not clear the chart when a reload fails or comes back empty', async () => {
    useMarketStore.setState({ candles: [bar(900)] });
    const getKlines = vi
      .spyOn(apiClient, 'getKlines')
      .mockResolvedValueOnce({ symbol: 'BTCUSDT', interval: '15m', candles: [] });
    await expect(store().refreshCandles()).resolves.toBe(false);
    getKlines.mockRejectedValueOnce(new ApiError(502, 'INTERNAL_ERROR', 'Bad Gateway'));
    await expect(store().refreshCandles()).resolves.toBe(false);
    expect(store().candles).toHaveLength(1);
  });

  it('loads a new symbol and stops the spinner when loading fails', async () => {
    vi.spyOn(apiClient, 'getMarketSymbols').mockRejectedValue(new Error('down'));
    const getKlines = vi
      .spyOn(apiClient, 'getKlines')
      .mockResolvedValue({ symbol: 'ETHUSDT', interval: '15m', candles: [bar(900)] });
    vi.spyOn(apiClient, 'getOrderBook').mockResolvedValue(book('ETHUSDT'));
    vi.spyOn(apiClient, 'getMarketTrades').mockResolvedValue({
      symbol: 'ETHUSDT',
      trades: [trade('e1', 'ETHUSDT')],
    });
    await store().setSymbol('ETHUSDT');
    expect(store()).toMatchObject({ activeSymbol: 'ETHUSDT', isLoadingMarket: false });
    expect(store().candles).toHaveLength(1);
    store().selectOrderBookPrice(99);
    expect(store().selectedOrderPrice).toMatchObject({ symbol: 'ETHUSDT', price: 99 });

    getKlines.mockRejectedValue(new Error('down'));
    await store().loadInitialMarket();
    expect(store().isLoadingMarket).toBe(false);
    expect(store().candles).toHaveLength(1);
    await store().setInterval('1h');
    expect(store().isLoadingMarket).toBe(false);
  });
});
