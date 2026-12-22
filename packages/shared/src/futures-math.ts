import type {
  AccountSummaryDto,
  FeeRole,
  MarginMode,
  PositionSide,
} from './api.js';
import {
  INITIAL_BALANCE_USDT,
  MAKER_FEE_RATE,
  SYMBOL_SPECS,
  TAKER_FEE_RATE,
  type SymbolCode,
} from './constants.js';

export interface PositionMathInput {
  id: string;
  symbol: SymbolCode;
  side: PositionSide;
  marginMode: MarginMode;
  leverage: number;
  quantity: number;
  entryPrice: number;
  isolatedMargin: number;
  takeProfitPrice: number | null;
  stopLossPrice: number | null;
}

export interface OpenOrderMarginInput {
  lockedMargin: number;
}

export interface ComputedPositionMetrics {
  id: string;
  symbol: SymbolCode;
  markPrice: number;
  notional: number;
  initialMargin: number;
  maintenanceMargin: number;
  unrealizedPnl: number;
  roePercent: number;
  liquidationPrice: number;
  marginRatio: number;
}

export interface ComputedAccountResult {
  account: AccountSummaryDto;
  positionMetrics: Map<string, ComputedPositionMetrics>;
  isCrossLiquidated: boolean;
}

export interface FundingAllocationInput {
  marginMode: MarginMode;
  fundingFee: number;
  walletBalance: number;
  availableBalance: number;
  isolatedMargin: number;
  otherIsolatedUsed: number;
}

export interface FundingAllocationResult {
  actualAmount: number;
  walletBalanceAfter: number;
  isolatedMarginDelta: number;
  isolatedMarginAfter: number;
}

export interface LeverageAdjustmentPlan {
  nextIsolatedMargin: number;
  isolatedMarginDelta: number;
  crossInitialMarginDelta: number;
  orderLockedMarginDelta: number;
  totalMarginDelta: number;
  estimatedLiquidationPrice: number | null;
}

function decimalsFromStep(step: number): number {
  const str = step.toString();
  const dot = str.indexOf('.');
  return dot === -1 ? 0 : str.length - dot - 1;
}

export function roundToDecimals(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const absRounded = Math.round((Math.abs(value) + Number.EPSILON) * factor) / factor;
  if (absRounded === 0) return 0;
  return value < 0 ? -absRounded : absRounded;
}

export function roundToStep(value: number, step: number): number {
  if (step <= 0 || !Number.isFinite(value)) return 0;
  const decimals = decimalsFromStep(step);
  return roundToDecimals(Math.round(value / step) * step, decimals);
}

export function floorToStep(value: number, step: number): number {
  if (step <= 0 || !Number.isFinite(value) || value <= 0) return 0;
  const decimals = decimalsFromStep(step);
  // Add small relative tolerance to avoid IEEE-754 under-flooring exact multiples
  return roundToDecimals(Math.floor(value / step + 1e-9) * step, decimals);
}

export function roundPrice(symbol: SymbolCode, price: number): number {
  return roundToStep(price, SYMBOL_SPECS[symbol].tickSize);
}

export function roundQuantity(symbol: SymbolCode, quantity: number): number {
  return roundToStep(quantity, SYMBOL_SPECS[symbol].stepSize);
}

export function floorQuantity(symbol: SymbolCode, quantity: number): number {
  return floorToStep(quantity, SYMBOL_SPECS[symbol].stepSize);
}

export function roundUsdt(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return roundToDecimals(value, 6);
}

export function calculateUnrealizedPnl(
  side: PositionSide,
  entryPrice: number,
  markPrice: number,
  quantity: number,
): number {
  const diff = side === 'LONG' ? markPrice - entryPrice : entryPrice - markPrice;
  return roundUsdt(diff * quantity);
}

export function calculateInitialMargin(
  entryPrice: number,
  quantity: number,
  leverage: number,
): number {
  if (leverage <= 0) return 0;
  return roundUsdt((entryPrice * quantity) / leverage);
}

export function calculateMaintenanceMargin(
  symbol: SymbolCode,
  markPrice: number,
  quantity: number,
): number {
  const mmr = SYMBOL_SPECS[symbol].mmr;
  return roundUsdt(markPrice * quantity * mmr);
}

export function calculateRoePercent(unrealizedPnl: number, initialMargin: number): number {
  if (initialMargin <= 0) return 0;
  return roundToDecimals((unrealizedPnl / initialMargin) * 100, 2);
}

