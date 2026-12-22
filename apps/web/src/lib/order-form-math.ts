import {
  calculateCrossLiquidationPrice,
  calculateEntryMarginCapacity,
  calculateFee,
  calculateInitialMargin,
  calculateIsolatedLiquidationPrice,
  calculateMaxOrderQuantity,
  calculateMergedEntryPrice,
  calculateOrderLockedMargin,
  calculateUnrealizedPnl,
  floorQuantity,
  MAX_ORDER_PRICE,
  MAX_ORDER_QUANTITY,
  MIN_LEVERAGE,
  roundPrice,
  roundQuantity,
  roundToDecimals,
  roundUsdt,
  SYMBOL_SPECS,
  validateTpSlPrices,
  type AccountSummaryDto,
  type EnrichedPositionDto,
  type MarginMode,
  type OrderSide,
  type PositionSide,
  type SymbolCode,
} from '@crypto-futures-sim/shared';

export interface SliderOrderQtyParams {
  symbol: SymbolCode;
  availableBalance: number;
  price: number;
  leverage: number;
  percent: number;
  reduceOnly?: boolean;
  currentPosition?: Pick<EnrichedPositionDto, 'side' | 'quantity'> | null;
  orderSide?: OrderSide;
}

export function calculateSliderOrderQuantity(params: SliderOrderQtyParams): number {
  const {
    symbol,
    availableBalance,
    price,
    leverage,
    percent,
    reduceOnly = false,
    currentPosition,
    orderSide,
  } = params;

  if (!Number.isFinite(percent) || percent <= 0) {
    return 0;
  }

  if (reduceOnly) {
    if (!currentPosition || currentPosition.quantity <= 0) {
      return 0;
    }
    if (orderSide !== undefined) {
      const targetPositionSide: PositionSide = orderSide === 'BUY' ? 'SHORT' : 'LONG';
      if (currentPosition.side !== targetPositionSide) {
        return 0;
      }
    }
    const clampedPct = Math.min(100, percent) / 100;
    return floorQuantity(symbol, currentPosition.quantity * clampedPct);
  }

  if (
    !Number.isFinite(availableBalance) ||
    !Number.isFinite(price) ||
    !Number.isFinite(leverage)
  ) {
    return 0;
  }

  const spec = SYMBOL_SPECS[symbol];
  let qty = calculateMaxOrderQuantity(
    availableBalance,
    price,
    leverage,
    symbol,
    percent,
  );
  if (
    qty > 0 &&
    calculateOrderLockedMargin(price, qty, leverage, false) > availableBalance
  ) {
    qty = roundQuantity(symbol, Math.max(0, qty - spec.stepSize));
  }
  return qty;
}

export function quantityToNotional(quantity: number, price: number): number {
  if (
    !Number.isFinite(quantity) ||
    !Number.isFinite(price) ||
    quantity <= 0 ||
    price <= 0
  ) {
    return 0;
  }
  return roundToDecimals(quantity * price, 8);
}

export function notionalToQuantity(
  symbol: SymbolCode,
  notionalUsdt: number,
  price: number,
): number {
  if (
    !Number.isFinite(notionalUsdt) ||
    !Number.isFinite(price) ||
    notionalUsdt <= 0 ||
    price <= 0
  ) {
    return 0;
  }
  const spec = SYMBOL_SPECS[symbol];
  const floored = floorQuantity(symbol, notionalUsdt / price);
  const nextStep = roundQuantity(symbol, floored + spec.stepSize);
  if (nextStep * price <= notionalUsdt + 1e-8) {
    return nextStep;
  }
  return floored;
}

type EntryAccount = Partial<Pick<AccountSummaryDto, 'walletBalance' | 'isolatedUsed'>>;

/**
 * Margin usable for a new entry. `realizedDelta` / `releasedIsolated` describe the
 * position being closed first when the order flips direction.
 */
export function getEntryCapacity(
  marginMode: MarginMode,
  availableBalance: number,
  account: EntryAccount | null | undefined,
  realizedDelta = 0,
  releasedIsolated = 0,
): number {
  if (account?.walletBalance === undefined || account.isolatedUsed === undefined) {
    return availableBalance;
  }
  return calculateEntryMarginCapacity({
    marginMode,
    availableBalance,
    walletBalance: account.walletBalance + realizedDelta,
    isolatedUsed: account.isolatedUsed - releasedIsolated,
  });
}

