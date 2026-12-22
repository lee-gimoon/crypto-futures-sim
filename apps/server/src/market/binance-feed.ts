import WebSocket from 'ws';
import {
  KLINE_INTERVALS,
  SYMBOLS,
  SYMBOL_SPECS,
  isKlineInterval,
  isSymbolCode,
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

const BINANCE_REST_BASE = 'https://fapi.binance.com';
const BINANCE_MARKET_WS_BASE = 'wss://fstream.binance.com/market/stream?streams=';
const BINANCE_PUBLIC_WS_BASE = 'wss://fstream.binance.com/public/stream?streams=';
/** `@markPrice@1s` and `@depth20@100ms` push at least once a second, so 10s of silence means a dead stream. */
const DEFAULT_STALE_TIMEOUT_MS = 10_000;
const FUNDING_ROLLOVER_WINDOW_MS = 60_000;

export interface BinanceFeedOptions {
  restBaseUrl?: string;
  wsBaseUrl?: string;
  publicWsBaseUrl?: string;
  restTimeoutMs?: number;
  wsConnectTimeoutMs?: number;
  /** Max silence (per symbol mark price / depth socket) before the stream is dropped and reconnected. */
  staleTimeoutMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStrictFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return value === 0 ? 0 : value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n)) return null;
    return n === 0 ? 0 : n;
  }
  return null;
}

function parsePositiveNumber(value: unknown): number | null {
  const n = parseStrictFiniteNumber(value);
  return n !== null && n > 0 ? n : null;
}

function parseNonNegativeNumber(value: unknown): number | null {
  const n = parseStrictFiniteNumber(value);
  return n !== null && n >= 0 ? n : null;
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  return parseStrictFiniteNumber(value) ?? fallback;
}

function toPositiveNumber(value: unknown, fallback: number): number {
  return parsePositiveNumber(value) ?? fallback;
}

function toNonNegativeNumber(value: unknown, fallback: number): number {
  return parseNonNegativeNumber(value) ?? fallback;
}

function pickPositiveNumber(
  primary: unknown,
  secondary: unknown,
  fallback: number,
): number {
  return parsePositiveNumber(primary) ?? parsePositiveNumber(secondary) ?? fallback;
}

function parseOrderBookLevels(raw: unknown, limit = 20): OrderBookLevel[] {
  if (!Array.isArray(raw)) return [];
  const result: OrderBookLevel[] = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const price = parsePositiveNumber(item[0]);
    const qty = parsePositiveNumber(item[1]);
    if (price !== null && qty !== null) {
      result.push([price, qty]);
      if (result.length >= limit) break;
    }
  }
  return result;
}

function parseRestKlines(raw: unknown): CandleDto[] {
  if (!Array.isArray(raw)) return [];
  const candles: CandleDto[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const openTimeMs = parsePositiveNumber(row[0]);
    const open = parsePositiveNumber(row[1]);
    const high = parsePositiveNumber(row[2]);
    const low = parsePositiveNumber(row[3]);
    const close = parsePositiveNumber(row[4]);
    const volume = parseNonNegativeNumber(row[5]);
    if (
      openTimeMs === null ||
      open === null ||
      high === null ||
      low === null ||
      close === null ||
      volume === null
    ) {
      continue;
    }
    const time = Math.floor(openTimeMs / 1000);
    if (time <= 0) continue;
    candles.push({
      time,
      open,
      high,
      low,
      close,
      volume,
    });
  }
  return candles;
}

