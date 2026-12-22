import type { Position, PrismaClient } from '@prisma/client';
import {
  DEFAULT_LEVERAGE,
  DEFAULT_MARGIN_MODE,
  INITIAL_BALANCE_USDT,
  MAX_ORDER_PRICE,
  MAX_ORDER_QUANTITY,
  MIN_LEVERAGE,
  SYMBOLS,
  SYMBOL_SPECS,
  calculateEntryMarginCapacity,
  calculateFee,
  calculateInitialMargin,
  calculateMaxAddableIsolatedMargin,
  calculateMaxRemovableIsolatedMargin,
  calculateOrderLockedMargin,
  calculateUnrealizedPnl,
  isIsolatedLiquidated,
  planLeverageAdjustment,
  roundPrice,
  roundQuantity,
  roundUsdt,
  validateTpSlPrices,
  type AccountSummaryDto,
  type AdjustPositionMarginRequest,
  type AdjustPositionMarginResponse,
  type CancelAllOrdersResponse,
  type CancelOrderResponse,
  type ClosePositionResponse,
  type CreateOrderRequest,
  type CreateOrderResponse,
  type EnrichedPositionDto,
  type LeaderboardResponse,
  type LeaderboardSortBy,
  type MarginMode,
  type PortfolioStatsDto,
  type PositionSide,
  type ResetAccountResponse,
  type SymbolCode,
  type SymbolPreferenceDto,
  type UpdatePreferenceRequest,
  type UpdatePreferenceResponse,
  type UpdateTpSlRequest,
  type UpdateTpSlResponse,
} from '@crypto-futures-sim/shared';
import { AppError } from '../errors.js';
import type { MarketHub } from '../market/market-hub.js';
import {
  buildUserSnapshotTx,
  computeRawFreeMargin,
  queryLeaderboard,
  queryPortfolioStats,
  type UserSnapshotResult,
} from './account-queries.js';
import {
  clearPositionTpSlOnOrderCancelTx,
  executeFillTx,
  syncTpSlOrdersTx,
} from './fill-executor.js';
import { settleUserLiquidations } from './liquidation-settlement.js';
import {
  nextPostResetDate,
  toOrderDto,
  toTradeDto,
  type AccountSnapshotPayload,
  type EngineNotifier,
  type UserEventPayload,
} from './mappers.js';
import type { UserLock } from './user-lock.js';

const FALLBACK_ENTRY_BLOCKED_MESSAGE =
  '시뮬레이션 폴백 시세에서는 신규·추가 진입과 포지션 반전을 할 수 없습니다. 보유 포지션 축소·청산만 가능합니다.';
const FALLBACK_PAST_LIQUIDATION_MESSAGE =
  '시뮬레이션 폴백 시세 기준으로 강제청산 조건을 넘은 포지션은 실시간 시세가 복구된 뒤 정산됩니다.';
const FALLBACK_MARGIN_REMOVE_MESSAGE =
  '시뮬레이션 폴백 시세에서는 격리 증거금을 제거할 수 없습니다.';

/**
 * While trading runs on SIMULATED_FALLBACK prices, liquidation is paused, so a
 * manual close of a position already past its liquidation condition would
 * realize a loss larger than its margin (negative wallet). Such positions are
 * left for the liquidation engine once live prices return.
 */
function assertClosableDuringFallback(
  marketHub: MarketHub,
  snapshot: UserSnapshotResult,
  pos: Position,
  symbol: SymbolCode,
): void {
  if (marketHub.isLiquidationMonitoringActive()) return;
  const markPrice = marketHub.getMarkPrice(symbol);
  const pastLiquidation =
    pos.marginMode === 'ISOLATED'
      ? isIsolatedLiquidated(
          symbol,
          pos.side as PositionSide,
          pos.entryPrice,
          markPrice,
          pos.quantity,
          pos.isolatedMargin,
        )
      : snapshot.isCrossLiquidated;
  if (pastLiquidation) {
    throw new AppError(503, 'MARKET_UNAVAILABLE', FALLBACK_PAST_LIQUIDATION_MESSAGE);
  }
}

export interface TradingEngineDeps {
  prisma: PrismaClient;
  marketHub: MarketHub;
  userLock: UserLock;
  notifier?: EngineNotifier;
}

export class TradingEngine {
  private readonly prisma: PrismaClient;
  private readonly marketHub: MarketHub;
  private readonly userLock: UserLock;
  private notifier: EngineNotifier | undefined;

  constructor(deps: TradingEngineDeps) {
    this.prisma = deps.prisma;
    this.marketHub = deps.marketHub;
    this.userLock = deps.userLock;
    this.notifier = deps.notifier;
  }

  setNotifier(notifier: EngineNotifier): void {
    this.notifier = notifier;
  }

  getMarkPrices(): Record<SymbolCode, number> {
    return this.marketHub.getMarkPrices();
  }

  async getAccountSnapshot(userId: string): Promise<AccountSnapshotPayload> {
    const snap = await buildUserSnapshotTx(this.prisma, this.marketHub, userId);
    return {
      account: snap.account,
      positions: snap.positions,
      openOrders: snap.openOrders,
    };
  }

  async getAccountSummary(userId: string): Promise<AccountSummaryDto> {
    const snap = await buildUserSnapshotTx(this.prisma, this.marketHub, userId);
    return snap.account;
  }

  async getPositions(userId: string): Promise<EnrichedPositionDto[]> {
    const snap = await buildUserSnapshotTx(this.prisma, this.marketHub, userId);
    return snap.positions;
  }

  async getPreferences(userId: string): Promise<SymbolPreferenceDto[]> {
    const rows = await this.prisma.userSymbolPreference.findMany({
      where: { userId },
    });
    const bySymbol = new Map(rows.map((r) => [r.symbol, r]));
    return SYMBOLS.map((symbol) => {
      const existing = bySymbol.get(symbol);
      return {
        symbol,
        leverage: existing?.leverage ?? DEFAULT_LEVERAGE,
        marginMode: (existing?.marginMode as MarginMode | undefined) ?? DEFAULT_MARGIN_MODE,
      };
    });
  }