export interface OrderPreviewParams {
  symbol: SymbolCode;
  side: OrderSide;
  type?: 'MARKET' | 'LIMIT';
  marginMode: MarginMode;
  leverage: number;
  price: number;
  referencePrice?: number;
  quantity: number;
  reduceOnly: boolean;
  availableBalance: number;
  account?:
    | (Pick<AccountSummaryDto, 'crossEquity' | 'totalCrossMM'> & EntryAccount)
    | null;
  currentPosition?: EnrichedPositionDto | null;
}

export interface OrderPreviewResult {
  notional: number;
  initialMargin: number;
  estimatedFee: number;
  requiredMargin: number;
  estimatedLiquidationPrice: number | null;
  hasInsufficientMargin: boolean;
}

function getOtherCrossBuffer(
  availableBalance: number,
  account: Pick<AccountSummaryDto, 'crossEquity' | 'totalCrossMM'> | null | undefined,
  currentPosition: EnrichedPositionDto | null | undefined,
): number {
  if (!account) {
    return Math.max(0, availableBalance);
  }
  if (currentPosition && currentPosition.marginMode === 'CROSS') {
    return (
      account.crossEquity -
      currentPosition.unrealizedPnl -
      (account.totalCrossMM - currentPosition.maintenanceMargin)
    );
  }
  return account.crossEquity - account.totalCrossMM;
}

