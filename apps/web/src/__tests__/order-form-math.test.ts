import { describe, expect, it } from 'vitest';
import {
  calculateAccountMetrics,
  calculateOrderLockedMargin,
  roundPrice,
  roundQuantity,
  SYMBOL_SPECS,
  type AccountSummaryDto,
  type EnrichedPositionDto,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import {
  calculateOrderPreview,
  calculateSliderOrderQuantity,
  getEntryCapacity,
  notionalToQuantity,
  quantityToNotional,
  validateOrderSubmission,
  validateOrderTpSl,
} from '../lib/order-form-math';

function makePosition(
  overrides: Partial<EnrichedPositionDto> = {},
): EnrichedPositionDto {
  return {
    id: 'pos-1',
    symbol: 'BTCUSDT',
    side: 'LONG',
    marginMode: 'ISOLATED',
    leverage: 10,
    quantity: 0.2,
    entryPrice: 95_000,
    markPrice: 95_000,
    notional: 19_000,
    initialMargin: 1_900,
    isolatedMargin: 1_900,
    maintenanceMargin: 76,
    unrealizedPnl: 0,
    roePercent: 0,
    liquidationPrice: 85_843.4,
    marginRatio: 4,
    takeProfitPrice: null,
    stopLossPrice: null,
    openedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeAccount(
  overrides: Partial<AccountSummaryDto> = {},
): AccountSummaryDto {
  return {
    walletBalance: 10_000,
    initialBalance: 10_000,
    availableBalance: 10_000,
    totalEquity: 10_000,
    unrealizedPnl: 0,
    realizedPnl: 0,
    roiPercent: 0,
    isolatedUsed: 0,
    crossInitialMargin: 0,
    orderLockedMargin: 0,
    crossEquity: 10_000,
    totalCrossMM: 0,
    marginRatio: 0,
    resetCount: 0,
    ...overrides,
  };
}

describe('order-form-math', () => {
  describe('calculateSliderOrderQuantity', () => {
    it.each<SymbolCode>(['BTCUSDT', 'ETHUSDT', 'SOLUSDT'])(
      'computes 25/50/75/100%% quantities within available balance for %s',
      (symbol) => {
        const price = SYMBOL_SPECS[symbol].defaultReferencePrice;
        const availableBalance = 10_000;
        const leverage = 10;

        const qtys = [25, 50, 75, 100].map((percent) =>
          calculateSliderOrderQuantity({
            symbol,
            availableBalance,
            price,
            leverage,
            percent,
          }),
        );

        expect(qtys[0]).toBeGreaterThan(0);
        expect(qtys[1]).toBeGreaterThanOrEqual(qtys[0]!);
        expect(qtys[2]).toBeGreaterThanOrEqual(qtys[1]!);
        expect(qtys[3]).toBeGreaterThanOrEqual(qtys[2]!);

        for (const qty of qtys) {
          const locked = calculateOrderLockedMargin(price, qty, leverage, false);
          expect(locked).toBeLessThanOrEqual(availableBalance);
        }
      },
    );

    it('handles reduceOnly slider quantities accurately', () => {
      const longPos = makePosition({ symbol: 'BTCUSDT', side: 'LONG', quantity: 0.4 });
      const shortPos = makePosition({ symbol: 'ETHUSDT', side: 'SHORT', quantity: 1.5 });

      expect(
        calculateSliderOrderQuantity({
          symbol: 'BTCUSDT',
          availableBalance: 0,
          price: 95_000,
          leverage: 10,
          percent: 50,
          reduceOnly: true,
          currentPosition: longPos,
          orderSide: 'SELL',
        }),
      ).toBe(0.2);

      expect(
        calculateSliderOrderQuantity({
          symbol: 'BTCUSDT',
          availableBalance: 0,
          price: 95_000,
          leverage: 10,
          percent: 100,
          reduceOnly: true,
          currentPosition: longPos,
          orderSide: 'SELL',
        }),
      ).toBe(0.4);

      expect(
        calculateSliderOrderQuantity({
          symbol: 'BTCUSDT',
          availableBalance: 5_000,
          price: 95_000,
          leverage: 10,
          percent: 50,
          reduceOnly: true,
          currentPosition: longPos,
          orderSide: 'BUY',
        }),
      ).toBe(0);

      expect(
        calculateSliderOrderQuantity({
          symbol: 'ETHUSDT',
          availableBalance: 0,
          price: 3_400,
          leverage: 10,
          percent: 100,
          reduceOnly: true,
          currentPosition: shortPos,
          orderSide: 'BUY',
        }),
      ).toBe(1.5);

      expect(
        calculateSliderOrderQuantity({
          symbol: 'BTCUSDT',
          availableBalance: 5_000,
          price: 95_000,
          leverage: 10,
          percent: 100,
          reduceOnly: true,
          currentPosition: null,
        }),
      ).toBe(0);
    });

    it('returns 0 for invalid or non-positive inputs', () => {
      expect(
        calculateSliderOrderQuantity({
          symbol: 'BTCUSDT',
          availableBalance: 0,
          price: 95_000,
          leverage: 10,
          percent: 50,
        }),
      ).toBe(0);
      expect(
        calculateSliderOrderQuantity({
          symbol: 'BTCUSDT',
          availableBalance: Number.NaN,
          price: 95_000,
          leverage: 10,
          percent: 50,
        }),
      ).toBe(0);
      expect(
        calculateSliderOrderQuantity({
          symbol: 'BTCUSDT',
          availableBalance: 10_000,
          price: -10,
          leverage: 10,
          percent: 50,
        }),
      ).toBe(0);
    });

    it('never exceeds availableBalance on crafted 5e-10 step boundaries', () => {
      const cases: Array<{ symbol: SymbolCode; price: number; leverage: number }> = [
        { symbol: 'BTCUSDT', price: 95_000, leverage: 1 },
        { symbol: 'BTCUSDT', price: 95_123.4, leverage: 10 },
        { symbol: 'ETHUSDT', price: 3_456.78, leverage: 10 },
        { symbol: 'SOLUSDT', price: 212.34, leverage: 5 },
      ];
      for (const { symbol, price, leverage } of cases) {
        const step = SYMBOL_SPECS[symbol].stepSize;
        const costPerUnit = price * (1 / leverage + 0.0005);
        for (const n of [1, 10, 25]) {
          const bal = (n - 5e-10) * step * costPerUnit;
          const qty = calculateSliderOrderQuantity({
            symbol,
            availableBalance: bal,
            price,
            leverage,
            percent: 100,
          });
          const locked = calculateOrderLockedMargin(price, qty, leverage, false);
          expect(locked).toBeLessThanOrEqual(bal);
        }
      }
    });

    it('passes validateOrderSubmission on 100% MARKET slider when sub-tick markPrice rounds up or down', () => {
      const upRef = 95_123.46;
      const upSliderPrice = roundPrice('BTCUSDT', upRef);
      expect(upSliderPrice).toBe(95_123.5);

      const pinnedBalance = calculateOrderLockedMargin(upRef, 0.1, 10, false);
      const upQty = calculateSliderOrderQuantity({
        symbol: 'BTCUSDT',
        availableBalance: pinnedBalance,
        price: upSliderPrice,
        leverage: 10,
        percent: 100,
      });

      expect(upQty).toBe(0.099);
      const upNotional = quantityToNotional(upQty, upSliderPrice);
      expect(notionalToQuantity('BTCUSDT', upNotional, upSliderPrice)).toBe(upQty);
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: upQty,
          referencePrice: upRef,
          reduceOnly: false,
          takeProfitPrice: null,
          stopLossPrice: null,
          availableBalance: pinnedBalance,
        }).valid,
      ).toBe(true);

      const downRef = 95_123.44;
      const downSliderPrice = roundPrice('BTCUSDT', downRef);
      expect(downSliderPrice).toBe(95_123.4);

      const downBal = calculateOrderLockedMargin(downSliderPrice, 0.1, 10, false);
      const downQty = calculateSliderOrderQuantity({
        symbol: 'BTCUSDT',
        availableBalance: downBal,
        price: downSliderPrice,
        leverage: 10,
        percent: 100,
      });
      expect(downQty).toBe(0.1);
      const downNotional = quantityToNotional(downQty, downSliderPrice);
      expect(notionalToQuantity('BTCUSDT', downNotional, downSliderPrice)).toBe(downQty);
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: downQty,
          referencePrice: downRef,
          reduceOnly: false,
          takeProfitPrice: null,
          stopLossPrice: null,
          availableBalance: downBal,
        }).valid,
      ).toBe(true);
    });
  });

  describe('quantityToNotional & notionalToQuantity', () => {
    it('round-trips quantity -> notional -> quantity without truncation loss', () => {
      const btcNotional = quantityToNotional(0.003, 95_123.4);
      expect(btcNotional).toBe(285.3702);
      expect(notionalToQuantity('BTCUSDT', btcNotional, 95_123.4)).toBe(0.003);

      const ethNotional = quantityToNotional(1.23, 3_456.78);
      expect(notionalToQuantity('ETHUSDT', ethNotional, 3_456.78)).toBe(1.23);

      const solNotional = quantityToNotional(4.5, 212.34);
      expect(notionalToQuantity('SOLUSDT', solNotional, 212.34)).toBe(4.5);
    });

    it('preserves 150/150 tick-aligned and 1800/1800 multi-decimal round-trips', () => {
      const tickPrices: Record<SymbolCode, number> = {
        BTCUSDT: 95_123.4,
        ETHUSDT: 3_456.78,
        SOLUSDT: 212.34,
      };
      for (const symbol of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'] as const) {
        const step = SYMBOL_SPECS[symbol].stepSize;
        const price = tickPrices[symbol];
        for (let i = 1; i <= 50; i += 1) {
          const qty = roundQuantity(symbol, i * step);
          const notional = quantityToNotional(qty, price);
          expect(notionalToQuantity(symbol, notional, price)).toBe(qty);
        }
      }

      const multiDecimalPrices = [
        212.345678,
        212.345674,
        3_456.789123,
        95_123.456789,
        1_234.567891,
        99.987654,
        45_678.123456,
        12.345678,
        567.891234,
        78_901.234567,
        345.678912,
        6_789.012345,
      ];
      let checked = 0;
      for (const symbol of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'] as const) {
        const step = SYMBOL_SPECS[symbol].stepSize;
        for (const price of multiDecimalPrices) {
          for (let i = 1; i <= 50; i += 1) {
            const qty = roundQuantity(symbol, i * step);
            const notional = quantityToNotional(qty, price);
            expect(notionalToQuantity(symbol, notional, price)).toBe(qty);
            checked += 1;
          }
        }
      }
      expect(checked).toBe(1800);
    });

    it('keeps notionalToQuantity(symbol, userTypedUsdt, price) * price <= userTypedUsdt + epsilon', () => {
      const prices = [212.345678, 3_456.789123, 95_123.456789];
      const inputs = [5, 10, 50.12, 100, 285.37, 999.99, 5_432.1];
      for (const symbol of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'] as const) {
        for (const price of prices) {
          for (const userUsdt of inputs) {
            const qty = notionalToQuantity(symbol, userUsdt, price);
            expect(qty * price).toBeLessThanOrEqual(userUsdt + 1e-6);
          }
        }
      }
    });

    it('returns 0 on invalid inputs', () => {
      expect(quantityToNotional(-1, 95_000)).toBe(0);
      expect(quantityToNotional(1, Number.NaN)).toBe(0);
      expect(notionalToQuantity('BTCUSDT', 0, 95_000)).toBe(0);
      expect(notionalToQuantity('BTCUSDT', 100, -1)).toBe(0);
    });
  });

  describe('calculateOrderPreview', () => {
    it('computes ISOLATED LONG and SHORT previews including margin and liq price', () => {
      const longPreview = calculateOrderPreview({
        symbol: 'BTCUSDT',
        side: 'BUY',
        marginMode: 'ISOLATED',
        leverage: 10,
        price: 95_000,
        quantity: 0.1,
        reduceOnly: false,
        availableBalance: 10_000,
      });

      expect(longPreview.notional).toBe(9_500);
      expect(longPreview.initialMargin).toBe(950);
      expect(longPreview.estimatedFee).toBe(4.75);
      expect(longPreview.requiredMargin).toBe(954.75);
      expect(longPreview.hasInsufficientMargin).toBe(false);
      expect(longPreview.estimatedLiquidationPrice).toBeLessThan(95_000);
      expect(longPreview.estimatedLiquidationPrice).toBeGreaterThan(85_000);

      const shortPreview = calculateOrderPreview({
        symbol: 'BTCUSDT',
        side: 'SELL',
        marginMode: 'ISOLATED',
        leverage: 10,
        price: 95_000,
        quantity: 0.1,
        reduceOnly: false,
        availableBalance: 10_000,
      });

      expect(shortPreview.estimatedLiquidationPrice).toBeGreaterThan(95_000);
    });

    it('clamps 1x ISOLATED LONG liquidation price to 0', () => {
      const preview = calculateOrderPreview({
        symbol: 'BTCUSDT',
        side: 'BUY',
        marginMode: 'ISOLATED',
        leverage: 1,
        price: 95_000,
        quantity: 0.05,
        reduceOnly: false,
        availableBalance: 10_000,
      });
      expect(preview.estimatedLiquidationPrice).toBe(0);
    });

    it('computes CROSS liquidation preview and detects insufficient margin', () => {
      const account = makeAccount({ crossEquity: 1_000, totalCrossMM: 0 });
      const preview = calculateOrderPreview({
        symbol: 'ETHUSDT',
        side: 'BUY',
        marginMode: 'CROSS',
        leverage: 10,
        price: 3_400,
        quantity: 1,
        reduceOnly: false,
        availableBalance: 300,
        account,
      });

      expect(preview.hasInsufficientMargin).toBe(true);
      expect(preview.estimatedLiquidationPrice).not.toBeNull();
      expect(preview.estimatedLiquidationPrice!).toBeLessThan(3_400);
    });

    it('returns null liquidation price on full close and updates on same-side add', () => {
      const existing = makePosition({
        symbol: 'BTCUSDT',
        side: 'LONG',
        quantity: 0.2,
        entryPrice: 95_000,
        isolatedMargin: 1_900,
        liquidationPrice: 85_843.4,
      });

      const fullClose = calculateOrderPreview({
        symbol: 'BTCUSDT',
        side: 'SELL',
        marginMode: 'ISOLATED',
        leverage: 10,
        price: 96_000,
        quantity: 0.2,
        reduceOnly: true,
        availableBalance: 8_000,
        currentPosition: existing,
      });
      expect(fullClose.requiredMargin).toBe(0);
      expect(fullClose.estimatedLiquidationPrice).toBeNull();

      const addOrder = calculateOrderPreview({
        symbol: 'BTCUSDT',
        side: 'BUY',
        marginMode: 'ISOLATED',
        leverage: 10,
        price: 97_000,
        quantity: 0.2,
        reduceOnly: false,
        availableBalance: 8_000,
        currentPosition: existing,
      });
      expect(addOrder.estimatedLiquidationPrice).toBeGreaterThan(
        existing.liquidationPrice,
      );
    });

    it('uses existing ISOLATED position leverage (effectiveLeverage) on same-side add even when preference leverage differs', () => {
      const existing = makePosition({
        symbol: 'BTCUSDT',
        side: 'LONG',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.2,
        entryPrice: 95_000,
        markPrice: 96_000,
        isolatedMargin: 1_900,
        liquidationPrice: 85_843.4,
      });

      const preview = calculateOrderPreview({
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 20,
        price: 96_000,
        referencePrice: 96_000,
        quantity: 0.2,
        reduceOnly: false,
        availableBalance: 8_000,
        currentPosition: existing,
      });

      const expectedMetrics = calculateAccountMetrics({
        walletBalance: 10_000,
        positions: [
          {
            id: 'pos-merged',
            symbol: 'BTCUSDT',
            side: 'LONG',
            marginMode: 'ISOLATED',
            leverage: 10,
            quantity: 0.4,
            entryPrice: 95_500,
            isolatedMargin: 3_820,
            takeProfitPrice: null,
            stopLossPrice: null,
          },
        ],
        openOrders: [],
        markPrices: { BTCUSDT: 96_000 },
      });
      const expectedLiq = expectedMetrics.positionMetrics.get('pos-merged')?.liquidationPrice;

      expect(preview.initialMargin).toBe(1_920);
      expect(expectedLiq).toBe(86_295.2);
      expect(preview.estimatedLiquidationPrice).toBe(86_295.2);
    });

    it('computes exact ISOLATED -> CROSS flip liquidation price matching calculateAccountMetrics', () => {
      const isolatedPos = makePosition({
        symbol: 'BTCUSDT',
        side: 'LONG',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.2,
        entryPrice: 95_000,
        markPrice: 96_000,
        isolatedMargin: 1_900,
        unrealizedPnl: 200,
        maintenanceMargin: 76.8,
      });

      const accountBefore = makeAccount({
        walletBalance: 5_000,
        isolatedUsed: 1_900,
        availableBalance: 3_100,
        crossEquity: 3_100,
        totalCrossMM: 0,
      });

      const preview = calculateOrderPreview({
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'CROSS',
        leverage: 10,
        price: 96_000,
        referencePrice: 96_000,
        quantity: 0.4,
        reduceOnly: false,
        availableBalance: 3_100,
        account: accountBefore,
        currentPosition: isolatedPos,
      });

      const expectedPostFlip = calculateAccountMetrics({
        walletBalance: 5_000 + 200 - 19.2,
        positions: [
          {
            id: 'pos-flipped',
            symbol: 'BTCUSDT',
            side: 'SHORT',
            marginMode: 'CROSS',
            leverage: 10,
            quantity: 0.2,
            entryPrice: 96_000,
            isolatedMargin: 0,
            takeProfitPrice: null,
            stopLossPrice: null,
          },
        ],
        openOrders: [],
        markPrices: { BTCUSDT: 96_000 },
      });

      const exactLiq = expectedPostFlip.positionMetrics.get('pos-flipped')?.liquidationPrice;
      expect(exactLiq).toBe(121_418.3);
      expect(preview.estimatedLiquidationPrice).toBe(exactLiq);
      expect(preview.hasInsufficientMargin).toBe(false);
    });

    it('aligns hasInsufficientMargin tolerance (+1e-9) and opposite-side close exemption with validateOrderSubmission', () => {
      const req = calculateOrderLockedMargin(95_000, 0.1, 10, false);
      const nearBalance = req - 5e-10;
      const previewNear = calculateOrderPreview({
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        price: 95_000,
        referencePrice: 95_000,
        quantity: 0.1,
        reduceOnly: false,
        availableBalance: nearBalance,
      });
      const validNear = validateOrderSubmission({
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
        referencePrice: 95_000,
        reduceOnly: false,
        takeProfitPrice: null,
        stopLossPrice: null,
        availableBalance: nearBalance,
      });
      expect(previewNear.hasInsufficientMargin).toBe(false);
      expect(validNear.valid).toBe(true);

      const existingLong = makePosition({ symbol: 'BTCUSDT', side: 'LONG', quantity: 0.2 });
      const closePreview = calculateOrderPreview({
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        price: 95_000,
        referencePrice: 95_000,
        quantity: 0.2,
        reduceOnly: false,
        availableBalance: 0,
        currentPosition: existingLong,
      });
      expect(closePreview.hasInsufficientMargin).toBe(false);
      expect(closePreview.requiredMargin).toBe(0);
    });
  });

  describe('validateOrderTpSl & validateOrderSubmission', () => {
    it('rejects negative, zero, NaN, and directionally invalid TP/SL', () => {
      expect(validateOrderTpSl('BUY', 95_000, 96_000, 94_000).valid).toBe(true);
      expect(validateOrderTpSl('BUY', 95_000, 96_000, -5).valid).toBe(false);
      expect(validateOrderTpSl('BUY', 95_000, 0, 94_000).valid).toBe(false);
      expect(validateOrderTpSl('BUY', 95_000, Number.NaN, null).valid).toBe(false);
      expect(validateOrderTpSl('BUY', 95_000, 94_000, null).valid).toBe(false);
      expect(validateOrderTpSl('SELL', 95_000, 96_000, null).valid).toBe(false);
      expect(validateOrderTpSl('SELL', 95_000, 94_000, 96_000).valid).toBe(true);
    });

    it('validates minQty, minNotional, reduceOnly, and margin bounds', () => {
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.0005,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: null,
          stopLossPrice: null,
          availableBalance: 10_000,
        }).valid,
      ).toBe(false);

      expect(
        validateOrderSubmission({
          symbol: 'SOLUSDT',
          side: 'BUY',
          type: 'LIMIT',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
          limitPrice: 20,
          referencePrice: 200,
          reduceOnly: false,
          takeProfitPrice: null,
          stopLossPrice: null,
          availableBalance: 10_000,
        }).valid,
      ).toBe(false);

      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'SELL',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
          referencePrice: 95_000,
          reduceOnly: true,
          takeProfitPrice: null,
          stopLossPrice: null,
          availableBalance: 0,
          currentPosition: null,
        }).valid,
      ).toBe(false);

      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: 98_000,
          stopLossPrice: 92_000,
          availableBalance: 10_000,
        }).valid,
      ).toBe(true);
    });

    it('matches backend TradingEngine validation parity cases', () => {
      const longPos = makePosition({ symbol: 'BTCUSDT', side: 'LONG', quantity: 0.2 });
      const solShortPos = makePosition({
        symbol: 'SOLUSDT',
        side: 'SHORT',
        quantity: 0.5,
        entryPrice: 40,
        markPrice: 40,
      });

      // 1. Rejects reduceOnly + TP/SL
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'SELL',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
          referencePrice: 95_000,
          reduceOnly: true,
          takeProfitPrice: 94_000,
          stopLossPrice: 96_000,
          availableBalance: 0,
          currentPosition: longPos,
        }).valid,
      ).toBe(false);

      // 2. Rejects non-step quantity (0.0015 BTC)
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.0015,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: null,
          stopLossPrice: null,
          availableBalance: 10_000,
        }).valid,
      ).toBe(false);

      // 3. Rejects non-tick limitPrice (95000.05 BTC)
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'LIMIT',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
          limitPrice: 95_000.05,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: null,
          stopLossPrice: null,
          availableBalance: 10_000,
        }).valid,
      ).toBe(false);

      // 4. Rejects non-tick TP/SL (96000.05 BTC)
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: 96_000.05,
          stopLossPrice: null,
          availableBalance: 10_000,
        }).valid,
      ).toBe(false);

      // 5. Exempts reduceOnly from minNotional (< 5 USDT)
      expect(
        validateOrderSubmission({
          symbol: 'SOLUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
          referencePrice: 40,
          reduceOnly: true,
          takeProfitPrice: null,
          stopLossPrice: null,
          availableBalance: 0,
          currentPosition: solShortPos,
        }).valid,
      ).toBe(true);

      // 6. Allows non-reduceOnly opposite-side close with 0 available balance on MARKET
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'SELL',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.2,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: null,
          stopLossPrice: null,
          availableBalance: 0,
          currentPosition: longPos,
        }).valid,
      ).toBe(true);

      // 7. Validates marketable LIMIT TP/SL against referencePrice (markPrice), not limitPrice
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'LIMIT',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
          limitPrice: 96_000,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: 95_500,
          stopLossPrice: 94_000,
          availableBalance: 10_000,
        }).valid,
      ).toBe(true);

      // 8. Resting LIMIT opposite-side requires margin, while flip uses released margin + PnL
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'SELL',
          type: 'LIMIT',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.2,
          limitPrice: 96_000,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: null,
          stopLossPrice: null,
          availableBalance: 0,
          currentPosition: longPos,
        }).valid,
      ).toBe(false);

      // Flip 0.2 -> 0.4 at 95_000: released 1900 - closeFee 9.5 = 1890.5 >= remReq (1909.5) is false if available=0, true if available=20
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'SELL',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.4,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: null,
          stopLossPrice: null,
          availableBalance: 0,
          currentPosition: longPos,
        }).valid,
      ).toBe(false);

      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'SELL',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.4,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: null,
          stopLossPrice: null,
          availableBalance: 20,
          currentPosition: longPos,
        }).valid,
      ).toBe(true);
    });

    it('rejects non-reduceOnly opposite-side reducing/closing orders with TP/SL while allowing flips (#11.2)', () => {
      const longPos = makePosition({ symbol: 'BTCUSDT', side: 'LONG', quantity: 0.2 });

      // Partial reduce (0.1 < 0.2) MARKET with TP
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'SELL',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: 94_000,
          stopLossPrice: null,
          availableBalance: 10_000,
          currentPosition: longPos,
        }).valid,
      ).toBe(false);

      // Exact close (0.2 === 0.2) LIMIT resting with SL
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'SELL',
          type: 'LIMIT',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.2,
          limitPrice: 96_000,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: null,
          stopLossPrice: 97_000,
          availableBalance: 10_000,
          currentPosition: longPos,
        }).valid,
      ).toBe(false);

      // Tolerance boundary (0.2 + 5e-10 <= 0.2 + 1e-9)
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'SELL',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.2 + 5e-10,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: 94_000,
          stopLossPrice: 96_000,
          availableBalance: 10_000,
          currentPosition: longPos,
        }).valid,
      ).toBe(false);

      // Opposite-side close WITHOUT TP/SL remains allowed
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'SELL',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.2,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: null,
          stopLossPrice: null,
          availableBalance: 10_000,
          currentPosition: longPos,
        }).valid,
      ).toBe(true);

      // Flipping order (0.4 > 0.2) with valid SHORT TP/SL remains allowed
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'SELL',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.4,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: 92_000,
          stopLossPrice: 97_000,
          availableBalance: 10_000,
          currentPosition: longPos,
        }).valid,
      ).toBe(true);

      // Same-side addition with valid LONG TP/SL remains allowed
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
          referencePrice: 95_000,
          reduceOnly: false,
          takeProfitPrice: 98_000,
          stopLossPrice: 92_000,
          availableBalance: 10_000,
          currentPosition: longPos,
        }).valid,
      ).toBe(true);
    });

    it('uses roundPrice(symbol, referencePrice) for marketable TP/SL validation (#11.3)', () => {
      // roundPrice('BTCUSDT', 95_000.04) === 95_000.0 -> SL 95_000.0 is NOT < 95_000.0
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
          referencePrice: 95_000.04,
          reduceOnly: false,
          takeProfitPrice: null,
          stopLossPrice: 95_000.0,
          availableBalance: 10_000,
        }).valid,
      ).toBe(false);

      // roundPrice('BTCUSDT', 95_000.06) === 95_000.1 -> TP 95_000.1 is NOT > 95_000.1
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
          referencePrice: 95_000.06,
          reduceOnly: false,
          takeProfitPrice: 95_000.1,
          stopLossPrice: null,
          availableBalance: 10_000,
        }).valid,
      ).toBe(false);

      // Marketable SELL LIMIT: roundPrice('BTCUSDT', 95_000.06) === 95_000.1 -> SL 95_000.1 is NOT > 95_000.1
      expect(
        validateOrderSubmission({
          symbol: 'BTCUSDT',
          side: 'SELL',
          type: 'LIMIT',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
          limitPrice: 94_900.0,
          referencePrice: 95_000.06,
          reduceOnly: false,
          takeProfitPrice: null,
          stopLossPrice: 95_000.1,
          availableBalance: 10_000,
        }).valid,
      ).toBe(false);
    });
  });

  describe('ISOLATED entry cap', () => {
    const account = makeAccount({ walletBalance: 9_952.5, availableBalance: 15_202.5 });
    const order = {
      symbol: 'ETHUSDT' as const,
      side: 'BUY' as const,
      type: 'MARKET' as const,
      leverage: 1,
      quantity: 4,
      referencePrice: 3_400,
      reduceOnly: false,
      takeProfitPrice: null,
      stopLossPrice: null,
      availableBalance: 15_202.5,
      account,
    };

    it('does not let ISOLATED orders use unrealized CROSS profit', () => {
      expect(validateOrderSubmission({ ...order, marginMode: 'ISOLATED' }).valid).toBe(false);
      expect(validateOrderSubmission({ ...order, marginMode: 'CROSS' }).valid).toBe(true);
      expect(
        calculateOrderPreview({ ...order, price: 3_400, marginMode: 'ISOLATED' })
          .hasInsufficientMargin,
      ).toBe(true);
      expect(getEntryCapacity('ISOLATED', 15_202.5, account)).toBe(9_952.5);
    });

    it('caps the re-opened remainder of an ISOLATED flip', () => {
      const flip = {
        ...order,
        side: 'SELL' as const,
        marginMode: 'ISOLATED' as const,
        availableBalance: 11_802.5,
        account: makeAccount({ walletBalance: 9_950.8, isolatedUsed: 3_400 }),
        currentPosition: makePosition({
          symbol: 'ETHUSDT',
          leverage: 1,
          quantity: 1,
          entryPrice: 3_400,
          isolatedMargin: 3_400,
        }),
      };
      expect(validateOrderSubmission({ ...flip, quantity: 4 }).valid).toBe(false);
      expect(validateOrderSubmission({ ...flip, quantity: 3 }).valid).toBe(true);
    });

    it('rejects quantities beyond the order ceiling', () => {
      expect(
        validateOrderSubmission({ ...order, marginMode: 'CROSS', quantity: 2e303 }).valid,
      ).toBe(false);
    });
  });
});
