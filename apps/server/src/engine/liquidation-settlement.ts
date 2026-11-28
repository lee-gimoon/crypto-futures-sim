import type { PrismaClient } from '@prisma/client';
import {
  calculateAccountMetrics,
  calculateUnrealizedPnl,
  isIsolatedLiquidated,
  roundPrice,
  roundUsdt,
  type OrderSide,
  type PositionSide,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import type { MarketHub } from '../market/market-hub.js';
import { buildUserSnapshotTx } from './account-queries.js';
import {
  nextMonotonicTxBaseMs,
  toPositionMathInput,
  type AccountSnapshotPayload,
  type UserEventPayload,
} from './mappers.js';

export interface LiquidationSettlementResult {
  mutated: boolean;
  events: UserEventPayload[];
  snapshot: AccountSnapshotPayload | null;
}

/**
 * Settles any liquidatable ISOLATED and/or CROSS positions for `userId`.
 * MUST be called inside `userLock.withLock(userId, ...)`.
 */
export async function settleUserLiquidations(
  prisma: PrismaClient,
  marketHub: MarketHub,
  userId: string,
  triggerSymbol?: SymbolCode,
): Promise<LiquidationSettlementResult> {
  if (!marketHub.isLiquidationMonitoringActive()) {
    return { mutated: false, events: [], snapshot: null };
  }

  const markPrices = marketHub.getMarkPrices();

  // Fast pre-check outside a write transaction
  const [user, positions, openOrders] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId } }),
    prisma.position.findMany({
      where: { userId },
      orderBy: { openedAt: 'asc' },
    }),
    prisma.order.findMany({ where: { userId, status: 'OPEN' } }),
  ]);

  if (!user || positions.length === 0) {
    return { mutated: false, events: [], snapshot: null };
  }

  const hasLiquidatedIsolated = positions.some(
    (p) =>
      p.marginMode === 'ISOLATED' &&
      isIsolatedLiquidated(
        p.symbol as SymbolCode,
        p.side as PositionSide,
        p.entryPrice,
        markPrices[p.symbol as SymbolCode],
        p.quantity,
        p.isolatedMargin,
      ),
  );

  const crossPreCheck =
    positions.some((p) => p.marginMode === 'CROSS') &&
    calculateAccountMetrics({
      walletBalance: user.walletBalance,
      initialBalance: user.initialBalance,
      positions: positions.map(toPositionMathInput),
      openOrders: openOrders.map((o) => ({ lockedMargin: o.lockedMargin })),
      markPrices,
    }).isCrossLiquidated;

  if (!hasLiquidatedIsolated && !crossPreCheck) {
    return { mutated: false, events: [], snapshot: null };
  }

  return prisma.$transaction(async (tx) => {
    if (!marketHub.isLiquidationMonitoringActive()) {
      return { mutated: false, events: [], snapshot: null };
    }

    const freshUser = await tx.user.findUnique({ where: { id: userId } });
    if (!freshUser) {
      return { mutated: false, events: [], snapshot: null };
    }

    const txPositions = await tx.position.findMany({
      where: { userId },
      orderBy: { openedAt: 'asc' },
    });
    if (txPositions.length === 0) {
      return { mutated: false, events: [], snapshot: null };
    }

    let currentBalance = freshUser.walletBalance;
    let nextTsMs = await nextMonotonicTxBaseMs(
      tx,
      userId,
      freshUser.lastResetAt,
    );
    let mutated = false;
    const events: UserEventPayload[] = [];

    // Pass 1: ISOLATED liquidations
    const hasCrossPositions = txPositions.some((p) => p.marginMode === 'CROSS');
    let remainingIso = txPositions.filter((p) => p.marginMode === 'ISOLATED');

    for (const isoPos of txPositions) {
      if (isoPos.marginMode !== 'ISOLATED') continue;
      const sym = isoPos.symbol as SymbolCode;
      const symMark = markPrices[sym];
      const liquidated = isIsolatedLiquidated(
        sym,
        isoPos.side as PositionSide,
        isoPos.entryPrice,
        symMark,
        isoPos.quantity,
        isoPos.isolatedMargin,
      );
      if (!liquidated) continue;

      const loss = roundUsdt(isoPos.isolatedMargin);
      const otherIsolatedUsed = roundUsdt(
        remainingIso
          .filter((p) => p.id !== isoPos.id)
          .reduce((acc, p) => acc + p.isolatedMargin, 0),
      );
      remainingIso = remainingIso.filter((p) => p.id !== isoPos.id);

      const newBalance = hasCrossPositions
        ? roundUsdt(currentBalance - loss)
        : roundUsdt(Math.max(otherIsolatedUsed, currentBalance - loss));
      const ledgerDelta = roundUsdt(newBalance - currentBalance);
      const realizedPnl = ledgerDelta;
      currentBalance = newBalance;

      const roundedMark = roundPrice(sym, symMark);
      const closeSide: OrderSide = isoPos.side === 'LONG' ? 'SELL' : 'BUY';
      const txDate = new Date(nextTsMs++);
      const ledgerDate = new Date(nextTsMs++);

      await tx.user.update({
        where: { id: userId },
        data: { walletBalance: newBalance },
      });
      await tx.position.delete({ where: { id: isoPos.id } });
      await tx.order.updateMany({
        where: {
          userId,
          symbol: sym,
          status: 'OPEN',
          OR: [
            { type: { in: ['TAKE_PROFIT_MARKET', 'STOP_MARKET'] } },
            { reduceOnly: true },
          ],
        },
        data: { status: 'LIQUIDATED', lockedMargin: 0 },
      });
      await tx.trade.create({
        data: {
          userId,
          orderId: null,
          symbol: sym,
          side: closeSide,
          positionSide: isoPos.side,
          action: 'LIQUIDATION',
          price: roundedMark,
          quantity: isoPos.quantity,
          notional: roundUsdt(roundedMark * isoPos.quantity),
          fee: 0,
          feeRole: 'LIQUIDATION',
          realizedPnl,
          createdAt: txDate,
        },
      });
      await tx.ledgerEntry.create({
        data: {
          userId,
          type: 'LIQUIDATION',
          amount: ledgerDelta,
          balanceAfter: newBalance,
          symbol: sym,
          note: `${sym} 격리(ISOLATED) 포지션 강제청산`,
          createdAt: ledgerDate,
        },
      });

      mutated = true;
      events.push({
        eventType: 'LIQUIDATION',
        title: '격리 포지션 강제청산',
        message: `${sym} ${isoPos.side} 포지션이 강제청산되었습니다.`,
        symbol: sym,
        pnl: realizedPnl,
      });
    }

    // Pass 2: CROSS liquidation
    const [allPositionsAfterIso, openOrdersAfterIso] = await Promise.all([
      tx.position.findMany({
        where: { userId },
        orderBy: { openedAt: 'asc' },
      }),
      tx.order.findMany({ where: { userId, status: 'OPEN' } }),
    ]);

    const crossPositions = allPositionsAfterIso.filter(
      (p) => p.marginMode === 'CROSS',
    );
    if (crossPositions.length > 0) {
      const computed = calculateAccountMetrics({
        walletBalance: currentBalance,
        initialBalance: freshUser.initialBalance,
        positions: allPositionsAfterIso.map(toPositionMathInput),
        openOrders: openOrdersAfterIso.map((o) => ({
          lockedMargin: o.lockedMargin,
        })),
        markPrices,
      });

      if (computed.isCrossLiquidated) {
        const crossSymbols = crossPositions.map((p) => p.symbol);
        await tx.order.updateMany({
          where: {
            userId,
            status: 'OPEN',
            OR: [
              { reduceOnly: false },
              { symbol: { in: crossSymbols } },
            ],
          },
          data: { status: 'CANCELED', lockedMargin: 0 },
        });

        const crossItems = crossPositions.map((cp) => {
          const cpSym = cp.symbol as SymbolCode;
          const cpMark = roundPrice(cpSym, markPrices[cpSym]);
          const cpPnl = calculateUnrealizedPnl(
            cp.side as PositionSide,
            cp.entryPrice,
            cpMark,
            cp.quantity,
          );
          return { cp, cpSym, cpMark, cpPnl };
        });

        const totalCrossPnl = roundUsdt(
          crossItems.reduce((acc, item) => acc + item.cpPnl, 0),
        );
        const isolatedUsed = roundUsdt(
          allPositionsAfterIso
            .filter((p) => p.marginMode === 'ISOLATED')
            .reduce((acc, p) => acc + p.isolatedMargin, 0),
        );
        const rawBalance = roundUsdt(currentBalance + totalCrossPnl);
        const clampedBalance = roundUsdt(Math.max(isolatedUsed, rawBalance));
        const ledgerDelta = roundUsdt(clampedBalance - currentBalance);

        const adjustedPnls = crossItems.map((item) => item.cpPnl);
        if (ledgerDelta !== totalCrossPnl && crossItems.length > 0) {
          const clampOffset = roundUsdt(ledgerDelta - totalCrossPnl);
          const losingIndices = crossItems
            .map((item, idx) => (item.cpPnl < 0 ? idx : -1))
            .filter((idx) => idx >= 0);
          const totalLoss = losingIndices.reduce(
            (acc, idx) => acc + Math.abs(crossItems[idx]!.cpPnl),
            0,
          );

          if (losingIndices.length > 0 && totalLoss > 0) {
            for (let i = 0; i < losingIndices.length - 1; i++) {
              const idx = losingIndices[i]!;
              const item = crossItems[idx]!;
              adjustedPnls[idx] = roundUsdt(
                item.cpPnl +
                  roundUsdt(clampOffset * (Math.abs(item.cpPnl) / totalLoss)),
              );
            }
            const lastIdx = losingIndices.at(-1)!;
            const sumOtherAdjusted = adjustedPnls.reduce(
              (acc, val, idx) => (idx === lastIdx ? acc : acc + val),
              0,
            );
            adjustedPnls[lastIdx] = roundUsdt(ledgerDelta - sumOtherAdjusted);
          } else {
            const lastIdx = crossItems.length - 1;
            const sumOtherAdjusted = adjustedPnls.reduce(
              (acc, val, idx) => (idx === lastIdx ? acc : acc + val),
              0,
            );
            adjustedPnls[lastIdx] = roundUsdt(ledgerDelta - sumOtherAdjusted);
          }
        }

        for (let i = 0; i < crossItems.length; i++) {
          const { cp, cpSym, cpMark } = crossItems[i]!;
          const realizedPnl = adjustedPnls[i]!;
          const closeSide: OrderSide = cp.side === 'LONG' ? 'SELL' : 'BUY';

          await tx.position.delete({ where: { id: cp.id } });
          await tx.trade.create({
            data: {
              userId,
              orderId: null,
              symbol: cpSym,
              side: closeSide,
              positionSide: cp.side,
              action: 'LIQUIDATION',
              price: cpMark,
              quantity: cp.quantity,
              notional: roundUsdt(cpMark * cp.quantity),
              fee: 0,
              feeRole: 'LIQUIDATION',
              realizedPnl,
              createdAt: new Date(nextTsMs++),
            },
          });

          events.push({
            eventType: 'LIQUIDATION',
            title: '교차 포지션 강제청산',
            message: `${cpSym} ${cp.side} 교차 포지션이 강제청산되었습니다.`,
            symbol: cpSym,
            pnl: realizedPnl,
          });
        }

        const ledgerSym = (
          triggerSymbol && crossSymbols.includes(triggerSymbol)
            ? triggerSymbol
            : crossSymbols[0]!
        ) as SymbolCode;

        await tx.user.update({
          where: { id: userId },
          data: { walletBalance: clampedBalance },
        });
        await tx.ledgerEntry.create({
          data: {
            userId,
            type: 'LIQUIDATION',
            amount: ledgerDelta,
            balanceAfter: clampedBalance,
            symbol: ledgerSym,
            note: '교차(CROSS) 포지션 일괄 강제청산',
            createdAt: new Date(nextTsMs++),
          },
        });

        mutated = true;
      }
    }

    if (!mutated) {
      return { mutated: false, events: [], snapshot: null };
    }

    const snap = await buildUserSnapshotTx(tx, marketHub, userId);
    return {
      mutated: true,
      events,
      snapshot: {
        account: snap.account,
        positions: snap.positions,
        openOrders: snap.openOrders,
      },
    };
  });
}
