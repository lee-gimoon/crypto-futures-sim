import type { SymbolCode } from '@crypto-futures-sim/shared';
import type { MarketMode } from '../market/market-hub.js';

export interface DerivativesMetricsDto {
  symbol: SymbolCode;
  openInterest: number | null;
  longShortAccountRatio: number | null;
  takerBuySellRatio: number | null;
  fetchedAt: number;
}

export interface BinanceDerivativesClientOptions {
  mode: MarketMode;
  fetchImpl?: typeof fetch;
  ttlMs?: number;
  timeoutMs?: number;
}

interface CacheEntry {
  data: DerivativesMetricsDto;
  expiresAt: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseOpenInterest(payload: unknown): number | null {
  if (!isRecord(payload)) return null;
  return parseFiniteNumber(payload.openInterest);
}

function parseFirstArrayField(payload: unknown, field: string): number | null {
  if (!Array.isArray(payload) || payload.length === 0) return null;
  const first = payload[0];
  if (!isRecord(first)) return null;
  return parseFiniteNumber(first[field]);
}

export class BinanceDerivativesClient {
  private readonly mode: MarketMode;
  private readonly fetchImpl: typeof fetch;
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  private readonly cache = new Map<SymbolCode, CacheEntry>();

  constructor(options: BinanceDerivativesClientOptions) {
    this.mode = options.mode;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.ttlMs = options.ttlMs ?? 30_000;
    this.timeoutMs = options.timeoutMs ?? 2_500;
  }

  private async fetchJson(url: string, parentSignal?: AbortSignal): Promise<unknown> {
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const signal = parentSignal
      ? AbortSignal.any([parentSignal, timeoutSignal])
      : timeoutSignal;
    const response = await this.fetchImpl(url, { signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return response.json();
  }

  async fetchMetrics(
    symbol: SymbolCode,
    signal?: AbortSignal,
  ): Promise<DerivativesMetricsDto> {
    const now = Date.now();
    if (this.mode === 'mock') {
      return {
        symbol,
        openInterest: null,
        longShortAccountRatio: null,
        takerBuySellRatio: null,
        fetchedAt: now,
      };
    }

    const cached = this.cache.get(symbol);
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }

    const enc = encodeURIComponent(symbol);
    const [oiRes, lsRes, takerRes] = await Promise.allSettled([
      this.fetchJson(
        `https://fapi.binance.com/fapi/v1/openInterest?symbol=${enc}`,
        signal,
      ),
      this.fetchJson(
        `https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=${enc}&period=15m&limit=1`,
        signal,
      ),
      this.fetchJson(
        `https://fapi.binance.com/futures/data/takerlongshortRatio?symbol=${enc}&period=15m&limit=1`,
        signal,
      ),
    ]);

    const data: DerivativesMetricsDto = {
      symbol,
      openInterest:
        oiRes.status === 'fulfilled' ? parseOpenInterest(oiRes.value) : null,
      longShortAccountRatio:
        lsRes.status === 'fulfilled'
          ? parseFirstArrayField(lsRes.value, 'longShortRatio')
          : null,
      takerBuySellRatio:
        takerRes.status === 'fulfilled'
          ? parseFirstArrayField(takerRes.value, 'buySellRatio')
          : null,
      fetchedAt: Date.now(),
    };

    this.cache.set(symbol, { data, expiresAt: data.fetchedAt + this.ttlMs });
    return data;
  }

  clearCache(): void {
    this.cache.clear();
  }
}