export function calculateOrderPreview(params: OrderPreviewParams): OrderPreviewResult {
  const {
    symbol,
    side,
    type,
    marginMode,
    leverage,
    price,
    referencePrice,
    quantity,
    reduceOnly,
    availableBalance,
    account,
    currentPosition,
  } = params;

  if (
    !Number.isFinite(price) ||
    !Number.isFinite(quantity) ||
    !Number.isFinite(leverage) ||
    price <= 0 ||
    quantity <= 0 ||
    leverage <= 0
  ) {
    return {
      notional: 0,
      initialMargin: 0,
      estimatedFee: 0,
      requiredMargin: 0,
      estimatedLiquidationPrice: null,
      hasInsufficientMargin: false,
    };
  }

  const orderPosSide: PositionSide = side === 'BUY' ? 'LONG' : 'SHORT';
  const hasValidRef =
    referencePrice !== undefined &&
    Number.isFinite(referencePrice) &&
    referencePrice > 0;
  const execType = type ?? 'MARKET';
  const isMarketable =
    execType === 'MARKET' ||
    (hasValidRef &&
      ((side === 'BUY' && price >= referencePrice) ||
        (side === 'SELL' && price <= referencePrice)));
  const fillPrice =
    isMarketable && hasValidRef ? roundPrice(symbol, referencePrice) : price;
  const effectiveLeverage =
    currentPosition && currentPosition.side === orderPosSide
      ? currentPosition.leverage
      : leverage;

  const entryCapacity = getEntryCapacity(
    currentPosition && currentPosition.side === orderPosSide
      ? currentPosition.marginMode
      : marginMode,
    availableBalance,
    account,
  );

  const notional = roundUsdt(price * quantity);
  const initialMargin = reduceOnly
    ? 0
    : calculateInitialMargin(price, quantity, effectiveLeverage);
  const estimatedFee = calculateFee(price, quantity, 'TAKER');

  let requiredMargin = 0;
  let hasInsufficientMargin = false;

  if (!reduceOnly) {
    if (!isMarketable) {
      requiredMargin = calculateOrderLockedMargin(
        price,
        quantity,
        effectiveLeverage,
        false,
      );
      // Opposite-side resting orders are capped on the re-opened remainder at fill time.
      const restingCapacity =
        currentPosition && currentPosition.side !== orderPosSide
          ? availableBalance
          : entryCapacity;
      hasInsufficientMargin = requiredMargin > restingCapacity + 1e-9;
    } else if (!currentPosition || currentPosition.side === orderPosSide) {
      requiredMargin = calculateOrderLockedMargin(
        fillPrice,
        quantity,
        effectiveLeverage,
        false,
      );
      hasInsufficientMargin = requiredMargin > entryCapacity + 1e-9;
    } else if (quantity > currentPosition.quantity + 1e-9) {
      const closeQty = currentPosition.quantity;
      const remQty = roundQuantity(symbol, quantity - closeQty);
      const closePnl = calculateUnrealizedPnl(
        currentPosition.side,
        currentPosition.entryPrice,
        fillPrice,
        closeQty,
      );
      const closeFee = calculateFee(fillPrice, closeQty, 'TAKER');
      const releasedMargin =
        currentPosition.marginMode === 'ISOLATED'
          ? currentPosition.isolatedMargin
          : calculateInitialMargin(
              currentPosition.entryPrice,
              closeQty,
              currentPosition.leverage,
            );
      const postCloseAvailable =
        availableBalance +
        releasedMargin +
        (currentPosition.marginMode === 'ISOLATED' ? closePnl : 0) -
        closeFee;
      requiredMargin = calculateOrderLockedMargin(
        fillPrice,
        remQty,
        leverage,
        false,
      );
      const postCloseCapacity = getEntryCapacity(
        marginMode,
        postCloseAvailable,
        account,
        closePnl - closeFee,
        currentPosition.isolatedMargin,
      );
      hasInsufficientMargin = requiredMargin > postCloseCapacity + 1e-9;
    }
  }

  let estimatedLiquidationPrice: number | null = null;

  if (reduceOnly) {
    if (!currentPosition || currentPosition.side === orderPosSide) {
      estimatedLiquidationPrice = null;
    } else {
      const remainingQty = roundQuantity(symbol, currentPosition.quantity - quantity);
      if (remainingQty <= 0) {
        estimatedLiquidationPrice = null;
      } else if (currentPosition.marginMode === 'ISOLATED') {
        estimatedLiquidationPrice = currentPosition.liquidationPrice;
      } else {
        const otherBuffer = getOtherCrossBuffer(
          availableBalance,
          account,
          currentPosition,
        );
        const closeRealized =
          (currentPosition.side === 'LONG'
            ? price - currentPosition.entryPrice
            : currentPosition.entryPrice - price) * quantity;
        const extraBuffer = Math.max(0, otherBuffer + closeRealized - estimatedFee);
        estimatedLiquidationPrice = calculateCrossLiquidationPrice(
          symbol,
          currentPosition.side,
          currentPosition.entryPrice,
          remainingQty,
          extraBuffer,
        );
      }
    }
  } else if (!currentPosition) {
    if (marginMode === 'ISOLATED') {
      estimatedLiquidationPrice = calculateIsolatedLiquidationPrice(
        symbol,
        orderPosSide,
        price,
        quantity,
        initialMargin,
      );
    } else {
      const otherBuffer = getOtherCrossBuffer(availableBalance, account, null);
      const extraBuffer = Math.max(0, otherBuffer - estimatedFee);
      estimatedLiquidationPrice = calculateCrossLiquidationPrice(
        symbol,
        orderPosSide,
        price,
        quantity,
        extraBuffer,
      );
    }
  } else if (currentPosition.side === orderPosSide) {
    const mergedQty = roundQuantity(symbol, currentPosition.quantity + quantity);
    const mergedEntry = calculateMergedEntryPrice(
      currentPosition.quantity,
      currentPosition.entryPrice,
      quantity,
      price,
      symbol,
    );
    if (currentPosition.marginMode === 'ISOLATED') {
      const mergedIsolatedMargin =
        currentPosition.isolatedMargin +
        calculateInitialMargin(price, quantity, effectiveLeverage);
      estimatedLiquidationPrice = calculateIsolatedLiquidationPrice(
        symbol,
        orderPosSide,
        mergedEntry,
        mergedQty,
        mergedIsolatedMargin,
      );
    } else {
      const otherBuffer = getOtherCrossBuffer(
        availableBalance,
        account,
        currentPosition,
      );
      const extraBuffer = Math.max(0, otherBuffer - estimatedFee);
      estimatedLiquidationPrice = calculateCrossLiquidationPrice(
        symbol,
        orderPosSide,
        mergedEntry,
        mergedQty,
        extraBuffer,
      );
    }
  } else {
    const diff = roundQuantity(symbol, quantity - currentPosition.quantity);
    if (diff === 0) {
      estimatedLiquidationPrice = null;
    } else if (diff < 0) {
      const remainingQty = roundQuantity(symbol, currentPosition.quantity - quantity);
      if (currentPosition.marginMode === 'ISOLATED') {
        estimatedLiquidationPrice = currentPosition.liquidationPrice;
      } else {
        const otherBuffer = getOtherCrossBuffer(
          availableBalance,
          account,
          currentPosition,
        );
        const closeRealized =
          (currentPosition.side === 'LONG'
            ? price - currentPosition.entryPrice
            : currentPosition.entryPrice - price) * quantity;
        const extraBuffer = Math.max(0, otherBuffer + closeRealized - estimatedFee);
        estimatedLiquidationPrice = calculateCrossLiquidationPrice(
          symbol,
          currentPosition.side,
          currentPosition.entryPrice,
          remainingQty,
          extraBuffer,
        );
      }
    } else {
      const flipQty = diff;
      if (marginMode === 'ISOLATED') {
        const flipIm = calculateInitialMargin(price, flipQty, leverage);
        estimatedLiquidationPrice = calculateIsolatedLiquidationPrice(
          symbol,
          orderPosSide,
          price,
          flipQty,
          flipIm,
        );
      } else {
        const releasedIsolated =
          currentPosition.marginMode === 'ISOLATED'
            ? currentPosition.isolatedMargin
            : 0;
        const otherBuffer =
          getOtherCrossBuffer(availableBalance, account, currentPosition) +
          releasedIsolated;
        const closeRealized =
          (currentPosition.side === 'LONG'
            ? price - currentPosition.entryPrice
            : currentPosition.entryPrice - price) * currentPosition.quantity;
        const extraBuffer = Math.max(0, otherBuffer + closeRealized - estimatedFee);
        estimatedLiquidationPrice = calculateCrossLiquidationPrice(
          symbol,
          orderPosSide,
          price,
          flipQty,
          extraBuffer,
        );
      }
    }
  }

  return {
    notional,
    initialMargin,
    estimatedFee,
    requiredMargin,
    estimatedLiquidationPrice,
    hasInsufficientMargin,
  };
}