export function calculateFee(price: number, quantity: number, role: FeeRole): number {
  const rate = role === 'MAKER' ? MAKER_FEE_RATE : TAKER_FEE_RATE;
  return roundUsdt(price * quantity * rate);
}

/**
 * Standard Binance USDT-M perpetual funding fee formula:
 * fundingFee = -sideSign * (markPrice * quantity) * fundingRate
 * Positive return value => user receives USDT; negative => user pays USDT.
 */
export function calculateFundingFee(
  side: PositionSide,
  markPrice: number,
  quantity: number,
  fundingRate: number,
): number {
  if (
    !Number.isFinite(markPrice) ||
    !Number.isFinite(quantity) ||
    !Number.isFinite(fundingRate) ||
    markPrice <= 0 ||
    quantity <= 0 ||
    fundingRate === 0
  ) {
    return 0;
  }
  const sideSign = side === 'LONG' ? 1 : -1;
  const raw = roundUsdt(-sideSign * markPrice * quantity * fundingRate);
  return raw === 0 ? 0 : raw;
}

/**
 * Allocates a funding settlement across walletBalance and isolatedMargin
 * following Binance USDT-M standard rules:
 * - Credits (+): always credited to walletBalance (isolatedMargin unchanged).
 * - CROSS debits (-): deducted from walletBalance, clamped at otherIsolatedUsed.
 *   A wallet already below that floor is left as is; a debit never credits it.
 * - ISOLATED debits (-): deducted from free available balance first (bounded by
 *   crossWalletBalance so other positions' margins are never touched); any shortfall
 *   is deducted from this position's isolatedMargin (clamped at 0) and walletBalance.
 */
export function allocateFundingPayment(
  params: FundingAllocationInput,
): FundingAllocationResult {
  const walletBalance = roundUsdt(params.walletBalance);
  const isolatedMargin = roundUsdt(Math.max(0, params.isolatedMargin));
  const otherIsolatedUsed = roundUsdt(Math.max(0, params.otherIsolatedUsed));
  const fundingFee = roundUsdt(params.fundingFee);

  if (fundingFee === 0) {
    return {
      actualAmount: 0,
      walletBalanceAfter: walletBalance,
      isolatedMarginDelta: 0,
      isolatedMarginAfter: isolatedMargin,
    };
  }

  if (fundingFee > 0) {
    return {
      actualAmount: fundingFee,
      walletBalanceAfter: roundUsdt(walletBalance + fundingFee),
      isolatedMarginDelta: 0,
      isolatedMarginAfter: isolatedMargin,
    };
  }

  const cost = roundUsdt(-fundingFee);

  if (params.marginMode === 'CROSS') {
    const walletBalanceAfter = roundUsdt(
      Math.max(Math.min(otherIsolatedUsed, walletBalance), walletBalance - cost),
    );
    const actualAmount = roundUsdt(walletBalanceAfter - walletBalance);
    return {
      actualAmount: actualAmount === 0 ? 0 : actualAmount,
      walletBalanceAfter,
      isolatedMarginDelta: 0,
      isolatedMarginAfter: isolatedMargin,
    };
  }

  // ISOLATED debit: free available balance first, then shortfall from this position's isolatedMargin
  const crossWalletCap = Math.max(
    0,
    roundUsdt(walletBalance - otherIsolatedUsed - isolatedMargin),
  );
  const usableAvailable = Math.max(
    0,
    roundUsdt(Math.min(Math.max(0, params.availableBalance), crossWalletCap)),
  );
  const paidFromAvailable = roundUsdt(Math.min(cost, usableAvailable));
  const shortfall = roundUsdt(cost - paidFromAvailable);
  const paidFromIsolated =
    shortfall > 0 ? roundUsdt(Math.min(shortfall, isolatedMargin)) : 0;

  const totalPaid = roundUsdt(paidFromAvailable + paidFromIsolated);
  const actualAmount = totalPaid > 0 ? roundUsdt(-totalPaid) : 0;
  const isolatedMarginDelta =
    paidFromIsolated > 0 ? roundUsdt(-paidFromIsolated) : 0;
  const isolatedMarginAfter = roundUsdt(
    Math.max(0, isolatedMargin - paidFromIsolated),
  );
  const walletBalanceAfter = roundUsdt(walletBalance + actualAmount);

  return {
    actualAmount,
    walletBalanceAfter,
    isolatedMarginDelta,
    isolatedMarginAfter,
  };
}

