import type { Prisma, PrismaClient, User } from '@prisma/client';
import {
  calculateAccountMetrics,
  roundToDecimals,
  roundUsdt,
  type AccountSummaryDto,
  type EnrichedPositionDto,
  type EquityPointDto,
  type LeaderboardEntryDto,
  type LeaderboardResponse,
  type LeaderboardSortBy,
  type OrderDto,
  type PortfolioStatsDto,
} from '@crypto-futures-sim/shared';
import { AppError } from '../errors.js';
import type { MarketHub } from '../market/market-hub.js';
import {
  toEnrichedPositionDto,
  toOrderDto,
  toPositionMathInput,
} from './mappers.js';

export interface UserSnapshotResult {
  user: User;
  account: AccountSummaryDto;
  positions: EnrichedPositionDto[];
  openOrders: OrderDto[];
  isCrossLiquidated: boolean;
}

export function computeRawFreeMargin(snapshot: UserSnapshotResult): number {
  const totalCrossUPnL = snapshot.positions
    .filter((p) => p.marginMode === 'CROSS')
    .reduce((acc, p) => acc + p.unrealizedPnl, 0);
  return roundUsdt(
    snapshot.user.walletBalance -
      snapshot.account.isolatedUsed -
      snapshot.account.crossInitialMargin -
      snapshot.account.orderLockedMargin +
      totalCrossUPnL,
  );
}

export async function buildUserSnapshotTx(
  db: Prisma.TransactionClient | PrismaClient,
  marketHub: MarketHub,
  userId: string,
): Promise<UserSnapshotResult> {
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user) {
    throw new AppError(401, 'UNAUTHORIZED', '유효하지 않은 사용자 세션입니다.');
  }

  const [positions, openOrders, tradeAgg] = await Promise.all([
    db.position.findMany({
      where: { userId },
      orderBy: { openedAt: 'asc' },
    }),
    db.order.findMany({
      where: { userId, status: 'OPEN' },
      orderBy: { createdAt: 'desc' },
    }),
    db.trade.aggregate({
      where: user.lastResetAt
        ? { userId, createdAt: { gt: user.lastResetAt } }
        : { userId },
      _sum: { realizedPnl: true },
    }),
  ]);

  const realizedPnl = roundUsdt(tradeAgg._sum.realizedPnl ?? 0);
  const markPrices = marketHub.getMarkPrices();
  const computed = calculateAccountMetrics({
    walletBalance: user.walletBalance,
    initialBalance: user.initialBalance,
    realizedPnl,
    resetCount: user.resetCount,
    positions: positions.map(toPositionMathInput),
    openOrders: openOrders.map((o) => ({ lockedMargin: o.lockedMargin })),
    markPrices,
  });

  const enrichedPositions: EnrichedPositionDto[] = [];
  for (const pos of positions) {
    const pm = computed.positionMetrics.get(pos.id);
    if (pm) {
      enrichedPositions.push(toEnrichedPositionDto(pos, pm));
    }
  }

  return {
    user,
    account: computed.account,
    positions: enrichedPositions,
    openOrders: openOrders.map(toOrderDto),
    isCrossLiquidated: computed.isCrossLiquidated,
  };
}

