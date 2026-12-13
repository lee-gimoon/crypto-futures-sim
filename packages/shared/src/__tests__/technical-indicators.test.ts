import { describe, expect, it } from 'vitest';
import type { CandleDto, OrderBookDto } from '../api.js';
import {
  createCopilotSessionSchema,
  executeCopilotActionSchema,
  sendCopilotMessageSchema,
  updateCopilotPreferenceSchema,
} from '../schemas.js';
import {
  calculateAtr,
  calculateEma,
  calculateOrderBookImbalance,
  calculateRsi,
  findSupportResistance,
  summarizeTechnicalSnapshot,
} from '../technical-indicators.js';

function makeCandles(closes: number[], spread = 10): CandleDto[] {
  return closes.map((close, idx) => ({
    time: 1_700_000_000 + idx * 900,
    open: idx === 0 ? close : closes[idx - 1]!,
    high: close + spread,
    low: Math.max(1, close - spread),
    close,
    volume: 100 + idx,
  }));
}

function makeOrderBook(bidQty: number, askQty: number): OrderBookDto {
  return {
    symbol: 'BTCUSDT',
    bids: [
      [95000, bidQty],
      [94990, bidQty],
    ],
    asks: [
      [95010, askQty],
      [95020, askQty],
    ],
    ts: Date.now(),
  };
}