/**
 * Margin that may back a new entry. CROSS can use the whole available balance, which
 * includes unrealized CROSS profit. ISOLATED margin is locked out of the wallet, so it
 * is additionally capped by the realized crossWalletBalance (walletBalance - isolatedUsed).
 * Not clamped at 0: callers compare it directly against the required margin.
 */
export function calculateEntryMarginCapacity(params: {
  marginMode: MarginMode;
  availableBalance: number;
  walletBalance: number;
  isolatedUsed: number;
}): number {
  if (params.marginMode === 'CROSS') return params.availableBalance;
  return Math.min(
    params.availableBalance,
    roundUsdt(params.walletBalance - params.isolatedUsed),
  );
}

/**
 * Maximum USDT that can be added to an isolated position's margin without
 * exceeding either availableBalance or crossWalletBalance (walletBalance - isolatedUsed).
 */
export function calculateMaxAddableIsolatedMargin(params: {
  availableBalance: number;
  walletBalance: number;
  isolatedUsed: number;
}): number {
  if (
    !Number.isFinite(params.availableBalance) ||
    !Number.isFinite(params.walletBalance) ||
    !Number.isFinite(params.isolatedUsed)
  ) {
    return 0;
  }
  const crossWalletCap = Math.max(
    0,
    roundUsdt(params.walletBalance - params.isolatedUsed),
  );
  const avail = Math.max(0, roundUsdt(params.availableBalance));
  return roundUsdt(Math.min(avail, crossWalletCap));
}

/**
 * Binance standard maximum removable margin for an ISOLATED position:
 * Only excess above max(requiredInitialMargin, maintenanceMargin) can be withdrawn,
 * and unrealized losses reduce withdrawable amount (unrealized profit cannot be withdrawn).
 */
export function calculateMaxRemovableIsolatedMargin(params: {
  symbol: SymbolCode;
  side: PositionSide;
  entryPrice: number;
  markPrice: number;
  quantity: number;
  leverage: number;
  isolatedMargin: number;
}): number {
  if (
    !Number.isFinite(params.entryPrice) ||
    !Number.isFinite(params.markPrice) ||
    !Number.isFinite(params.quantity) ||
    !Number.isFinite(params.leverage) ||
    !Number.isFinite(params.isolatedMargin) ||
    params.entryPrice <= 0 ||
    params.markPrice <= 0 ||
    params.quantity <= 0 ||
    params.leverage <= 0 ||
    params.isolatedMargin <= 0
  ) {
    return 0;
  }
  const requiredIM = calculateInitialMargin(
    params.entryPrice,
    params.quantity,
    params.leverage,
  );
  const mm = calculateMaintenanceMargin(
    params.symbol,
    params.markPrice,
    params.quantity,
  );
  const floorMargin = Math.max(requiredIM, mm);
  const uPnL = calculateUnrealizedPnl(
    params.side,
    params.entryPrice,
    params.markPrice,
    params.quantity,
  );
  const excessOverFloor = params.isolatedMargin - floorMargin;
  const equityOverFloor = params.isolatedMargin + uPnL - floorMargin;
  return roundUsdt(Math.max(0, Math.min(excessOverFloor, equityOverFloor)));
}

/**
 * Plans margin and open-order locked-margin adjustments for changing symbol leverage:
 * - ISOLATED: lowering leverage adds shortfall to isolatedMargin; raising preserves isolatedMargin.
 * - CROSS: recalculates crossInitialMargin delta.
 * - Open LIMIT orders on symbol: recalculates lockedMargin at nextLeverage.
 */