export class BinanceFeed
  extends TypedEventEmitter<MarketFeedEventMap>
  implements IMarketFeed
{
  public readonly name = 'binance';
  private readonly restBaseUrl: string;
  private readonly wsBaseUrl: string;
  private readonly publicWsBaseUrl: string;
  private readonly restTimeoutMs: number;
  private readonly wsConnectTimeoutMs: number;
  private readonly staleTimeoutMs: number;

  private ws: WebSocket | null = null;
  private depthWs: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private depthReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private depthReconnectAttempt = 0;
  private stalenessTimer: ReturnType<typeof setInterval> | null = null;
  // Local monotonic receipt times: exchange timestamps would misfire on clock skew.
  private readonly lastMarkPriceAt = new Map<SymbolCode, number>();
  private lastDepthActivityAt = 0;
  private connected = false;
  private stopped = false;
  private bootstrapped = false;
  private runEpoch = 0;
  private bootstrapAbortController: AbortController | null = null;
  private abortPendingConnect: ((reason: string) => void) | null = null;
  private cache: MarketStateCache;

  constructor(options: BinanceFeedOptions = {}) {
    super();
    this.restBaseUrl = options.restBaseUrl ?? BINANCE_REST_BASE;
    this.wsBaseUrl = options.wsBaseUrl ?? BINANCE_MARKET_WS_BASE;
    this.publicWsBaseUrl = options.publicWsBaseUrl ?? BINANCE_PUBLIC_WS_BASE;
    this.restTimeoutMs = options.restTimeoutMs ?? 4500;
    this.wsConnectTimeoutMs = options.wsConnectTimeoutMs ?? 4500;
    this.staleTimeoutMs = options.staleTimeoutMs ?? DEFAULT_STALE_TIMEOUT_MS;
    this.cache = this.createSkeletonCache();
  }

  private createSkeletonCache(): MarketStateCache {
    const nowMs = Date.now();
    const nextFunding = getNextFundingTimeMs(nowMs);
    const tickers = {} as Record<SymbolCode, MarketTickerDto>;
    const orderbooks = {} as Record<SymbolCode, OrderBookDto>;
    const recentTrades = {} as Record<SymbolCode, MarketTradeDto[]>;
    const klines = {} as Record<SymbolCode, Record<KlineInterval, CandleDto[]>>;

    for (const symbol of SYMBOLS) {
      const ref = SYMBOL_SPECS[symbol].defaultReferencePrice;
      tickers[symbol] = {
        symbol,
        lastPrice: ref,
        markPrice: ref,
        indexPrice: ref,
        priceChange24h: 0,
        priceChangePercent24h: 0,
        high24h: ref,
        low24h: ref,
        volume24h: 0,
        quoteVolume24h: 0,
        fundingRate: 0.0001,
        nextFundingTime: nextFunding,
        ts: nowMs,
      };
      orderbooks[symbol] = { symbol, bids: [], asks: [], ts: nowMs };
      recentTrades[symbol] = [];
      const symbolKlines = {} as Record<KlineInterval, CandleDto[]>;
      for (const interval of KLINE_INTERVALS) {
        symbolKlines[interval] = [];
      }
      klines[symbol] = symbolKlines;
    }

    return { tickers, orderbooks, recentTrades, klines };
  }

  private buildMarketStreamUrl(): string {
    const streams: string[] = [];
    for (const sym of SYMBOLS) {
      const lower = sym.toLowerCase();
      streams.push(
        `${lower}@markPrice@1s`,
        `${lower}@miniTicker`,
        `${lower}@aggTrade`,
      );
      for (const interval of KLINE_INTERVALS) {
        streams.push(`${lower}@kline_${interval}`);
      }
    }
    return `${this.wsBaseUrl}${streams.join('/')}`;
  }

  private buildPublicStreamUrl(): string {
    const streams = SYMBOLS.map((sym) => `${sym.toLowerCase()}@depth20@100ms`);
    return `${this.publicWsBaseUrl}${streams.join('/')}`;
  }

  private abortActiveBootstrap(): void {
    if (this.bootstrapAbortController) {
      this.bootstrapAbortController.abort();
      this.bootstrapAbortController = null;
    }
  }

  private async fetchJson(path: string, signal?: AbortSignal): Promise<unknown> {
    const timeoutSignal = AbortSignal.timeout(this.restTimeoutMs);
    const requestSignal = signal
      ? AbortSignal.any([timeoutSignal, signal])
      : timeoutSignal;
    const res = await fetch(`${this.restBaseUrl}${path}`, {
      signal: requestSignal,
    });
    if (!res.ok) {
      throw new Error(`Binance REST ${path} failed with status ${res.status}`);
    }
    return res.json();
  }

  private async bootstrapRest(epoch = this.runEpoch): Promise<void> {
    if (this.stopped || this.runEpoch !== epoch) return;
    this.abortActiveBootstrap();
    const abortController = new AbortController();
    this.bootstrapAbortController = abortController;
    const { signal } = abortController;

    try {
      const [tickers24hRaw, premiumRaw] = await Promise.all([
        this.fetchJson('/fapi/v1/ticker/24hr', signal),
        this.fetchJson('/fapi/v1/premiumIndex', signal),
      ]);
      if (this.stopped || this.runEpoch !== epoch) return;

      if (Array.isArray(tickers24hRaw)) {
        for (const item of tickers24hRaw) {
          if (!isRecord(item)) continue;
          const sym = typeof item.symbol === 'string' ? item.symbol : '';
          if (!isSymbolCode(sym)) continue;
          const t = this.cache.tickers[sym];
          t.lastPrice = toPositiveNumber(item.lastPrice, t.lastPrice);
          t.priceChange24h = toFiniteNumber(item.priceChange, t.priceChange24h);
          t.priceChangePercent24h = toFiniteNumber(
            item.priceChangePercent,
            t.priceChangePercent24h,
          );
          t.high24h = toPositiveNumber(item.highPrice, t.high24h);
          t.low24h = toPositiveNumber(item.lowPrice, t.low24h);
          t.volume24h = toNonNegativeNumber(item.volume, t.volume24h);
          t.quoteVolume24h = toNonNegativeNumber(item.quoteVolume, t.quoteVolume24h);
          t.ts = toPositiveNumber(item.closeTime, Date.now());
        }
      }

      if (Array.isArray(premiumRaw)) {
        for (const item of premiumRaw) {
          if (!isRecord(item)) continue;
          const sym = typeof item.symbol === 'string' ? item.symbol : '';
          if (!isSymbolCode(sym)) continue;
          const t = this.cache.tickers[sym];
          t.markPrice = toPositiveNumber(item.markPrice, t.markPrice);
          t.indexPrice = toPositiveNumber(item.indexPrice, t.indexPrice);
          const ts = toPositiveNumber(item.time, Date.now());
          const nextFundingTime = toPositiveNumber(
            item.nextFundingTime,
            t.nextFundingTime,
          );
          // A funding slot that rolled over while we were disconnected is kept as-is so
          // the first live markPrice update still emits its `funding` event.
          const rolledOverWhileOffline =
            this.bootstrapped &&
            t.nextFundingTime > 0 &&
            nextFundingTime > t.nextFundingTime &&
            Math.abs(ts - t.nextFundingTime) <= FUNDING_ROLLOVER_WINDOW_MS;
          if (!rolledOverWhileOffline) {
            t.fundingRate = toFiniteNumber(item.lastFundingRate, t.fundingRate);
            t.nextFundingTime = nextFundingTime;
          }
          t.ts = ts;
        }
      }

      await Promise.all(
        SYMBOLS.map(async (symbol) => {
          const [depthRaw, tradesRaw] = await Promise.all([
            this.fetchJson(`/fapi/v1/depth?symbol=${symbol}&limit=20`, signal),
            this.fetchJson(`/fapi/v1/trades?symbol=${symbol}&limit=50`, signal),
          ]);
          if (this.stopped || this.runEpoch !== epoch) return;

          if (
            isRecord(depthRaw) &&
            (Array.isArray(depthRaw.bids) || Array.isArray(depthRaw.asks))
          ) {
            const bids = parseOrderBookLevels(depthRaw.bids, 20);
            const asks = parseOrderBookLevels(depthRaw.asks, 20);
            if (bids.length > 0 || asks.length > 0) {
              this.cache.orderbooks[symbol] = {
                symbol,
                bids,
                asks,
                ts: pickPositiveNumber(depthRaw.E, depthRaw.T, Date.now()),
              };
            }
          }

          if (Array.isArray(tradesRaw)) {
            const parsed: MarketTradeDto[] = [];
            for (const item of tradesRaw) {
              if (!isRecord(item)) continue;
              const price = parsePositiveNumber(item.price);
              const quantity = parsePositiveNumber(item.qty);
              const time = parsePositiveNumber(item.time);
              if (price === null || quantity === null || time === null) {
                continue;
              }
              const idStr =
                item.id !== undefined &&
                item.id !== null &&
                String(item.id).trim() !== ''
                  ? String(item.id)
                  : `${symbol}-${time}`;
              parsed.push({
                id: idStr,
                symbol,
                price,
                quantity,
                isBuyerMaker: Boolean(item.isBuyerMaker),
                time,
              });
            }
            parsed.sort((a, b) => b.time - a.time);
            this.cache.recentTrades[symbol] = parsed.slice(0, MAX_RECENT_TRADES);
          }
        }),
      );
      if (this.stopped || this.runEpoch !== epoch) return;

      const klineTasks: Array<Promise<void>> = [];
      for (const symbol of SYMBOLS) {
        for (const interval of KLINE_INTERVALS) {
          klineTasks.push(
            this.fetchJson(
              `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=300`,
              signal,
            )
              .then((raw) => {
                if (this.stopped || this.runEpoch !== epoch) return;
                const candles = parseRestKlines(raw);
                if (candles.length > 0) {
                  this.cache.klines[symbol][interval] = candles.slice(-MAX_KLINES_CACHE);
                }
              })
              .catch(() => {
                if (this.stopped || this.runEpoch !== epoch || signal.aborted) return;
                // Drop pre-disconnect candles instead of appending live ones after a gap;
                // an empty interval is fetched on demand later.
                this.cache.klines[symbol][interval] = [];
              }),
          );
        }
      }
      await Promise.all(klineTasks);
      if (this.stopped || this.runEpoch !== epoch) return;
      this.bootstrapped = true;
      if (this.connected) {
        this.emit('statusChange', { connected: true });
      }
    } finally {
      if (this.bootstrapAbortController === abortController) {
        this.bootstrapAbortController = null;
      }
    }
  }

  async fetchKlines(
    symbol: SymbolCode,
    interval: KlineInterval,
    limit = 300,
  ): Promise<CandleDto[]> {
    const clamped = Math.max(10, Math.min(MAX_KLINES_CACHE, limit));
    try {
      const raw = await this.fetchJson(
        `/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${clamped}`,
      );
      const candles = parseRestKlines(raw);
      if (candles.length > 0) {
        this.cache.klines[symbol][interval] = candles;
        return candles.slice(-clamped);
      }
      return this.getKlines(symbol, interval, clamped);
    } catch {
      return this.getKlines(symbol, interval, clamped);
    }
  }

  private startStalenessWatchdog(epoch: number): void {
    this.stopStalenessWatchdog();
    const now = performance.now();
    for (const symbol of SYMBOLS) {
      this.lastMarkPriceAt.set(symbol, now);
    }
    const intervalMs = Math.max(10, Math.min(1000, this.staleTimeoutMs / 4));
    this.stalenessTimer = setInterval(() => this.checkStaleness(epoch), intervalMs);
    this.stalenessTimer.unref?.();
  }

  private stopStalenessWatchdog(): void {
    if (this.stalenessTimer) {
      clearInterval(this.stalenessTimer);
      this.stalenessTimer = null;
    }
  }

  /** Detects half-open sockets that stay OPEN without delivering data. */
  private checkStaleness(epoch: number): void {
    if (this.stopped || this.runEpoch !== epoch || !this.connected) return;
    const now = performance.now();

    const staleSymbol = SYMBOLS.find(
      (symbol) => now - (this.lastMarkPriceAt.get(symbol) ?? 0) > this.staleTimeoutMs,
    );
    if (staleSymbol) {
      this.handleDisconnect(
        `Binance mark price stale (${staleSymbol}, no update for ${this.staleTimeoutMs}ms)`,
      );
      return;
    }

    if (this.depthWs && now - this.lastDepthActivityAt > this.staleTimeoutMs) {
      this.safeTerminateSocket(this.depthWs);
      this.depthWs = null;
      this.scheduleDepthReconnect(epoch);
    }
  }

  private safeTerminateSocket(socket: WebSocket | null): void {
    if (!socket) return;
    socket.removeAllListeners();
    socket.on('error', () => {
      // Absorb deferred abortHandshake / socket-destroy errors
    });
    if (socket.readyState !== WebSocket.CLOSED) {
      socket.terminate();
    }
  }

  async start(): Promise<void> {
    this.runEpoch += 1;
    const epoch = this.runEpoch;
    this.abortActiveBootstrap();
    this.stopped = false;
    this.connected = false;
    this.bootstrapped = false;
    this.stopStalenessWatchdog();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.depthReconnectTimer) {
      clearTimeout(this.depthReconnectTimer);
      this.depthReconnectTimer = null;
    }
    if (this.abortPendingConnect) {
      this.abortPendingConnect('BinanceFeed restarted');
    }
    if (this.ws) {
      this.safeTerminateSocket(this.ws);
      this.ws = null;
    }
    if (this.depthWs) {
      this.safeTerminateSocket(this.depthWs);
      this.depthWs = null;
    }
    try {
      await this.bootstrapRest(epoch);
      if (this.stopped || this.runEpoch !== epoch) {
        throw new Error('BinanceFeed stopped');
      }
      await this.connectWebSocket(epoch);
    } catch (err) {
      if (this.runEpoch !== epoch) {
        throw err;
      }
      const reason = err instanceof Error ? err.message : 'Binance bootstrap failed';
      this.connected = false;
      if (!this.stopped) {
        this.emit('statusChange', { connected: false, reason });
        this.scheduleReconnect(epoch);
      }
      throw err;
    }
  }

  private connectWebSocket(epoch = this.runEpoch): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.stopped || this.runEpoch !== epoch) {
        reject(new Error('BinanceFeed stopped'));
        return;
      }

      if (this.ws) {
        this.safeTerminateSocket(this.ws);
        this.ws = null;
      }

      const ws = new WebSocket(this.buildMarketStreamUrl());
      this.ws = ws;
      let settled = false;

      const cleanupPending = (): void => {
        clearTimeout(connectTimeout);
        if (this.abortPendingConnect === abortConnect) {
          this.abortPendingConnect = null;
        }
      };

      const abortConnect = (reason: string): void => {
        if (settled) return;
        settled = true;
        cleanupPending();
        this.safeTerminateSocket(ws);
        if (this.ws === ws) {
          this.ws = null;
        }
        reject(new Error(reason));
      };

      this.abortPendingConnect = abortConnect;

      const connectTimeout = setTimeout(() => {
        abortConnect('Binance WebSocket connection timeout');
      }, this.wsConnectTimeoutMs);
      connectTimeout.unref?.();

      ws.on('open', () => {
        cleanupPending();
        if (this.stopped || this.runEpoch !== epoch || this.ws !== ws) {
          this.safeTerminateSocket(ws);
          if (this.ws === ws) {
            this.ws = null;
          }
          if (!settled) {
            settled = true;
            reject(new Error('BinanceFeed stopped'));
          }
          return;
        }
        this.startStalenessWatchdog(epoch);
        const wasConnected = this.connected;
        this.connected = true;
        if (!wasConnected) {
          this.emit('statusChange', { connected: true });
        }
        this.connectDepthWebSocket(epoch);
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      ws.on('message', (raw: WebSocket.RawData) => {
        if (this.stopped || this.runEpoch !== epoch || this.ws !== ws) return;
        this.handleWsMessage(raw);
      });

      ws.on('error', (err: Error) => {
        cleanupPending();
        if (!settled) {
          settled = true;
          this.safeTerminateSocket(ws);
          if (this.ws === ws) {
            this.ws = null;
          }
          reject(err);
          return;
        }
        if (this.ws !== ws || this.stopped || this.runEpoch !== epoch) {
          this.safeTerminateSocket(ws);
          return;
        }
        this.handleDisconnect(err.message);
      });

      ws.on('close', () => {
        cleanupPending();
        if (!settled) {
          settled = true;
          this.safeTerminateSocket(ws);
          if (this.ws === ws) {
            this.ws = null;
          }
          reject(new Error('Binance WebSocket closed during handshake'));
          return;
        }
        if (this.ws !== ws || this.stopped || this.runEpoch !== epoch) {
          this.safeTerminateSocket(ws);
          return;
        }
        this.handleDisconnect('WebSocket closed');
      });
    });
  }

  private connectDepthWebSocket(epoch = this.runEpoch): void {
    if (this.stopped || this.runEpoch !== epoch) return;
    if (
      this.depthWs &&
      (this.depthWs.readyState === WebSocket.OPEN ||
        this.depthWs.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const depthWs = new WebSocket(this.buildPublicStreamUrl());
    this.depthWs = depthWs;
    this.lastDepthActivityAt = performance.now();

    depthWs.on('open', () => {
      if (this.stopped || this.runEpoch !== epoch || this.depthWs !== depthWs) {
        this.safeTerminateSocket(depthWs);
        return;
      }
      this.depthReconnectAttempt = 0;
    });

    depthWs.on('message', (raw: WebSocket.RawData) => {
      if (this.stopped || this.runEpoch !== epoch || this.depthWs !== depthWs) return;
      this.handleWsMessage(raw);
    });

    const handleDepthClose = (): void => {
      if (this.depthWs !== depthWs) {
        this.safeTerminateSocket(depthWs);
        return;
      }
      this.safeTerminateSocket(depthWs);
      this.depthWs = null;
      if (!this.stopped && this.runEpoch === epoch && this.connected) {
        this.scheduleDepthReconnect(epoch);
      }
    };

    depthWs.on('error', handleDepthClose);
    depthWs.on('close', handleDepthClose);
  }

  private scheduleDepthReconnect(epoch = this.runEpoch): void {
    if (this.stopped || this.runEpoch !== epoch || this.depthReconnectTimer) return;
    const delayMs = Math.min(30_000, 1000 * 2 ** this.depthReconnectAttempt);
    this.depthReconnectAttempt += 1;
    this.depthReconnectTimer = setTimeout(() => {
      this.depthReconnectTimer = null;
      if (!this.stopped && this.runEpoch === epoch && this.connected) {
        this.connectDepthWebSocket(epoch);
      }
    }, delayMs);
    this.depthReconnectTimer.unref?.();
  }

  private handleDisconnect(reason: string): void {
    this.stopStalenessWatchdog();
    if (this.ws) {
      this.safeTerminateSocket(this.ws);
      this.ws = null;
    }
    if (this.depthReconnectTimer) {
      clearTimeout(this.depthReconnectTimer);
      this.depthReconnectTimer = null;
    }
    if (this.depthWs) {
      this.safeTerminateSocket(this.depthWs);
      this.depthWs = null;
    }
    const wasConnected = this.connected;
    this.connected = false;
    if (wasConnected) {
      this.emit('statusChange', { connected: false, reason });
    }
    if (!this.stopped) {
      this.scheduleReconnect(this.runEpoch);
    }
  }

  private scheduleReconnect(epoch = this.runEpoch): void {
    if (this.stopped || this.runEpoch !== epoch || this.reconnectTimer) return;
    const delayMs = Math.min(30_000, 1000 * 2 ** this.reconnectAttempt);
    this.reconnectAttempt += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stopped || this.runEpoch !== epoch) return;
      void (async () => {
        try {
          // Always resync over REST: cached prices and candles are outdated after a gap.
          await this.bootstrapRest(epoch);
          if (this.stopped || this.runEpoch !== epoch) return;
          await this.connectWebSocket(epoch);
        } catch {
          if (!this.stopped && this.runEpoch === epoch) {
            this.scheduleReconnect(epoch);
          }
        }
      })();
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private handleWsMessage(raw: WebSocket.RawData): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!isRecord(parsed)) return;

    const stream = typeof parsed.stream === 'string' ? parsed.stream : '';
    const data = isRecord(parsed.data) ? parsed.data : parsed;

    const streamSym = stream.split('@')[0]?.toUpperCase() ?? '';
    const dataSym = typeof data.s === 'string' ? data.s.toUpperCase() : '';
    const symbolCandidate = isSymbolCode(streamSym) ? streamSym : dataSym;
    if (!isSymbolCode(symbolCandidate)) return;
    const symbol: SymbolCode = symbolCandidate;

    const eventType = typeof data.e === 'string' ? data.e : '';

    if (eventType === 'markPriceUpdate' || stream.includes('@markPrice')) {
      const markPrice = parsePositiveNumber(data.p);
      if (markPrice === null) return;
      this.lastMarkPriceAt.set(symbol, performance.now());
      // Reset the backoff on real data, so a socket that opens but stays silent keeps backing off.
      this.reconnectAttempt = 0;

      const ticker = this.cache.tickers[symbol];
      const prevNextFundingTime = ticker.nextFundingTime;
      const prevFundingRate = ticker.fundingRate;
      const indexPrice = toPositiveNumber(data.P, ticker.indexPrice);
      const fundingRate = toFiniteNumber(data.r, ticker.fundingRate);
      const nextFundingTime = toPositiveNumber(data.T, ticker.nextFundingTime);
      const ts = toPositiveNumber(data.E, Date.now());

      const updated: MarketTickerDto = {
        ...ticker,
        markPrice,
        indexPrice,
        fundingRate,
        nextFundingTime,
        ts,
      };
      this.cache.tickers[symbol] = updated;
      if (
        this.bootstrapped &&
        prevNextFundingTime > 0 &&
        nextFundingTime > prevNextFundingTime &&
        Math.abs(ts - prevNextFundingTime) <= FUNDING_ROLLOVER_WINDOW_MS
      ) {
        this.emit('funding', {
          symbol,
          fundingTime: prevNextFundingTime,
          fundingRate: prevFundingRate,
          markPrice,
        });
      }
      this.emit('tick', {
        symbol,
        markPrice,
        lastPrice: updated.lastPrice,
        indexPrice,
        ts,
      });
      this.emit('ticker', updated);
      return;
    }

    if (
      eventType === '24hrMiniTicker' ||
      eventType === '24hrTicker' ||
      stream.includes('@miniTicker') ||
      stream.includes('@ticker')
    ) {
      const close = parsePositiveNumber(data.c);
      if (close === null) return;

      const ticker = this.cache.tickers[symbol];
      const open = toPositiveNumber(data.o, close);
      const computedChange = close - open;
      const computedChangePct = open > 0 ? (computedChange / open) * 100 : 0;
      const priceChange24h =
        eventType === '24hrTicker' && data.p !== undefined
          ? toFiniteNumber(data.p, computedChange)
          : computedChange;
      const priceChangePercent24h =
        eventType === '24hrTicker' && data.P !== undefined
          ? toFiniteNumber(data.P, computedChangePct)
          : computedChangePct;
      const ts = toPositiveNumber(data.E, Date.now());

      const updated: MarketTickerDto = {
        ...ticker,
        lastPrice: close,
        high24h: toPositiveNumber(data.h, ticker.high24h),
        low24h: toPositiveNumber(data.l, ticker.low24h),
        volume24h: toNonNegativeNumber(data.v, ticker.volume24h),
        quoteVolume24h: toNonNegativeNumber(data.q, ticker.quoteVolume24h),
        priceChange24h,
        priceChangePercent24h,
        ts,
      };
      this.cache.tickers[symbol] = updated;
      this.emit('ticker', updated);
      return;
    }

    if (eventType === 'depthUpdate' || stream.includes('@depth20')) {
      const bids = parseOrderBookLevels(data.b ?? data.bids, 20);
      const asks = parseOrderBookLevels(data.a ?? data.asks, 20);
      if (bids.length === 0 && asks.length === 0) return;
      this.lastDepthActivityAt = performance.now();
      const ts = pickPositiveNumber(data.E, data.T, Date.now());
      const book: OrderBookDto = { symbol, bids, asks, ts };
      this.cache.orderbooks[symbol] = book;
      this.emit('orderbook', book);
      return;
    }

    if (eventType === 'aggTrade' || stream.includes('@aggTrade')) {
      const price = parsePositiveNumber(data.p);
      const quantity = parsePositiveNumber(data.q);
      if (price === null || quantity === null) return;
      const time = pickPositiveNumber(data.T, data.E, Date.now());
      const tradeId =
        data.a !== undefined && data.a !== null && String(data.a).trim() !== ''
          ? String(data.a)
          : `${symbol}-${time}`;

      const trade: MarketTradeDto = {
        id: tradeId,
        symbol,
        price,
        quantity,
        isBuyerMaker: Boolean(data.m),
        time,
      };
      const arr = this.cache.recentTrades[symbol];
      arr.unshift(trade);
      if (arr.length > MAX_RECENT_TRADES) {
        arr.length = MAX_RECENT_TRADES;
      }

      const ticker = this.cache.tickers[symbol];
      this.cache.tickers[symbol] = {
        ...ticker,
        lastPrice: price,
        ts: time,
      };

      this.emit('trade', trade);
      return;
    }

    if (eventType === 'kline' || stream.includes('@kline_')) {
      const k = data.k;
      if (!isRecord(k)) return;
      const intervalStr = typeof k.i === 'string' ? k.i : '';
      if (!isKlineInterval(intervalStr)) return;
      const interval: KlineInterval = intervalStr;

      const openTimeMs = parsePositiveNumber(k.t);
      const open = parsePositiveNumber(k.o);
      const high = parsePositiveNumber(k.h);
      const low = parsePositiveNumber(k.l);
      const close = parsePositiveNumber(k.c);
      const volume = parseNonNegativeNumber(k.v);
      if (
        openTimeMs === null ||
        open === null ||
        high === null ||
        low === null ||
        close === null ||
        volume === null
      ) {
        return;
      }
      const time = Math.floor(openTimeMs / 1000);
      if (time <= 0) return;

      const candle: CandleDto = {
        time,
        open,
        high,
        low,
        close,
        volume,
      };
      const arr = this.cache.klines[symbol][interval];
      const last = arr[arr.length - 1];
      if (last && last.time === candle.time) {
        arr[arr.length - 1] = candle;
      } else if (!last || candle.time > last.time) {
        arr.push(candle);
        if (arr.length > MAX_KLINES_CACHE) {
          arr.shift();
        }
      }
      this.emit('kline', { symbol, interval, candle });
    }
  }

  async stop(): Promise<void> {
    this.runEpoch += 1;
    this.stopped = true;
    this.connected = false;
    this.bootstrapped = false;
    this.stopStalenessWatchdog();
    this.abortActiveBootstrap();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.depthReconnectTimer) {
      clearTimeout(this.depthReconnectTimer);
      this.depthReconnectTimer = null;
    }
    if (this.abortPendingConnect) {
      this.abortPendingConnect('BinanceFeed stopped');
    }
    if (this.ws) {
      this.safeTerminateSocket(this.ws);
      this.ws = null;
    }
    if (this.depthWs) {
      this.safeTerminateSocket(this.depthWs);
      this.depthWs = null;
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  isBootstrapped(): boolean {
    return this.bootstrapped;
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