export async function queryPortfolioStats(
  prisma: PrismaClient,
  marketHub: MarketHub,
  userId: string,
): Promise<PortfolioStatsDto> {
  const snapshot = await buildUserSnapshotTx(prisma, marketHub, userId);
  const { user, account } = snapshot;

  const afterResetWhere = user.lastResetAt
    ? { userId, createdAt: { gt: user.lastResetAt } }
    : { userId };

  const [trades, ledgerEntries] = await Promise.all([
    prisma.trade.findMany({
      where: afterResetWhere,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    prisma.ledgerEntry.findMany({
      where: afterResetWhere,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
  ]);

  const closingList = trades.filter(
    (t) =>
      t.action === 'PARTIAL_CLOSE' ||
      t.action === 'CLOSE' ||
      t.action === 'LIQUIDATION',
  );
  const closingTrades = closingList.length;
  const winCount = closingList.filter((t) => t.realizedPnl > 0).length;
  const lossCount = closingList.filter((t) => t.realizedPnl < 0).length;
  const winRate =
    closingTrades > 0
      ? roundToDecimals((winCount / closingTrades) * 100, 2)
      : 0;

  const grossProfit = closingList.reduce(
    (acc, t) => (t.realizedPnl > 0 ? acc + t.realizedPnl : acc),
    0,
  );
  const grossLoss = Math.abs(
    closingList.reduce(
      (acc, t) => (t.realizedPnl < 0 ? acc + t.realizedPnl : acc),
      0,
    ),
  );
  const profitFactor =
    grossLoss > 0 ? roundToDecimals(grossProfit / grossLoss, 2) : null;

  const totalRealizedPnl = roundUsdt(
    trades.reduce((acc, t) => acc + t.realizedPnl, 0),
  );
  const totalFees = roundUsdt(trades.reduce((acc, t) => acc + t.fee, 0));
  const bestTradePnl =
    closingList.length > 0
      ? roundUsdt(Math.max(...closingList.map((t) => t.realizedPnl)))
      : 0;
  const worstTradePnl =
    closingList.length > 0
      ? roundUsdt(Math.min(...closingList.map((t) => t.realizedPnl)))
      : 0;

  const equityCurve: EquityPointDto[] = [
    {
      time: (user.lastResetAt ?? user.createdAt).toISOString(),
      balance: roundUsdt(user.initialBalance),
      realizedPnlCumulative: 0,
    },
  ];

  let cumPnl = 0;
  for (const entry of ledgerEntries) {
    if (entry.type === 'INITIAL_SEED' || entry.type === 'RESET') {
      continue;
    }
    if (entry.type === 'REALIZED_PNL' || entry.type === 'LIQUIDATION') {
      cumPnl = roundUsdt(cumPnl + entry.amount);
    }
    equityCurve.push({
      time: entry.createdAt.toISOString(),
      balance: roundUsdt(entry.balanceAfter),
      realizedPnlCumulative: cumPnl,
    });
  }

  let peak = user.initialBalance;
  let maxDd = 0;
  for (const pt of equityCurve) {
    const effectiveBal = Math.max(0, pt.balance);
    if (effectiveBal > peak) {
      peak = effectiveBal;
    } else if (peak > 0) {
      maxDd = Math.max(maxDd, ((peak - effectiveBal) / peak) * 100);
    }
  }
  if (account.totalEquity > peak) {
    peak = account.totalEquity;
  } else if (peak > 0) {
    maxDd = Math.max(maxDd, ((peak - account.totalEquity) / peak) * 100);
  }

  return {
    account,
    totalTrades: trades.length,
    closingTrades,
    winCount,
    lossCount,
    winRate,
    profitFactor,
    totalRealizedPnl,
    totalFees,
    bestTradePnl,
    worstTradePnl,
    maxDrawdownPercent: roundToDecimals(maxDd, 2),
    equityCurve,
  };
}

export async function queryLeaderboard(
  prisma: PrismaClient,
  marketHub: MarketHub,
  sortBy: LeaderboardSortBy,
  limit: number,
  currentUserId: string | null,
): Promise<LeaderboardResponse> {
  const users = await prisma.user.findMany({
    include: {
      positions: true,
      trades: {
        select: {
          action: true,
          realizedPnl: true,
          createdAt: true,
        },
      },
    },
  });

  const markPrices = marketHub.getMarkPrices();

  const rawEntries: Array<Omit<LeaderboardEntryDto, 'rank'>> = users.map(
    (user) => {
      const relevantTrades = user.lastResetAt
        ? user.trades.filter(
            (t) => t.createdAt.getTime() > user.lastResetAt!.getTime(),
          )
        : user.trades;

      const realizedPnl = roundUsdt(
        relevantTrades.reduce((acc, t) => acc + t.realizedPnl, 0),
      );
      const closing = relevantTrades.filter(
        (t) =>
          t.action === 'PARTIAL_CLOSE' ||
          t.action === 'CLOSE' ||
          t.action === 'LIQUIDATION',
      );
      const winCount = closing.filter((t) => t.realizedPnl > 0).length;
      const winRate =
        closing.length > 0
          ? roundToDecimals((winCount / closing.length) * 100, 2)
          : 0;

      const computed = calculateAccountMetrics({
        walletBalance: user.walletBalance,
        initialBalance: user.initialBalance,
        realizedPnl,
        resetCount: user.resetCount,
        positions: user.positions.map(toPositionMathInput),
        openOrders: [],
        markPrices,
      });

      return {
        userId: user.id,
        nickname: user.nickname,
        totalEquity: computed.account.totalEquity,
        walletBalance: computed.account.walletBalance,
        unrealizedPnl: computed.account.unrealizedPnl,
        realizedPnl,
        roiPercent: computed.account.roiPercent,
        winRate,
        totalTrades: relevantTrades.length,
        resetCount: user.resetCount,
        ...(currentUserId === user.id ? { isMe: true } : {}),
      };
    },
  );

  rawEntries.sort((a, b) => {
    if (sortBy === 'realizedPnl') {
      return (
        b.realizedPnl - a.realizedPnl ||
        b.roiPercent - a.roiPercent ||
        a.nickname.localeCompare(b.nickname)
      );
    }
    if (sortBy === 'winRate') {
      return (
        b.winRate - a.winRate ||
        b.totalTrades - a.totalTrades ||
        b.roiPercent - a.roiPercent ||
        a.nickname.localeCompare(b.nickname)
      );
    }
    return (
      b.roiPercent - a.roiPercent ||
      b.totalEquity - a.totalEquity ||
      a.nickname.localeCompare(b.nickname)
    );
  });

  const ranked: LeaderboardEntryDto[] = rawEntries.map((entry, idx) => ({
    rank: idx + 1,
    ...entry,
  }));

  const myRank = currentUserId
    ? (ranked.find((entry) => entry.userId === currentUserId) ?? null)
    : null;

  return {
    updatedAt: new Date().toISOString(),
    entries: ranked.slice(0, limit),
    myRank,
  };
}