export function planLeverageAdjustment(params: {
  position: {
    symbol: SymbolCode;
    side: PositionSide;
    marginMode: MarginMode;
    leverage: number;
    quantity: number;
    entryPrice: number;
    isolatedMargin: number;
  } | null;
  openLimitOrders: Array<{
    price: number;
    quantity: number;
    reduceOnly: boolean;
    lockedMargin: number;
  }>;
  nextLeverage: number;
}): LeverageAdjustmentPlan {
  const { position, openLimitOrders, nextLeverage } = params;
  let nextIsolatedMargin = 0;
  let isolatedMarginDelta = 0;
  let crossInitialMarginDelta = 0;
  let estimatedLiquidationPrice: number | null = null;

  if (position && nextLeverage > 0) {
    const newRequiredIM = calculateInitialMargin(
      position.entryPrice,
      position.quantity,
      nextLeverage,
    );
    if (position.marginMode === 'ISOLATED') {
      isolatedMarginDelta =
        newRequiredIM > position.isolatedMargin
          ? roundUsdt(newRequiredIM - position.isolatedMargin)
          : 0;
      nextIsolatedMargin = roundUsdt(
        position.isolatedMargin + isolatedMarginDelta,
      );
      estimatedLiquidationPrice = calculateIsolatedLiquidationPrice(
        position.symbol,
        position.side,
        position.entryPrice,
        position.quantity,
        nextIsolatedMargin,
      );
    } else {
      const oldCrossIM = calculateInitialMargin(
        position.entryPrice,
        position.quantity,
        position.leverage,
      );
      crossInitialMarginDelta = roundUsdt(newRequiredIM - oldCrossIM);
    }
  }

  let orderLockedMarginDelta = 0;
  for (const ord of openLimitOrders) {
    const nextLocked = calculateOrderLockedMargin(
      ord.price,
      ord.quantity,
      nextLeverage,
      ord.reduceOnly,
    );
    orderLockedMarginDelta = roundUsdt(
      orderLockedMarginDelta + (nextLocked - ord.lockedMargin),
    );
  }

  const totalMarginDelta = roundUsdt(
    isolatedMarginDelta + crossInitialMarginDelta + orderLockedMarginDelta,
  );

  return {
    nextIsolatedMargin,
    isolatedMarginDelta,
    crossInitialMarginDelta,
    orderLockedMarginDelta,
    totalMarginDelta,
    estimatedLiquidationPrice,
  };
}

export function calculateOrderLockedMargin(
  price: number,
  quantity: number,
  leverage: number,
  reduceOnly: boolean,
): number {
  if (reduceOnly) return 0;
  const initialMargin = calculateInitialMargin(price, quantity, leverage);
  const estimatedTakerFee = calculateFee(price, quantity, 'TAKER');
  return roundUsdt(initialMargin + estimatedTakerFee);
}

export function calculateIsolatedLiquidationPrice(
  symbol: SymbolCode,
  side: PositionSide,
  entryPrice: number,
  quantity: number,
  isolatedMargin: number,
): number {
  if (quantity <= 0) return 0;
  const mmr = SYMBOL_SPECS[symbol].mmr;
  const raw =
    side === 'LONG'
      ? (entryPrice * quantity - isolatedMargin) / (quantity * (1 - mmr))
      : (entryPrice * quantity + isolatedMargin) / (quantity * (1 + mmr));
  return roundPrice(symbol, Math.max(0, raw));
}

export function calculateCrossLiquidationPrice(
  symbol: SymbolCode,
  side: PositionSide,
  entryPrice: number,
  quantity: number,
  extraCrossBuffer: number,
): number {
  if (quantity <= 0) return 0;
  const mmr = SYMBOL_SPECS[symbol].mmr;
  const raw =
    side === 'LONG'
      ? (entryPrice * quantity - extraCrossBuffer) / (quantity * (1 - mmr))
      : (entryPrice * quantity + extraCrossBuffer) / (quantity * (1 + mmr));
  return roundPrice(symbol, Math.max(0, raw));
}

export function isIsolatedLiquidated(
  symbol: SymbolCode,
  side: PositionSide,
  entryPrice: number,
  markPrice: number,
  quantity: number,
  isolatedMargin: number,
): boolean {
  if (quantity <= 0) return false;
  const uPnL = calculateUnrealizedPnl(side, entryPrice, markPrice, quantity);
  const mm = calculateMaintenanceMargin(symbol, markPrice, quantity);
  return isolatedMargin + uPnL <= mm;
}

export function isCrossLiquidated(crossEquity: number, totalCrossMM: number): boolean {
  if (totalCrossMM <= 0) return false;
  return crossEquity <= totalCrossMM || crossEquity <= 0;
}

/**
 * Decimal precision kept for a merged (averaged) entry price. Like Binance, the
 * weighted average is NOT snapped to the symbol tick size, so realized PnL stays
 * exact across multiple fills; the extra precision only trims IEEE-754 noise.
 */
export const ENTRY_PRICE_DECIMALS = 8;

