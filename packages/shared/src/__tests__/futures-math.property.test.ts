import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  SYMBOLS,
  SYMBOL_SPECS,
  allocateFundingPayment,
  calculateAccountMetrics,
  calculateFee,
  calculateFundingFee,
  calculateInitialMargin,
  calculateIsolatedLiquidationPrice,
  calculateMaintenanceMargin,
  calculateMaxOrderQuantity,
  calculateMaxRemovableIsolatedMargin,
  calculateMergedEntryPrice,
  calculateOrderLockedMargin,
  calculateUnrealizedPnl,
  floorQuantity,
  isIsolatedLiquidated,
  isTpSlTriggered,
  planLeverageAdjustment,
  roundPrice,
  roundQuantity,
  roundUsdt,
  validateTpSlPrices,
  type MarginMode,
  type PositionSide,
  type SymbolCode,
} from '../index.js';

const symbolArb: fc.Arbitrary<SymbolCode> = fc.constantFrom(...SYMBOLS);
const sideArb: fc.Arbitrary<PositionSide> = fc.constantFrom('LONG', 'SHORT');
const marginModeArb: fc.Arbitrary<MarginMode> = fc.constantFrom('ISOLATED', 'CROSS');
const leverageArb = fc.integer({ min: 1, max: 100 });

const tickAlignedPriceArb = (symbol: SymbolCode) => {
  const spec = SYMBOL_SPECS[symbol];
  const minTicks = Math.max(100, Math.ceil(10 / spec.tickSize));
  const maxTicks = Math.min(2_000_000, Math.ceil((spec.defaultReferencePrice * 2) / spec.tickSize));
  return fc
    .integer({ min: minTicks, max: maxTicks })
    .map((ticks) => roundPrice(symbol, ticks * spec.tickSize));
};

const stepAlignedQtyArb = (symbol: SymbolCode) => {
  const spec = SYMBOL_SPECS[symbol];
  return fc
    .integer({ min: 1, max: 5_000 })
    .map((steps) => roundQuantity(symbol, steps * spec.stepSize));
};