export function validateOrderTpSl(
  side: OrderSide,
  referencePrice: number,
  takeProfitPrice: number | null,
  stopLossPrice: number | null,
): { valid: true } | { valid: false; reason: string } {
  if (!Number.isFinite(referencePrice) || referencePrice <= 0) {
    return { valid: false, reason: '기준 가격이 유효하지 않습니다.' };
  }
  if (takeProfitPrice !== null) {
    if (!Number.isFinite(takeProfitPrice) || takeProfitPrice <= 0) {
      return { valid: false, reason: '익절가(TP)는 0보다 커야 합니다.' };
    }
  }
  if (stopLossPrice !== null) {
    if (!Number.isFinite(stopLossPrice) || stopLossPrice <= 0) {
      return { valid: false, reason: '손절가(SL)는 0보다 커야 합니다.' };
    }
  }
  const positionSide: PositionSide = side === 'BUY' ? 'LONG' : 'SHORT';
  return validateTpSlPrices(positionSide, referencePrice, takeProfitPrice, stopLossPrice);
}

export interface ValidateOrderSubmissionParams {
  symbol: SymbolCode;
  side: OrderSide;
  type: 'MARKET' | 'LIMIT';
  marginMode: MarginMode;
  leverage: number;
  quantity: number;
  limitPrice?: number;
  referencePrice: number;
  reduceOnly: boolean;
  takeProfitPrice: number | null;
  stopLossPrice: number | null;
  availableBalance: number;
  account?: EntryAccount | null;
  currentPosition?: EnrichedPositionDto | null;
}

