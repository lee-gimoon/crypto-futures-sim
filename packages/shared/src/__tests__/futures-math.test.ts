import { describe, expect, it } from 'vitest';
import {
  INITIAL_BALANCE_USDT,
  MAKER_FEE_RATE,
  SYMBOL_SPECS,
  TAKER_FEE_RATE,
  allocateFundingPayment,
  calculateAccountMetrics,
  calculateCrossLiquidationPrice,
  calculateFee,
  calculateFundingFee,
  calculateInitialMargin,
  calculateIsolatedLiquidationPrice,
  calculateMaintenanceMargin,
  calculateMaxOrderQuantity,
  calculateMergedEntryPrice,
  calculateOrderLockedMargin,
  calculateRoePercent,
  calculateUnrealizedPnl,
  floorQuantity,
  isCrossLiquidated,
  isIsolatedLiquidated,
  isTpSlTriggered,
  roundPrice,
  roundQuantity,
  validateTpSlPrices,
} from '../index.js';

describe('packages/shared futures-math exhaustive unit tests', () => {
  describe('tickSize and stepSize rounding', () => {
    it('rounds prices and quantities to exact symbol specs', () => {
      expect(roundPrice('BTCUSDT', 95123.46)).toBe(95123.5);
      expect(roundPrice('ETHUSDT', 3412.567)).toBe(3412.57);
      expect(roundPrice('SOLUSDT', 210.994)).toBe(210.99);

      expect(roundQuantity('BTCUSDT', 0.1236)).toBe(0.124);
      expect(floorQuantity('BTCUSDT', 0.1239)).toBe(0.123);
      expect(floorQuantity('ETHUSDT', 1.239)).toBe(1.23);
      expect(floorQuantity('SOLUSDT', 12.99)).toBe(12.9);
    });
  });

  describe('uPnL, ROE%, and Fees across leverage tiers (1x/10x/50x/100x)', () => {
    it.each([1, 10, 50, 100])('computes LONG & SHORT uPnL and ROE%% at %ix leverage', (lev) => {
      const entry = 100_000;
      const qty = 0.1;
      const im = calculateInitialMargin(entry, qty, lev);
      expect(im).toBeCloseTo((entry * qty) / lev, 6);

      // +1% price move
      const longPnl = calculateUnrealizedPnl('LONG', entry, 101_000, qty);
      expect(longPnl).toBe(100);
      expect(calculateRoePercent(longPnl, im)).toBeCloseTo(lev, 2);

      // -1% price move favors SHORT
      const shortPnl = calculateUnrealizedPnl('SHORT', entry, 99_000, qty);
      expect(shortPnl).toBe(100);
      expect(calculateRoePercent(shortPnl, im)).toBeCloseTo(lev, 2);
    });

    it('calculates Maker (0.02%) and Taker (0.05%) fees accurately', () => {
      expect(calculateFee(100_000, 0.5, 'MAKER')).toBeCloseTo(
        100_000 * 0.5 * MAKER_FEE_RATE,
        6,
      );
      expect(calculateFee(100_000, 0.5, 'TAKER')).toBeCloseTo(
        100_000 * 0.5 * TAKER_FEE_RATE,
        6,
      );
    });

    it('locks zero margin for reduceOnly limit orders and IM + taker fee otherwise', () => {
      expect(calculateOrderLockedMargin(100_000, 0.1, 10, true)).toBe(0);
      expect(calculateOrderLockedMargin(100_000, 0.1, 10, false)).toBeCloseTo(1005, 6);
    });
  });

  describe('Isolated liquidation price & boundary checks', () => {
    it.each(['BTCUSDT', 'ETHUSDT', 'SOLUSDT'] as const)(
      'ensures 100x entry liquidation price never crosses entryPrice for %s',
      (symbol) => {
        const entry = SYMBOL_SPECS[symbol].defaultReferencePrice;
        const qty = 1;
        const im = calculateInitialMargin(entry, qty, 100);

        const longLiq = calculateIsolatedLiquidationPrice(symbol, 'LONG', entry, qty, im);
        expect(longLiq).toBeGreaterThan(0);
        expect(longLiq).toBeLessThan(entry);
        expect(isIsolatedLiquidated(symbol, 'LONG', entry, entry, qty, im)).toBe(false);
        expect(isIsolatedLiquidated(symbol, 'LONG', entry, longLiq - 0.1, qty, im)).toBe(
          true,
        );

        const shortLiq = calculateIsolatedLiquidationPrice(symbol, 'SHORT', entry, qty, im);
        expect(shortLiq).toBeGreaterThan(entry);
        expect(isIsolatedLiquidated(symbol, 'SHORT', entry, entry, qty, im)).toBe(false);
        expect(isIsolatedLiquidated(symbol, 'SHORT', entry, shortLiq + 0.1, qty, im)).toBe(
          true,
        );
      },
    );

    it('clamps 1x LONG liquidation price safely to >= 0', () => {
      const entry = 50_000;
      const qty = 0.2;
      const im = calculateInitialMargin(entry, qty, 1); // 10,000 USDT full collateral
      const longLiq = calculateIsolatedLiquidationPrice('BTCUSDT', 'LONG', entry, qty, im);
      expect(longLiq).toBe(0);
    });
  });

  describe('Cross margin liquidation & account metrics', () => {
    it('triggers cross liquidation when crossEquity drops to or below totalCrossMM', () => {
      const entry = 100_000;
      const qty = 1; // 100,000 notional, 10x IM = 10,000
      const base = calculateAccountMetrics({
        walletBalance: INITIAL_BALANCE_USDT,
        positions: [
          {
            id: 'p1',
            symbol: 'BTCUSDT',
            side: 'LONG',
            marginMode: 'CROSS',
            leverage: 10,
            quantity: qty,
            entryPrice: entry,
            isolatedMargin: 0,
            takeProfitPrice: null,
            stopLossPrice: null,
          },
        ],
        openOrders: [],
        markPrices: { BTCUSDT: entry },
      });

      expect(base.isCrossLiquidated).toBe(false);
      expect(base.account.totalEquity).toBe(10_000);
      const metrics = base.positionMetrics.get('p1');
      expect(metrics).toBeDefined();
      const liqPrice = metrics!.liquidationPrice;
      expect(liqPrice).toBeGreaterThan(90_000);
      expect(liqPrice).toBeLessThan(91_000);

      // Price drops below cross liquidation price
      const crashed = calculateAccountMetrics({
        walletBalance: INITIAL_BALANCE_USDT,
        positions: [
          {
            id: 'p1',
            symbol: 'BTCUSDT',
            side: 'LONG',
            marginMode: 'CROSS',
            leverage: 10,
            quantity: qty,
            entryPrice: entry,
            isolatedMargin: 0,
            takeProfitPrice: null,
            stopLossPrice: null,
          },
        ],
        openOrders: [],
        markPrices: { BTCUSDT: liqPrice - 10 },
      });

      expect(crashed.isCrossLiquidated).toBe(true);
      expect(
        isCrossLiquidated(crashed.account.crossEquity, crashed.account.totalCrossMM),
      ).toBe(true);
    });

    it('calculates cross liquidation price directly with shared buffer', () => {
      const mm = calculateMaintenanceMargin('ETHUSDT', 3000, 10);
      expect(mm).toBeCloseTo(150, 6);
      const liqLong = calculateCrossLiquidationPrice('ETHUSDT', 'LONG', 3000, 10, 5000);
      expect(liqLong).toBeGreaterThan(2500);
      expect(liqLong).toBeLessThan(2600);
      const liqShort = calculateCrossLiquidationPrice('ETHUSDT', 'SHORT', 3000, 10, 5000);
      expect(liqShort).toBeGreaterThan(3400);
      expect(liqShort).toBeLessThan(3500);
    });
  });

  describe('Merged entry price, TP/SL validation & triggers, max order quantity', () => {
    it('computes weighted average entry price when adding to position', () => {
      expect(calculateMergedEntryPrice(0.1, 90_000, 0.3, 94_000, 'BTCUSDT')).toBe(93_000);
    });

    it('validates and triggers TP/SL correctly for LONG and SHORT', () => {
      expect(validateTpSlPrices('LONG', 100, 110, 90).valid).toBe(true);
      expect(validateTpSlPrices('LONG', 100, 95, 90).valid).toBe(false);
      expect(validateTpSlPrices('LONG', 100, 110, 105).valid).toBe(false);

      expect(validateTpSlPrices('SHORT', 100, 90, 110).valid).toBe(true);
      expect(validateTpSlPrices('SHORT', 100, 105, 110).valid).toBe(false);
      expect(validateTpSlPrices('SHORT', 100, 90, 95).valid).toBe(false);

      expect(isTpSlTriggered('LONG', 110, 110, 90)).toBe('TP');
      expect(isTpSlTriggered('LONG', 90, 110, 90)).toBe('SL');
      expect(isTpSlTriggered('LONG', 100, 110, 90)).toBeNull();

      expect(isTpSlTriggered('SHORT', 90, 90, 110)).toBe('TP');
      expect(isTpSlTriggered('SHORT', 110, 90, 110)).toBe('SL');
      expect(isTpSlTriggered('SHORT', 100, 90, 110)).toBeNull();
    });

    it('computes slider max order quantity within available balance + taker fee', () => {
      const qty100 = calculateMaxOrderQuantity(10_000, 100_000, 10, 'BTCUSDT', 100);
      const qty50 = calculateMaxOrderQuantity(10_000, 100_000, 10, 'BTCUSDT', 50);
      expect(qty100).toBeGreaterThan(0.99);
      expect(qty100).toBeLessThan(1.0);
      expect(calculateOrderLockedMargin(100_000, qty100, 10, false)).toBeLessThanOrEqual(
        10_000,
      );
      expect(qty50).toBeLessThanOrEqual(qty100 / 2 + 0.001);
    });
  });

  describe('Funding fee calculation & Binance standard margin allocation', () => {
    it('computes directional funding fees for positive, negative, and zero rates', () => {
      // Positive funding rate: LONG pays (-), SHORT receives (+)
      expect(calculateFundingFee('LONG', 95_000, 0.1, 0.0001)).toBe(-0.95);
      expect(calculateFundingFee('SHORT', 95_000, 0.1, 0.0001)).toBe(0.95);

      // Negative funding rate: LONG receives (+), SHORT pays (-)
      expect(calculateFundingFee('LONG', 95_000, 0.1, -0.0002)).toBe(1.9);
      expect(calculateFundingFee('SHORT', 95_000, 0.1, -0.0002)).toBe(-1.9);

      // Zero or invalid inputs return normalized 0 (never -0)
      expect(Object.is(calculateFundingFee('LONG', 95_000, 0.1, 0), 0)).toBe(true);
      expect(calculateFundingFee('LONG', 0, 0.1, 0.0001)).toBe(0);
      expect(calculateFundingFee('LONG', 95_000, 0, 0.0001)).toBe(0);
      expect(calculateFundingFee('LONG', Number.NaN, 0.1, 0.0001)).toBe(0);
    });

    it('credits positive funding directly to walletBalance without changing isolatedMargin', () => {
      const res = allocateFundingPayment({
        marginMode: 'ISOLATED',
        fundingFee: 12.5,
        walletBalance: 10_000,
        availableBalance: 9_000,
        isolatedMargin: 1_000,
        otherIsolatedUsed: 0,
      });
      expect(res).toEqual({
        actualAmount: 12.5,
        walletBalanceAfter: 10_012.5,
        isolatedMarginDelta: 0,
        isolatedMarginAfter: 1_000,
      });
    });

    it('deducts ISOLATED funding from availableBalance first, then shortfall from isolatedMargin', () => {
      // Fully covered by availableBalance -> isolatedMargin unchanged
      const covered = allocateFundingPayment({
        marginMode: 'ISOLATED',
        fundingFee: -15,
        walletBalance: 2_000,
        availableBalance: 1_000,
        isolatedMargin: 1_000,
        otherIsolatedUsed: 0,
      });
      expect(covered).toEqual({
        actualAmount: -15,
        walletBalanceAfter: 1_985,
        isolatedMarginDelta: 0,
        isolatedMarginAfter: 1_000,
      });

      // Partially covered: 10 from available, 25 shortfall from isolatedMargin
      const partial = allocateFundingPayment({
        marginMode: 'ISOLATED',
        fundingFee: -35,
        walletBalance: 1_510,
        availableBalance: 10,
        isolatedMargin: 1_000,
        otherIsolatedUsed: 500,
      });
      expect(partial).toEqual({
        actualAmount: -35,
        walletBalanceAfter: 1_475,
        isolatedMarginDelta: -25,
        isolatedMarginAfter: 975,
      });

      // Extreme debit clamps isolatedMargin at 0 and protects otherIsolatedUsed
      const clamped = allocateFundingPayment({
        marginMode: 'ISOLATED',
        fundingFee: -500,
        walletBalance: 600,
        availableBalance: 0,
        isolatedMargin: 100,
        otherIsolatedUsed: 500,
      });
      expect(clamped).toEqual({
        actualAmount: -100,
        walletBalanceAfter: 500,
        isolatedMarginDelta: -100,
        isolatedMarginAfter: 0,
      });
    });

    it('deducts CROSS funding from walletBalance while protecting otherIsolatedUsed floor', () => {
      const normal = allocateFundingPayment({
        marginMode: 'CROSS',
        fundingFee: -25,
        walletBalance: 1_000,
        availableBalance: 500,
        isolatedMargin: 0,
        otherIsolatedUsed: 200,
      });
      expect(normal).toEqual({
        actualAmount: -25,
        walletBalanceAfter: 975,
        isolatedMarginDelta: 0,
        isolatedMarginAfter: 0,
      });

      const floored = allocateFundingPayment({
        marginMode: 'CROSS',
        fundingFee: -500,
        walletBalance: 250,
        availableBalance: 0,
        isolatedMargin: 0,
        otherIsolatedUsed: 200,
      });
      expect(floored).toEqual({
        actualAmount: -50,
        walletBalanceAfter: 200,
        isolatedMarginDelta: 0,
        isolatedMarginAfter: 0,
      });

      const zero = allocateFundingPayment({
        marginMode: 'CROSS',
        fundingFee: 0,
        walletBalance: 1_000,
        availableBalance: 1_000,
        isolatedMargin: 0,
        otherIsolatedUsed: 0,
      });
      expect(zero).toEqual({
        actualAmount: 0,
        walletBalanceAfter: 1_000,
        isolatedMarginDelta: 0,
        isolatedMarginAfter: 0,
      });
    });
  });
});
