import type {
  CandleDto,
  FeedSource,
  KlineInterval,
  MarketTickerDto,
  MarketTradeDto,
  OrderBookDto,
  SymbolCode,
  WsServerMessage,
} from '@crypto-futures-sim/shared';
import { create } from 'zustand';
import { apiClient } from '../lib/api-client';
import { wsClient, type WsConnectionStatus } from '../lib/ws-client';

export interface SelectedOrderPrice {
  symbol: SymbolCode;
  price: number;
  seq: number;
}

export interface KlineUpdateSnapshot {
  symbol: SymbolCode;
  interval: KlineInterval;
  candle: CandleDto;
}

export interface MarketState {
  activeSymbol: SymbolCode;
  activeInterval: KlineInterval;
  feedSource: FeedSource;
  wsStatus: WsConnectionStatus;
  tickers: Partial<Record<SymbolCode, MarketTickerDto>>;
  orderbook: OrderBookDto | null;
  recentTrades: MarketTradeDto[];
  candles: CandleDto[];
  lastKlineUpdate: KlineUpdateSnapshot | null;
  selectedOrderPrice: SelectedOrderPrice | null;
  isLoadingMarket: boolean;

  setWsStatus: (status: WsConnectionStatus) => void;
  setSymbol: (symbol: SymbolCode) => Promise<void>;
  setInterval: (interval: KlineInterval) => Promise<void>;
  loadInitialMarket: () => Promise<void>;
  loadSymbolData: (symbol: SymbolCode, interval: KlineInterval) => Promise<void>;
  handleWsMessage: (msg: WsServerMessage) => void;
  selectOrderBookPrice: (price: number) => void;
  resetStore: () => void;
}

let priceSelectSeq = 0;

function mergeTickers(
  current: Partial<Record<SymbolCode, MarketTickerDto>>,
  incoming: MarketTickerDto[],
): Partial<Record<SymbolCode, MarketTickerDto>> {
  const next: Partial<Record<SymbolCode, MarketTickerDto>> = { ...current };
  for (const ticker of incoming) {
    next[ticker.symbol] = ticker;
  }
  return next;
}

function mergeCandle(candles: CandleDto[], nextCandle: CandleDto): CandleDto[] {
  const last = candles[candles.length - 1];
  if (!last) {
    return [nextCandle];
  }
  if (nextCandle.time === last.time) {
    return [...candles.slice(0, -1), nextCandle];
  }
  if (nextCandle.time > last.time) {
    return [...candles, nextCandle];
  }
  return candles;
}