describe('technical-indicators', () => {
  describe('calculateEma', () => {
    it('returns null for invalid period, insufficient closes, or non-finite values', () => {
      expect(calculateEma([100, 101], 0)).toBeNull();
      expect(calculateEma([100, 101], 1.5)).toBeNull();
      expect(calculateEma([100, 101], 3)).toBeNull();
      expect(calculateEma([100, Number.NaN, 102], 2)).toBeNull();
      expect(calculateEma([100, 101, Number.POSITIVE_INFINITY], 2)).toBeNull();
    });

    it('computes exact EMA values on known series', () => {
      // Period 3: SMA([10, 11, 12]) = 11, multiplier = 0.5
      // next 13 -> 13*0.5 + 11*0.5 = 12
      // next 14 -> 14*0.5 + 12*0.5 = 13
      expect(calculateEma([10, 11, 12], 3)).toBe(11);
      expect(calculateEma([10, 11, 12, 13, 14], 3)).toBe(13);
    });
  });

  describe('calculateRsi', () => {
    it('returns null for invalid period, insufficient data, or non-finite values', () => {
      expect(calculateRsi([1, 2, 3], 0)).toBeNull();
      expect(calculateRsi([1, 2, 3], 3)).toBeNull();
      expect(calculateRsi([1, Number.NaN, 3, 4], 2)).toBeNull();
    });

    it('handles pure uptrend (100), pure downtrend (0), flat (50), and mixed moves', () => {
      const rising = Array.from({ length: 20 }, (_, i) => 100 + i * 2);
      const falling = Array.from({ length: 20 }, (_, i) => 200 - i * 2);
      const flat = Array.from({ length: 20 }, () => 100);
      const oscillating = [
        100, 102, 101, 103, 102, 104, 103, 105, 104, 106, 105, 107, 106, 108,
        107, 109, 108, 110,
      ];

      expect(calculateRsi(rising, 14)).toBe(100);
      expect(calculateRsi(falling, 14)).toBe(0);
      expect(calculateRsi(flat, 14)).toBe(50);

      const mixed = calculateRsi(oscillating, 14);
      expect(mixed).not.toBeNull();
      expect(mixed!).toBeGreaterThan(50);
      expect(mixed!).toBeLessThan(80);
    });
  });

  describe('calculateAtr', () => {
    it('returns null for invalid period, insufficient candles, or non-finite values', () => {
      expect(calculateAtr(makeCandles([100, 101]), 0)).toBeNull();
      expect(calculateAtr(makeCandles([100, 101]), 2)).toBeNull();
      const broken = makeCandles([100, 101, 102, 103]);
      broken[2] = { ...broken[2]!, high: Number.NaN };
      expect(calculateAtr(broken, 2)).toBeNull();
    });

    it('computes Wilder ATR and percentage relative to last close', () => {
      const candles = makeCandles(
        Array.from({ length: 20 }, (_, i) => 1000 + i),
        5,
      );
      const res = calculateAtr(candles, 14);
      expect(res).not.toBeNull();
      expect(res!.atr).toBeGreaterThan(9);
      expect(res!.atr).toBeLessThan(12);
      expect(res!.atrPercent).toBeGreaterThan(0.8);
      expect(res!.atrPercent).toBeLessThan(1.3);
    });

    it('returns atrPercent 0 when last close is 0', () => {
      const candles: CandleDto[] = [
        { time: 1, open: 10, high: 12, low: 8, close: 10, volume: 1 },
        { time: 2, open: 10, high: 10, low: 5, close: 5, volume: 1 },
        { time: 3, open: 5, high: 5, low: 0, close: 0, volume: 1 },
      ];
      const res = calculateAtr(candles, 2);
      expect(res).not.toBeNull();
      expect(res!.atrPercent).toBe(0);
    });
  });

  describe('findSupportResistance', () => {
    it('returns null on empty candles, invalid lookback, or non-finite prices', () => {
      expect(findSupportResistance([], 24)).toBeNull();
      expect(findSupportResistance(makeCandles([100]), 0)).toBeNull();
      const invalid = makeCandles([100, 110]);
      invalid[1] = { ...invalid[1]!, low: Number.NaN };
      expect(findSupportResistance(invalid, 2)).toBeNull();
    });

    it('returns lowest low and highest high in lookback window', () => {
      const candles = makeCandles([900, 100, 120, 110, 130], 5);
      // lookback 3 covers [120, 110, 130] -> lows [115, 105, 125], highs [125, 115, 135]
      expect(findSupportResistance(candles, 3)).toEqual({
        support: 105,
        resistance: 135,
      });
    });
  });

  describe('calculateOrderBookImbalance', () => {
    it('returns 0 when orderbook is missing, invalid levels, or empty volume', () => {
      expect(calculateOrderBookImbalance(null)).toBe(0);
      expect(calculateOrderBookImbalance(undefined)).toBe(0);
      expect(calculateOrderBookImbalance(makeOrderBook(10, 10), 0)).toBe(0);
      expect(calculateOrderBookImbalance(makeOrderBook(0, 0))).toBe(0);
    });

    it('returns signed imbalance in [-1, 1]', () => {
      expect(calculateOrderBookImbalance(makeOrderBook(30, 10))).toBe(0.5);
      expect(calculateOrderBookImbalance(makeOrderBook(10, 30))).toBe(-0.5);
      expect(calculateOrderBookImbalance(makeOrderBook(10, 10))).toBe(0);
    });
  });

  describe('summarizeTechnicalSnapshot', () => {
    it('detects bullish overbought bid-heavy snapshot', () => {
      const candles = makeCandles(
        Array.from({ length: 30 }, (_, i) => 90_000 + i * 200),
        100,
      );
      const snap = summarizeTechnicalSnapshot(candles, makeOrderBook(80, 20));
      expect(snap.candleCount).toBe(30);
      expect(snap.emaTrend).toBe('BULLISH');
      expect(snap.rsiState).toBe('OVERBOUGHT');
      expect(snap.orderBookBias).toBe('BID_HEAVY');
      expect(snap.support).not.toBeNull();
      expect(snap.resistance).not.toBeNull();
      expect(snap.atr14).not.toBeNull();
    });

    it('detects bearish oversold ask-heavy snapshot', () => {
      const candles = makeCandles(
        Array.from({ length: 30 }, (_, i) => 95_000 - i * 200),
        100,
      );
      const snap = summarizeTechnicalSnapshot(candles, makeOrderBook(20, 80));
      expect(snap.emaTrend).toBe('BEARISH');
      expect(snap.rsiState).toBe('OVERSOLD');
      expect(snap.orderBookBias).toBe('ASK_HEAVY');
    });

    it('handles empty candles and balanced orderbook safely', () => {
      const snap = summarizeTechnicalSnapshot([], makeOrderBook(50, 50));
      expect(snap.lastClose).toBeNull();
      expect(snap.ema9).toBeNull();
      expect(snap.ema21).toBeNull();
      expect(snap.emaTrend).toBe('NEUTRAL');
      expect(snap.rsi14).toBeNull();
      expect(snap.rsiState).toBe('NEUTRAL');
      expect(snap.atr14).toBeNull();
      expect(snap.atrPercent).toBeNull();
      expect(snap.support).toBeNull();
      expect(snap.resistance).toBeNull();
      expect(snap.orderBookBias).toBe('BALANCED');
    });
  });

  describe('copilot Zod schemas', () => {
    it('validates preference bounds and defaultMarginPercent <= maxMarginPercent', () => {
      expect(
        updateCopilotPreferenceSchema.safeParse({
          autoExecute: true,
          defaultMarginPercent: 10,
          maxMarginPercent: 25,
          maxLeverage: 20,
          defaultMarginMode: 'ISOLATED',
          requireStopLoss: true,
          defaultStopLossPercent: 3,
          defaultTakeProfitPercent: 6,
        }).success,
      ).toBe(true);

      expect(
        updateCopilotPreferenceSchema.safeParse({
          defaultMarginPercent: 30,
          maxMarginPercent: 20,
        }).success,
      ).toBe(false);
    });

    it('validates session, message, and execute action schemas', () => {
      expect(
        createCopilotSessionSchema.safeParse({
          title: 'BTC 분석',
          activeSymbol: 'BTCUSDT',
        }).success,
      ).toBe(true);

      expect(
        sendCopilotMessageSchema.safeParse({
          content: '  BTC 롱 분석해 줘  ',
          selectedSymbol: 'BTCUSDT',
          choiceKind: 'SELECT_SYMBOL',
        }).success,
      ).toBe(true);

      expect(
        sendCopilotMessageSchema.safeParse({ content: '   ' }).success,
      ).toBe(false);

      expect(
        executeCopilotActionSchema.safeParse({
          forcePriceDrift: true,
          overrideOrderType: 'LIMIT',
          sizeMultiplier: 0.5,
        }).success,
      ).toBe(true);

      expect(
        executeCopilotActionSchema.safeParse({ sizeMultiplier: 2 }).success,
      ).toBe(false);
    });
  });
});
