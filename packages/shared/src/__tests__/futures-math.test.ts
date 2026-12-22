import { describe, expect, it } from 'vitest';
import {
  INITIAL_BALANCE_USDT,
  MAKER_FEE_RATE,
  SYMBOL_SPECS,
  TAKER_FEE_RATE,
  allocateFundingPayment,
  calculateAccountMetrics,
  createOrderSchema,
  calculateCrossLiquidationPrice,
  calculateEntryMarginCapacity,
  calculateFee,
  calculateFundingFee,
  calculateInitialMargin,
  calculateIsolatedLiquidationPrice,
  calculateMaintenanceMargin,
  calculateMaxAddableIsolatedMargin,
  calculateMaxOrderQuantity,
  calculateMaxRemovableIsolatedMargin,
  calculateMergedEntryPrice,
  calculateOrderLockedMargin,
  calculateRoePercent,
  calculateUnrealizedPnl,
  floorQuantity,
  isCrossLiquidated,
  isIsolatedLiquidated,
  isTpSlTriggered,
  planLeverageAdjustment,
  roundPrice,
  roundQuantity,
  roundToDecimals,
  roundUsdt,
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

    it('rounds positive and negative halfway values symmetrically without producing -0', () => {
      expect(roundToDecimals(1.5, 0)).toBe(2);
      expect(roundToDecimals(-1.5, 0)).toBe(-2);
      expect(roundToDecimals(1.005, 2)).toBe(1.01);
      expect(roundToDecimals(-1.005, 2)).toBe(-1.01);
      expect(roundUsdt(0.0000005)).toBe(0.000001);
      expect(roundUsdt(-0.0000005)).toBe(-0.000001);
      expect(Object.is(roundToDecimals(-1e-12, 6), 0)).toBe(true);
      expect(Object.is(roundUsdt(-0), 0)).toBe(true);

      // Exact CI fast-check counterexample (seed: -1288511181) where raw uPnL lands on .5 micro-USDT
      const entry = 2.947903250009404;
      const mark = 166279.9140719751;
      const qty = 99.99999999999996;
      const longPnl = calculateUnrealizedPnl('LONG', entry, mark, qty);
      const shortPnl = calculateUnrealizedPnl('SHORT', entry, mark, qty);
      expect(longPnl).toBe(16627696.616873);
      expect(shortPnl).toBe(-16627696.616873);
      expect(longPnl + shortPnl).toBe(0);

      // Funding fee symmetry on exact .5 micro-USDT boundary
      const longFunding = calculateFundingFee('LONG', 100.000005, 1, 0.1);
      const shortFunding = calculateFundingFee('SHORT', 100.000005, 1, 0.1);
      expect(longFunding + shortFunding).toBe(0);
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
      // Like Binance, the average is not snapped to the 0.1 tick (8-decimal precision kept)
      expect(calculateMergedEntryPrice(0.001, 95_000, 0.002, 95_000.2, 'BTCUSDT')).toBe(95_000.13333333);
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

  describe('Isolated margin add/remove caps & live leverage adjustment planning', () => {
    it('caps maxAddableIsolatedMargin by both availableBalance and crossWalletBalance', () => {
      // Cross has +2000 uPnL making availableBalance > walletBalance - isolatedUsed
      expect(
        calculateMaxAddableIsolatedMargin({
          availableBalance: 3_000,
          walletBalance: 2_000,
          isolatedUsed: 1_000,
        }),
      ).toBe(1_000);

      // Available balance is lower due to open order lock
      expect(
        calculateMaxAddableIsolatedMargin({
          availableBalance: 400,
          walletBalance: 2_000,
          isolatedUsed: 1_000,
        }),
      ).toBe(400);

      expect(
        calculateMaxAddableIsolatedMargin({
          availableBalance: Number.NaN,
          walletBalance: 1_000,
          isolatedUsed: 0,
        }),
      ).toBe(0);
    });

    it('computes Binance standard maxRemovableIsolatedMargin protecting requiredIM, MM, and unrealized loss', () => {
      // Entry 95,000, qty 0.1, 10x -> requiredIM = 950; isolatedMargin = 950 -> 0 removable even in profit
      expect(
        calculateMaxRemovableIsolatedMargin({
          symbol: 'BTCUSDT',
          side: 'LONG',
          entryPrice: 95_000,
          markPrice: 98_000,
          quantity: 0.1,
          leverage: 10,
          isolatedMargin: 950,
        }),
      ).toBe(0);

      // Added +500 margin (1450 total), flat -> 500 removable
      expect(
        calculateMaxRemovableIsolatedMargin({
          symbol: 'BTCUSDT',
          side: 'LONG',
          entryPrice: 95_000,
          markPrice: 95_000,
          quantity: 0.1,
          leverage: 10,
          isolatedMargin: 1_450,
        }),
      ).toBe(500);

      // Added +500 margin, unrealized loss -200 -> only 300 removable
      expect(
        calculateMaxRemovableIsolatedMargin({
          symbol: 'BTCUSDT',
          side: 'LONG',
          entryPrice: 95_000,
          markPrice: 93_000,
          quantity: 0.1,
          leverage: 10,
          isolatedMargin: 1_450,
        }),
      ).toBe(300);

      // Invalid inputs -> 0
      expect(
        calculateMaxRemovableIsolatedMargin({
          symbol: 'BTCUSDT',
          side: 'LONG',
          entryPrice: 0,
          markPrice: 95_000,
          quantity: 0.1,
          leverage: 10,
          isolatedMargin: 950,
        }),
      ).toBe(0);
    });

    it('plans ISOLATED/CROSS leverage adjustments and open LIMIT order lockedMargin deltas', () => {
      const isoPos = {
        symbol: 'BTCUSDT' as const,
        side: 'LONG' as const,
        marginMode: 'ISOLATED' as const,
        leverage: 10,
        quantity: 0.1,
        entryPrice: 95_000,
        isolatedMargin: 950,
      };
      const limitOrders = [
        {
          price: 90_000,
          quantity: 0.1,
          reduceOnly: false,
          lockedMargin: calculateOrderLockedMargin(90_000, 0.1, 10, false),
        },
        {
          price: 99_000,
          quantity: 0.1,
          reduceOnly: true,
          lockedMargin: 0,
        },
      ];

      // Raising ISOLATED 10x -> 20x preserves isolatedMargin (delta 0) and frees order lock (-450)
      const raisePlan = planLeverageAdjustment({
        position: isoPos,
        openLimitOrders: limitOrders,
        nextLeverage: 20,
      });
      expect(raisePlan.isolatedMarginDelta).toBe(0);
      expect(raisePlan.nextIsolatedMargin).toBe(950);
      expect(raisePlan.orderLockedMarginDelta).toBeCloseTo(-450, 4);
      expect(raisePlan.totalMarginDelta).toBeCloseTo(-450, 4);
      expect(raisePlan.estimatedLiquidationPrice).toBeGreaterThan(0);

      // Lowering ISOLATED 10x -> 5x tops up isolatedMargin (+950) and increases order lock (+900)
      const lowerPlan = planLeverageAdjustment({
        position: isoPos,
        openLimitOrders: limitOrders,
        nextLeverage: 5,
      });
      expect(lowerPlan.isolatedMarginDelta).toBeCloseTo(950, 4);
      expect(lowerPlan.nextIsolatedMargin).toBeCloseTo(1_900, 4);
      expect(lowerPlan.orderLockedMarginDelta).toBeCloseTo(900, 4);
      expect(lowerPlan.totalMarginDelta).toBeCloseTo(1_850, 4);

      // CROSS 10x -> 20x frees crossInitialMargin (-475)
      const crossPlan = planLeverageAdjustment({
        position: { ...isoPos, marginMode: 'CROSS', isolatedMargin: 0 },
        openLimitOrders: [],
        nextLeverage: 20,
      });
      expect(crossPlan.crossInitialMarginDelta).toBeCloseTo(-475, 4);
      expect(crossPlan.estimatedLiquidationPrice).toBeNull();
    });
  });

  describe('Entry margin capacity and order input ceilings', () => {
    it('caps ISOLATED entries at the realized cross wallet while CROSS uses the full available balance', () => {
      const base = { availableBalance: 15_202.5, walletBalance: 9_952.5, isolatedUsed: 1_000 };
      expect(calculateEntryMarginCapacity({ ...base, marginMode: 'CROSS' })).toBe(15_202.5);
      expect(calculateEntryMarginCapacity({ ...base, marginMode: 'ISOLATED' })).toBe(8_952.5);
      expect(
        calculateEntryMarginCapacity({
          ...base,
          availableBalance: 500,
          marginMode: 'ISOLATED',
        }),
      ).toBe(500);
    });

    it('never turns a CROSS funding debit into a credit', () => {
      const res = allocateFundingPayment({
        marginMode: 'CROSS',
        fundingFee: -10.5,
        walletBalance: 9_945.071,
        availableBalance: 344.571,
        isolatedMargin: 0,
        otherIsolatedUsed: 14_858,
      });
      expect(res.actualAmount).toBe(0);
      expect(res.walletBalanceAfter).toBe(9_945.071);
    });

    it('rejects order quantity and price beyond the ceilings', () => {
      const order = {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'LIMIT',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 1,
        price: 100_000,
      };
      expect(createOrderSchema.safeParse(order).success).toBe(true);
      expect(createOrderSchema.safeParse({ ...order, quantity: 2e303 }).success).toBe(false);
      expect(createOrderSchema.safeParse({ ...order, price: 1e300 }).success).toBe(false);
    });
  });
});