describe('packages/shared futures-math property-based tests (fast-check)', () => {
  it('maintains uPnL LONG/SHORT antisymmetry and price monotonicity', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 200_000, noNaN: true }),
        fc.double({ min: 1, max: 200_000, noNaN: true }),
        fc.double({ min: 1, max: 200_000, noNaN: true }),
        fc.double({ min: 0.001, max: 100, noNaN: true }),
        (entry, markA, markB, qty) => {
          const longPnl = calculateUnrealizedPnl('LONG', entry, markA, qty);
          const shortPnl = calculateUnrealizedPnl('SHORT', entry, markA, qty);
          expect(Math.abs(longPnl + shortPnl)).toBeLessThanOrEqual(1e-6);

          const low = Math.min(markA, markB);
          const high = Math.max(markA, markB);
          expect(calculateUnrealizedPnl('LONG', entry, high, qty)).toBeGreaterThanOrEqual(
            calculateUnrealizedPnl('LONG', entry, low, qty),
          );
          expect(calculateUnrealizedPnl('SHORT', entry, high, qty)).toBeLessThanOrEqual(
            calculateUnrealizedPnl('SHORT', entry, low, qty),
          );
        },
      ),
      { numRuns: 250 },
    );
  });

  it('guarantees floorQuantity never exceeds raw quantity and Maker fee <= Taker fee', () => {
    fc.assert(
      fc.property(
        symbolArb,
        fc.double({ min: 0, max: 5_000, noNaN: true }),
        fc.double({ min: 1, max: 200_000, noNaN: true }),
        (symbol, rawQty, price) => {
          const spec = SYMBOL_SPECS[symbol];
          const floored = floorQuantity(symbol, rawQty);
          expect(floored).toBeGreaterThanOrEqual(0);
          expect(floored).toBeLessThanOrEqual(rawQty + spec.stepSize * 1e-8);

          const makerFee = calculateFee(price, floored, 'MAKER');
          const takerFee = calculateFee(price, floored, 'TAKER');
          expect(makerFee).toBeGreaterThanOrEqual(0);
          expect(takerFee).toBeGreaterThanOrEqual(makerFee);
        },
      ),
      { numRuns: 250 },
    );
  });

  it('keeps isolated liquidation price strictly directional and safe at entry across 1x..100x', () => {
    const positionArb = symbolArb.chain((symbol) =>
      fc
        .record({
          symbol: fc.constant(symbol),
          leverage: leverageArb,
          entryPrice: tickAlignedPriceArb(symbol),
          quantity: stepAlignedQtyArb(symbol),
        })
        .filter((p) => p.entryPrice * p.quantity >= SYMBOL_SPECS[p.symbol].minNotional),
    );

    fc.assert(
      fc.property(positionArb, ({ symbol, leverage, entryPrice, quantity }) => {
        const spec = SYMBOL_SPECS[symbol];
        const im = calculateInitialMargin(entryPrice, quantity, leverage);

        const longLiq = calculateIsolatedLiquidationPrice(
          symbol,
          'LONG',
          entryPrice,
          quantity,
          im,
        );
        expect(Number.isFinite(longLiq)).toBe(true);
        expect(longLiq).toBeGreaterThanOrEqual(0);
        expect(longLiq).toBeLessThan(entryPrice);
        expect(isIsolatedLiquidated(symbol, 'LONG', entryPrice, entryPrice, quantity, im)).toBe(
          false,
        );
        if (longLiq > spec.tickSize * 2) {
          const belowLiq = roundPrice(symbol, longLiq - spec.tickSize);
          expect(isIsolatedLiquidated(symbol, 'LONG', entryPrice, belowLiq, quantity, im)).toBe(
            true,
          );
        }

        const shortLiq = calculateIsolatedLiquidationPrice(
          symbol,
          'SHORT',
          entryPrice,
          quantity,
          im,
        );
        expect(Number.isFinite(shortLiq)).toBe(true);
        expect(shortLiq).toBeGreaterThan(entryPrice);
        expect(isIsolatedLiquidated(symbol, 'SHORT', entryPrice, entryPrice, quantity, im)).toBe(
          false,
        );
        const aboveLiq = roundPrice(symbol, shortLiq + spec.tickSize);
        expect(isIsolatedLiquidated(symbol, 'SHORT', entryPrice, aboveLiq, quantity, im)).toBe(
          true,
        );
      }),
      { numRuns: 250 },
    );
  });

  it('preserves calculateMergedEntryPrice convexity between old and added prices', () => {
    const mergeArb = symbolArb.chain((symbol) =>
      fc.record({
        symbol: fc.constant(symbol),
        oldQty: stepAlignedQtyArb(symbol),
        addQty: stepAlignedQtyArb(symbol),
        oldPrice: tickAlignedPriceArb(symbol),
        addPrice: tickAlignedPriceArb(symbol),
      }),
    );

    fc.assert(
      fc.property(mergeArb, ({ symbol, oldQty, addQty, oldPrice, addPrice }) => {
        const spec = SYMBOL_SPECS[symbol];
        const merged = calculateMergedEntryPrice(oldQty, oldPrice, addQty, addPrice, symbol);
        expect(merged).toBeGreaterThanOrEqual(Math.min(oldPrice, addPrice) - spec.tickSize);
        expect(merged).toBeLessThanOrEqual(Math.max(oldPrice, addPrice) + spec.tickSize);
      }),
      { numRuns: 200 },
    );
  });

  it('guarantees validated TP/SL prices never trigger immediately at referencePrice and trigger on target touch', () => {
    fc.assert(
      fc.property(
        sideArb,
        fc.double({ min: 10, max: 150_000, noNaN: true }),
        fc.option(fc.double({ min: 1, max: 300_000, noNaN: true }), { nil: null }),
        fc.option(fc.double({ min: 1, max: 300_000, noNaN: true }), { nil: null }),
        (side, refPrice, tp, sl) => {
          const check = validateTpSlPrices(side, refPrice, tp, sl);
          if (check.valid) {
            expect(isTpSlTriggered(side, refPrice, tp, sl)).toBeNull();
            if (tp !== null) {
              expect(isTpSlTriggered(side, tp, tp, sl)).toBe('TP');
            }
            if (sl !== null) {
              expect(isTpSlTriggered(side, sl, tp, sl)).toBe('SL');
            }
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('keeps calculateMaxOrderQuantity monotonic in percent and within balance budget', () => {
    const budgetArb = symbolArb.chain((symbol) =>
      fc.record({
        symbol: fc.constant(symbol),
        balance: fc.double({ min: 10, max: 100_000, noNaN: true }),
        price: tickAlignedPriceArb(symbol),
        leverage: leverageArb,
      }),
    );

    fc.assert(
      fc.property(budgetArb, ({ symbol, balance, price, leverage }) => {
        const q25 = calculateMaxOrderQuantity(balance, price, leverage, symbol, 25);
        const q50 = calculateMaxOrderQuantity(balance, price, leverage, symbol, 50);
        const q75 = calculateMaxOrderQuantity(balance, price, leverage, symbol, 75);
        const q100 = calculateMaxOrderQuantity(balance, price, leverage, symbol, 100);

        expect(q25).toBeGreaterThanOrEqual(0);
        expect(q50).toBeGreaterThanOrEqual(q25);
        expect(q75).toBeGreaterThanOrEqual(q50);
        expect(q100).toBeGreaterThanOrEqual(q75);

        const maxLocked = calculateOrderLockedMargin(price, q100, leverage, false);
        expect(maxLocked).toBeLessThanOrEqual(balance + 1e-4);
      }),
      { numRuns: 200 },
    );
  });

  it('upholds calculateAccountMetrics non-negativity and equity identity across random portfolios', () => {
    const singlePositionArb = (symbol: SymbolCode) =>
      fc
        .record({
          id: fc.constant(`pos-${symbol}`),
          symbol: fc.constant(symbol),
          side: sideArb,
          marginMode: marginModeArb,
          leverage: leverageArb,
          quantity: stepAlignedQtyArb(symbol),
          entryPrice: tickAlignedPriceArb(symbol),
        })
        .map((p) => ({
          ...p,
          isolatedMargin:
            p.marginMode === 'ISOLATED'
              ? calculateInitialMargin(p.entryPrice, p.quantity, p.leverage)
              : 0,
          takeProfitPrice: null,
          stopLossPrice: null,
        }));

    const portfolioArb = fc.record({
      walletBalance: fc.double({ min: 100, max: 200_000, noNaN: true }),
      includeBtc: fc.boolean(),
      includeEth: fc.boolean(),
      includeSol: fc.boolean(),
      btcPos: singlePositionArb('BTCUSDT'),
      ethPos: singlePositionArb('ETHUSDT'),
      solPos: singlePositionArb('SOLUSDT'),
      btcMark: tickAlignedPriceArb('BTCUSDT'),
      ethMark: tickAlignedPriceArb('ETHUSDT'),
      solMark: tickAlignedPriceArb('SOLUSDT'),
      lockedMargins: fc.array(fc.double({ min: 0, max: 2_000, noNaN: true }), {
        maxLength: 5,
      }),
    });

    fc.assert(
      fc.property(portfolioArb, (input) => {
        const positions = [
          ...(input.includeBtc ? [input.btcPos] : []),
          ...(input.includeEth ? [input.ethPos] : []),
          ...(input.includeSol ? [input.solPos] : []),
        ];
        const openOrders = input.lockedMargins.map((lockedMargin) => ({ lockedMargin }));
        const markPrices = {
          BTCUSDT: input.btcMark,
          ETHUSDT: input.ethMark,
          SOLUSDT: input.solMark,
        };

        const result = calculateAccountMetrics({
          walletBalance: input.walletBalance,
          positions,
          openOrders,
          markPrices,
        });

        expect(result.account.totalEquity).toBeGreaterThanOrEqual(0);
        expect(result.account.availableBalance).toBeGreaterThanOrEqual(0);
        expect(result.account.isolatedUsed).toBeGreaterThanOrEqual(0);
        expect(result.account.orderLockedMargin).toBeGreaterThanOrEqual(0);
        expect(result.account.marginRatio).toBeGreaterThanOrEqual(0);
        expect(result.account.marginRatio).toBeLessThanOrEqual(100);
        expect(result.account.totalEquity).toBe(
          roundUsdt(Math.max(0, input.walletBalance + result.account.unrealizedPnl)),
        );

        for (const metric of result.positionMetrics.values()) {
          expect(Number.isFinite(metric.liquidationPrice)).toBe(true);
          expect(metric.liquidationPrice).toBeGreaterThanOrEqual(0);
          expect(metric.marginRatio).toBeGreaterThanOrEqual(0);
          expect(metric.marginRatio).toBeLessThanOrEqual(100);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('guarantees funding fee antisymmetry and wallet/isolated margin invariants across all allocations', () => {
    fc.assert(
      fc.property(
        marginModeArb,
        fc.double({ min: 1, max: 200_000, noNaN: true }),
        fc.double({ min: 0.001, max: 50, noNaN: true }),
        fc.double({ min: -0.05, max: 0.05, noNaN: true }),
        fc.double({ min: 0, max: 10_000, noNaN: true }),
        fc.double({ min: 0, max: 10_000, noNaN: true }),
        fc.double({ min: 0, max: 10_000, noNaN: true }),
        fc.double({ min: 0, max: 20_000, noNaN: true }),
        (
          marginMode,
          markPrice,
          quantity,
          fundingRate,
          isolatedMarginRaw,
          otherIsolatedRaw,
          freeWalletRaw,
          availableBalance,
        ) => {
          const longFee = calculateFundingFee('LONG', markPrice, quantity, fundingRate);
          const shortFee = calculateFundingFee('SHORT', markPrice, quantity, fundingRate);
          expect(Math.abs(longFee + shortFee)).toBeLessThanOrEqual(1e-6);

          const isolatedMargin = marginMode === 'ISOLATED' ? roundUsdt(isolatedMarginRaw) : 0;
          const otherIsolatedUsed = roundUsdt(otherIsolatedRaw);
          const walletBalance = roundUsdt(otherIsolatedUsed + isolatedMargin + freeWalletRaw);

          const res = allocateFundingPayment({
            marginMode,
            fundingFee: longFee,
            walletBalance,
            availableBalance,
            isolatedMargin,
            otherIsolatedUsed,
          });

          expect(res.isolatedMarginAfter).toBeGreaterThanOrEqual(0);
          expect(res.walletBalanceAfter + 1e-6).toBeGreaterThanOrEqual(
            otherIsolatedUsed + res.isolatedMarginAfter,
          );
          expect(
            Math.abs(res.walletBalanceAfter - walletBalance - res.actualAmount),
          ).toBeLessThanOrEqual(1e-5);
          expect(
            Math.abs(
              res.isolatedMarginAfter - isolatedMargin - res.isolatedMarginDelta,
            ),
          ).toBeLessThanOrEqual(1e-5);
          if (longFee >= 0) {
            expect(res.isolatedMarginDelta).toBe(0);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('guarantees maxRemovableIsolatedMargin never breaches requiredIM or causes immediate liquidation, and ISOLATED leverage raise never auto-shrinks margin', () => {
    fc.assert(
      fc.property(
        symbolArb,
        sideArb,
        leverageArb,
        leverageArb,
        fc.double({ min: 100, max: 100_000, noNaN: true }),
        fc.double({ min: 100, max: 100_000, noNaN: true }),
        fc.double({ min: 0.01, max: 10, noNaN: true }),
        fc.double({ min: 0, max: 5_000, noNaN: true }),
        (symbol, side, lev, nextLev, entryPrice, markPrice, quantity, extraMargin) => {
          const reqIM = calculateInitialMargin(entryPrice, quantity, lev);
          const isoMargin = roundUsdt(reqIM + extraMargin);
          const mm = calculateMaintenanceMargin(symbol, markPrice, quantity);
          const uPnL = calculateUnrealizedPnl(side, entryPrice, markPrice, quantity);

          const maxRem = calculateMaxRemovableIsolatedMargin({
            symbol,
            side,
            entryPrice,
            markPrice,
            quantity,
            leverage: lev,
            isolatedMargin: isoMargin,
          });

          expect(maxRem).toBeGreaterThanOrEqual(0);
          expect(maxRem).toBeLessThanOrEqual(extraMargin + 1e-4);
          if (maxRem > 0) {
            const marginAfter = roundUsdt(isoMargin - maxRem);
            expect(marginAfter + 1e-4).toBeGreaterThanOrEqual(reqIM);
            expect(marginAfter + uPnL + 1e-4).toBeGreaterThanOrEqual(mm);
          }

          const plan = planLeverageAdjustment({
            position: {
              symbol,
              side,
              marginMode: 'ISOLATED',
              leverage: lev,
              quantity,
              entryPrice,
              isolatedMargin: isoMargin,
            },
            openLimitOrders: [],
            nextLeverage: nextLev,
          });
          if (nextLev >= lev) {
            expect(plan.isolatedMarginDelta).toBe(0);
            expect(plan.nextIsolatedMargin).toBe(isoMargin);
          } else {
            const nextReqIM = calculateInitialMargin(entryPrice, quantity, nextLev);
            expect(plan.nextIsolatedMargin + 1e-5).toBeGreaterThanOrEqual(nextReqIM);
          }
        },
      ),
      { numRuns: 250 },
    );
  });
});
