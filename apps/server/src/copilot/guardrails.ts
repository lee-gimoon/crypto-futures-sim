import {
  DEFAULT_LEVERAGE,
  MAX_LEVERAGE,
  MAX_ORDER_QUANTITY,
  MIN_LEVERAGE,
  SYMBOL_SPECS,
  calculateCrossLiquidationPrice,
  calculateEntryMarginCapacity,
  calculateFee,
  calculateInitialMargin,
  calculateIsolatedLiquidationPrice,
  roundPrice,
  roundQuantity,
  roundUsdt,
  validateTpSlPrices,
  type CopilotActionProposalDto,
  type CopilotChoiceDto,
  type CopilotConfidence,
  type CopilotOrderParamsDto,
  type MarginMode,
  type PositionSide,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import type {
  CopilotAnalysisContext,
  RawCopilotPlan,
} from './provider-types.js';

export interface GuardrailEvaluationResult {
  proposal: CopilotActionProposalDto;
  choices: CopilotChoiceDto[];
}

export function buildLowConfidenceChoices(
  symbol: SymbolCode,
): CopilotChoiceDto[] {
  return [
    {
      id: `low-hold-${symbol}`,
      label: '관망 유지',
      kind: 'LOW_CONFIDENCE_HOLD',
      symbol,
      prompt: `${symbol} 현재 구간은 진입하지 않고 관망을 유지할게`,
    },
    {
      id: `low-limit-${symbol}`,
      label: '조건부 지정가 걸기',
      kind: 'LOW_CONFIDENCE_LIMIT',
      symbol,
      prompt: `${symbol} 지지·저항 부근 조건부 지정가로 진입 주문을 준비해 줘`,
    },
    {
      id: `low-small-${symbol}`,
      label: '소액(절반 비중) 시장가 진입',
      kind: 'LOW_CONFIDENCE_SMALL_MARKET',
      symbol,
      prompt: `${symbol} 절반 비중 소액으로 시장가 진입 준비해 줘`,
    },
  ];
}

function computeDefaultTpSl(
  symbol: SymbolCode,
  side: PositionSide,
  refPrice: number,
  tpPercent: number,
  slPercent: number,
): { takeProfitPrice: number; stopLossPrice: number } {
  const tpFactor = side === 'LONG' ? 1 + tpPercent / 100 : 1 - tpPercent / 100;
  const slFactor = side === 'LONG' ? 1 - slPercent / 100 : 1 + slPercent / 100;
  const spec = SYMBOL_SPECS[symbol];
  let takeProfitPrice = Math.max(spec.tickSize, roundPrice(symbol, refPrice * tpFactor));
  let stopLossPrice = Math.max(spec.tickSize, roundPrice(symbol, refPrice * slFactor));

  if (side === 'LONG') {
    if (takeProfitPrice <= refPrice) {
      takeProfitPrice = roundPrice(symbol, refPrice + spec.tickSize);
    }
    if (stopLossPrice >= refPrice) {
      stopLossPrice = Math.max(spec.tickSize, roundPrice(symbol, refPrice - spec.tickSize));
    }
  } else {
    if (takeProfitPrice >= refPrice) {
      takeProfitPrice = Math.max(spec.tickSize, roundPrice(symbol, refPrice - spec.tickSize));
    }
    if (stopLossPrice <= refPrice) {
      stopLossPrice = roundPrice(symbol, refPrice + spec.tickSize);
    }
  }

  return { takeProfitPrice, stopLossPrice };
}

function clampLeverage(raw: number | undefined, fallback: number): number {
  const val = raw ?? fallback;
  return Math.max(MIN_LEVERAGE, Math.min(MAX_LEVERAGE, Math.round(val)));
}

export function evaluateProposalGuardrails(
  rawPlan: RawCopilotPlan,
  context: CopilotAnalysisContext,
  confidence: CopilotConfidence,
): GuardrailEvaluationResult {
  const symbol = rawPlan.symbol;
  const spec = SYMBOL_SPECS[symbol];
  const refMark = roundPrice(symbol, context.ticker.markPrice);
  const { copilotPreference, accountSnapshot, symbolPreferences } = context;
  const { account, positions } = accountSnapshot;
  const existingPos = positions.find((p) => p.symbol === symbol) ?? null;
  const symbolPref = symbolPreferences.find((p) => p.symbol === symbol);

  const guardrailWarnings: string[] = [];
  let requiresConfirmation = !copilotPreference.autoExecute;
  let choices: CopilotChoiceDto[] = [];

  if (rawPlan.actionType === 'NO_TRADE') {
    return {
      proposal: {
        actionType: 'NO_TRADE',
        symbol,
        summary: rawPlan.summary,
        reason: rawPlan.reason,
        referenceMarkPrice: refMark,
        guardrailWarnings: [],
        requiresConfirmation: false,
      },
      choices: [],
    };
  }

  if (rawPlan.actionType === 'PLACE_ORDER' && rawPlan.orderParams) {
    const rawOrder = rawPlan.orderParams;
    const intendedSide: PositionSide = rawOrder.side === 'BUY' ? 'LONG' : 'SHORT';
    let reduceOnly = rawOrder.reduceOnly ?? false;
    const orderType = rawOrder.type;

    const fallbackLeverage = Math.min(
      symbolPref?.leverage ?? DEFAULT_LEVERAGE,
      copilotPreference.maxLeverage,
    );
    const leverage = clampLeverage(rawOrder.leverage, fallbackLeverage);
    const marginMode: MarginMode =
      rawOrder.marginMode ??
      (existingPos && existingPos.side === intendedSide
        ? existingPos.marginMode
        : copilotPreference.defaultMarginMode);

    let limitPrice: number | undefined;
    if (orderType === 'LIMIT') {
      const candidate =
        rawOrder.price !== undefined && rawOrder.price > 0
          ? rawOrder.price
          : refMark * (rawOrder.side === 'BUY' ? 0.99 : 1.01);
      limitPrice = Math.max(spec.tickSize, roundPrice(symbol, candidate));
    }

    const refPrice = limitPrice ?? refMark;

    const entryCapacity = Math.max(
      0,
      calculateEntryMarginCapacity({
        marginMode,
        availableBalance: account.availableBalance,
        walletBalance: account.walletBalance,
        isolatedUsed: account.isolatedUsed,
      }),
    );

    let quantity: number;
    if (rawOrder.quantity !== undefined && rawOrder.quantity > 0) {
      quantity = Math.max(
        spec.minQty,
        roundQuantity(symbol, Math.min(MAX_ORDER_QUANTITY, rawOrder.quantity)),
      );
    } else {
      const basePct =
        rawOrder.marginPercent ?? copilotPreference.defaultMarginPercent;
      const targetMargin = entryCapacity * (basePct / 100);
      const rawQty = refPrice > 0 ? (targetMargin * leverage) / refPrice : spec.minQty;
      quantity = Math.max(spec.minQty, roundQuantity(symbol, rawQty));
    }

    if (!reduceOnly && refPrice * quantity < spec.minNotional) {
      const minUnits = Math.ceil(spec.minNotional / refPrice / spec.stepSize);
      quantity = Math.max(
        spec.minQty,
        roundQuantity(symbol, minUnits * spec.stepSize),
      );
    }

    const isOppositePosition =
      existingPos !== null && existingPos.side !== intendedSide;
    const isReducingOnly =
      reduceOnly ||
      (isOppositePosition && quantity <= existingPos.quantity + 1e-9);
    if (isReducingOnly && copilotPreference.requireStopLoss) {
      // Carries no SL, so it must not open a position if this one is gone by execution
      reduceOnly = true;
    }

    let takeProfitPrice: number | undefined;
    let stopLossPrice: number | undefined;

    if (!isReducingOnly) {
      const defaults = computeDefaultTpSl(
        symbol,
        intendedSide,
        refPrice,
        copilotPreference.defaultTakeProfitPercent,
        copilotPreference.defaultStopLossPercent,
      );

      let candidateTp =
        rawOrder.takeProfitPrice !== undefined && rawOrder.takeProfitPrice !== null
          ? roundPrice(symbol, rawOrder.takeProfitPrice)
          : undefined;
      let candidateSl =
        rawOrder.stopLossPrice !== undefined && rawOrder.stopLossPrice !== null
          ? roundPrice(symbol, rawOrder.stopLossPrice)
          : undefined;

      if (copilotPreference.requireStopLoss) {
        if (candidateSl === undefined) {
          candidateSl = defaults.stopLossPrice;
        }
        if (candidateTp === undefined) {
          candidateTp = defaults.takeProfitPrice;
        }
      }

      const tpCheck = validateTpSlPrices(intendedSide, refPrice, candidateTp, null);
      if (!tpCheck.valid) {
        guardrailWarnings.push(
          'AI 익절가(TP)가 기준 가격 조건에 맞지 않아 기본 TP 비율로 보정했습니다.',
        );
        candidateTp = copilotPreference.requireStopLoss
          ? defaults.takeProfitPrice
          : undefined;
      }

      const slCheck = validateTpSlPrices(intendedSide, refPrice, null, candidateSl);
      if (!slCheck.valid) {
        guardrailWarnings.push(
          'AI 손절가(SL)가 기준 가격 조건에 맞지 않아 기본 SL 비율로 보정했습니다.',
        );
        candidateSl = copilotPreference.requireStopLoss
          ? defaults.stopLossPrice
          : undefined;
      }

      takeProfitPrice = candidateTp;
      stopLossPrice = candidateSl;
    }

    const initialMargin = calculateInitialMargin(refPrice, quantity, leverage);
    const estFee = calculateFee(
      refPrice,
      quantity,
      orderType === 'LIMIT' ? 'MAKER' : 'TAKER',
    );
    const estimatedMargin = reduceOnly ? 0 : roundUsdt(initialMargin + estFee);
    const estimatedLiquidationPrice =
      marginMode === 'ISOLATED'
        ? calculateIsolatedLiquidationPrice(
            symbol,
            intendedSide,
            refPrice,
            quantity,
            initialMargin,
          )
        : calculateCrossLiquidationPrice(
            symbol,
            intendedSide,
            refPrice,
            quantity,
            Math.max(0, account.crossEquity - account.totalCrossMM),
          );

    if (leverage > copilotPreference.maxLeverage) {
      guardrailWarnings.push(
        `요청 레버리지(${leverage}x)가 설정된 최대 한도(${copilotPreference.maxLeverage}x)를 초과했습니다.`,
      );
      requiresConfirmation = true;
    }

    const maxAllowedMargin = roundUsdt(
      entryCapacity * (copilotPreference.maxMarginPercent / 100),
    );
    if (!reduceOnly && estimatedMargin > maxAllowedMargin + 1e-6) {
      guardrailWarnings.push(
        `예상 증거금(${estimatedMargin.toFixed(2)} USDT)이 1회 최대 한도(${copilotPreference.maxMarginPercent}%, ${maxAllowedMargin.toFixed(2)} USDT)를 초과했습니다.`,
      );
      requiresConfirmation = true;
    }

    if (!reduceOnly && estimatedMargin > entryCapacity + 1e-6) {
      guardrailWarnings.push(
        `가용 증거금(${entryCapacity.toFixed(2)} USDT)이 부족할 수 있습니다.`,
      );
      requiresConfirmation = true;
    }

    if (isOppositePosition) {
      guardrailWarnings.push(
        `기존 ${existingPos.side} 포지션과 반대 방향(${intendedSide}) 반전 진입이므로 수동 확인이 필요합니다.`,
      );
      requiresConfirmation = true;
    }

    if (confidence === 'LOW') {
      guardrailWarnings.push(
        '지표·시황 신호가 충돌해 확신도가 낮음(LOW)이므로 자동 실행을 보류했습니다.',
      );
      requiresConfirmation = true;
      choices = buildLowConfidenceChoices(symbol);
    }

    const orderParams: CopilotOrderParamsDto = {
      side: rawOrder.side,
      type: orderType,
      marginMode,
      leverage,
      quantity,
      ...(limitPrice !== undefined ? { price: limitPrice } : {}),
      ...(takeProfitPrice !== undefined ? { takeProfitPrice } : {}),
      ...(stopLossPrice !== undefined ? { stopLossPrice } : {}),
      ...(reduceOnly ? { reduceOnly: true } : {}),
    };

    const confirmationReason =
      guardrailWarnings.length > 0 ? guardrailWarnings[0] : undefined;

    return {
      proposal: {
        actionType: 'PLACE_ORDER',
        symbol,
        summary: rawPlan.summary,
        reason: rawPlan.reason,
        referenceMarkPrice: refMark,
        orderParams,
        estimatedMargin,
        estimatedLiquidationPrice,
        guardrailWarnings,
        requiresConfirmation,
        ...(confirmationReason ? { confirmationReason } : {}),
      },
      choices,
    };
  }

  if (rawPlan.actionType === 'UPDATE_PREFERENCE' && rawPlan.preferenceParams) {
    const nextLev = rawPlan.preferenceParams.leverage;
    if (nextLev !== undefined && nextLev > copilotPreference.maxLeverage) {
      guardrailWarnings.push(
        `요청 레버리지(${nextLev}x)가 설정된 최대 한도(${copilotPreference.maxLeverage}x)를 초과했습니다.`,
      );
      requiresConfirmation = true;
    }
  }

  if (rawPlan.actionType === 'UPDATE_TPSL' && rawPlan.tpSlParams) {
    const tp =
      rawPlan.tpSlParams.takeProfitPrice !== null
        ? roundPrice(symbol, rawPlan.tpSlParams.takeProfitPrice)
        : null;
    let sl =
      rawPlan.tpSlParams.stopLossPrice !== null
        ? roundPrice(symbol, rawPlan.tpSlParams.stopLossPrice)
        : null;
    if (existingPos && sl === null && copilotPreference.requireStopLoss) {
      const currentSl = existingPos.stopLossPrice;
      const keepCurrent =
        currentSl !== null &&
        validateTpSlPrices(existingPos.side, refMark, null, currentSl).valid;
      sl = keepCurrent
        ? currentSl
        : computeDefaultTpSl(
            symbol,
            existingPos.side,
            refMark,
            copilotPreference.defaultTakeProfitPercent,
            copilotPreference.defaultStopLossPercent,
          ).stopLossPrice;
      guardrailWarnings.push(
        keepCurrent
          ? `손절 필수 설정이 켜져 있어 기존 손절가(${sl})를 유지합니다.`
          : `손절 필수 설정이 켜져 있어 기본 비율로 손절가(${sl})를 설정합니다.`,
      );
    }
    if (existingPos) {
      const check = validateTpSlPrices(existingPos.side, refMark, tp, sl);
      if (!check.valid) {
        guardrailWarnings.push(check.reason);
        requiresConfirmation = true;
      }
    }
    rawPlan = {
      ...rawPlan,
      tpSlParams: { takeProfitPrice: tp, stopLossPrice: sl },
    };
  }

  if (copilotPreference.requireStopLoss) {
    const stopOrders = accountSnapshot.openOrders.filter(
      (o) => o.type === 'STOP_MARKET',
    );
    if (
      rawPlan.actionType === 'CANCEL_ORDER' &&
      stopOrders.some((o) => o.id === rawPlan.cancelOrderId)
    ) {
      guardrailWarnings.push(
        '손절 필수 설정이 켜져 있어 코파일럿이 손절 주문을 취소할 수 없습니다. 설정을 끄거나 미체결 주문 목록에서 직접 취소해 주세요.',
      );
      requiresConfirmation = true;
    } else if (
      rawPlan.actionType === 'CANCEL_ALL_ORDERS' &&
      stopOrders.some((o) => o.symbol === symbol)
    ) {
      guardrailWarnings.push(
        '손절 필수 설정이 켜져 있어 손절 주문은 취소하지 않고 유지합니다.',
      );
    }
  }

  if (
    rawPlan.actionType === 'CLOSE_POSITION' &&
    rawPlan.closeParams?.quantity !== undefined
  ) {
    const roundedQty = Math.max(
      spec.minQty,
      roundQuantity(symbol, rawPlan.closeParams.quantity),
    );
    rawPlan = {
      ...rawPlan,
      closeParams: {
        quantity: existingPos ? Math.min(existingPos.quantity, roundedQty) : roundedQty,
      },
    };
  }

  if (confidence === 'LOW') {
    guardrailWarnings.push(
      '확신도가 낮음(LOW)이므로 수동 확인 후 실행해 주세요.',
    );
    requiresConfirmation = true;
  }

  const confirmationReason =
    guardrailWarnings.length > 0 ? guardrailWarnings[0] : undefined;

  return {
    proposal: {
      actionType: rawPlan.actionType,
      symbol,
      summary: rawPlan.summary,
      reason: rawPlan.reason,
      referenceMarkPrice: refMark,
      ...(rawPlan.closeParams ? { closeParams: rawPlan.closeParams } : {}),
      ...(rawPlan.tpSlParams ? { tpSlParams: rawPlan.tpSlParams } : {}),
      ...(rawPlan.preferenceParams
        ? { preferenceParams: rawPlan.preferenceParams }
        : {}),
      ...(rawPlan.cancelOrderId ? { cancelOrderId: rawPlan.cancelOrderId } : {}),
      guardrailWarnings,
      requiresConfirmation,
      ...(confirmationReason ? { confirmationReason } : {}),
    },
    choices,
  };
}
