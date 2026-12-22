import {
  SYMBOL_SPECS,
  roundPrice,
  roundQuantity,
  roundToDecimals,
  type CopilotActionProposalDto,
  type CopilotActionResultDto,
  type ExecuteCopilotActionRequest,
  type PositionSide,
  type PriceDriftDetailsDto,
  validateTpSlPrices,
} from '@crypto-futures-sim/shared';
import type { AccountSnapshotPayload } from '../engine/mappers.js';
import type { TradingEngine } from '../engine/trading-engine.js';
import { AppError } from '../errors.js';
import type { MarketHub } from '../market/market-hub.js';

export const PRICE_DRIFT_THRESHOLD = 0.01; // 1.0%

export interface CopilotActionExecutionOutput {
  result: CopilotActionResultDto;
  snapshot: AccountSnapshotPayload;
}

export interface CopilotActionExecutorDeps {
  marketHub: MarketHub;
  tradingEngine: TradingEngine;
}

export class CopilotActionExecutor {
  private readonly marketHub: MarketHub;
  private readonly tradingEngine: TradingEngine;

  constructor(deps: CopilotActionExecutorDeps) {
    this.marketHub = deps.marketHub;
    this.tradingEngine = deps.tradingEngine;
  }

  async execute(
    userId: string,
    proposal: CopilotActionProposalDto,
    // The user's setting at execution time; the card may have been proposed under another one
    policy: { requireStopLoss: boolean },
    options: ExecuteCopilotActionRequest = {},
  ): Promise<CopilotActionExecutionOutput> {
    if (proposal.actionType === 'NO_TRADE') {
      throw new AppError(400, 'INVALID_ORDER', '실행 가능한 매매 액션이 없습니다.');
    }

    const symbol = proposal.symbol;
    const spec = SYMBOL_SPECS[symbol];
    const currentMarkPrice = roundPrice(symbol, this.marketHub.getMarkPrice(symbol));
    const refMark = proposal.referenceMarkPrice;

    const shouldCheckDrift =
      proposal.actionType !== 'CANCEL_ORDER' &&
      proposal.actionType !== 'CANCEL_ALL_ORDERS' &&
      refMark > 0;

    if (shouldCheckDrift && !options.forcePriceDrift) {
      const driftRatio = Math.abs(currentMarkPrice - refMark) / refMark;
      if (driftRatio > PRICE_DRIFT_THRESHOLD) {
        const driftPercent = roundToDecimals(driftRatio * 100, 2);
        const details: PriceDriftDetailsDto = {
          referenceMarkPrice: refMark,
          currentMarkPrice,
          driftPercent,
        };
        throw new AppError(
          409,
          'PRICE_DRIFT',
          `분석 시점(${refMark}) 대비 현재 마크가(${currentMarkPrice})가 ${driftPercent}% 변동했습니다. 최신가로 재확인 후 실행해 주세요.`,
          details,
        );
      }
    }

    switch (proposal.actionType) {
      case 'PLACE_ORDER': {
        if (!proposal.orderParams) {
          throw new AppError(400, 'INVALID_ORDER', '주문 파라미터가 누락되었습니다.');
        }
        const base = proposal.orderParams;
        if (
          policy.requireStopLoss &&
          !base.reduceOnly &&
          (base.stopLossPrice ?? null) === null
        ) {
          throw new AppError(
            400,
            'INVALID_ORDER',
            '손절 필수 설정이 켜져 있어 손절가 없는 진입 주문을 실행할 수 없습니다. 다시 요청해 주세요.',
          );
        }
        const orderType = options.overrideOrderType ?? base.type;
        const multiplier = options.sizeMultiplier ?? 1;
        const quantity = Math.max(
          spec.minQty,
          roundQuantity(symbol, base.quantity * multiplier),
        );

        let limitPrice = base.price;
        if (orderType === 'LIMIT') {
          if (limitPrice === undefined) {
            limitPrice = Math.max(
              spec.tickSize,
              roundPrice(
                symbol,
                currentMarkPrice * (base.side === 'BUY' ? 0.99 : 1.01),
              ),
            );
          }
        } else {
          limitPrice = undefined;
        }

        let takeProfitPrice = base.takeProfitPrice ?? null;
        let stopLossPrice = base.stopLossPrice ?? null;
        const intendedSide: PositionSide = base.side === 'BUY' ? 'LONG' : 'SHORT';
        const tpslRef =
          orderType === 'LIMIT' && limitPrice !== undefined
            ? limitPrice
            : currentMarkPrice;

        if (options.forcePriceDrift && refMark > 0 && (takeProfitPrice !== null || stopLossPrice !== null)) {
          const check = validateTpSlPrices(
            intendedSide,
            tpslRef,
            takeProfitPrice,
            stopLossPrice,
          );
          if (!check.valid) {
            const ratio = currentMarkPrice / refMark;
            if (takeProfitPrice !== null) {
              takeProfitPrice = Math.max(
                spec.tickSize,
                roundPrice(symbol, takeProfitPrice * ratio),
              );
            }
            if (stopLossPrice !== null) {
              stopLossPrice = Math.max(
                spec.tickSize,
                roundPrice(symbol, stopLossPrice * ratio),
              );
            }
          }
        }

        const res = await this.tradingEngine.placeOrder(userId, {
          symbol,
          side: base.side,
          type: orderType,
          marginMode: base.marginMode,
          leverage: base.leverage,
          quantity,
          ...(limitPrice !== undefined ? { price: limitPrice } : {}),
          reduceOnly: base.reduceOnly ?? false,
          takeProfitPrice,
          stopLossPrice,
        });

        const snapshot = await this.tradingEngine.getAccountSnapshot(userId);
        const sideLabel = base.side === 'BUY' ? '롱(매수)' : '숏(매도)';
        const executedPrice = res.trade?.price ?? res.order.price ?? currentMarkPrice;
        return {
          result: {
            ok: true,
            summary: `${symbol} ${sideLabel} ${orderType} ${quantity} ${res.order.status === 'FILLED' ? '체결' : '접수'} 완료 (@ ${executedPrice})`,
            orderId: res.order.id,
            executedPrice,
            executedQuantity: quantity,
          },
          snapshot,
        };
      }

      case 'CLOSE_POSITION': {
        const res = await this.tradingEngine.closePosition(
          userId,
          symbol,
          proposal.closeParams?.quantity,
        );
        const snapshot = await this.tradingEngine.getAccountSnapshot(userId);
        return {
          result: {
            ok: true,
            summary: `${symbol} 포지션 ${res.trade.quantity} 청산 완료 (@ ${res.trade.price})`,
            orderId: res.trade.orderId ?? undefined,
            executedPrice: res.trade.price,
            executedQuantity: res.trade.quantity,
          },
          snapshot,
        };
      }

      case 'UPDATE_TPSL': {
        if (!proposal.tpSlParams) {
          throw new AppError(400, 'INVALID_TPSL', 'TP/SL 파라미터가 누락되었습니다.');
        }
        if (policy.requireStopLoss && proposal.tpSlParams.stopLossPrice === null) {
          throw new AppError(
            400,
            'INVALID_TPSL',
            '손절 필수 설정이 켜져 있어 손절을 해제할 수 없습니다. 다시 요청해 주세요.',
          );
        }
        await this.tradingEngine.updatePositionTpSl(
          userId,
          symbol,
          proposal.tpSlParams,
        );
        const snapshot = await this.tradingEngine.getAccountSnapshot(userId);
        return {
          result: {
            ok: true,
            summary: `${symbol} TP/SL 설정 완료 (TP: ${proposal.tpSlParams.takeProfitPrice ?? '해제'}, SL: ${proposal.tpSlParams.stopLossPrice ?? '해제'})`,
          },
          snapshot,
        };
      }

      case 'UPDATE_PREFERENCE': {
        if (!proposal.preferenceParams) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            '변경할 레버리지 또는 마진 모드 설정이 없습니다.',
          );
        }
        const res = await this.tradingEngine.updatePreferenceWithSnapshot(userId, {
          symbol,
          ...proposal.preferenceParams,
        });
        const snapshot = await this.tradingEngine.getAccountSnapshot(userId);
        return {
          result: {
            ok: true,
            summary: `${symbol} 설정 변경 완료 (${res.preference.marginMode} ${res.preference.leverage}x)`,
          },
          snapshot,
        };
      }

