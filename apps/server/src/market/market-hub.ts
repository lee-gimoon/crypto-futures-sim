import {
  SYMBOLS,
  SYMBOL_SPECS,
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
  private readonly wiredFeeds = new WeakSet<IMarketFeed>();
  private binanceStatusWired = false;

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
      this.feedSource = 'CONNECTING';
    }
  }

  private wireFeedEvents(feed: IMarketFeed): void {
    if (this.wiredFeeds.has(feed)) return;
    this.wiredFeeds.add(feed);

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
    feed.on('funding', (payload) => {
      if (this.activeFeed === feed) {
        this.emit('funding', payload);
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

  private updateLiveFeedSource(next: FeedSource, reason?: string): void {
    if (this.feedSource === next) return;
    this.feedSource = next;
    this.emit(
      'statusChange',
      reason !== undefined ? { feedSource: next, reason } : { feedSource: next },
    );
    if (next === 'BINANCE_LIVE' && this.binanceFeed) {
      for (const ticker of this.binanceFeed.getAllTickers()) {
        this.emit('ticker', ticker);
      }
    }
  }

  private async activateFallback(reason?: string): Promise<void> {
    if (
      this.feedSource === 'SIMULATED_FALLBACK' &&
      this.mockFeed &&
      this.activeFeed === this.mockFeed &&
      this.mockFeed.isConnected()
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
        const bootstrapped = this.binanceFeed.isBootstrapped();
        for (const ticker of this.binanceFeed.getAllTickers()) {
          if (
            bootstrapped ||
            ticker.markPrice !== SYMBOL_SPECS[ticker.symbol].defaultReferencePrice ||
            this.mockOptions.initialPrices?.[ticker.symbol] === undefined
          ) {
            prices[ticker.symbol] = ticker.markPrice;
          }
        }
        mock.seedPrices(prices);
      }
      await mock.start();
      if (
        !this.started ||
        (this.binanceFeed &&
          this.binanceFeed.isConnected() &&
          this.binanceFeed.isBootstrapped())
      ) {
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
    if (this.fallbackPromise) {
      await this.fallbackPromise;
    }
    if (
      !this.started ||
      !this.binanceFeed.isConnected() ||
      !this.binanceFeed.isBootstrapped()
    ) {
      return;
    }
    if (this.mockFeed) {
      await this.mockFeed.stop();
    }
    if (!this.started) {
      return;
    }
    if (
      !this.binanceFeed.isConnected() ||
      !this.binanceFeed.isBootstrapped()
    ) {
      await this.activateFallback('Binance disconnected during switch');
      return;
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
    this.activeFeed = binance;
    this.feedSource = 'CONNECTING';
    this.wireFeedEvents(binance);

    if (!this.binanceStatusWired) {
      this.binanceStatusWired = true;
      if (this.mode === 'auto') {
        binance.on('statusChange', (ev) => {
          if (!this.started) return;
          if (!ev.connected && this.activeFeed !== this.mockFeed) {
            void this.activateFallback(ev.reason);
          } else if (
            ev.connected &&
            binance.isBootstrapped() &&
            (this.activeFeed !== binance || this.feedSource !== 'BINANCE_LIVE')
          ) {
            void this.activateLive();
          }
        });
      } else {
        binance.on('statusChange', (ev) => {
          if (!this.started) return;
          if (ev.connected && binance.isConnected() && binance.isBootstrapped()) {
            this.activeFeed = binance;
            this.updateLiveFeedSource('BINANCE_LIVE');
          } else if (!ev.connected) {
            this.updateLiveFeedSource('DISCONNECTED', ev.reason);
          }
        });
      }
    }

    try {
      await binance.start();
      if (!this.started) return;
      if (binance.isConnected() && binance.isBootstrapped()) {
        if (this.mode === 'auto') {
          await this.activateLive();
        } else {
          this.activeFeed = binance;
          this.updateLiveFeedSource('BINANCE_LIVE');
        }
      } else if (this.mode === 'auto') {
        await this.activateFallback('Binance feed did not report connected');
      } else {
        this.updateLiveFeedSource('DISCONNECTED', 'Binance feed is not ready');
      }
    } catch (err) {
      if (!this.started) return;
      const reason = err instanceof Error ? err.message : 'Binance unavailable';
      if (this.mode === 'auto') {
        await this.activateFallback(reason);
      } else {
        // In 'live' mode, BinanceFeed continues exponential backoff reconnects in background.
        this.updateLiveFeedSource('DISCONNECTED', reason);
      }
    }
  }

  async stop(): Promise<void> {
    this.started = false;
    if (this.mode === 'live') {
      this.feedSource = 'DISCONNECTED';
    } else if (this.mode === 'auto' && this.binanceFeed) {
      this.activeFeed = this.binanceFeed;
      this.feedSource = 'CONNECTING';
    }
    await Promise.all([this.binanceFeed?.stop(), this.mockFeed?.stop()]);
    this.removeAllListeners();
  }

  getMode(): MarketMode {
    return this.mode;
  }

  getFeedSource(): FeedSource {
    return this.feedSource;
  }

  isReadyForTrading(): boolean {
    if (this.mode === 'mock') return true;
    if (!this.started) return false;
    if (this.mode === 'auto') {
      if (this.feedSource === 'SIMULATED_FALLBACK') {
        return Boolean(this.mockFeed?.isConnected());
      }
      if (this.feedSource === 'BINANCE_LIVE') {
        return Boolean(
          this.binanceFeed?.isConnected() && this.binanceFeed?.isBootstrapped(),
        );
      }
      return false;
    }
    return (
      this.feedSource === 'BINANCE_LIVE' &&
      Boolean(this.binanceFeed?.isConnected() && this.binanceFeed?.isBootstrapped())
    );
  }

  isLiquidationMonitoringActive(): boolean {
    if (this.mode === 'mock') return true;
    return (
      this.started &&
      this.feedSource === 'BINANCE_LIVE' &&
      Boolean(this.binanceFeed?.isConnected() && this.binanceFeed?.isBootstrapped())
    );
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

  setFundingRate(symbol: SymbolCode, fundingRate: number): void {
    if (!this.mockFeed || this.activeFeed !== this.mockFeed) {
      throw new Error('setFundingRate is only available when MockMarketFeed is active');
    }
    this.mockFeed.setFundingRate(symbol, fundingRate);
  }

  resetFundingRates(defaultRate = 0.0001): void {
    if (!this.mockFeed || this.activeFeed !== this.mockFeed) {
      throw new Error('resetFundingRates is only available when MockMarketFeed is active');
    }
    this.mockFeed.resetFundingRates(defaultRate);
  }
}
