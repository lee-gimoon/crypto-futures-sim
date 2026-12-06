import type {
  FundingPayment,
  LedgerEntry,
  Order,
  Position,
  Prisma,
  Trade,
  User,
} from '@prisma/client';
import type {
  AccountSummaryDto,
  ComputedPositionMetrics,
  EnrichedPositionDto,
  FeeRole,
  FundingPaymentDto,
  LedgerEntryDto,
  LedgerType,
  MarginMode,
  OrderDto,
  OrderSide,
  OrderStatus,
  OrderType,
  PositionMathInput,
  PositionSide,
  SymbolCode,
  TradeAction,
  TradeDto,
  UserDto,
  WsServerMessage,
} from '@crypto-futures-sim/shared';

export type UserEventPayload = Omit<
  Extract<WsServerMessage, { type: 'USER_EVENT' }>,
  'type' | 'ts'
>;

export interface AccountSnapshotPayload {
  account: AccountSummaryDto;
  positions: EnrichedPositionDto[];
  openOrders: OrderDto[];
}

export interface EngineNotifier {
  notifyAccountUpdate(userId: string, payload: AccountSnapshotPayload): void;
  notifyUserEvent(userId: string, event: UserEventPayload): void;
}

export function nextPostResetDate(
  lastResetAt: Date | null,
  minTimeMs?: number,
): Date {
  const now = Date.now();
  const afterReset = lastResetAt ? lastResetAt.getTime() + 1 : 0;
  const floor = Math.max(now, afterReset, minTimeMs ?? 0);
  return new Date(floor);
}

export async function nextMonotonicTxBaseMs(
  tx: Prisma.TransactionClient,
  userId: string,
  lastResetAt: Date | null,
): Promise<number> {
  const [latestTrade, latestLedger, latestFunding] = await Promise.all([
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
    tx.fundingPayment.findFirst({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { createdAt: true },
    }),
  ]);

  const lastResetMs = lastResetAt ? lastResetAt.getTime() + 1 : 0;
  const latestTradeMs = latestTrade ? latestTrade.createdAt.getTime() + 1 : 0;
  const latestLedgerMs = latestLedger
    ? latestLedger.createdAt.getTime() + 1
    : 0;
  const latestFundingMs = latestFunding
    ? latestFunding.createdAt.getTime() + 1
    : 0;

  return Math.max(
    Date.now(),
    lastResetMs,
    latestTradeMs,
    latestLedgerMs,
    latestFundingMs,
  );
}

export function toUserDto(user: User): UserDto {
  return {
    id: user.id,
    email: user.email,
    nickname: user.nickname,
    resetCount: user.resetCount,
    lastResetAt: user.lastResetAt ? user.lastResetAt.toISOString() : null,
    createdAt: user.createdAt.toISOString(),
  };
}

export function toPositionMathInput(pos: Position): PositionMathInput {
  return {
    id: pos.id,
    symbol: pos.symbol as SymbolCode,
    side: pos.side as PositionSide,
    marginMode: pos.marginMode as MarginMode,
    leverage: pos.leverage,
    quantity: pos.quantity,
    entryPrice: pos.entryPrice,
    isolatedMargin: pos.isolatedMargin,
    takeProfitPrice: pos.takeProfitPrice,
    stopLossPrice: pos.stopLossPrice,
  };
}

export function toEnrichedPositionDto(
  pos: Position,
  metrics: ComputedPositionMetrics,
): EnrichedPositionDto {
  return {
    id: pos.id,
    symbol: pos.symbol as SymbolCode,
    side: pos.side as PositionSide,
    marginMode: pos.marginMode as MarginMode,
    leverage: pos.leverage,
    quantity: pos.quantity,
    entryPrice: pos.entryPrice,
    markPrice: metrics.markPrice,
    notional: metrics.notional,
    initialMargin: metrics.initialMargin,
    isolatedMargin: pos.isolatedMargin,
    maintenanceMargin: metrics.maintenanceMargin,
    unrealizedPnl: metrics.unrealizedPnl,
    roePercent: metrics.roePercent,
    liquidationPrice: metrics.liquidationPrice,
    marginRatio: metrics.marginRatio,
    takeProfitPrice: pos.takeProfitPrice,
    stopLossPrice: pos.stopLossPrice,
    openedAt: pos.openedAt.toISOString(),
    updatedAt: pos.updatedAt.toISOString(),
  };
}

export function toOrderDto(order: Order): OrderDto {
  return {
    id: order.id,
    symbol: order.symbol as SymbolCode,
    side: order.side as OrderSide,
    type: order.type as OrderType,
    marginMode: order.marginMode as MarginMode,
    leverage: order.leverage,
    price: order.price,
    triggerPrice: order.triggerPrice,
    quantity: order.quantity,
    filledQuantity: order.filledQuantity,
    avgFillPrice: order.avgFillPrice,
    reduceOnly: order.reduceOnly,
    lockedMargin: order.lockedMargin,
    takeProfitPrice: order.takeProfitPrice,
    stopLossPrice: order.stopLossPrice,
    status: order.status as OrderStatus,
    rejectReason: order.rejectReason,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    filledAt: order.filledAt ? order.filledAt.toISOString() : null,
  };
}

export function toTradeDto(trade: Trade): TradeDto {
  return {
    id: trade.id,
    orderId: trade.orderId,
    symbol: trade.symbol as SymbolCode,
    side: trade.side as OrderSide,
    positionSide: trade.positionSide as PositionSide,
    action: trade.action as TradeAction,
    price: trade.price,
    quantity: trade.quantity,
    notional: trade.notional,
    fee: trade.fee,
    feeRole: trade.feeRole as FeeRole,
    realizedPnl: trade.realizedPnl,
    createdAt: trade.createdAt.toISOString(),
  };
}

export function toLedgerDto(entry: LedgerEntry): LedgerEntryDto {
  return {
    id: entry.id,
    type: entry.type as LedgerType,
    amount: entry.amount,
    balanceAfter: entry.balanceAfter,
    symbol: (entry.symbol as SymbolCode | null) ?? null,
    note: entry.note,
    createdAt: entry.createdAt.toISOString(),
  };
}

export function toFundingPaymentDto(payment: FundingPayment): FundingPaymentDto {
  return {
    id: payment.id,
    symbol: payment.symbol as SymbolCode,
    positionSide: payment.positionSide as PositionSide,
    marginMode: payment.marginMode as MarginMode,
    quantity: payment.quantity,
    markPrice: payment.markPrice,
    fundingRate: payment.fundingRate,
    amount: payment.amount,
    isolatedMarginDelta: payment.isolatedMarginDelta,
    fundingTime: payment.fundingTime.toISOString(),
    createdAt: payment.createdAt.toISOString(),
  };
}