  async updatePreference(
    userId: string,
    input: UpdatePreferenceRequest,
  ): Promise<SymbolPreferenceDto> {
    const res = await this.updatePreferenceWithSnapshot(userId, input);
    return res.preference;
  }

  async updatePreferenceWithSnapshot(
    userId: string,
    input: UpdatePreferenceRequest,
  ): Promise<UpdatePreferenceResponse> {
    const spec = SYMBOL_SPECS[input.symbol];
    if (
      input.leverage !== undefined &&
      (input.leverage < MIN_LEVERAGE || input.leverage > spec.maxLeverage)
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `레버리지는 ${MIN_LEVERAGE}x ~ ${spec.maxLeverage}x 사이여야 합니다.`,
      );
    }

    const res = await this.userLock.withLock(userId, async () => {
      const preLiq = await settleUserLiquidations(
        this.prisma,
        this.marketHub,
        userId,
        input.symbol,
      );
      try {
        const txResult = await this.prisma.$transaction(async (tx) => {
          const [existingPos, currentPref, openOrders] = await Promise.all([
            tx.position.findUnique({
              where: { userId_symbol: { userId, symbol: input.symbol } },
            }),
            tx.userSymbolPreference.findUnique({
              where: { userId_symbol: { userId, symbol: input.symbol } },
            }),
            tx.order.findMany({
              where: { userId, symbol: input.symbol, status: 'OPEN' },
            }),
          ]);

          const currentMode =
            (currentPref?.marginMode as MarginMode | undefined) ??
            DEFAULT_MARGIN_MODE;

          if (
            existingPos &&
            input.marginMode !== undefined &&
            input.marginMode !== existingPos.marginMode
          ) {
            throw new AppError(
              409,
              'POSITION_EXISTS',
              '보유 중인 포지션이 있을 때는 마진 모드를 변경할 수 없습니다.',
            );
          }

          // Binance blocks margin-mode changes while open orders exist: resting
          // orders keep their original mode and would open a mismatched position.
          if (
            input.marginMode !== undefined &&
            input.marginMode !== currentMode &&
            openOrders.length > 0
          ) {
            throw new AppError(
              409,
              'CONFLICT',
              '미체결 주문이 있을 때는 마진 모드를 변경할 수 없습니다. 주문을 먼저 취소해 주세요.',
            );
          }

          const currentLeverage =
            existingPos?.leverage ?? currentPref?.leverage ?? DEFAULT_LEVERAGE;
          const nextLeverage = input.leverage ?? currentLeverage;
          const nextMarginMode = input.marginMode ?? currentMode;
          const leverageChanged = nextLeverage !== currentLeverage;

          if (
            leverageChanged &&
            existingPos &&
            !this.marketHub.isReadyForTrading()
          ) {
            throw new AppError(
              503,
              'MARKET_UNAVAILABLE',
              '실시간 시세 피드가 준비되지 않아 보유 포지션의 레버리지를 변경할 수 없습니다.',
            );
          }

          let mutatedAccount = false;

          if (
            input.leverage !== undefined &&
            (existingPos !== null || openOrders.length > 0)
          ) {
            const snap = await buildUserSnapshotTx(tx, this.marketHub, userId);
            const rawFreeMargin = computeRawFreeMargin(snap);
            const openLimitOrders = openOrders.filter(
              (o) => o.type === 'LIMIT' && o.price !== null,
            );

            const plan = planLeverageAdjustment({
              position: existingPos
                ? {
                    symbol: input.symbol,
                    side: existingPos.side as PositionSide,
                    marginMode: existingPos.marginMode as MarginMode,
                    leverage: existingPos.leverage,
                    quantity: existingPos.quantity,
                    entryPrice: existingPos.entryPrice,
                    isolatedMargin: existingPos.isolatedMargin,
                  }
                : null,
              openLimitOrders: openLimitOrders.map((o) => ({
                price: o.price!,
                quantity: o.quantity,
                reduceOnly: o.reduceOnly,
                lockedMargin: o.lockedMargin,
              })),
              nextLeverage,
            });

            if (plan.isolatedMarginDelta > 0) {
              const maxAddable = calculateMaxAddableIsolatedMargin({
                availableBalance: snap.account.availableBalance,
                walletBalance: snap.user.walletBalance,
                isolatedUsed: snap.account.isolatedUsed,
              });
              if (maxAddable + 1e-9 < plan.isolatedMarginDelta) {
                throw new AppError(
                  400,
                  'INSUFFICIENT_MARGIN',
                  '가용 증거금이 부족해 레버리지를 낮출 수 없습니다.',
                );
              }
            }

            if (
              plan.totalMarginDelta > 0 &&
              rawFreeMargin + 1e-9 < plan.totalMarginDelta
            ) {
              throw new AppError(
                400,
                'INSUFFICIENT_MARGIN',
                '가용 증거금이 부족해 레버리지를 변경할 수 없습니다.',
              );
            }

            if (existingPos && leverageChanged) {
              await tx.position.update({
                where: { id: existingPos.id },
                data: {
                  leverage: nextLeverage,
                  ...(existingPos.marginMode === 'ISOLATED' &&
                  plan.isolatedMarginDelta > 0
                    ? { isolatedMargin: plan.nextIsolatedMargin }
                    : {}),
                },
              });
              mutatedAccount = true;
            }

            for (const ord of openOrders) {
              if (ord.type === 'LIMIT' && ord.price !== null) {
                const nextLocked = calculateOrderLockedMargin(
                  ord.price,
                  ord.quantity,
                  nextLeverage,
                  ord.reduceOnly,
                );
                if (
                  ord.leverage !== nextLeverage ||
                  Math.abs(ord.lockedMargin - nextLocked) > 1e-9
                ) {
                  await tx.order.update({
                    where: { id: ord.id },
                    data: {
                      leverage: nextLeverage,
                      lockedMargin: nextLocked,
                    },
                  });
                  mutatedAccount = true;
                }
              } else if (ord.leverage !== nextLeverage) {
                await tx.order.update({
                  where: { id: ord.id },
                  data: { leverage: nextLeverage },
                });
                mutatedAccount = true;
              }
            }
          }

          const saved = await tx.userSymbolPreference.upsert({
            where: { userId_symbol: { userId, symbol: input.symbol } },
            create: {
              userId,
              symbol: input.symbol,
              leverage: nextLeverage,
              marginMode: nextMarginMode,
            },
            update: {
              leverage: nextLeverage,
              marginMode: nextMarginMode,
            },
          });

          const preference: SymbolPreferenceDto = {
            symbol: saved.symbol as SymbolCode,
            leverage: saved.leverage,
            marginMode: saved.marginMode as MarginMode,
          };

          const updatedSnap = await buildUserSnapshotTx(
            tx,
            this.marketHub,
            userId,
          );

          return {
            preference,
            updatedSnap,
            mutatedAccount,
          };
        });

        const position =
          txResult.updatedSnap.positions.find(
            (p) => p.symbol === input.symbol,
          ) ?? null;

        const nextSnapshot: AccountSnapshotPayload | null =
          txResult.mutatedAccount
            ? {
                account: txResult.updatedSnap.account,
                positions: txResult.updatedSnap.positions,
                openOrders: txResult.updatedSnap.openOrders,
              }
            : preLiq.snapshot;

        return {
          error: null as unknown,
          response: {
            preference: txResult.preference,
            account: txResult.updatedSnap.account,
            position,
            openOrders: txResult.updatedSnap.openOrders,
          } satisfies UpdatePreferenceResponse,
          snapshot: nextSnapshot,
          events: preLiq.events,
        };
      } catch (err) {
        return {
          error: err,
          response: null,
          snapshot: preLiq.snapshot,
          events: preLiq.events,
        };
      }
    });

