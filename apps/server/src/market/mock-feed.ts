import {
  KLINE_INTERVALS,
  KLINE_INTERVAL_SECONDS,
  SYMBOLS,
  SYMBOL_SPECS,
  roundPrice,
  roundQuantity,
  roundToDecimals,
  type CandleDto,
  type KlineInterval,
  type MarketTickerDto,
  type MarketTradeDto,
  type OrderBookDto,
  type OrderBookLevel,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import {
  MAX_KLINES_CACHE,
  MAX_ORDERBOOK_LEVELS,
  MAX_RECENT_TRADES,
  TypedEventEmitter,
  getNextFundingTimeMs,
  type IMarketFeed,
  type MarketFeedEventMap,
  type MarketStateCache,
} from './types.js';

export interface MockMarketFeedOptions {
  tickIntervalMs?: number;
  autoTick?: boolean;
  initialPrices?: Partial<Record<SymbolCode, number>>;
  seed?: number;
}

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class MockMarketFeed
  extends TypedEventEmitter<MarketFeedEventMap>
  implements IMarketFeed
{
  public readonly name = 'mock';
  private readonly tickIntervalMs: number;
  private autoTick: boolean;
  private readonly nextRandom: () => number;
  private connected = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private tradeSeq = 1;
  private anchorPrices: Record<SymbolCode, number>;
  private open24h: Record<SymbolCode, number>;
  private cache: MarketStateCache;

  constructor(options: MockMarketFeedOptions = {}) {
    super();
    this.tickIntervalMs = options.tickIntervalMs ?? 1000;
    this.autoTick = options.autoTick ?? true;
    this.nextRandom =
      options.seed !== undefined ? createSeededRandom(options.seed) : Math.random;
    const initialPrices = this.resolveInitialPrices(options.initialPrices);
    this.anchorPrices = { ...initialPrices };
    this.open24h = {
      BTCUSDT: Math.max(
        SYMBOL_SPECS.BTCUSDT.tickSize,
        roundPrice('BTCUSDT', initialPrices.BTCUSDT * 0.992),
      ),
      ETHUSDT: Math.max(
        SYMBOL_SPECS.ETHUSDT.tickSize,
        roundPrice('ETHUSDT', initialPrices.ETHUSDT * 0.992),
      ),
      SOLUSDT: Math.max(
        SYMBOL_SPECS.SOLUSDT.tickSize,
        roundPrice('SOLUSDT', initialPrices.SOLUSDT * 0.992),
      ),
    };
    this.cache = this.createInitialCache(initialPrices);
  }

  private resolveInitialPrices(
    overrides?: Partial<Record<SymbolCode, number>>,
  ): Record<SymbolCode, number> {
    const pick = (sym: SymbolCode): number => {
      const candidate = overrides?.[sym];
      return typeof candidate === 'number' &&
        Number.isFinite(candidate) &&
        candidate > 0
        ? candidate
        : SYMBOL_SPECS[sym].defaultReferencePrice;
    };
    return {
      BTCUSDT: pick('BTCUSDT'),
      ETHUSDT: pick('ETHUSDT'),
      SOLUSDT: pick('SOLUSDT'),
    };
  }

  private initializeSymbolCache(
    symbol: SymbolCode,
    rawPrice: number,
    nowMs: number,
    nowSec: number,
    nextFunding: number,
  ): {
    ticker: MarketTickerDto;
    orderbook: OrderBookDto;
    trades: MarketTradeDto[];
    klines: Record<KlineInterval, CandleDto[]>;
  } {
    const spec = SYMBOL_SPECS[symbol];
    const price = Math.max(spec.tickSize, roundPrice(symbol, rawPrice));
    const open = Math.max(spec.tickSize, roundPrice(symbol, price * 0.992));
    this.anchorPrices[symbol] = price;
    this.open24h[symbol] = open;

    const change = roundToDecimals(price - open, spec.priceDecimals);
    const changePct = open > 0 ? roundToDecimals((change / open) * 100, 2) : 0;

    const ticker: MarketTickerDto = {
      symbol,
      lastPrice: price,
      markPrice: price,
      indexPrice: price,
      priceChange24h: change,
      priceChangePercent24h: changePct,
      high24h: roundPrice(symbol, Math.max(price * 1.015, open * 1.01)),
      low24h: Math.max(
        spec.tickSize,
        roundPrice(symbol, Math.min(price * 0.985, open * 0.99)),
      ),
      volume24h: symbol === 'BTCUSDT' ? 24500 : symbol === 'ETHUSDT' ? 185000 : 1420000,
      quoteVolume24h:
        (symbol === 'BTCUSDT' ? 24500 : symbol === 'ETHUSDT' ? 185000 : 1420000) *
        price,
      fundingRate: 0.0001,
      nextFundingTime: nextFunding,
      ts: nowMs,
    };

    const orderbook = this.buildOrderBook(symbol, price, nowMs);
    const trades = this.buildInitialTrades(symbol, price, nowMs);

    const klines = {} as Record<KlineInterval, CandleDto[]>;
    for (const interval of KLINE_INTERVALS) {
      klines[interval] = this.buildInitialKlines(symbol, interval, price, nowSec);
    }

    return { ticker, orderbook, trades, klines };
  }

  private createInitialCache(
    prices: Record<SymbolCode, number>,
  ): MarketStateCache {
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const nextFunding = getNextFundingTimeMs(nowMs);

    const tickers = {} as Record<SymbolCode, MarketTickerDto>;
    const orderbooks = {} as Record<SymbolCode, OrderBookDto>;
    const recentTrades = {} as Record<SymbolCode, MarketTradeDto[]>;
    const klines = {} as Record<SymbolCode, Record<KlineInterval, CandleDto[]>>;

    for (const symbol of SYMBOLS) {
      const initialized = this.initializeSymbolCache(
        symbol,
        prices[symbol],
        nowMs,
        nowSec,
        nextFunding,
      );
      tickers[symbol] = initialized.ticker;
      orderbooks[symbol] = initialized.orderbook;
      recentTrades[symbol] = initialized.trades;
      klines[symbol] = initialized.klines;
    }

    return { tickers, orderbooks, recentTrades, klines };
  }

  private buildOrderBook(
    symbol: SymbolCode,
    midPrice: number,
    ts: number,
  ): OrderBookDto {
    const spec = SYMBOL_SPECS[symbol];
    const bids: OrderBookLevel[] = [];
    const asks: OrderBookLevel[] = [];

    for (let i = 0; i < 20; i++) {
      const bidPrice = Math.max(
        spec.tickSize,
        roundPrice(symbol, midPrice - (i + 1) * spec.tickSize),
      );
      const askPrice = roundPrice(symbol, midPrice + (i + 1) * spec.tickSize);
      const bidQty = roundQuantity(symbol, spec.stepSize * (8 + ((i * 5) % 19)));
      const askQty = roundQuantity(symbol, spec.stepSize * (7 + ((i * 7) % 17)));
      bids.push([bidPrice, bidQty]);
      asks.push([askPrice, askQty]);
    }

    return { symbol, bids, asks, ts };
  }

  private buildInitialTrades(
    symbol: SymbolCode,
    basePrice: number,
    nowMs: number,
  ): MarketTradeDto[] {
    const spec = SYMBOL_SPECS[symbol];
    const trades: MarketTradeDto[] = [];
    for (let i = 0; i < 50; i++) {
      const offset = ((i % 5) - 2) * spec.tickSize;
      const price = Math.max(spec.tickSize, roundPrice(symbol, basePrice + offset));
      const qty = roundQuantity(symbol, spec.stepSize * (3 + (i % 11) * 2));
      trades.push({
        id: `mock-${symbol}-${this.tradeSeq++}`,
        symbol,
        price,
        quantity: qty,
        isBuyerMaker: i % 2 === 0,
        time: nowMs - i * 1500,
      });
    }
    return trades;
  }

  private buildInitialKlines(
    symbol: SymbolCode,
    interval: KlineInterval,
    currentPrice: number,
    nowSec: number,
  ): CandleDto[] {
    const sec = KLINE_INTERVAL_SECONDS[interval];
    const currentBucket = Math.floor(nowSec / sec) * sec;
    const candles: CandleDto[] = [];
    const total = 300;
    let prevClose = roundPrice(symbol, currentPrice * 0.985);

    for (let idx = total - 1; idx >= 0; idx--) {
      const time = currentBucket - idx * sec;
      const wave = Math.sin(idx * 0.23) * 0.004 + Math.cos(idx * 0.11) * 0.0025;
      const open = idx === total - 1 ? prevClose : prevClose;
      const targetClose =
        idx === 0
          ? currentPrice
          : Math.max(
              SYMBOL_SPECS[symbol].tickSize,
              roundPrice(symbol, currentPrice * (0.992 + wave + (total - idx) * 0.000025)),
            );
      const spread = Math.max(SYMBOL_SPECS[symbol].tickSize, currentPrice * 0.002);
      const high = roundPrice(symbol, Math.max(open, targetClose) + spread * 0.6);
      const low = Math.max(
        SYMBOL_SPECS[symbol].tickSize,
        roundPrice(symbol, Math.min(open, targetClose) - spread * 0.6),
      );
      const volume = roundToDecimals(120 + ((idx * 37) % 240), 2);
      candles.push({
        time,
        open,
        high,
        low,
        close: targetClose,
        volume,
      });
      prevClose = targetClose;
    }

    return candles;
  }

  async start(): Promise<void> {
    if (this.connected) return;
    this.connected = true;
    this.emit('statusChange', { connected: true });
    if (this.autoTick && !this.timer) {
      this.startTimer();
    }
  }

  async stop(): Promise<void> {
    this.stopTimer();
    if (this.connected) {
      this.connected = false;
      this.emit('statusChange', { connected: false, reason: 'stopped' });
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  setAutoTick(enabled: boolean): void {
    this.autoTick = enabled;
    if (enabled && this.connected && !this.timer) {
      this.startTimer();
    } else if (!enabled) {
      this.stopTimer();
    }
  }

  seedPrices(prices: Partial<Record<SymbolCode, number>>): void {
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const nextFunding = getNextFundingTimeMs(nowMs);

    for (const symbol of SYMBOLS) {
      const next = prices[symbol];
      if (typeof next === 'number' && Number.isFinite(next) && next > 0) {
        const initialized = this.initializeSymbolCache(
          symbol,
          next,
          nowMs,
          nowSec,
          nextFunding,
        );
        this.cache.tickers[symbol] = initialized.ticker;
        this.cache.orderbooks[symbol] = initialized.orderbook;
        this.cache.recentTrades[symbol] = initialized.trades;
        this.cache.klines[symbol] = initialized.klines;
      }
    }
  }

  setPrice(symbol: SymbolCode, price: number): void {
    if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
      throw new Error(`Invalid price for ${symbol}: ${String(price)}`);
    }
    this.applyPriceUpdate(symbol, price, { emitTrade: true, emitEvents: true });
  }

  setFundingRate(symbol: SymbolCode, fundingRate: number): void {
    if (typeof fundingRate !== 'number' || !Number.isFinite(fundingRate)) {
      throw new Error(`Invalid fundingRate for ${symbol}: ${String(fundingRate)}`);
    }
    const prev = this.cache.tickers[symbol];
    const updated: MarketTickerDto = {
      ...prev,
      fundingRate: fundingRate === 0 ? 0 : fundingRate,
      ts: Date.now(),
    };
    this.cache.tickers[symbol] = updated;
    this.emit('ticker', updated);
  }

  resetFundingRates(defaultRate = 0.0001): void {
    for (const symbol of SYMBOLS) {
      this.setFundingRate(symbol, defaultRate);
    }
  }

  private startTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.stepSimulation();
    }, this.tickIntervalMs);
    this.timer.unref?.();
  }

  private stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private stepSimulation(): void {
    for (const symbol of SYMBOLS) {
      const current = this.cache.tickers[symbol].markPrice;
      const ref = this.anchorPrices[symbol];
      const drift = (ref - current) / ref;
      const boundedDrift = Math.max(-0.05, Math.min(0.05, drift * 0.03));
      const shock = (this.nextRandom() - 0.5) * 0.0014;
      const nextRaw = current * (1 + shock + boundedDrift);
      this.applyPriceUpdate(symbol, nextRaw, { emitTrade: true, emitEvents: true });
    }
  }

  private applyPriceUpdate(
    symbol: SymbolCode,
    rawPrice: number,
    opts: { emitTrade: boolean; emitEvents: boolean },
  ): void {
    const spec = SYMBOL_SPECS[symbol];
    const normalized = Math.max(spec.tickSize, roundPrice(symbol, rawPrice));
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);

    const prevTicker = this.cache.tickers[symbol];
    const open = this.open24h[symbol];
    const priceChange24h = roundToDecimals(normalized - open, spec.priceDecimals);
    const priceChangePercent24h =
      open > 0 ? roundToDecimals((priceChange24h / open) * 100, 2) : 0;

    const tradeQty = roundQuantity(
      symbol,
      spec.stepSize * (2 + (this.tradeSeq % 9) * 2),
    );

    const nextFundingTime = getNextFundingTimeMs(nowMs);
    const nextTicker: MarketTickerDto = {
      ...prevTicker,
      lastPrice: normalized,
      markPrice: normalized,
      indexPrice: normalized,
      priceChange24h,
      priceChangePercent24h,
      high24h: Math.max(prevTicker.high24h, normalized),
      low24h: Math.min(prevTicker.low24h, normalized),
      volume24h: roundToDecimals(prevTicker.volume24h + tradeQty, spec.qtyDecimals),
      quoteVolume24h: roundToDecimals(
        prevTicker.quoteVolume24h + tradeQty * normalized,
        2,
      ),
      nextFundingTime,
      ts: nowMs,
    };
    this.cache.tickers[symbol] = nextTicker;

    const nextBook = this.buildOrderBook(symbol, normalized, nowMs);
    this.cache.orderbooks[symbol] = nextBook;

    let createdTrade: MarketTradeDto | null = null;
    if (opts.emitTrade) {
      createdTrade = {
        id: `mock-${symbol}-${this.tradeSeq++}`,
        symbol,
        price: normalized,
        quantity: tradeQty,
        isBuyerMaker: normalized < prevTicker.lastPrice,
        time: nowMs,
      };
      const trades = this.cache.recentTrades[symbol];
      trades.unshift(createdTrade);
      if (trades.length > MAX_RECENT_TRADES) {
        trades.length = MAX_RECENT_TRADES;
      }
    }

    const updatedKlines: Array<{ interval: KlineInterval; candle: CandleDto }> = [];
    for (const interval of KLINE_INTERVALS) {
      const sec = KLINE_INTERVAL_SECONDS[interval];
      const bucket = Math.floor(nowSec / sec) * sec;
      const arr = this.cache.klines[symbol][interval];
      const last = arr[arr.length - 1];
      let nextCandle: CandleDto;

      if (last && last.time === bucket) {
        nextCandle = {
          time: bucket,
          open: last.open,
          high: Math.max(last.high, normalized),
          low: Math.min(last.low, normalized),
          close: normalized,
          volume: roundToDecimals(last.volume + tradeQty, 4),
        };
        arr[arr.length - 1] = nextCandle;
      } else {
        const openPrice = last ? last.close : normalized;
        nextCandle = {
          time: bucket,
          open: openPrice,
          high: Math.max(openPrice, normalized),
          low: Math.min(openPrice, normalized),
          close: normalized,
          volume: tradeQty,
        };
        arr.push(nextCandle);
        if (arr.length > MAX_KLINES_CACHE) {
          arr.shift();
        }
      }
      updatedKlines.push({ interval, candle: nextCandle });
    }

    if (opts.emitEvents) {
      if (
        prevTicker.nextFundingTime > 0 &&
        nextFundingTime > prevTicker.nextFundingTime &&
        Math.abs(nowMs - prevTicker.nextFundingTime) <= 60_000
      ) {
        this.emit('funding', {
          symbol,
          fundingTime: prevTicker.nextFundingTime,
          fundingRate: prevTicker.fundingRate,
          markPrice: normalized,
        });
      }
      this.emit('tick', {
        symbol,
        markPrice: normalized,
        lastPrice: normalized,
        indexPrice: normalized,
        ts: nowMs,
      });
      this.emit('ticker', nextTicker);
      this.emit('orderbook', nextBook);
      if (createdTrade) {
        this.emit('trade', createdTrade);
      }
      for (const item of updatedKlines) {
        this.emit('kline', {
          symbol,
          interval: item.interval,
          candle: item.candle,
        });
      }
    }
  }

  getState(): MarketStateCache {
    return this.cache;
  }

  getTicker(symbol: SymbolCode): MarketTickerDto {
    return this.cache.tickers[symbol];
  }

  getAllTickers(): MarketTickerDto[] {
    return SYMBOLS.map((s) => this.cache.tickers[s]);
  }

  getOrderBook(symbol: SymbolCode, limit = 20): OrderBookDto {
    const book = this.cache.orderbooks[symbol];
    const clamped = Math.max(1, Math.min(MAX_ORDERBOOK_LEVELS, limit));
    return {
      symbol: book.symbol,
      bids: book.bids.slice(0, clamped),
      asks: book.asks.slice(0, clamped),
      ts: book.ts,
    };
  }

  getRecentTrades(symbol: SymbolCode, limit = 50): MarketTradeDto[] {
    const clamped = Math.max(1, Math.min(MAX_RECENT_TRADES, limit));
    return this.cache.recentTrades[symbol].slice(0, clamped);
  }

  getKlines(
    symbol: SymbolCode,
    interval: KlineInterval,
    limit = 300,
  ): CandleDto[] {
    const arr = this.cache.klines[symbol][interval];
    const clamped = Math.max(1, Math.min(MAX_KLINES_CACHE, limit));
    return arr.slice(-clamped);
  }
}
