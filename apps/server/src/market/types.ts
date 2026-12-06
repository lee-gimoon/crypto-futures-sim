import type {
  CandleDto,
  FeedSource,
  KlineInterval,
  MarketTickerDto,
  MarketTradeDto,
  OrderBookDto,
  SymbolCode,
} from '@crypto-futures-sim/shared';

export const MAX_ORDERBOOK_LEVELS = 50;
export const MAX_RECENT_TRADES = 100;
export const MAX_KLINES_CACHE = 500;

export interface MarketTickEvent {
  symbol: SymbolCode;
  markPrice: number;
  lastPrice: number;
  indexPrice: number;
  ts: number;
}

export interface MarketKlineEvent {
  symbol: SymbolCode;
  interval: KlineInterval;
  candle: CandleDto;
}

export interface MarketFundingEvent {
  symbol: SymbolCode;
  fundingTime: number;
  fundingRate: number;
  markPrice: number;
}

export interface FeedStatusChangeEvent {
  connected: boolean;
  reason?: string;
}

export interface MarketHubStatusChangeEvent {
  feedSource: FeedSource;
  reason?: string;
}

export interface MarketFeedEventMap {
  tick: MarketTickEvent;
  ticker: MarketTickerDto;
  orderbook: OrderBookDto;
  trade: MarketTradeDto;
  kline: MarketKlineEvent;
  funding: MarketFundingEvent;
  statusChange: FeedStatusChangeEvent;
}

export interface MarketHubEventMap {
  tick: MarketTickEvent;
  ticker: MarketTickerDto;
  orderbook: OrderBookDto;
  trade: MarketTradeDto;
  kline: MarketKlineEvent;
  funding: MarketFundingEvent;
  statusChange: MarketHubStatusChangeEvent;
}

export interface MarketStateCache {
  tickers: Record<SymbolCode, MarketTickerDto>;
  orderbooks: Record<SymbolCode, OrderBookDto>;
  recentTrades: Record<SymbolCode, MarketTradeDto[]>;
  klines: Record<SymbolCode, Record<KlineInterval, CandleDto[]>>;
}

export class TypedEventEmitter<Events extends object> {
  private readonly listeners = new Map<
    keyof Events,
    Set<(payload: never) => void>
  >();

  on<K extends keyof Events>(
    event: K,
    listener: (payload: Events[K]) => void,
  ): this {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as (payload: never) => void);
    return this;
  }

  off<K extends keyof Events>(
    event: K,
    listener: (payload: Events[K]) => void,
  ): this {
    const set = this.listeners.get(event);
    if (set) {
      set.delete(listener as (payload: never) => void);
    }
    return this;
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      (listener as (payload: Events[K]) => void)(payload);
    }
  }

  removeAllListeners(): void {
    this.listeners.clear();
  }
}

export interface IMarketFeed {
  readonly name: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  isConnected(): boolean;
  getState(): MarketStateCache;
  getTicker(symbol: SymbolCode): MarketTickerDto;
  getAllTickers(): MarketTickerDto[];
  getOrderBook(symbol: SymbolCode, limit?: number): OrderBookDto;
  getRecentTrades(symbol: SymbolCode, limit?: number): MarketTradeDto[];
  getKlines(symbol: SymbolCode, interval: KlineInterval, limit?: number): CandleDto[];
  on<K extends keyof MarketFeedEventMap>(
    event: K,
    listener: (payload: MarketFeedEventMap[K]) => void,
  ): this;
  off<K extends keyof MarketFeedEventMap>(
    event: K,
    listener: (payload: MarketFeedEventMap[K]) => void,
  ): this;
}

export function getNextFundingTimeMs(nowMs = Date.now()): number {
  const eightHoursMs = 8 * 60 * 60 * 1000;
  return Math.ceil((nowMs + 1) / eightHoursMs) * eightHoursMs;
}
