import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  SYMBOLS,
  SYMBOL_SPECS,
  calculateOrderLockedMargin,
  roundPrice,
  roundQuantity,
  type MarginMode,
  type OrderSide,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import {
  calculateOrderPreview,
  calculateSliderOrderQuantity,
  notionalToQuantity,
  quantityToNotional,
  validateOrderSubmission,
} from '../lib/order-form-math';

const symbolArb: fc.Arbitrary<SymbolCode> = fc.constantFrom(...SYMBOLS);
const sideArb: fc.Arbitrary<OrderSide> = fc.constantFrom('BUY', 'SELL');
const marginModeArb: fc.Arbitrary<MarginMode> = fc.constantFrom('ISOLATED', 'CROSS');
const leverageArb = fc.integer({ min: 1, max: 100 });

const tickPriceArb = (symbol: SymbolCode) => {
  const spec = SYMBOL_SPECS[symbol];
  const minTicks = Math.max(100, Math.ceil(10 / spec.tickSize));
  const maxTicks = Math.min(1_500_000, Math.ceil((spec.defaultReferencePrice * 1.5) / spec.tickSize));
  return fc
    .integer({ min: minTicks, max: maxTicks })
    .map((ticks) => roundPrice(symbol, ticks * spec.tickSize));
};

const stepQtyArb = (symbol: SymbolCode) => {
  const spec = SYMBOL_SPECS[symbol];
  return fc
    .integer({ min: 1, max: 2_000 })
    .map((steps) => roundQuantity(symbol, steps * spec.stepSize));
};

describe('order-form-math property-based tests (fast-check)', () => {
  it('guarantees slider quantities are monotonic in percent and never exceed availableBalance', () => {
    const sliderInputArb = symbolArb.chain((symbol) =>
      fc.record({
        symbol: fc.constant(symbol),
        availableBalance: fc.double({ min: 0.01, max: 100_000, noNaN: true }),
        price: tickPriceArb(symbol),
        leverage: leverageArb,
      }),
    );

    fc.assert(
      fc.property(sliderInputArb, ({ symbol, availableBalance, price, leverage }) => {
        const qtys = [25, 50, 75, 100].map((percent) =>
          calculateSliderOrderQuantity({
            symbol,
            availableBalance,
            price,
            leverage,
            percent,
          }),
        );

        expect(qtys[0]).toBeGreaterThanOrEqual(0);
        expect(qtys[1]!).toBeGreaterThanOrEqual(qtys[0]!);
        expect(qtys[2]!).toBeGreaterThanOrEqual(qtys[1]!);
        expect(qtys[3]!).toBeGreaterThanOrEqual(qtys[2]!);

        for (const qty of qtys) {
          const locked = calculateOrderLockedMargin(price, qty, leverage, false);
          expect(locked).toBeLessThanOrEqual(availableBalance + 1e-9);
        }
      }),
      { numRuns: 250 },
    );
  });

  it('preserves step-aligned quantity -> notional -> quantity round-trips across random prices', () => {
    const roundTripArb = symbolArb.chain((symbol) =>
      fc.record({
        symbol: fc.constant(symbol),
        qty: stepQtyArb(symbol),
        price: tickPriceArb(symbol),
      }),
    );

    fc.assert(
      fc.property(roundTripArb, ({ symbol, qty, price }) => {
        const notional = quantityToNotional(qty, price);
        expect(notional).toBeGreaterThan(0);
        expect(notionalToQuantity(symbol, notional, price)).toBe(qty);
      }),
      { numRuns: 300 },
    );
  });

  it('never overshoots user-typed USDT notional when converting notionalToQuantity', () => {
    const convertArb = symbolArb.chain((symbol) =>
      fc.record({
        symbol: fc.constant(symbol),
        usdt: fc.double({ min: 0.01, max: 500_000, noNaN: true }),
        price: tickPriceArb(symbol),
      }),
    );

    fc.assert(
      fc.property(convertArb, ({ symbol, usdt, price }) => {
        const qty = notionalToQuantity(symbol, usdt, price);
        expect(qty).toBeGreaterThanOrEqual(0);
        expect(qty * price).toBeLessThanOrEqual(usdt + 1e-6);
      }),
      { numRuns: 250 },
    );
  });

  it('keeps calculateOrderPreview finite and aligned with validateOrderSubmission margin checks', () => {
    const orderArb = symbolArb.chain((symbol) =>
      fc.record({
        symbol: fc.constant(symbol),
        side: sideArb,
        marginMode: marginModeArb,
        leverage: leverageArb,
        price: tickPriceArb(symbol),
        quantity: stepQtyArb(symbol),
        availableBalance: fc.double({ min: 0, max: 100_000, noNaN: true }),
      }),
    );

    fc.assert(
      fc.property(
        orderArb,
        ({ symbol, side, marginMode, leverage, price, quantity, availableBalance }) => {
          const preview = calculateOrderPreview({
            symbol,
            side,
            type: 'MARKET',
            marginMode,
            leverage,
            price,
            referencePrice: price,
            quantity,
            reduceOnly: false,
            availableBalance,
          });

          expect(Number.isFinite(preview.notional)).toBe(true);
          expect(Number.isFinite(preview.initialMargin)).toBe(true);
          expect(Number.isFinite(preview.estimatedFee)).toBe(true);
          expect(Number.isFinite(preview.requiredMargin)).toBe(true);
          if (preview.estimatedLiquidationPrice !== null) {
            expect(Number.isFinite(preview.estimatedLiquidationPrice)).toBe(true);
            expect(preview.estimatedLiquidationPrice).toBeGreaterThanOrEqual(0);
          }

          const validation = validateOrderSubmission({
            symbol,
            side,
            type: 'MARKET',
            marginMode,
            leverage,
            quantity,
            referencePrice: price,
            reduceOnly: false,
            takeProfitPrice: null,
            stopLossPrice: null,
            availableBalance,
          });

          if (preview.hasInsufficientMargin) {
            expect(validation.valid).toBe(false);
          }
        },
      ),
      { numRuns: 250 },
    );
  });
});
