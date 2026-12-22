import type { PrismaClient } from '@prisma/client';
import {
  calculateEntryMarginCapacity,
  calculateFee,
  calculateInitialMargin,
  calculateUnrealizedPnl,
  isTpSlTriggered,
  roundPrice,
  roundQuantity,
  roundUsdt,
  type MarginMode,
  type OrderSide,
  type PositionSide,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import type { MarketHub } from '../market/market-hub.js';
import type { MarketTickEvent } from '../market/types.js';
import {
  buildUserSnapshotTx,
  computeRawFreeMargin,
} from './account-queries.js';
import { executeFillTx } from './fill-executor.js';
import { settleUserLiquidations } from './liquidation-settlement.js';
import {
  nextMonotonicTxBaseMs,
  type AccountSnapshotPayload,
  type EngineNotifier,
  type UserEventPayload,
} from './mappers.js';
import type { UserLock } from './user-lock.js';

export interface LiquidationMonitorDeps {
  prisma: PrismaClient;
  marketHub: MarketHub;
  userLock: UserLock;
  notifier?: EngineNotifier;
}

export class LiquidationMonitor {
  private readonly prisma: PrismaClient;
  private readonly marketHub: MarketHub;
  private readonly userLock: UserLock;
  private notifier: EngineNotifier | undefined;

  private readonly inFlightSymbols = new Set<SymbolCode>();
  private readonly pendingRescan = new Set<SymbolCode>();
  private readonly activePromises = new Set<Promise<void>>();
  private running = false;

  private readonly onTickHandler = (tick: MarketTickEvent): void => {
    if (!this.running || !this.marketHub.isLiquidationMonitoringActive()) return;
    void this.scheduleTick(tick.symbol).catch((err: unknown) => {
      if (this.running) {
        console.error('[LiquidationMonitor] Tick evaluation error:', err);
      }
    });
  };

  constructor(deps: LiquidationMonitorDeps) {
    this.prisma = deps.prisma;
    this.marketHub = deps.marketHub;
    this.userLock = deps.userLock;
    this.notifier = deps.notifier;
  }

  setNotifier(notifier: EngineNotifier): void {
    this.notifier = notifier;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.marketHub.on('tick', this.onTickHandler);
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.marketHub.off('tick', this.onTickHandler);
  }

  async waitForPending(): Promise<void> {
    while (this.activePromises.size > 0) {
      await Promise.all([...this.activePromises]);
    }
  }

  scheduleTick(symbol: SymbolCode): Promise<void> {
    if (!this.marketHub.isLiquidationMonitoringActive()) {
      return Promise.resolve();
    }
    if (this.inFlightSymbols.has(symbol)) {
      this.pendingRescan.add(symbol);
      return Promise.resolve();
    }

    this.inFlightSymbols.add(symbol);
    const task = (async () => {
      try {
        do {
          this.pendingRescan.delete(symbol);
          await this.evaluateSymbol(symbol);
        } while (
          this.pendingRescan.has(symbol) &&
          this.running &&
          this.marketHub.isLiquidationMonitoringActive()
        );
      } finally {
        this.inFlightSymbols.delete(symbol);
      }
    })();

    this.activePromises.add(task);
    void task
      .finally(() => {
        this.activePromises.delete(task);
      })
      .catch(() => {
        // Callers of scheduleTick/processTick handle rejections directly
      });
    return task;
  }

  async processTick(symbol: SymbolCode): Promise<void> {
    await this.scheduleTick(symbol);
    await this.waitForPending();
  }

  private async evaluateSymbol(symbol: SymbolCode): Promise<void> {
    if (!this.marketHub.isLiquidationMonitoringActive()) return;
    const [orderUsers, posUsers] = await Promise.all([
      this.prisma.order.findMany({
        where: { symbol, status: 'OPEN', type: 'LIMIT' },
        distinct: ['userId'],
        select: { userId: true },
      }),
      this.prisma.position.findMany({
        where: { symbol },
        distinct: ['userId'],
        select: { userId: true },
      }),
    ]);

    const userIds = new Set<string>();
    for (const row of orderUsers) userIds.add(row.userId);
    for (const row of posUsers) userIds.add(row.userId);

    for (const userId of userIds) {
      try {
        await this.evaluateUserForSymbol(userId, symbol);
      } catch (err) {
        // One user's failure must not block the others; the next tick retries this user.
        console.error(
          `[LiquidationMonitor] Evaluation failed (user=${userId}, symbol=${symbol}):`,
          err,
        );
      }
    }
  }

  private async evaluateUserForSymbol(
    userId: string,
    symbol: SymbolCode,
  ): Promise<void> {
    const outcome = await this.userLock.withLock(userId, async () => {
      if (!this.marketHub.isLiquidationMonitoringActive()) {
        return { snapshot: null, events: [] };
      }
      const markPrices = this.marketHub.getMarkPrices();
      const markPrice = markPrices[symbol];
      const preLiq = await settleUserLiquidations(
        this.prisma,
        this.marketHub,
        userId,
        symbol,
      );
      let mutated = preLiq.mutated;
      const events: UserEventPayload[] = [...preLiq.events];

      // Step 1: Evaluate resting LIMIT orders on `symbol` (Maker 0.02%)
      const openLimits = await this.prisma.order.findMany({
        where: { userId, symbol, status: 'OPEN', type: 'LIMIT' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });

      for (const staleOrder of openLimits) {
        const order = await this.prisma.order.findUnique({
          where: { id: staleOrder.id },
        });
        if (!order || order.status !== 'OPEN' || order.price === null) continue;
        const limitPrice = order.price;
        const crossed =
          (order.side === 'BUY' && markPrice <= limitPrice) ||
          (order.side === 'SELL' && markPrice >= limitPrice);
        if (!crossed) continue;

        const existingPos = await this.prisma.position.findUnique({
          where: { userId_symbol: { userId, symbol } },
        });
        const intendedSide: PositionSide =
          order.side === 'BUY' ? 'LONG' : 'SHORT';

        let execQty = order.quantity;
        if (order.reduceOnly) {
          if (!existingPos || existingPos.side === intendedSide) {
            await this.prisma.order.update({
              where: { id: order.id },
              data: { status: 'CANCELED', lockedMargin: 0 },
            });
            mutated = true;
            continue;
          }
          execQty = Math.min(order.quantity, existingPos.quantity);
        } else {
          const snap = await buildUserSnapshotTx(
            this.prisma,
            this.marketHub,
            userId,
          );
          const rawFreeMargin = computeRawFreeMargin(snap);
          const availWithRelease = rawFreeMargin + order.lockedMargin;

          let hasEnoughMargin = true;
          if (!existingPos || existingPos.side === intendedSide) {
            const effLev =
              existingPos && existingPos.side === intendedSide
                ? existingPos.leverage
                : order.leverage;
            const reqMargin = roundUsdt(
              calculateInitialMargin(limitPrice, execQty, effLev) +
                calculateFee(limitPrice, execQty, 'MAKER'),
            );
            const entryCapacity = calculateEntryMarginCapacity({
              marginMode: (existingPos ?? order).marginMode as MarginMode,
              availableBalance: availWithRelease,
              walletBalance: snap.user.walletBalance,
              isolatedUsed: snap.account.isolatedUsed,
            });
            hasEnoughMargin = entryCapacity + 1e-9 >= reqMargin;
          } else if (execQty > existingPos.quantity + 1e-9) {
            const closeQty = existingPos.quantity;
            const remQty = roundQuantity(symbol, execQty - closeQty);
            const closePnl = calculateUnrealizedPnl(
              existingPos.side as PositionSide,
              existingPos.entryPrice,
              limitPrice,
              closeQty,
            );
            const closeFee = calculateFee(limitPrice, closeQty, 'MAKER');
            const releasedMargin =
              existingPos.marginMode === 'ISOLATED'
                ? existingPos.isolatedMargin
                : calculateInitialMargin(
                    existingPos.entryPrice,
                    closeQty,
                    existingPos.leverage,
                  );
            const existingEnriched = snap.positions.find(
              (p) => p.symbol === symbol,
            );
            const existingCrossUPnL =
              existingPos.marginMode === 'CROSS'
                ? (existingEnriched?.unrealizedPnl ?? 0)
                : 0;
            const postCloseAvail =
              availWithRelease +
              releasedMargin +
              closePnl -
              existingCrossUPnL -
              closeFee;
            const remReq = roundUsdt(
              calculateInitialMargin(limitPrice, remQty, order.leverage) +
                calculateFee(limitPrice, remQty, 'MAKER'),
            );
            const postCloseCapacity = calculateEntryMarginCapacity({
              marginMode: order.marginMode as MarginMode,
              availableBalance: postCloseAvail,
              walletBalance: snap.user.walletBalance + closePnl - closeFee,
              isolatedUsed:
                snap.account.isolatedUsed - existingPos.isolatedMargin,
            });
            hasEnoughMargin = postCloseCapacity + 1e-9 >= remReq;
          }

          if (!hasEnoughMargin) {
            await this.prisma.order.update({
              where: { id: order.id },
              data: {
                status: 'REJECTED',
                lockedMargin: 0,
                rejectReason: '가용 증거금 부족으로 지정가 주문이 거절되었습니다.',
              },
            });
            mutated = true;
            continue;
          }
        }

        const now = new Date();
        const fillRes = await this.prisma.$transaction(async (tx) => {
          await tx.order.update({
            where: { id: order.id },
            data: {
              status: 'FILLED',
              filledQuantity: execQty,
              avgFillPrice: limitPrice,
              lockedMargin: 0,
              filledAt: now,
            },
          });

          return executeFillTx(tx, {
            userId,
            orderId: order.id,
            symbol,
            side: order.side as OrderSide,
            marginMode: order.marginMode as MarginMode,
            leverage: order.leverage,
            execQty,
            fillPrice: limitPrice,
            feeRole: 'MAKER',
            reduceOnly: order.reduceOnly,
            takeProfitPrice: order.takeProfitPrice,
            stopLossPrice: order.stopLossPrice,
          });
        });

        mutated = true;
        events.push({
          eventType: 'ORDER_FILLED',
          title: '지정가 주문 체결',
          message: `${symbol} ${order.side} ${execQty} @ ${limitPrice} (Maker)`,
          symbol,
          ...(fillRes.realizedPnl !== 0 ? { pnl: fillRes.realizedPnl } : {}),
        });
      }

      // Step 2 & 3: Check ISOLATED and CROSS liquidation
      const postLiq = await settleUserLiquidations(
        this.prisma,
        this.marketHub,
        userId,
        symbol,
      );
      if (postLiq.mutated) {
        mutated = true;
        events.push(...postLiq.events);
      }

      // Step 4: Check TP/SL trigger for remaining position on `symbol` (Taker 0.05%)
      const posForTpSl = await this.prisma.position.findUnique({
        where: { userId_symbol: { userId, symbol } },
      });

      if (
        posForTpSl &&
        (posForTpSl.takeProfitPrice !== null ||
          posForTpSl.stopLossPrice !== null)
      ) {
        const trigger = isTpSlTriggered(
          posForTpSl.side as PositionSide,
          markPrice,
          posForTpSl.takeProfitPrice,
          posForTpSl.stopLossPrice,
        );

        if (trigger !== null) {
          const roundedMark = roundPrice(symbol, markPrice);
          const realizedPnl = calculateUnrealizedPnl(
            posForTpSl.side as PositionSide,
            posForTpSl.entryPrice,
            roundedMark,
            posForTpSl.quantity,
          );
          const fee = calculateFee(roundedMark, posForTpSl.quantity, 'TAKER');
          const closeSide: OrderSide =
            posForTpSl.side === 'LONG' ? 'SELL' : 'BUY';
          const triggerType =
            trigger === 'TP' ? 'TAKE_PROFIT_MARKET' : 'STOP_MARKET';
          const now = new Date();

          await this.prisma.$transaction(async (tx) => {
            const user = await tx.user.findUnique({ where: { id: userId } });
            if (!user) return;

            const baseMs = await nextMonotonicTxBaseMs(
              tx,
              userId,
              user.lastResetAt,
            );
            const txDate = new Date(baseMs);
            const balanceAfterPnl = roundUsdt(user.walletBalance + realizedPnl);
            const newBalance = roundUsdt(balanceAfterPnl - fee);

            await tx.user.update({
              where: { id: userId },
              data: { walletBalance: newBalance },
            });
            await tx.position.delete({ where: { id: posForTpSl.id } });

            const triggeredOrder = await tx.order.findFirst({
              where: {
                userId,
                symbol,
                status: 'OPEN',
                type: triggerType,
              },
            });

            if (triggeredOrder) {
              await tx.order.update({
                where: { id: triggeredOrder.id },
                data: {
                  status: 'TRIGGERED',
                  filledQuantity: posForTpSl.quantity,
                  avgFillPrice: roundedMark,
                  filledAt: now,
                  lockedMargin: 0,
                },
              });
            }

            await tx.order.updateMany({
              where: {
                userId,
                symbol,
                status: 'OPEN',
                ...(triggeredOrder ? { id: { not: triggeredOrder.id } } : {}),
                OR: [
                  { type: { in: ['TAKE_PROFIT_MARKET', 'STOP_MARKET'] } },
                  { reduceOnly: true },
                ],
              },
              data: { status: 'CANCELED', lockedMargin: 0 },
            });

            await tx.trade.create({
              data: {
                userId,
                orderId: triggeredOrder?.id ?? null,
                symbol,
                side: closeSide,
                positionSide: posForTpSl.side,
                action: 'CLOSE',
                price: roundedMark,
                quantity: posForTpSl.quantity,
                notional: roundUsdt(roundedMark * posForTpSl.quantity),
                fee,
                feeRole: 'TAKER',
                realizedPnl,
                createdAt: txDate,
              },
            });

            if (realizedPnl !== 0) {
              await tx.ledgerEntry.create({
                data: {
                  userId,
                  type: 'REALIZED_PNL',
                  amount: realizedPnl,
                  balanceAfter: balanceAfterPnl,
                  symbol,
                  note: `${symbol} ${trigger} 트리거 청산 손익`,
                  createdAt: txDate,
                },
              });
            }

            await tx.ledgerEntry.create({
              data: {
                userId,
                type: 'FEE',
                amount: -fee,
                balanceAfter: newBalance,
                symbol,
                note: `${symbol} ${trigger} 청산 수수료 (TAKER)`,
                createdAt: new Date(txDate.getTime() + 1),
              },
            });
          });

          mutated = true;
          events.push({
            eventType: 'TPSL_TRIGGERED',
            title: trigger === 'TP' ? '익절(TP) 트리거 체결' : '손절(SL) 트리거 체결',
            message: `${symbol} ${posForTpSl.side} ${trigger} @ ${roundedMark}`,
            symbol,
            pnl: realizedPnl,
          });
        }
      }

      let snapshot: AccountSnapshotPayload | null = null;
      if (mutated) {
        const snap = await buildUserSnapshotTx(
          this.prisma,
          this.marketHub,
          userId,
        );
        snapshot = {
          account: snap.account,
          positions: snap.positions,
          openOrders: snap.openOrders,
        };
      }

      return { snapshot, events };
    });

    if (outcome.snapshot) {
      this.notifier?.notifyAccountUpdate(userId, outcome.snapshot);
    }
    for (const ev of outcome.events) {
      this.notifier?.notifyUserEvent(userId, ev);
    }
  }
}