export function calculateMergedEntryPrice(
  oldQty: number,
  oldEntryPrice: number,
  addQty: number,
  addPrice: number,
  // Kept for call-site compatibility; the average is intentionally not tick-rounded.
  _symbol: SymbolCode,
): number {
  const totalQty = oldQty + addQty;
  if (totalQty <= 0) return 0;
  const weighted = (oldQty * oldEntryPrice + addQty * addPrice) / totalQty;
  return roundToDecimals(weighted, ENTRY_PRICE_DECIMALS);
}

export function isTpSlTriggered(
  side: PositionSide,
  markPrice: number,
  takeProfitPrice: number | null,
  stopLossPrice: number | null,
): 'TP' | 'SL' | null {
  if (side === 'LONG') {
    if (takeProfitPrice !== null && markPrice >= takeProfitPrice) return 'TP';
    if (stopLossPrice !== null && markPrice <= stopLossPrice) return 'SL';
  } else {
    if (takeProfitPrice !== null && markPrice <= takeProfitPrice) return 'TP';
    if (stopLossPrice !== null && markPrice >= stopLossPrice) return 'SL';
  }
  return null;
}

export function validateTpSlPrices(
  side: PositionSide,
  referencePrice: number,
  takeProfitPrice: number | null | undefined,
  stopLossPrice: number | null | undefined,
): { valid: true } | { valid: false; reason: string } {
  if (takeProfitPrice !== null && takeProfitPrice !== undefined) {
    if (side === 'LONG' && takeProfitPrice <= referencePrice) {
      return {
        valid: false,
        reason: '롱 포지션의 익절가(TP)는 기준 가격보다 높아야 합니다.',
      };
    }
    if (side === 'SHORT' && takeProfitPrice >= referencePrice) {
      return {
        valid: false,
        reason: '숏 포지션의 익절가(TP)는 기준 가격보다 낮아야 합니다.',
      };
    }
  }
  if (stopLossPrice !== null && stopLossPrice !== undefined) {
    if (side === 'LONG' && stopLossPrice >= referencePrice) {
      return {
        valid: false,
        reason: '롱 포지션의 손절가(SL)는 기준 가격보다 낮아야 합니다.',
      };
    }
    if (side === 'SHORT' && stopLossPrice <= referencePrice) {
      return {
        valid: false,
        reason: '숏 포지션의 손절가(SL)는 기준 가격보다 높아야 합니다.',
      };
    }
  }
  return { valid: true };
}

export function calculateMaxOrderQuantity(
  availableBalance: number,
  price: number,
  leverage: number,
  symbol: SymbolCode,
  percent = 100,
): number {
  if (availableBalance <= 0 || price <= 0 || leverage <= 0 || percent <= 0) {
    return 0;
  }
  const usable = availableBalance * (Math.min(100, percent) / 100);
  // Margin per unit = (price / leverage) + (price * TAKER_FEE_RATE)
  const costPerUnit = price * (1 / leverage + TAKER_FEE_RATE);
  if (costPerUnit <= 0) return 0;
  return floorQuantity(symbol, usable / costPerUnit);
}