      case 'CANCEL_ORDER': {
        if (!proposal.cancelOrderId) {
          throw new AppError(400, 'INVALID_ORDER', '취소할 주문 ID가 없습니다.');
        }
        const res = await this.tradingEngine.cancelOrder(
          userId,
          proposal.cancelOrderId,
          { keepStopLoss: policy.requireStopLoss },
        );
        const snapshot = await this.tradingEngine.getAccountSnapshot(userId);
        return {
          result: {
            ok: true,
            summary: `${res.order.symbol} 미체결 주문(${res.order.id.slice(0, 8)}) 취소 완료`,
            orderId: res.order.id,
          },
          snapshot,
        };
      }

      case 'CANCEL_ALL_ORDERS': {
        const res = await this.tradingEngine.cancelAllOrders(userId, symbol, {
          keepStopLoss: policy.requireStopLoss,
        });
        const snapshot = await this.tradingEngine.getAccountSnapshot(userId);
        const keptStopLoss = snapshot.openOrders.some(
          (o) => o.symbol === symbol && o.type === 'STOP_MARKET',
        );
        return {
          result: {
            ok: true,
            summary: `${symbol} 미체결 주문 ${res.canceledCount}건 ${keptStopLoss ? '취소 완료 (손절 주문은 유지)' : '전체 취소 완료'}`,
          },
          snapshot,
        };
      }
    }
  }
}