export const useMarketStore = create<MarketState>((set, get) => ({
  activeSymbol: 'BTCUSDT',
  activeInterval: '15m',
  feedSource: 'BINANCE_LIVE',
  wsStatus: 'disconnected',
  tickers: {},
  orderbook: null,
  recentTrades: [],
  candles: [],
  lastKlineUpdate: null,
  selectedOrderPrice: null,
  isLoadingMarket: false,

  setWsStatus(wsStatus) {
    set({ wsStatus });
  },

  async setSymbol(symbol) {
    const interval = get().activeInterval;
    set({
      activeSymbol: symbol,
      orderbook: null,
      recentTrades: [],
      candles: [],
      lastKlineUpdate: null,
      selectedOrderPrice: null,
    });
    wsClient.subscribeMarket(symbol, interval);
    await get().loadSymbolData(symbol, interval);
  },

  async setInterval(interval) {
    const symbol = get().activeSymbol;
    set({
      activeInterval: interval,
      candles: [],
      lastKlineUpdate: null,
      isLoadingMarket: true,
    });
    wsClient.subscribeMarket(symbol, interval);
    try {
      const klinesRes = await apiClient.getKlines({ symbol, interval, limit: 300 });
      if (get().activeSymbol === symbol && get().activeInterval === interval) {
        set({
          candles: klinesRes.candles,
          isLoadingMarket: false,
        });
      }
    } catch {
      if (get().activeSymbol === symbol && get().activeInterval === interval) {
        set({ isLoadingMarket: false });
      }
    }
  },

  async loadInitialMarket() {
    const { activeSymbol, activeInterval } = get();
    wsClient.subscribeMarket(activeSymbol, activeInterval);
    try {
      const symbolsRes = await apiClient.getMarketSymbols();
      set((state) => ({
        feedSource: symbolsRes.feedSource,
        tickers: mergeTickers(state.tickers, symbolsRes.symbols),
      }));
    } catch {
      // Keep existing tickers on initial error
    }
    await get().loadSymbolData(activeSymbol, activeInterval);
  },

  async loadSymbolData(symbol, interval) {
    set({ isLoadingMarket: true });
    try {
      const [klinesRes, orderbookRes, tradesRes] = await Promise.all([
        apiClient.getKlines({ symbol, interval, limit: 300 }),
        apiClient.getOrderBook({ symbol, limit: 20 }),
        apiClient.getMarketTrades({ symbol, limit: 50 }),
      ]);

      if (get().activeSymbol === symbol && get().activeInterval === interval) {
        set({
          candles: klinesRes.candles,
          orderbook: orderbookRes,
          recentTrades: tradesRes.trades.slice(0, 50),
          isLoadingMarket: false,
        });
      }
    } catch {
      if (get().activeSymbol === symbol && get().activeInterval === interval) {
        set({ isLoadingMarket: false });
      }
    }
  },

  handleWsMessage(msg) {
    const { activeSymbol, activeInterval } = get();

    switch (msg.type) {
      case 'MARKET_SNAPSHOT': {
        set((state) => {
          const nextTickers = mergeTickers(state.tickers, msg.tickers);
          const isCurrentOrderbook = msg.orderbook.symbol === state.activeSymbol;
          return {
            feedSource: msg.feedSource,
            tickers: nextTickers,
            orderbook: isCurrentOrderbook ? msg.orderbook : state.orderbook,
            recentTrades: isCurrentOrderbook
              ? msg.recentTrades.slice(0, 50)
              : state.recentTrades,
          };
        });
        break;
      }
      case 'TICKERS_UPDATE': {
        set((state) => ({
          feedSource: msg.feedSource,
          tickers: mergeTickers(state.tickers, msg.tickers),
        }));
        break;
      }
      case 'ORDERBOOK_UPDATE': {
        if (msg.orderbook.symbol === activeSymbol) {
          set({ orderbook: msg.orderbook });
        }
        break;
      }
      case 'AGG_TRADE': {
        if (msg.trade.symbol === activeSymbol) {
          set((state) => {
            const deduped = state.recentTrades.filter((t) => t.id !== msg.trade.id);
            return {
              recentTrades: [msg.trade, ...deduped].slice(0, 50),
            };
          });
        }
        break;
      }
      case 'KLINE_UPDATE': {
        if (msg.symbol === activeSymbol && msg.interval === activeInterval) {
          set((state) => ({
            lastKlineUpdate: {
              symbol: msg.symbol,
              interval: msg.interval,
              candle: msg.candle,
            },
            candles: mergeCandle(state.candles, msg.candle),
          }));
        }
        break;
      }
      default:
        break;
    }
  },

  selectOrderBookPrice(price) {
    set({
      selectedOrderPrice: {
        symbol: get().activeSymbol,
        price,
        seq: ++priceSelectSeq,
      },
    });
  },

  resetStore() {
    set({
      activeSymbol: 'BTCUSDT',
      activeInterval: '15m',
      feedSource: 'BINANCE_LIVE',
      wsStatus: 'disconnected',
      tickers: {},
      orderbook: null,
      recentTrades: [],
      candles: [],
      lastKlineUpdate: null,
      selectedOrderPrice: null,
      isLoadingMarket: false,
    });
  },
}));