export function calculateAccountMetrics(params: {
  walletBalance: number;
  initialBalance?: number;
  realizedPnl?: number;
  resetCount?: number;
  positions: PositionMathInput[];
  openOrders: OpenOrderMarginInput[];
  markPrices: Partial<Record<SymbolCode, number>>;
}): ComputedAccountResult {
  const {
    walletBalance,
    initialBalance = INITIAL_BALANCE_USDT,
    realizedPnl = 0,
    resetCount = 0,
    positions,
    openOrders,
    markPrices,
  } = params;

  let isolatedUsed = 0;
  let crossInitialMargin = 0;
  let crossUPnL = 0;
  let totalUPnL = 0;
  let totalCrossMM = 0;
  let totalIsolatedMM = 0;
  let totalIsolatedEquity = 0;

  const baseMetrics = positions.map((pos) => {
    const markPrice =
      markPrices[pos.symbol] ?? SYMBOL_SPECS[pos.symbol].defaultReferencePrice;
    const notional = roundUsdt(markPrice * pos.quantity);
    const initialMargin =
      pos.marginMode === 'ISOLATED'
        ? roundUsdt(pos.isolatedMargin)
        : calculateInitialMargin(pos.entryPrice, pos.quantity, pos.leverage);
    const maintenanceMargin = calculateMaintenanceMargin(
      pos.symbol,
      markPrice,
      pos.quantity,
    );
    const unrealizedPnl = calculateUnrealizedPnl(
      pos.side,
      pos.entryPrice,
      markPrice,
      pos.quantity,
    );
    const roePercent = calculateRoePercent(unrealizedPnl, initialMargin);

    totalUPnL += unrealizedPnl;
    if (pos.marginMode === 'ISOLATED') {
      isolatedUsed += pos.isolatedMargin;
      totalIsolatedMM += maintenanceMargin;
      totalIsolatedEquity += Math.max(0, pos.isolatedMargin + unrealizedPnl);
    } else {
      crossInitialMargin += initialMargin;
      crossUPnL += unrealizedPnl;
      totalCrossMM += maintenanceMargin;
    }

    return {
      pos,
      markPrice,
      notional,
      initialMargin,
      maintenanceMargin,
      unrealizedPnl,
      roePercent,
    };
  });

  const orderLockedMargin = roundUsdt(
    openOrders.reduce((acc, o) => acc + Math.max(0, o.lockedMargin), 0),
  );

  const crossWalletBalance = roundUsdt(walletBalance - isolatedUsed);
  const crossEquity = roundUsdt(crossWalletBalance + crossUPnL);
  const crossLiquidated = isCrossLiquidated(crossEquity, totalCrossMM);

  const positionMetrics = new Map<string, ComputedPositionMetrics>();

  for (const item of baseMetrics) {
    const {
      pos,
      markPrice,
      notional,
      initialMargin,
      maintenanceMargin,
      unrealizedPnl,
      roePercent,
    } = item;

    let liquidationPrice: number;
    let marginRatio: number;

    if (pos.marginMode === 'ISOLATED') {
      liquidationPrice = calculateIsolatedLiquidationPrice(
        pos.symbol,
        pos.side,
        pos.entryPrice,
        pos.quantity,
        pos.isolatedMargin,
      );
      const posEquity = pos.isolatedMargin + unrealizedPnl;
      marginRatio =
        posEquity > 0
          ? roundToDecimals(Math.min(100, (maintenanceMargin / posEquity) * 100), 2)
          : 100;
    } else {
      const otherCrossUPnL = crossUPnL - unrealizedPnl;
      const otherCrossMM = totalCrossMM - maintenanceMargin;
      const extraBuffer = crossWalletBalance + otherCrossUPnL - otherCrossMM;
      liquidationPrice = calculateCrossLiquidationPrice(
        pos.symbol,
        pos.side,
        pos.entryPrice,
        pos.quantity,
        extraBuffer,
      );
      marginRatio =
        crossEquity > 0
          ? roundToDecimals(Math.min(100, (totalCrossMM / crossEquity) * 100), 2)
          : 100;
    }

    positionMetrics.set(pos.id, {
      id: pos.id,
      symbol: pos.symbol,
      markPrice,
      notional,
      initialMargin,
      maintenanceMargin,
      unrealizedPnl,
      roePercent,
      liquidationPrice,
      marginRatio,
    });
  }

  const totalEquity = roundUsdt(Math.max(0, walletBalance + totalUPnL));
  const availableBalance = roundUsdt(
    Math.max(
      0,
      walletBalance - isolatedUsed - crossInitialMargin - orderLockedMargin + crossUPnL,
    ),
  );
  const roiPercent =
    initialBalance > 0
      ? roundToDecimals(((totalEquity - initialBalance) / initialBalance) * 100, 2)
      : 0;

  const totalMM = totalCrossMM + totalIsolatedMM;
  const effectiveEquity =
    totalCrossMM > 0 ? crossEquity + totalIsolatedEquity : totalEquity;
  const accountMarginRatio =
    totalMM <= 0
      ? 0
      : effectiveEquity > 0
        ? roundToDecimals(Math.min(100, (totalMM / effectiveEquity) * 100), 2)
        : 100;

  return {
    account: {
      walletBalance: roundUsdt(walletBalance),
      initialBalance: roundUsdt(initialBalance),
      availableBalance,
      totalEquity,
      unrealizedPnl: roundUsdt(totalUPnL),
      realizedPnl: roundUsdt(realizedPnl),
      roiPercent,
      isolatedUsed: roundUsdt(isolatedUsed),
      crossInitialMargin: roundUsdt(crossInitialMargin),
      orderLockedMargin,
      crossEquity,
      totalCrossMM: roundUsdt(totalCrossMM),
      marginRatio: accountMarginRatio,
      resetCount,
    },
    positionMetrics,
    isCrossLiquidated: crossLiquidated,
  };
}