export function validateOrderSubmission(
  params: ValidateOrderSubmissionParams,
): { valid: true } | { valid: false; reason: string } {
  const {
    symbol,
    side,
    type,
    marginMode,
    leverage,
    quantity,
    limitPrice,
    referencePrice,
    reduceOnly,
    takeProfitPrice,
    stopLossPrice,
    availableBalance,
    account,
    currentPosition,
  } = params;

  const spec = SYMBOL_SPECS[symbol];

  if (!Number.isInteger(leverage) || leverage < MIN_LEVERAGE || leverage > spec.maxLeverage) {
    return {
      valid: false,
      reason: `레버리지는 ${MIN_LEVERAGE}x ~ ${spec.maxLeverage}x 사이여야 합니다.`,
    };
  }

  const effectivePrice = type === 'LIMIT' ? (limitPrice ?? 0) : referencePrice;

  if (type === 'LIMIT') {
    if (!Number.isFinite(effectivePrice) || effectivePrice <= 0) {
      return { valid: false, reason: '지정가 주문 가격을 입력해 주세요.' };
    }
    if (Math.abs(effectivePrice - roundPrice(symbol, effectivePrice)) > 1e-9) {
      return {
        valid: false,
        reason: `주문 가격은 호가 단위(${spec.tickSize})에 맞아야 합니다.`,
      };
    }
  } else if (!Number.isFinite(effectivePrice) || effectivePrice <= 0) {
    return { valid: false, reason: '현재 시장 기준 가격을 불러오는 중입니다.' };
  }

  if (!Number.isFinite(quantity) || quantity < spec.minQty) {
    return {
      valid: false,
      reason: `최소 주문 수량은 ${spec.minQty} ${spec.baseAsset}입니다.`,
    };
  }

  if (quantity > MAX_ORDER_QUANTITY || effectivePrice > MAX_ORDER_PRICE) {
    return {
      valid: false,
      reason: '주문 수량 또는 가격이 허용 범위를 초과했습니다.',
    };
  }

  if (Math.abs(quantity - roundQuantity(symbol, quantity)) > 1e-9) {
    return {
      valid: false,
      reason: `주문 수량은 수량 단위(${spec.stepSize})에 맞아야 합니다.`,
    };
  }

  const notional = effectivePrice * quantity;
  if (!reduceOnly && notional < spec.minNotional) {
    return {
      valid: false,
      reason: `최소 주문 금액은 ${spec.minNotional} USDT입니다.`,
    };
  }

  const intendedSide: PositionSide = side === 'BUY' ? 'LONG' : 'SHORT';

  if (reduceOnly) {
    if (!currentPosition || currentPosition.quantity <= 0) {
      return {
        valid: false,
        reason: '청산 전용(Reduce-Only) 주문은 보유 포지션이 있을 때만 가능합니다.',
      };
    }
    if (currentPosition.side === intendedSide) {
      return {
        valid: false,
        reason: '청산 전용(Reduce-Only) 주문은 현재 포지션과 반대 방향이어야 합니다.',
      };
    }
    if (quantity > currentPosition.quantity + 1e-9) {
      return {
        valid: false,
        reason: '청산 전용 주문 수량은 보유 포지션 수량을 초과할 수 없습니다.',
      };
    }
    if (takeProfitPrice !== null || stopLossPrice !== null) {
      return {
        valid: false,
        reason:
          '청산 전용(Reduce-Only) 주문에는 TP/SL을 설정할 수 없습니다 (Reduce-Only cannot set TP/SL).',
      };
    }
  }

  if (
    !reduceOnly &&
    currentPosition &&
    currentPosition.quantity > 0 &&
    currentPosition.side !== intendedSide &&
    quantity <= currentPosition.quantity + 1e-9 &&
    (takeProfitPrice !== null || stopLossPrice !== null)
  ) {
    return {
      valid: false,
      reason:
        '기존 포지션을 축소/청산하는 주문에는 TP/SL을 설정할 수 없습니다 (Cannot set TP/SL on reducing/closing order).',
    };
  }

  const hasValidRef = Number.isFinite(referencePrice) && referencePrice > 0;
  const isMarketable =
    type === 'MARKET' ||
    (type === 'LIMIT' &&
      hasValidRef &&
      ((side === 'BUY' && effectivePrice >= referencePrice) ||
        (side === 'SELL' && effectivePrice <= referencePrice)));

  if (takeProfitPrice !== null || stopLossPrice !== null) {
    if (takeProfitPrice !== null && (!Number.isFinite(takeProfitPrice) || takeProfitPrice <= 0)) {
      return { valid: false, reason: '익절가(TP)는 0보다 커야 합니다.' };
    }
    if (stopLossPrice !== null && (!Number.isFinite(stopLossPrice) || stopLossPrice <= 0)) {
      return { valid: false, reason: '손절가(SL)는 0보다 커야 합니다.' };
    }
    if (
      (takeProfitPrice !== null &&
        Math.abs(takeProfitPrice - roundPrice(symbol, takeProfitPrice)) > 1e-9) ||
      (stopLossPrice !== null &&
        Math.abs(stopLossPrice - roundPrice(symbol, stopLossPrice)) > 1e-9)
    ) {
      return {
        valid: false,
        reason: `TP/SL 가격은 호가 단위(${spec.tickSize})에 맞아야 합니다.`,
      };
    }
    const tpslRef = isMarketable && hasValidRef ? roundPrice(symbol, referencePrice) : effectivePrice;
    const tpSlResult = validateOrderTpSl(
      side,
      tpslRef,
      takeProfitPrice,
      stopLossPrice,
    );
    if (!tpSlResult.valid) {
      return tpSlResult;
    }
  }

  if (!reduceOnly) {
    const effectiveLeverage =
      currentPosition && currentPosition.side === intendedSide
        ? currentPosition.leverage
        : leverage;
    const entryCapacity = getEntryCapacity(
      currentPosition && currentPosition.side === intendedSide
        ? currentPosition.marginMode
        : marginMode,
      availableBalance,
      account,
    );

    if (!isMarketable) {
      const requiredMargin = calculateOrderLockedMargin(
        effectivePrice,
        quantity,
        effectiveLeverage,
        false,
      );
      // Opposite-side resting orders are capped on the re-opened remainder at fill time.
      const restingCapacity =
        currentPosition && currentPosition.side !== intendedSide
          ? availableBalance
          : entryCapacity;
      if (requiredMargin > restingCapacity + 1e-9) {
        return {
          valid: false,
          reason: '가용 증거금이 부족합니다 (Insufficient Margin).',
        };
      }
    } else {
      const fillPrice = roundPrice(symbol, hasValidRef ? referencePrice : effectivePrice);
      if (!currentPosition || currentPosition.side === intendedSide) {
        const reqMargin = roundUsdt(
          calculateInitialMargin(fillPrice, quantity, effectiveLeverage) +
            calculateFee(fillPrice, quantity, 'TAKER'),
        );
        if (reqMargin > entryCapacity + 1e-9) {
          return {
            valid: false,
            reason: '가용 증거금이 부족합니다 (Insufficient Margin).',
          };
        }
      } else if (quantity > currentPosition.quantity + 1e-9) {
        const closeQty = currentPosition.quantity;
        const remQty = roundQuantity(symbol, quantity - closeQty);
        const closePnl = calculateUnrealizedPnl(
          currentPosition.side,
          currentPosition.entryPrice,
          fillPrice,
          closeQty,
        );
        const closeFee = calculateFee(fillPrice, closeQty, 'TAKER');
        const releasedMargin =
          currentPosition.marginMode === 'ISOLATED'
            ? currentPosition.isolatedMargin
            : calculateInitialMargin(
                currentPosition.entryPrice,
                closeQty,
                currentPosition.leverage,
              );
        const postCloseAvailable =
          availableBalance +
          releasedMargin +
          (currentPosition.marginMode === 'ISOLATED' ? closePnl : 0) -
          closeFee;
        const remReq = roundUsdt(
          calculateInitialMargin(fillPrice, remQty, leverage) +
            calculateFee(fillPrice, remQty, 'TAKER'),
        );
        const postCloseCapacity = getEntryCapacity(
          marginMode,
          postCloseAvailable,
          account,
          closePnl - closeFee,
          currentPosition.isolatedMargin,
        );
        if (remReq > postCloseCapacity + 1e-9) {
          return {
            valid: false,
            reason: '가용 증거금이 부족합니다 (Insufficient Margin).',
          };
        }
      }
    }
  }

  return { valid: true };
}
