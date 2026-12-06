import type { PrismaClient } from '@prisma/client';
import {
  SYMBOLS,
  allocateFundingPayment,
  calculateAccountMetrics,
  calculateFundingFee,
  roundPrice,
  type FundingPaymentDto,
  type MarginMode,
  type PositionSide,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import type { MarketHub } from '../market/market-hub.js';
import { buildUserSnapshotTx } from './account-queries.js';
import { settleUserLiquidations } from './liquidation-settlement.js';
import {
  nextMonotonicTxBaseMs,
  toFundingPaymentDto,
  toPositionMathInput,
  type AccountSnapshotPayload,
  type UserEventPayload,
} from './mappers.js';

export interface FundingSettlementTarget {
  symbol: SymbolCode;
  fundingTime: Date;
  fundingRate: number;
  markPrice: number;
}

export interface UserFundingSettlementResult {
  mutated: boolean;
  payments: FundingPaymentDto[];
  events: UserEventPayload[];
  liquidatedCount: number;
  snapshot: AccountSnapshotPayload | null;
}

function formatRatePercent(rate: number): string {
  const pct = rate * 100;
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(4)}%`;
}

function formatSignedUsdt(amount: number): string {
  const sign = amount > 0 ? '+' : '';
  return `${sign}${amount.toFixed(4)} USDT`;
}

/**
 * Settles funding payments for a single user across `targets`, then immediately
 * re-evaluates ISOLATED/CROSS liquidations under the same UserLock.
 * MUST be called inside `userLock.withLock(userId, ...)`.
 */
export async function settleUserFunding(
  prisma: PrismaClient,
  marketHub: MarketHub,
  userId: string,
  targets: FundingSettlementTarget[],
): Promise<UserFundingSettlementResult> {
  if (targets.length === 0) {
    return {
      mutated: false,
      payments: [],
      events: [],
      liquidatedCount: 0,
      snapshot: null,
    };
  }

  const targetBySymbol = new Map<SymbolCode, FundingSettlementTarget>();
  for (const target of targets) {
    targetBySymbol.set(target.symbol, target);
  }

  const baseMarkPrices = marketHub.getMarkPrices();
  const effectiveMarkPrices: Record<SymbolCode, number> = { ...baseMarkPrices };
  for (const target of targets) {
    effectiveMarkPrices[target.symbol] = roundPrice(
      target.symbol,
      target.markPrice,
    );
  }

  const txOutcome = await prisma.$transaction(async (tx) => {
    const freshUser = await tx.user.findUnique({ where: { id: userId } });
    if (!freshUser) {
      return {
        mutated: false,
        payments: [] as FundingPaymentDto[],
        events: [] as UserEventPayload[],
      };
    }

    const [txPositions, openOrders] = await Promise.all([
      tx.position.findMany({
        where: { userId },
        orderBy: { openedAt: 'asc' },
      }),
      tx.order.findMany({
        where: { userId, status: 'OPEN' },
      }),
    ]);

    if (txPositions.length === 0) {
      return {
        mutated: false,
        payments: [] as FundingPaymentDto[],
        events: [] as UserEventPayload[],
      };
    }

    interface EligibleEntry {
      pos: (typeof txPositions)[number];
      target: FundingSettlementTarget;
      roundedMark: number;
      rawFee: number;
    }

    const candidates: EligibleEntry[] = [];
    for (const pos of txPositions) {
      const sym = pos.symbol as SymbolCode;
      const target = targetBySymbol.get(sym);
      if (!target) continue;
      if (pos.openedAt.getTime() > target.fundingTime.getTime()) continue;

      const existing = await tx.fundingPayment.findUnique({
        where: {
          userId_symbol_fundingTime: {
            userId,
            symbol: sym,
            fundingTime: target.fundingTime,
          },
        },
        select: { id: true },
      });
      if (existing) continue;

      const roundedMark = roundPrice(sym, target.markPrice);
      const rawFee = calculateFundingFee(
        pos.side as PositionSide,
        roundedMark,
        pos.quantity,
        target.fundingRate,
      );
      if (rawFee === 0) continue;

      candidates.push({ pos, target, roundedMark, rawFee });
    }

    if (candidates.length === 0) {
      return {
        mutated: false,
        payments: [] as FundingPaymentDto[],
        events: [] as UserEventPayload[],
      };
    }

    // Order: credits (+) first -> CROSS debits -> ISOLATED debits -> symbol order
    candidates.sort((a, b) => {
      const rank = (entry: EligibleEntry): number => {
        if (entry.rawFee > 0) return 0;
        return entry.pos.marginMode === 'CROSS' ? 1 : 2;
      };
      const rDiff = rank(a) - rank(b);
      if (rDiff !== 0) return rDiff;
      return (
        SYMBOLS.indexOf(a.target.symbol) - SYMBOLS.indexOf(b.target.symbol)
      );
    });

    let currentBalance = freshUser.walletBalance;
    const isolatedMargins = new Map<string, number>(
      txPositions.map((p) => [p.id, p.isolatedMargin]),
    );
    let nextTsMs = await nextMonotonicTxBaseMs(
      tx,
      userId,
      freshUser.lastResetAt,
    );

    const payments: FundingPaymentDto[] = [];
    const events: UserEventPayload[] = [];
    let mutated = false;

    for (const entry of candidates) {
      const { pos, target, roundedMark, rawFee } = entry;
      const sym = target.symbol;
      const marginMode = pos.marginMode as MarginMode;
      const currentIsoMargin = isolatedMargins.get(pos.id) ?? pos.isolatedMargin;

      const liveMetrics = calculateAccountMetrics({
        walletBalance: currentBalance,
        initialBalance: freshUser.initialBalance,
        positions: txPositions.map((p) => ({
          ...toPositionMathInput(p),
          isolatedMargin: isolatedMargins.get(p.id) ?? p.isolatedMargin,
        })),
        openOrders: openOrders.map((o) => ({ lockedMargin: o.lockedMargin })),
        markPrices: effectiveMarkPrices,
      });

      const otherIsolatedUsed = txPositions
        .filter((p) => p.marginMode === 'ISOLATED' && p.id !== pos.id)
        .reduce(
          (acc, p) => acc + (isolatedMargins.get(p.id) ?? p.isolatedMargin),
          0,
        );

      const allocation = allocateFundingPayment({
        marginMode,
        fundingFee: rawFee,
        walletBalance: currentBalance,
        availableBalance: liveMetrics.account.availableBalance,
        isolatedMargin: currentIsoMargin,
        otherIsolatedUsed,
      });

      const paymentDate = new Date(nextTsMs++);
      const createdPayment = await tx.fundingPayment.create({
        data: {
          userId,
          symbol: sym,
          positionSide: pos.side,
          marginMode,
          quantity: pos.quantity,
          markPrice: roundedMark,
          fundingRate: target.fundingRate,
          amount: allocation.actualAmount,
          isolatedMarginDelta: allocation.isolatedMarginDelta,
          fundingTime: target.fundingTime,
          createdAt: paymentDate,
        },
      });
      payments.push(toFundingPaymentDto(createdPayment));
      mutated = true;

      if (allocation.actualAmount !== 0) {
        currentBalance = allocation.walletBalanceAfter;
        await tx.user.update({
          where: { id: userId },
          data: { walletBalance: currentBalance },
        });

        if (allocation.isolatedMarginDelta !== 0) {
          isolatedMargins.set(pos.id, allocation.isolatedMarginAfter);
          await tx.position.update({
            where: { id: pos.id },
            data: { isolatedMargin: allocation.isolatedMarginAfter },
          });
        }

        const rateStr = formatRatePercent(target.fundingRate);
        const isoSuffix =
          allocation.isolatedMarginDelta < 0 ? ' · 격리 증거금 차감' : '';
        const ledgerDate = new Date(nextTsMs++);

        await tx.ledgerEntry.create({
          data: {
            userId,
            type: 'FUNDING_FEE',
            amount: allocation.actualAmount,
            balanceAfter: currentBalance,
            symbol: sym,
            note: `${sym} ${pos.side} 펀딩비 정산 (${rateStr})${isoSuffix}`,
            createdAt: ledgerDate,
          },
        });

        events.push({
          eventType: 'FUNDING_SETTLED',
          title:
            allocation.actualAmount > 0 ? '펀딩비 수취 완료' : '펀딩비 정산 완료',
          message: `${sym} ${pos.side} ${formatSignedUsdt(allocation.actualAmount)} (${rateStr})${isoSuffix}`,
          symbol: sym,
          pnl: allocation.actualAmount,
        });
      }
    }

    return { mutated, payments, events };
  });

  if (!txOutcome.mutated) {
    return {
      mutated: false,
      payments: [],
      events: [],
      liquidatedCount: 0,
      snapshot: null,
    };
  }

  // Immediately re-evaluate ISOLATED and CROSS liquidations after funding balance/margin changes
  const postLiq = await settleUserLiquidations(prisma, marketHub, userId);
  const events: UserEventPayload[] = [...txOutcome.events, ...postLiq.events];
  const liquidatedCount = postLiq.events.filter(
    (ev) => ev.eventType === 'LIQUIDATION',
  ).length;

  const finalSnapshot =
    postLiq.snapshot ??
    (await (async () => {
      const snap = await buildUserSnapshotTx(prisma, marketHub, userId);
      return {
        account: snap.account,
        positions: snap.positions,
        openOrders: snap.openOrders,
      };
    })());

  return {
    mutated: true,
    payments: txOutcome.payments,
    events,
    liquidatedCount,
    snapshot: finalSnapshot,
  };
}