    if (res.snapshot) {
      this.notifier?.notifyAccountUpdate(userId, res.snapshot);
    }
    for (const ev of res.events) {
      this.notifier?.notifyUserEvent(userId, ev);
    }
    if (res.error !== null) {
      throw res.error;
    }
    return res.response!;
  }

  async resetAccount(userId: string): Promise<ResetAccountResponse> {
    const result = await this.userLock.withLock(userId, async () => {
      return this.prisma.$transaction(async (tx) => {
        const user = await tx.user.findUnique({ where: { id: userId } });
        if (!user) {
          throw new AppError(401, 'UNAUTHORIZED', '유효하지 않은 사용자 세션입니다.');
        }

        const [latestTrade, latestLedger, latestOrder, latestFunding] =
          await Promise.all([
            tx.trade.findFirst({
              where: { userId },
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              select: { createdAt: true },
            }),
            tx.ledgerEntry.findFirst({
              where: { userId },
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              select: { createdAt: true },
            }),
            tx.order.findFirst({
              where: { userId },
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              select: { createdAt: true },
            }),
            tx.fundingPayment.findFirst({
              where: { userId },
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              select: { createdAt: true },
            }),
          ]);

        const maxPrevMs = Math.max(
          user.lastResetAt?.getTime() ?? 0,
          latestTrade?.createdAt.getTime() ?? 0,
          latestLedger?.createdAt.getTime() ?? 0,
          latestOrder?.createdAt.getTime() ?? 0,
          latestFunding?.createdAt.getTime() ?? 0,
        );
        const resetAt = new Date(
          Math.max(Date.now(), maxPrevMs > 0 ? maxPrevMs + 1 : 0),
        );

        await tx.position.deleteMany({ where: { userId } });
        await tx.order.updateMany({
          where: { userId, status: 'OPEN' },
          data: { status: 'CANCELED', lockedMargin: 0 },
        });
        await tx.copilotMessage.updateMany({
          where: {
            actionStatus: 'PENDING',
            session: { userId },
          },
          data: { actionStatus: 'EXPIRED' },
        });

        const updatedUser = await tx.user.update({
          where: { id: userId },
          data: {
            walletBalance: INITIAL_BALANCE_USDT,
            initialBalance: INITIAL_BALANCE_USDT,
            resetCount: { increment: 1 },
            lastResetAt: resetAt,
          },
        });

        await tx.ledgerEntry.create({
          data: {
            userId,
            type: 'RESET',
            amount: roundUsdt(INITIAL_BALANCE_USDT - user.walletBalance),
            balanceAfter: INITIAL_BALANCE_USDT,
            symbol: null,
            note: '계좌 초기화 (10,000 USDT)',
            createdAt: resetAt,
          },
        });

        const snapshot = await buildUserSnapshotTx(tx, this.marketHub, userId);
        return { snapshot, resetCount: updatedUser.resetCount };
      });
    });

    this.notifier?.notifyAccountUpdate(userId, {
      account: result.snapshot.account,
      positions: result.snapshot.positions,
      openOrders: result.snapshot.openOrders,
    });

    return {
      account: result.snapshot.account,
      resetCount: result.resetCount,
    };
  }

  async getPortfolioStats(userId: string): Promise<PortfolioStatsDto> {
    return queryPortfolioStats(this.prisma, this.marketHub, userId);
  }

  async getLeaderboard(
    sortBy: LeaderboardSortBy,
    limit: number,
    currentUserId: string | null,
  ): Promise<LeaderboardResponse> {
    return queryLeaderboard(
      this.prisma,
      this.marketHub,
      sortBy,
      limit,
      currentUserId,
    );
  }

  async placeOrder(
    userId: string,
    input: CreateOrderRequest,
  ): Promise<CreateOrderResponse> {
    if (!this.marketHub.isReadyForTrading()) {
      throw new AppError(
        503,
        'MARKET_UNAVAILABLE',
        '실시간 시세 피드가 준비되지 않아 주문을 처리할 수 없습니다.',
      );
    }

    const spec = SYMBOL_SPECS[input.symbol];
    const reduceOnly = input.reduceOnly ?? false;
    const tp = input.takeProfitPrice ?? null;
    const sl = input.stopLossPrice ?? null;

    if (input.leverage < MIN_LEVERAGE || input.leverage > spec.maxLeverage) {
      throw new AppError(
        400,
        'INVALID_ORDER',
        `레버리지는 ${MIN_LEVERAGE}x ~ ${spec.maxLeverage}x 사이여야 합니다.`,
      );
    }

    // Negated comparisons so NaN is rejected as well.
    if (
      !(input.quantity <= MAX_ORDER_QUANTITY) ||
      (input.price !== undefined && !(input.price <= MAX_ORDER_PRICE))
    ) {
      throw new AppError(
        400,
        'INVALID_ORDER',
        '주문 수량 또는 가격이 허용 범위를 초과했습니다.',
      );
    }

    if (input.quantity < spec.minQty) {
      throw new AppError(
        400,
        'INVALID_ORDER',
        `최소 주문 수량은 ${spec.minQty}입니다.`,
      );
    }

    if (Math.abs(input.quantity - roundQuantity(input.symbol, input.quantity)) > 1e-9) {
      throw new AppError(
        400,
        'INVALID_ORDER',
        `주문 수량은 수량 단위(${spec.stepSize})에 맞아야 합니다.`,
      );
    }

    if (input.type === 'LIMIT') {
      if (input.price === undefined) {
        throw new AppError(400, 'INVALID_ORDER', '지정가 주문에는 가격이 필수입니다.');
      }
      if (Math.abs(input.price - roundPrice(input.symbol, input.price)) > 1e-9) {
        throw new AppError(
          400,
          'INVALID_ORDER',
          `주문 가격은 호가 단위(${spec.tickSize})에 맞아야 합니다.`,
        );
      }
    }

    const res = await this.userLock.withLock(userId, async () => {
      const preLiq = await settleUserLiquidations(
        this.prisma,
        this.marketHub,
        userId,
        input.symbol,
      );
      try {
        const markPrice = this.marketHub.getMarkPrice(input.symbol);
        const isMarketable =
          input.type === 'MARKET' ||
          (input.type === 'LIMIT' &&
            ((input.side === 'BUY' && input.price! >= markPrice) ||
              (input.side === 'SELL' && input.price! <= markPrice)));
        const refPrice = isMarketable ? markPrice : input.price!;

        if (!reduceOnly && refPrice * input.quantity < spec.minNotional) {
          throw new AppError(
            400,
            'INVALID_ORDER',
            `최소 주문 명목가는 ${spec.minNotional} USDT입니다.`,
          );
        }

        const snapshot = await buildUserSnapshotTx(
          this.prisma,
          this.marketHub,
          userId,
        );
        const existingPos = await this.prisma.position.findUnique({
          where: { userId_symbol: { userId, symbol: input.symbol } },
        });

        const intendedSide: PositionSide =
          input.side === 'BUY' ? 'LONG' : 'SHORT';

        if (reduceOnly) {
          if (!existingPos || existingPos.side === intendedSide) {
            throw new AppError(
              400,
              'INVALID_ORDER',
              'reduceOnly 주문은 반대 방향의 보유 포지션이 있을 때만 가능합니다.',
            );
          }
          if (input.quantity > existingPos.quantity + 1e-9) {
            throw new AppError(
              400,
              'INVALID_ORDER',
              'reduceOnly 주문 수량은 보유 포지션 수량을 초과할 수 없습니다.',
            );
          }
          if (tp !== null || sl !== null) {
            throw new AppError(
              400,
              'INVALID_ORDER',
              'reduceOnly 주문에는 TP/SL을 설정할 수 없습니다.',
            );
          }
        }

        if (
          !reduceOnly &&
          existingPos &&
          existingPos.side !== intendedSide &&
          input.quantity <= existingPos.quantity + 1e-9 &&
          (tp !== null || sl !== null)
        ) {
          throw new AppError(
            400,
            'INVALID_ORDER',
            '기존 포지션을 축소하거나 청산하는 주문에는 TP/SL을 설정할 수 없습니다.',
          );
        }

        if (tp !== null || sl !== null) {
          if (
            (tp !== null &&
              Math.abs(tp - roundPrice(input.symbol, tp)) > 1e-9) ||
            (sl !== null && Math.abs(sl - roundPrice(input.symbol, sl)) > 1e-9)
          ) {
            throw new AppError(
              400,
              'INVALID_TPSL',
              `TP/SL 가격은 호가 단위(${spec.tickSize})에 맞아야 합니다.`,
            );
          }
          const tpslRef = isMarketable
            ? roundPrice(input.symbol, markPrice)
            : input.price!;
          const check = validateTpSlPrices(intendedSide, tpslRef, tp, sl);
          if (!check.valid) {
            throw new AppError(400, 'INVALID_TPSL', check.reason);
          }
        }

        // SIMULATED_FALLBACK: liquidation, limit fills and TP/SL are paused, so only
        // risk-reducing orders are accepted (no new exposure on simulated prices).
        if (!this.marketHub.isLiquidationMonitoringActive()) {
          const reducesExisting =
            existingPos !== null &&
            existingPos.side !== intendedSide &&
            input.quantity <= existingPos.quantity + 1e-9;
          if (!reduceOnly && !reducesExisting) {
            throw new AppError(503, 'MARKET_UNAVAILABLE', FALLBACK_ENTRY_BLOCKED_MESSAGE);
          }
          if (isMarketable && existingPos) {
            assertClosableDuringFallback(this.marketHub, snapshot, existingPos, input.symbol);
          }
        }

        const effectiveLeverage =
          existingPos && existingPos.side === intendedSide
            ? existingPos.leverage
            : input.leverage;
        const effectiveMarginMode: MarginMode =
          existingPos && existingPos.side === intendedSide
            ? (existingPos.marginMode as MarginMode)
            : input.marginMode;
        const entryCapacity = calculateEntryMarginCapacity({
          marginMode: effectiveMarginMode,
          availableBalance: snapshot.account.availableBalance,
          walletBalance: snapshot.user.walletBalance,
          isolatedUsed: snapshot.account.isolatedUsed,
        });

        // Branch 1: Resting LIMIT order
        if (!isMarketable) {
          const limitPrice = input.price!;
          const lockedMargin = calculateOrderLockedMargin(
            limitPrice,
            input.quantity,
            effectiveLeverage,
            reduceOnly,
          );

          // An opposite-side order first closes the existing position, so the ISOLATED
          // cap is applied to the re-opened remainder when it fills, not here.
          const restingCapacity =
            existingPos && existingPos.side !== intendedSide
              ? snapshot.account.availableBalance
              : entryCapacity;
          if (!reduceOnly && restingCapacity + 1e-9 < lockedMargin) {
            throw new AppError(
              400,
              'INSUFFICIENT_MARGIN',
              '가용 증거금이 부족합니다.',
            );
          }

          const order = await this.prisma.order.create({
            data: {
              userId,
              symbol: input.symbol,
              side: input.side,
              type: 'LIMIT',
              marginMode: effectiveMarginMode,
              leverage: effectiveLeverage,
              price: limitPrice,
              triggerPrice: null,
              quantity: input.quantity,
              filledQuantity: 0,
              avgFillPrice: null,
              reduceOnly,
              lockedMargin,
              takeProfitPrice: tp,
              stopLossPrice: sl,
              status: 'OPEN',
              createdAt: nextPostResetDate(snapshot.user.lastResetAt),
            },
          });

          const updatedSnap = await buildUserSnapshotTx(
            this.prisma,
            this.marketHub,
            userId,
          );
          const existingEnriched =
            updatedSnap.positions.find((p) => p.symbol === input.symbol) ??
            null;

          return {
            error: null as unknown,
            response: {
              order: toOrderDto(order),
              position: existingEnriched,
              trade: null,
              account: updatedSnap.account,
            } satisfies CreateOrderResponse,
            snapshot: {
              account: updatedSnap.account,
              positions: updatedSnap.positions,
              openOrders: updatedSnap.openOrders,
            },
            events: preLiq.events,
          };
        }

        // Branch 2: Immediate MARKET or Marketable LIMIT fill at markPrice (TAKER)
        const fillPrice = roundPrice(input.symbol, markPrice);

        if (!reduceOnly) {
          if (!existingPos || existingPos.side === intendedSide) {
            const reqMargin = roundUsdt(
              calculateInitialMargin(
                fillPrice,
                input.quantity,
                effectiveLeverage,
              ) + calculateFee(fillPrice, input.quantity, 'TAKER'),
            );
            if (entryCapacity + 1e-9 < reqMargin) {
              throw new AppError(
                400,
                'INSUFFICIENT_MARGIN',
                '가용 증거금이 부족합니다.',
              );
            }
          } else if (input.quantity > existingPos.quantity + 1e-9) {
            const closeQty = existingPos.quantity;
            const remQty = roundQuantity(
              input.symbol,
              input.quantity - closeQty,
            );
            const closePnl = calculateUnrealizedPnl(
              existingPos.side as PositionSide,
              existingPos.entryPrice,
              fillPrice,
              closeQty,
            );
            const closeFee = calculateFee(fillPrice, closeQty, 'TAKER');
            const releasedMargin =
              existingPos.marginMode === 'ISOLATED'
                ? existingPos.isolatedMargin
                : calculateInitialMargin(
                    existingPos.entryPrice,
                    closeQty,
                    existingPos.leverage,
                  );
            const rawFreeMargin = computeRawFreeMargin(snapshot);
            const existingEnriched = snapshot.positions.find(
              (p) => p.symbol === input.symbol,
            );
            const existingCrossUPnL =
              existingPos.marginMode === 'CROSS'
                ? (existingEnriched?.unrealizedPnl ?? 0)
                : 0;
            const postCloseAvailable =
              rawFreeMargin +
              releasedMargin +
              closePnl -
              existingCrossUPnL -
              closeFee;
            const remReq = roundUsdt(
              calculateInitialMargin(fillPrice, remQty, input.leverage) +
                calculateFee(fillPrice, remQty, 'TAKER'),
            );
            const postCloseCapacity = calculateEntryMarginCapacity({
              marginMode: effectiveMarginMode,
              availableBalance: postCloseAvailable,
              walletBalance: snapshot.user.walletBalance + closePnl - closeFee,
              isolatedUsed:
                snapshot.account.isolatedUsed - existingPos.isolatedMargin,
            });
            if (postCloseCapacity + 1e-9 < remReq) {
              throw new AppError(
                400,
                'INSUFFICIENT_MARGIN',
                '가용 증거금이 부족합니다.',
              );
            }
          }
        }

        const orderCreatedAt = nextPostResetDate(snapshot.user.lastResetAt);
        const txResult = await this.prisma.$transaction(async (tx) => {
          const order = await tx.order.create({
            data: {
              userId,
              symbol: input.symbol,
              side: input.side,
              type: input.type,
              marginMode: effectiveMarginMode,
              leverage: effectiveLeverage,
              price: input.type === 'LIMIT' ? input.price! : null,
              triggerPrice: null,
              quantity: input.quantity,
              filledQuantity: input.quantity,
              avgFillPrice: fillPrice,
              reduceOnly,
              lockedMargin: 0,
              takeProfitPrice: tp,
              stopLossPrice: sl,
              status: 'FILLED',
              createdAt: orderCreatedAt,
              filledAt: orderCreatedAt,
            },
          });

          const fill = await executeFillTx(tx, {
            userId,
            orderId: order.id,
            symbol: input.symbol,
            side: input.side,
            marginMode: effectiveMarginMode,
            leverage: effectiveLeverage,
            execQty: input.quantity,
            fillPrice,
            feeRole: 'TAKER',
            reduceOnly,
            takeProfitPrice: tp,
            stopLossPrice: sl,
          });

          const updatedSnap = await buildUserSnapshotTx(
            tx,
            this.marketHub,
            userId,
          );
          return { order, fill, updatedSnap };
        });

        const enrichedPos =
          txResult.updatedSnap.positions.find(
            (p) => p.symbol === input.symbol,
          ) ?? null;

        const filledEvent: UserEventPayload = {
          eventType: 'ORDER_FILLED',
          title: '주문 체결 완료',
          message: `${input.symbol} ${input.side} ${input.quantity} @ ${fillPrice}`,
          symbol: input.symbol,
          ...(txResult.fill.realizedPnl !== 0
            ? { pnl: txResult.fill.realizedPnl }
            : {}),
        };

        return {
          error: null as unknown,
          response: {
            order: toOrderDto(txResult.order),
            position: enrichedPos,
            trade: toTradeDto(txResult.fill.trade),
            account: txResult.updatedSnap.account,
          } satisfies CreateOrderResponse,
          snapshot: {
            account: txResult.updatedSnap.account,
            positions: txResult.updatedSnap.positions,
            openOrders: txResult.updatedSnap.openOrders,
          },
          events: [...preLiq.events, filledEvent],
        };
      } catch (err) {
        return {
          error: err,
          response: null,
          snapshot: preLiq.snapshot,
          events: preLiq.events,
        };
      }
    });

    if (res.snapshot) {
      this.notifier?.notifyAccountUpdate(userId, res.snapshot);
    }
    for (const ev of res.events) {
      this.notifier?.notifyUserEvent(userId, ev);
    }
    if (res.error !== null) {
      throw res.error;
    }

    return res.response!;
  }

  async cancelOrder(
    userId: string,
    orderId: string,
    options: { keepStopLoss?: boolean } = {},
  ): Promise<CancelOrderResponse> {
    const res = await this.userLock.withLock(userId, async () => {
      return this.prisma.$transaction(async (tx) => {
        const order = await tx.order.findFirst({
          where: { id: orderId, userId },
        });
        if (!order) {
          throw new AppError(404, 'NOT_FOUND', '주문을 찾을 수 없습니다.');
        }
        if (order.status !== 'OPEN') {
          throw new AppError(
            400,
            'INVALID_ORDER',
            '미체결(OPEN) 상태의 주문만 취소할 수 있습니다.',
          );
        }
        if (options.keepStopLoss && order.type === 'STOP_MARKET') {
          throw new AppError(
            400,
            'INVALID_ORDER',
            '손절 필수 설정이 켜져 있어 손절 주문을 취소할 수 없습니다.',
          );
        }

        const updated = await tx.order.update({
          where: { id: order.id },
          data: { status: 'CANCELED', lockedMargin: 0 },
        });

        await clearPositionTpSlOnOrderCancelTx(tx, [order]);
        const snap = await buildUserSnapshotTx(tx, this.marketHub, userId);
        return { order: updated, snap };
      });
    });

    this.notifier?.notifyAccountUpdate(userId, {
      account: res.snap.account,
      positions: res.snap.positions,
      openOrders: res.snap.openOrders,
    });

    return {
      order: toOrderDto(res.order),
      account: res.snap.account,
    };
  }

  async cancelAllOrders(
    userId: string,
    symbol?: SymbolCode,
    options: { keepStopLoss?: boolean } = {},
  ): Promise<CancelAllOrdersResponse> {
    const res = await this.userLock.withLock(userId, async () => {
      return this.prisma.$transaction(async (tx) => {
        const where = {
          userId,
          status: 'OPEN',
          ...(symbol ? { symbol } : {}),
          ...(options.keepStopLoss ? { type: { not: 'STOP_MARKET' } } : {}),
        };
        const openOrders = await tx.order.findMany({ where });

        if (openOrders.length > 0) {
          await tx.order.updateMany({
            where,
            data: { status: 'CANCELED', lockedMargin: 0 },
          });
          await clearPositionTpSlOnOrderCancelTx(tx, openOrders);
        }

        const snap = await buildUserSnapshotTx(tx, this.marketHub, userId);
        return { canceledCount: openOrders.length, snap };
      });
    });

    if (res.canceledCount > 0) {
      this.notifier?.notifyAccountUpdate(userId, {
        account: res.snap.account,
        positions: res.snap.positions,
        openOrders: res.snap.openOrders,
      });
    }

    return {
      canceledCount: res.canceledCount,
      account: res.snap.account,
    };
  }

  async closePosition(
    userId: string,
    symbol: SymbolCode,
    quantity?: number,
  ): Promise<ClosePositionResponse> {
    if (!this.marketHub.isReadyForTrading()) {
      throw new AppError(
        503,
        'MARKET_UNAVAILABLE',
        '실시간 시세 피드가 준비되지 않아 포지션을 청산할 수 없습니다.',
      );
    }

    const spec = SYMBOL_SPECS[symbol];

    const res = await this.userLock.withLock(userId, async () => {
      const preLiq = await settleUserLiquidations(
        this.prisma,
        this.marketHub,
        userId,
        symbol,
      );
      try {
        const pos = await this.prisma.position.findUnique({
          where: { userId_symbol: { userId, symbol } },
        });
        if (!pos) {
          throw new AppError(404, 'NOT_FOUND', '청산할 보유 포지션이 없습니다.');
        }

        const closeQty = quantity ?? pos.quantity;
        if (closeQty <= 0) {
          throw new AppError(
            400,
            'INVALID_ORDER',
            '청산 수량은 0보다 커야 합니다.',
          );
        }
        if (Math.abs(closeQty - roundQuantity(symbol, closeQty)) > 1e-9) {
          throw new AppError(
            400,
            'INVALID_ORDER',
            `청산 수량은 수량 단위(${spec.stepSize})에 맞아야 합니다.`,
          );
        }
        if (closeQty > pos.quantity + 1e-9) {
          throw new AppError(
            400,
            'INVALID_ORDER',
            '청산 수량이 보유 포지션 수량을 초과할 수 없습니다.',
          );
        }

        if (!this.marketHub.isLiquidationMonitoringActive()) {
          const fallbackSnap = await buildUserSnapshotTx(
            this.prisma,
            this.marketHub,
            userId,
          );
          assertClosableDuringFallback(this.marketHub, fallbackSnap, pos, symbol);
        }

        const fillPrice = roundPrice(symbol, this.marketHub.getMarkPrice(symbol));
        const closeSide = pos.side === 'LONG' ? 'SELL' : 'BUY';

        const txResult = await this.prisma.$transaction(async (tx) => {
          const txUser = await tx.user.findUnique({
            where: { id: userId },
            select: { lastResetAt: true },
          });
          const orderCreatedAt = nextPostResetDate(txUser?.lastResetAt ?? null);
          const order = await tx.order.create({
            data: {
              userId,
              symbol,
              side: closeSide,
              type: 'MARKET',
              marginMode: pos.marginMode,
              leverage: pos.leverage,
              price: null,
              triggerPrice: null,
              quantity: closeQty,
              filledQuantity: closeQty,
              avgFillPrice: fillPrice,
              reduceOnly: true,
              lockedMargin: 0,
              takeProfitPrice: null,
              stopLossPrice: null,
              status: 'FILLED',
              createdAt: orderCreatedAt,
              filledAt: orderCreatedAt,
            },
          });

          const fill = await executeFillTx(tx, {
            userId,
            orderId: order.id,
            symbol,
            side: closeSide,
            marginMode: pos.marginMode as MarginMode,
            leverage: pos.leverage,
            execQty: closeQty,
            fillPrice,
            feeRole: 'TAKER',
            reduceOnly: true,
            takeProfitPrice: null,
            stopLossPrice: null,
          });

          const snap = await buildUserSnapshotTx(tx, this.marketHub, userId);
          return { fill, snap };
        });

        const enrichedPos =
          txResult.snap.positions.find((p) => p.symbol === symbol) ?? null;

        const closeEvent: UserEventPayload = {
          eventType: 'ORDER_FILLED',
          title: '포지션 청산 완료',
          message: `${symbol} ${pos.side} ${closeQty} 청산 @ ${fillPrice}`,
          symbol,
          pnl: txResult.fill.realizedPnl,
        };

        return {
          error: null as unknown,
          response: {
            position: enrichedPos,
            trade: toTradeDto(txResult.fill.trade),
            account: txResult.snap.account,
          } satisfies ClosePositionResponse,
          snapshot: {
            account: txResult.snap.account,
            positions: txResult.snap.positions,
            openOrders: txResult.snap.openOrders,
          },
          events: [...preLiq.events, closeEvent],
        };
      } catch (err) {
        return {
          error: err,
          response: null,
          snapshot: preLiq.snapshot,
          events: preLiq.events,
        };
      }
    });

    if (res.snapshot) {
      this.notifier?.notifyAccountUpdate(userId, res.snapshot);
    }
    for (const ev of res.events) {
      this.notifier?.notifyUserEvent(userId, ev);
    }
    if (res.error !== null) {
      throw res.error;
    }

    return res.response!;
  }

  async updatePositionTpSl(
    userId: string,
    symbol: SymbolCode,
    input: UpdateTpSlRequest,
  ): Promise<UpdateTpSlResponse> {
    const spec = SYMBOL_SPECS[symbol];
    const tp = input.takeProfitPrice;
    const sl = input.stopLossPrice;

    if ((tp !== null || sl !== null) && !this.marketHub.isReadyForTrading()) {
      throw new AppError(
        503,
        'MARKET_UNAVAILABLE',
        '실시간 시세 피드가 준비되지 않아 TP/SL을 설정할 수 없습니다.',
      );
    }

    if (
      (tp !== null && Math.abs(tp - roundPrice(symbol, tp)) > 1e-9) ||
      (sl !== null && Math.abs(sl - roundPrice(symbol, sl)) > 1e-9)
    ) {
      throw new AppError(
        400,
        'INVALID_TPSL',
        `TP/SL 가격은 호가 단위(${spec.tickSize})에 맞아야 합니다.`,
      );
    }

    const res = await this.userLock.withLock(userId, async () => {
      const preLiq = await settleUserLiquidations(
        this.prisma,
        this.marketHub,
        userId,
        symbol,
      );
      try {
        const pos = await this.prisma.position.findUnique({
          where: { userId_symbol: { userId, symbol } },
        });
        if (!pos) {
          throw new AppError(404, 'NOT_FOUND', '보유 중인 포지션이 없습니다.');
        }

        const markPrice = roundPrice(symbol, this.marketHub.getMarkPrice(symbol));
        const check = validateTpSlPrices(
          pos.side as PositionSide,
          markPrice,
          tp,
          sl,
        );
        if (!check.valid) {
          throw new AppError(400, 'INVALID_TPSL', check.reason);
        }

        const updated = await this.prisma.$transaction(async (tx) => {
          const txUser = await tx.user.findUnique({
            where: { id: userId },
            select: { lastResetAt: true },
          });
          await tx.position.update({
            where: { id: pos.id },
            data: { takeProfitPrice: tp, stopLossPrice: sl },
          });

          await syncTpSlOrdersTx(tx, {
            userId,
            symbol,
            positionSide: pos.side as PositionSide,
            quantity: pos.quantity,
            marginMode: pos.marginMode as MarginMode,
            leverage: pos.leverage,
            takeProfitPrice: tp,
            stopLossPrice: sl,
            createdAt: nextPostResetDate(txUser?.lastResetAt ?? null),
          });

          const snap = await buildUserSnapshotTx(tx, this.marketHub, userId);
          const enriched = snap.positions.find((p) => p.symbol === symbol);
          if (!enriched) {
            throw new AppError(404, 'NOT_FOUND', '포지션을 찾을 수 없습니다.');
          }
          return { position: enriched, snap };
        });

        return {
          error: null as unknown,
          position: updated.position,
          snapshot: {
            account: updated.snap.account,
            positions: updated.snap.positions,
            openOrders: updated.snap.openOrders,
          },
          events: preLiq.events,
        };
      } catch (err) {
        return {
          error: err,
          position: null,
          snapshot: preLiq.snapshot,
          events: preLiq.events,
        };
      }
    });

    if (res.snapshot) {
      this.notifier?.notifyAccountUpdate(userId, res.snapshot);
    }
    for (const ev of res.events) {
      this.notifier?.notifyUserEvent(userId, ev);
    }
    if (res.error !== null) {
      throw res.error;
    }

    return { position: res.position! };
  }

  async adjustPositionMargin(
    userId: string,
    symbol: SymbolCode,
    input: AdjustPositionMarginRequest,
  ): Promise<AdjustPositionMarginResponse> {
    if (!this.marketHub.isReadyForTrading()) {
      throw new AppError(
        503,
        'MARKET_UNAVAILABLE',
        '실시간 시세 피드가 준비되지 않아 격리 증거금을 조정할 수 없습니다.',
      );
    }

    const amount = roundUsdt(input.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        '조정 금액은 0보다 커야 합니다.',
      );
    }

    const res = await this.userLock.withLock(userId, async () => {
      const preLiq = await settleUserLiquidations(
        this.prisma,
        this.marketHub,
        userId,
        symbol,
      );
      try {
        const updated = await this.prisma.$transaction(async (tx) => {
          const pos = await tx.position.findUnique({
            where: { userId_symbol: { userId, symbol } },
          });
          if (!pos) {
            throw new AppError(
              404,
              'NOT_FOUND',
              '보유 중인 포지션이 없습니다.',
            );
          }
          if (pos.marginMode !== 'ISOLATED') {
            throw new AppError(
              400,
              'INVALID_ORDER',
              '격리(ISOLATED) 포지션에서만 증거금을 추가하거나 제거할 수 있습니다.',
            );
          }

          const snap = await buildUserSnapshotTx(tx, this.marketHub, userId);
          let nextIsoMargin: number;

          if (input.action === 'ADD') {
            const maxAddable = calculateMaxAddableIsolatedMargin({
              availableBalance: snap.account.availableBalance,
              walletBalance: snap.user.walletBalance,
              isolatedUsed: snap.account.isolatedUsed,
            });
            if (amount > maxAddable + 1e-9) {
              throw new AppError(
                400,
                'INSUFFICIENT_MARGIN',
                '가용 증거금이 부족해 격리 증거금을 추가할 수 없습니다.',
              );
            }
            nextIsoMargin = roundUsdt(pos.isolatedMargin + amount);
          } else {
            if (!this.marketHub.isLiquidationMonitoringActive()) {
              throw new AppError(503, 'MARKET_UNAVAILABLE', FALLBACK_MARGIN_REMOVE_MESSAGE);
            }
            const markPrice = this.marketHub.getMarkPrice(symbol);
            const maxRemovable = calculateMaxRemovableIsolatedMargin({
              symbol,
              side: pos.side as PositionSide,
              entryPrice: pos.entryPrice,
              markPrice,
              quantity: pos.quantity,
              leverage: pos.leverage,
              isolatedMargin: pos.isolatedMargin,
            });
            if (amount > maxRemovable + 1e-9) {
              throw new AppError(
                400,
                'INSUFFICIENT_MARGIN',
                '제거 가능한 격리 증거금 한도를 초과했습니다.',
              );
            }
            nextIsoMargin = roundUsdt(pos.isolatedMargin - amount);
          }

          await tx.position.update({
            where: { id: pos.id },
            data: { isolatedMargin: nextIsoMargin },
          });

          const updatedSnap = await buildUserSnapshotTx(
            tx,
            this.marketHub,
            userId,
          );
          const enriched = updatedSnap.positions.find(
            (p) => p.symbol === symbol,
          );
          if (!enriched) {
            throw new AppError(404, 'NOT_FOUND', '포지션을 찾을 수 없습니다.');
          }
          return { position: enriched, snap: updatedSnap };
        });

        return {
          error: null as unknown,
          response: {
            position: updated.position,
            account: updated.snap.account,
          } satisfies AdjustPositionMarginResponse,
          snapshot: {
            account: updated.snap.account,
            positions: updated.snap.positions,
            openOrders: updated.snap.openOrders,
          },
          events: preLiq.events,
        };
      } catch (err) {
        return {
          error: err,
          response: null,
          snapshot: preLiq.snapshot,
          events: preLiq.events,
        };
      }
    });

    if (res.snapshot) {
      this.notifier?.notifyAccountUpdate(userId, res.snapshot);
    }
    for (const ev of res.events) {
      this.notifier?.notifyUserEvent(userId, ev);
    }
    if (res.error !== null) {
      throw res.error;
    }

    return res.response!;
  }
}
