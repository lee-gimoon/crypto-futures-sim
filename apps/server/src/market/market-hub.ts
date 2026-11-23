import {
  SYMBOLS,
  type CandleDto,
  type FeedSource,
  type KlineInterval,
  type MarketTickerDto,
  type MarketTradeDto,
  type OrderBookDto,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import { BinanceFeed, type BinanceFeedOptions } from './binance-feed.js';
import { MockMarketFeed, type MockMarketFeedOptions } from './mock-feed.js';
import {
  TypedEventEmitter,
  type IMarketFeed,
  type MarketHubEventMap,
} from './types.js';

export type MarketMode = 'auto' | 'live' | 'mock';

export interface MarketHubOptions {
  mode: MarketMode;
  mockOptions?: MockMarketFeedOptions;
  binanceOptions?: BinanceFeedOptions;
}

export class MarketHub extends TypedEventEmitter<MarketHubEventMap> {
  private readonly mode: MarketMode;
  private readonly mockOptions: MockMarketFeedOptions;
  private readonly binanceOptions: BinanceFeedOptions;

  private feedSource: FeedSource;
  private activeFeed: IMarketFeed;
  private binanceFeed: BinanceFeed | null = null;
  private mockFeed: MockMarketFeed | null = null;
  private started = false;
  private fallbackPromise: Promise<void> | null = null;

  constructor(options: MarketHubOptions) {
    super();
    this.mode = options.mode;
    this.mockOptions = options.mockOptions ?? {};
    this.binanceOptions = options.binanceOptions ?? {};

    if (this.mode === 'mock') {
      this.mockFeed = new MockMarketFeed(this.mockOptions);
      this.activeFeed = this.mockFeed;
      this.feedSource = 'SIMULATED_FALLBACK';
    } else {
      this.binanceFeed = new BinanceFeed(this.binanceOptions);
      this.activeFeed = this.binanceFeed;
      this.feedSource = 'BINANCE_LIVE';
    }
  }

  private wireFeedEvents(feed: IMarketFeed): void {
    feed.on('tick', (payload) => {
      if (
        this.activeFeed === feed &&
        Number.isFinite(payload.markPrice) &&
        payload.markPrice > 0
      ) {
        this.emit('tick', payload);
      }
    });
    feed.on('ticker', (payload) => {
      if (this.activeFeed === feed) {
        this.emit('ticker', payload);
      }
    });
    feed.on('orderbook', (payload) => {
      if (this.activeFeed === feed) {
        this.emit('orderbook', payload);
      }
    });
    feed.on('trade', (payload) => {
      if (this.activeFeed === feed) {
        this.emit('trade', payload);
      }
    });
    feed.on('kline', (payload) => {
      if (this.activeFeed === feed) {
        this.emit('kline', payload);
      }
    });
  }

  private ensureMockFeed(): MockMarketFeed {
    if (!this.mockFeed) {
      this.mockFeed = new MockMarketFeed(this.mockOptions);
      this.wireFeedEvents(this.mockFeed);
    }
    return this.mockFeed;
  }

  private async activateFallback(reason?: string): Promise<void> {
    if (
      this.feedSource === 'SIMULATED_FALLBACK' &&
      this.mockFeed &&
      this.activeFeed === this.mockFeed
    ) {
      return;
    }
    if (this.fallbackPromise) {
      return this.fallbackPromise;
    }

    const promise = (async () => {
      const mock = this.ensureMockFeed();
      if (this.binanceFeed) {
        const prices: Partial<Record<SymbolCode, number>> = {};
        for (const ticker of this.binanceFeed.getAllTickers()) {
          prices[ticker.symbol] = ticker.markPrice;
        }
        mock.seedPrices(prices);
      }
      await mock.start();
      if (!this.started) {
        await mock.stop();
        return;
      }
      const changed =
        this.feedSource !== 'SIMULATED_FALLBACK' || this.activeFeed !== mock;
      this.activeFeed = mock;
      this.feedSource = 'SIMULATED_FALLBACK';
      if (changed) {
        this.emit('statusChange', { feedSource: 'SIMULATED_FALLBACK', reason });
        for (const ticker of mock.getAllTickers()) {
          this.emit('ticker', ticker);
        }
      }
    })();

    this.fallbackPromise = promise;
    try {
      await promise;
    } finally {
      if (this.fallbackPromise === promise) {
        this.fallbackPromise = null;
      }
    }
  }

  private async activateLive(): Promise<void> {
    if (!this.binanceFeed) return;
    if (this.mockFeed) {
      await this.mockFeed.stop();
    }
    const changed =
      this.feedSource !== 'BINANCE_LIVE' || this.activeFeed !== this.binanceFeed;
    this.activeFeed = this.binanceFeed;
    this.feedSource = 'BINANCE_LIVE';
    if (changed) {
      this.emit('statusChange', { feedSource: 'BINANCE_LIVE' });
      for (const ticker of this.binanceFeed.getAllTickers()) {
        this.emit('ticker', ticker);
      }
    }
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    if (this.mode === 'mock') {
      const mock = this.ensureMockFeed();
      this.wireFeedEvents(mock);
      await mock.start();
      this.activeFeed = mock;
      this.feedSource = 'SIMULATED_FALLBACK';
      return;
    }

    const binance = this.binanceFeed!;
    this.wireFeedEvents(binance);

    if (this.mode === 'auto') {
      binance.on('statusChange', (ev) => {
        if (!this.started) return;
        if (!ev.connected && this.activeFeed !== this.mockFeed) {
          void this.activateFallback(ev.reason);
        } else if (ev.connected && this.activeFeed !== binance) {
          void this.activateLive();
        }
      });
    }

    try {
      await binance.start();
      if (binance.isConnected()) {
        this.activeFeed = binance;
        this.feedSource = 'BINANCE_LIVE';
      } else if (this.mode === 'auto') {
        await this.activateFallback('Binance feed did not report connected');
      }
    } catch (err) {
      if (this.mode === 'auto') {
        const reason = err instanceof Error ? err.message : 'Binance unavailable';
        await this.activateFallback(reason);
      }
      // In 'live' mode, BinanceFeed continues exponential backoff reconnects in background.
    }
  }

  async stop(): Promise<void> {
    this.started = false;
    await Promise.all([this.binanceFeed?.stop(), this.mockFeed?.stop()]);
    this.removeAllListeners();
  }

  getFeedSource(): FeedSource {
    return this.feedSource;
  }

  getMockFeed(): MockMarketFeed | null {
    return this.mockFeed;
  }

  getMarkPrice(symbol: SymbolCode): number {
    return this.activeFeed.getTicker(symbol).markPrice;
  }

  getMarkPrices(): Record<SymbolCode, number> {
    const prices = {} as Record<SymbolCode, number>;
    for (const symbol of SYMBOLS) {
      prices[symbol] = this.activeFeed.getTicker(symbol).markPrice;
    }
    return prices;
  }

  getTicker(symbol: SymbolCode): MarketTickerDto {
    return this.activeFeed.getTicker(symbol);
  }

  getAllTickers(): MarketTickerDto[] {
    return this.activeFeed.getAllTickers();
  }

  getOrderBook(symbol: SymbolCode, limit = 20): OrderBookDto {
    return this.activeFeed.getOrderBook(symbol, limit);
  }

  getRecentTrades(symbol: SymbolCode, limit = 50): MarketTradeDto[] {
    return this.activeFeed.getRecentTrades(symbol, limit);
  }

  async getKlines(
    symbol: SymbolCode,
    interval: KlineInterval,
    limit = 300,
  ): Promise<CandleDto[]> {
    if (this.binanceFeed && this.activeFeed === this.binanceFeed) {
      const cached = this.binanceFeed.getKlines(symbol, interval, limit);
      if (cached.length >= limit) {
        return cached;
      }
      return this.binanceFeed.fetchKlines(symbol, interval, limit);
    }
    return this.activeFeed.getKlines(symbol, interval, limit);
  }

  setPrice(symbol: SymbolCode, price: number): void {
    if (!this.mockFeed || this.activeFeed !== this.mockFeed) {
      throw new Error('setPrice is only available when MockMarketFeed is active');
    }
    this.mockFeed.setPrice(symbol, price);
  }
}
