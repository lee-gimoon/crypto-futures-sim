import type { CandleDto, OrderBookDto } from './api.js';
import { roundToDecimals } from './futures-math.js';

export type EmaTrend = 'BULLISH' | 'BEARISH' | 'NEUTRAL';
export type RsiState = 'OVERBOUGHT' | 'OVERSOLD' | 'NEUTRAL';
export type OrderBookBias = 'BID_HEAVY' | 'ASK_HEAVY' | 'BALANCED';

export interface AtrResult {
  atr: number;
  atrPercent: number;
}

export interface SupportResistanceResult {
  support: number;
  resistance: number;
}

export interface TechnicalSnapshotDto {
  lastClose: number | null;
  ema9: number | null;
  ema21: number | null;
  emaTrend: EmaTrend;
  rsi14: number | null;
  rsiState: RsiState;
  atr14: number | null;
  atrPercent: number | null;
  support: number | null;
  resistance: number | null;
  orderBookImbalance: number;
  orderBookBias: OrderBookBias;
  candleCount: number;
}

export function calculateEma(closes: readonly number[], period: number): number | null {
  if (!Number.isInteger(period) || period <= 0 || closes.length < period) {
    return null;
  }

  let sum = 0;
  for (let i = 0; i < period; i += 1) {
    const value = closes[i];
    if (value === undefined || !Number.isFinite(value)) {
      return null;
    }
    sum += value;
  }

  let ema = sum / period;
  const multiplier = 2 / (period + 1);

  for (let i = period; i < closes.length; i += 1) {
    const value = closes[i];
    if (value === undefined || !Number.isFinite(value)) {
      return null;
    }
    ema = value * multiplier + ema * (1 - multiplier);
  }

  return roundToDecimals(ema, 6);
}

export function calculateRsi(
  closes: readonly number[],
  period = 14,
): number | null {
  if (!Number.isInteger(period) || period <= 0 || closes.length < period + 1) {
    return null;
  }

  for (const close of closes) {
    if (!Number.isFinite(close)) {
      return null;
    }
  }

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i += 1) {
    const diff = closes[i]! - closes[i - 1]!;
    if (diff > 0) {
      gainSum += diff;
    } else if (diff < 0) {
      lossSum += -diff;
    }
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  for (let i = period + 1; i < closes.length; i += 1) {
    const diff = closes[i]! - closes[i - 1]!;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  if (avgLoss === 0) {
    return avgGain === 0 ? 50 : 100;
  }

  const rs = avgGain / avgLoss;
  const rsi = 100 - 100 / (1 + rs);
  return roundToDecimals(rsi, 2);
}

export function calculateAtr(
  candles: readonly CandleDto[],
  period = 14,
): AtrResult | null {
  if (!Number.isInteger(period) || period <= 0 || candles.length < period + 1) {
    return null;
  }

  const trueRanges: number[] = [];
  for (let i = 1; i < candles.length; i += 1) {
    const current = candles[i]!;
    const prev = candles[i - 1]!;
    if (
      !Number.isFinite(current.high) ||
      !Number.isFinite(current.low) ||
      !Number.isFinite(current.close) ||
      !Number.isFinite(prev.close)
    ) {
      return null;
    }
    const range = Math.max(
      current.high - current.low,
      Math.abs(current.high - prev.close),
      Math.abs(current.low - prev.close),
    );
    trueRanges.push(Math.max(0, range));
  }

  let sum = 0;
  for (let i = 0; i < period; i += 1) {
    sum += trueRanges[i]!;
  }
  let atr = sum / period;

  for (let i = period; i < trueRanges.length; i += 1) {
    atr = (atr * (period - 1) + trueRanges[i]!) / period;
  }

  const lastClose = candles[candles.length - 1]!.close;
  const atrPercent = lastClose > 0 ? roundToDecimals((atr / lastClose) * 100, 3) : 0;

  return {
    atr: roundToDecimals(atr, 6),
    atrPercent,
  };
}

export function findSupportResistance(
  candles: readonly CandleDto[],
  lookback = 24,
): SupportResistanceResult | null {
  if (!Number.isInteger(lookback) || lookback <= 0 || candles.length === 0) {
    return null;
  }

  const slice = candles.slice(-lookback);
  let support = Infinity;
  let resistance = -Infinity;

  for (const candle of slice) {
    if (!Number.isFinite(candle.low) || !Number.isFinite(candle.high)) {
      return null;
    }
    if (candle.low < support) support = candle.low;
    if (candle.high > resistance) resistance = candle.high;
  }

  return {
    support: roundToDecimals(support, 6),
    resistance: roundToDecimals(resistance, 6),
  };
}

export function calculateOrderBookImbalance(
  orderbook: OrderBookDto | null | undefined,
  levels = 20,
): number {
  if (!orderbook || !Number.isInteger(levels) || levels <= 0) {
    return 0;
  }

  let bidVolume = 0;
  for (const level of orderbook.bids.slice(0, levels)) {
    const qty = level[1];
    if (Number.isFinite(qty) && qty > 0) {
      bidVolume += qty;
    }
  }

  let askVolume = 0;
  for (const level of orderbook.asks.slice(0, levels)) {
    const qty = level[1];
    if (Number.isFinite(qty) && qty > 0) {
      askVolume += qty;
    }
  }

  const total = bidVolume + askVolume;
  if (total <= 0) {
    return 0;
  }

  return roundToDecimals((bidVolume - askVolume) / total, 4);
}

export function summarizeTechnicalSnapshot(
  candles: readonly CandleDto[],
  orderbook?: OrderBookDto | null,
): TechnicalSnapshotDto {
  const closes = candles.map((c) => c.close);
  const lastCandle = candles.length > 0 ? candles[candles.length - 1] : undefined;
  const lastClose =
    lastCandle && Number.isFinite(lastCandle.close)
      ? roundToDecimals(lastCandle.close, 6)
      : null;

  const ema9 = calculateEma(closes, 9);
  const ema21 = calculateEma(closes, 21);
  let emaTrend: EmaTrend = 'NEUTRAL';
  if (ema9 !== null && ema21 !== null) {
    if (ema9 > ema21) {
      emaTrend = 'BULLISH';
    } else if (ema9 < ema21) {
      emaTrend = 'BEARISH';
    }
  }

  const rsi14 = calculateRsi(closes, 14);
  let rsiState: RsiState = 'NEUTRAL';
  if (rsi14 !== null) {
    if (rsi14 >= 70) {
      rsiState = 'OVERBOUGHT';
    } else if (rsi14 <= 30) {
      rsiState = 'OVERSOLD';
    }
  }

  const atrResult = calculateAtr(candles, 14);
  const sr = findSupportResistance(candles, 24);
  const orderBookImbalance = calculateOrderBookImbalance(orderbook, 20);

  let orderBookBias: OrderBookBias = 'BALANCED';
  if (orderBookImbalance > 0.15) {
    orderBookBias = 'BID_HEAVY';
  } else if (orderBookImbalance < -0.15) {
    orderBookBias = 'ASK_HEAVY';
  }

  return {
    lastClose,
    ema9,
    ema21,
    emaTrend,
    rsi14,
    rsiState,
    atr14: atrResult?.atr ?? null,
    atrPercent: atrResult?.atrPercent ?? null,
    support: sr?.support ?? null,
    resistance: sr?.resistance ?? null,
    orderBookImbalance,
    orderBookBias,
    candleCount: candles.length,
  };
}
