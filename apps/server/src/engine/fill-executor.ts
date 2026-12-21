import type { Order, Position, Prisma, Trade } from '@prisma/client';
import {
  calculateFee,
  calculateInitialMargin,
  calculateMergedEntryPrice,
  calculateUnrealizedPnl,
  roundPrice,
  roundQuantity,
  roundUsdt,
  type FeeRole,
  type MarginMode,
  type OrderSide,
  type PositionSide,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import { AppError } from '../errors.js';
import { nextMonotonicTxBaseMs } from './mappers.js';

export interface SyncTpSlParams {
  userId: string;
  symbol: SymbolCode;
  positionSide: PositionSide;
  quantity: number;
  marginMode: MarginMode;
  leverage: number;
  takeProfitPrice: number | null;
  stopLossPrice: number | null;
  createdAt: Date;
}

export async function syncTpSlOrdersTx(
  tx: Prisma.TransactionClient,
  params: SyncTpSlParams,
): Promise<void> {
  const {
    userId,
    symbol,
    positionSide,
    quantity,
    marginMode,
    leverage,
    takeProfitPrice,
    stopLossPrice,
    createdAt,
  } = params;

  await tx.order.updateMany({
    where: {
      userId,
      symbol,
      status: 'OPEN',
      type: { in: ['TAKE_PROFIT_MARKET', 'STOP_MARKET'] },
    },
    data: { status: 'CANCELED', lockedMargin: 0 },
  });

  const closeSide: OrderSide = positionSide === 'LONG' ? 'SELL' : 'BUY';

  if (takeProfitPrice !== null) {
    await tx.order.create({
      data: {
        userId,
        symbol,
        side: closeSide,
        type: 'TAKE_PROFIT_MARKET',
        marginMode,
        leverage,
        price: null,
        triggerPrice: takeProfitPrice,
        quantity,
        filledQuantity: 0,
        reduceOnly: true,
        lockedMargin: 0,
        takeProfitPrice,
        stopLossPrice: null,
        status: 'OPEN',
        createdAt,
      },
    });
  }

  if (stopLossPrice !== null) {
    await tx.order.create({
      data: {
        userId,
        symbol,
        side: closeSide,
        type: 'STOP_MARKET',
        marginMode,
        leverage,
        price: null,
        triggerPrice: stopLossPrice,
        quantity,
        filledQuantity: 0,
        reduceOnly: true,
        lockedMargin: 0,
        takeProfitPrice: null,
        stopLossPrice,
        status: 'OPEN',
        createdAt,
      },
    });
  }
}

export interface ExecuteFillParams {
  userId: string;
  orderId: string;
  symbol: SymbolCode;
  side: OrderSide;
  marginMode: MarginMode;
  leverage: number;
  execQty: number;
  fillPrice: number;
  feeRole: Exclude<FeeRole, 'LIQUIDATION'>;
  reduceOnly: boolean;
  takeProfitPrice: number | null;
  stopLossPrice: number | null;
}

export interface ExecuteFillResult {
  position: Position | null;
  trade: Trade;
  realizedPnl: number;
}

export async function executeFillTx(
  tx: Prisma.TransactionClient,
  params: ExecuteFillParams,
): Promise<ExecuteFillResult> {
  const {
    userId,
    orderId,
    symbol,
    side,
    marginMode,
    leverage,
    execQty,
    fillPrice,
    feeRole,
    reduceOnly,
    takeProfitPrice,
    stopLossPrice,
  } = params;

  const user = await tx.user.findUnique({ where: { id: userId } });
  if (!user) {
    throw new AppError(401, 'UNAUTHORIZED', '사용자를 찾을 수 없습니다.');
  }

  const existingPos = await tx.position.findUnique({
    where: { userId_symbol: { userId, symbol } },
  });

  const intendedSide: PositionSide = side === 'BUY' ? 'LONG' : 'SHORT';
  const roundedFillPrice = roundPrice(symbol, fillPrice);
  const baseMs = await nextMonotonicTxBaseMs(tx, userId, user.lastResetAt);
  const txDate = new Date(baseMs);
  const feeTxDate = new Date(baseMs + 1);

  // Case 1: OPEN new position
  if (!existingPos) {
    if (reduceOnly) {
      throw new AppError(
        400,
        'INVALID_ORDER',
        '보유 포지션이 없어 reduceOnly 주문을 체결할 수 없습니다.',
      );
    }

    const fee = calculateFee(roundedFillPrice, execQty, feeRole);
    const im = calculateInitialMargin(roundedFillPrice, execQty, leverage);
    const newBalance = roundUsdt(user.walletBalance - fee);

    await tx.user.update({
      where: { id: userId },
      data: { walletBalance: newBalance },
    });

    const position = await tx.position.create({
      data: {
        userId,
        symbol,
        side: intendedSide,
        marginMode,
        leverage,
        quantity: execQty,
        entryPrice: roundedFillPrice,
        isolatedMargin: marginMode === 'ISOLATED' ? im : 0,
        takeProfitPrice,
        stopLossPrice,
      },
    });

    await syncTpSlOrdersTx(tx, {
      userId,
      symbol,
      positionSide: intendedSide,
      quantity: execQty,
      marginMode,
      leverage,
      takeProfitPrice,
      stopLossPrice,
      createdAt: txDate,
    });

    const trade = await tx.trade.create({
      data: {
        userId,
        orderId,
        symbol,
        side,
        positionSide: intendedSide,
        action: 'OPEN',
        price: roundedFillPrice,
        quantity: execQty,
        notional: roundUsdt(roundedFillPrice * execQty),
        fee,
        feeRole,
        realizedPnl: 0,
        createdAt: txDate,
      },
    });

    await tx.ledgerEntry.create({
      data: {
        userId,
        type: 'FEE',
        amount: -fee,
        balanceAfter: newBalance,
        symbol,
        note: `${symbol} ${intendedSide} 진입 수수료 (${feeRole})`,
        createdAt: feeTxDate,
      },
    });

    return { position, trade, realizedPnl: 0 };
  }

  // Case 2: ADD to existing same-side position
  if (existingPos.side === intendedSide) {
    if (reduceOnly) {
      throw new AppError(
        400,
        'INVALID_ORDER',
        'reduceOnly 주문은 기존 포지션과 반대 방향이어야 합니다.',
      );
    }

    const posMarginMode = existingPos.marginMode as MarginMode;
    const newQty = roundQuantity(symbol, existingPos.quantity + execQty);
    const newEntry = calculateMergedEntryPrice(
      existingPos.quantity,
      existingPos.entryPrice,
      execQty,
      roundedFillPrice,
      symbol,
    );
    const addedIM =
      posMarginMode === 'ISOLATED'
        ? calculateInitialMargin(roundedFillPrice, execQty, existingPos.leverage)
        : 0;
    const newIsoMargin =
      posMarginMode === 'ISOLATED'
        ? roundUsdt(existingPos.isolatedMargin + addedIM)
        : 0;
    const fee = calculateFee(roundedFillPrice, execQty, feeRole);
    const newBalance = roundUsdt(user.walletBalance - fee);
    const nextTp =
      takeProfitPrice !== null ? takeProfitPrice : existingPos.takeProfitPrice;
    const nextSl =
      stopLossPrice !== null ? stopLossPrice : existingPos.stopLossPrice;

    await tx.user.update({
      where: { id: userId },
      data: { walletBalance: newBalance },
    });

    const position = await tx.position.update({
      where: { id: existingPos.id },
      data: {
        quantity: newQty,
        entryPrice: newEntry,
        isolatedMargin: newIsoMargin,
        takeProfitPrice: nextTp,
        stopLossPrice: nextSl,
      },
    });

    await syncTpSlOrdersTx(tx, {
      userId,
      symbol,
      positionSide: existingPos.side as PositionSide,
      quantity: newQty,
      marginMode: posMarginMode,
      leverage: existingPos.leverage,
      takeProfitPrice: nextTp,
      stopLossPrice: nextSl,
      createdAt: txDate,
    });

    const trade = await tx.trade.create({
      data: {
        userId,
        orderId,
        symbol,
        side,
        positionSide: existingPos.side,
        action: 'ADD',
        price: roundedFillPrice,
        quantity: execQty,
        notional: roundUsdt(roundedFillPrice * execQty),
        fee,
        feeRole,
        realizedPnl: 0,
        createdAt: txDate,
      },
    });

    await tx.ledgerEntry.create({
      data: {
        userId,
        type: 'FEE',
        amount: -fee,
        balanceAfter: newBalance,
        symbol,
        note: `${symbol} ${existingPos.side} 추가 진입 수수료 (${feeRole})`,
        createdAt: feeTxDate,
      },
    });

    return { position, trade, realizedPnl: 0 };
  }

  // Case 3: PARTIAL_CLOSE
  if (execQty < existingPos.quantity - 1e-9) {
    const closeRatio = execQty / existingPos.quantity;
    const realizedPnl = calculateUnrealizedPnl(
      existingPos.side as PositionSide,
      existingPos.entryPrice,
      roundedFillPrice,
      execQty,
    );
    const fee = calculateFee(roundedFillPrice, execQty, feeRole);
    const newQty = roundQuantity(symbol, existingPos.quantity - execQty);
    const newIsoMargin =
      existingPos.marginMode === 'ISOLATED'
        ? roundUsdt(existingPos.isolatedMargin * (1 - closeRatio))
        : 0;
    const balanceAfterPnl = roundUsdt(user.walletBalance + realizedPnl);
    const newBalance = roundUsdt(balanceAfterPnl - fee);

    await tx.user.update({
      where: { id: userId },
      data: { walletBalance: newBalance },
    });

    const position = await tx.position.update({
      where: { id: existingPos.id },
      data: {
        quantity: newQty,
        isolatedMargin: newIsoMargin,
      },
    });

    await tx.order.updateMany({
      where: {
        userId,
        symbol,
        status: 'OPEN',
        type: { in: ['TAKE_PROFIT_MARKET', 'STOP_MARKET'] },
      },
      data: { quantity: newQty },
    });

    // Binance-style reduceOnly auto-adjust: a resting reduceOnly LIMIT can never
    // close more than the remaining position, so shrink any that now exceed it.
    await tx.order.updateMany({
      where: {
        userId,
        symbol,
        status: 'OPEN',
        type: 'LIMIT',
        reduceOnly: true,
        quantity: { gt: newQty },
      },
      data: { quantity: newQty },
    });

    const trade = await tx.trade.create({
      data: {
        userId,
        orderId,
        symbol,
        side,
        positionSide: existingPos.side,
        action: 'PARTIAL_CLOSE',
        price: roundedFillPrice,
        quantity: execQty,
        notional: roundUsdt(roundedFillPrice * execQty),
        fee,
        feeRole,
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
          note: `${symbol} ${existingPos.side} 부분 청산 손익`,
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
        note: `${symbol} 부분 청산 수수료 (${feeRole})`,
        createdAt: new Date(txDate.getTime() + 1),
      },
    });

    return { position, trade, realizedPnl };
  }

  // Case 4 & Case 5: FULL_CLOSE (and optional FLIP)
  const closeQty = existingPos.quantity;
  const closePnl = calculateUnrealizedPnl(
    existingPos.side as PositionSide,
    existingPos.entryPrice,
    roundedFillPrice,
    closeQty,
  );
  const closeFee = calculateFee(roundedFillPrice, closeQty, feeRole);
  const balanceAfterClosePnl = roundUsdt(user.walletBalance + closePnl);
  const balanceAfterClose = roundUsdt(balanceAfterClosePnl - closeFee);

  await tx.user.update({
    where: { id: userId },
    data: { walletBalance: balanceAfterClose },
  });

  await tx.position.delete({ where: { id: existingPos.id } });

  await tx.order.updateMany({
    where: {
      userId,
      symbol,
      status: 'OPEN',
      OR: [
        { type: { in: ['TAKE_PROFIT_MARKET', 'STOP_MARKET'] } },
        { reduceOnly: true },
      ],
    },
    data: { status: 'CANCELED', lockedMargin: 0 },
  });

  const closeTrade = await tx.trade.create({
    data: {
      userId,
      orderId,
      symbol,
      side,
      positionSide: existingPos.side,
      action: 'CLOSE',
      price: roundedFillPrice,
      quantity: closeQty,
      notional: roundUsdt(roundedFillPrice * closeQty),
      fee: closeFee,
      feeRole,
      realizedPnl: closePnl,
      createdAt: txDate,
    },
  });

  if (closePnl !== 0) {
    await tx.ledgerEntry.create({
      data: {
        userId,
        type: 'REALIZED_PNL',
        amount: closePnl,
        balanceAfter: balanceAfterClosePnl,
        symbol,
        note: `${symbol} ${existingPos.side} 전량 청산 손익`,
        createdAt: txDate,
      },
    });
  }

  await tx.ledgerEntry.create({
    data: {
      userId,
      type: 'FEE',
      amount: -closeFee,
      balanceAfter: balanceAfterClose,
      symbol,
      note: `${symbol} 전량 청산 수수료 (${feeRole})`,
      createdAt: new Date(txDate.getTime() + 1),
    },
  });

  const remQty = roundQuantity(symbol, execQty - closeQty);
  if (remQty <= 1e-9 || reduceOnly) {
    return { position: null, trade: closeTrade, realizedPnl: closePnl };
  }

  // Case 5: FLIP open remainder
  const openTxDate = new Date(baseMs + 2);
  const openFeeTxDate = new Date(baseMs + 3);
  const openFee = calculateFee(roundedFillPrice, remQty, feeRole);
  const openIM = calculateInitialMargin(roundedFillPrice, remQty, leverage);
  const finalBalance = roundUsdt(balanceAfterClose - openFee);

  await tx.user.update({
    where: { id: userId },
    data: { walletBalance: finalBalance },
  });

  const newPosition = await tx.position.create({
    data: {
      userId,
      symbol,
      side: intendedSide,
      marginMode,
      leverage,
      quantity: remQty,
      entryPrice: roundedFillPrice,
      isolatedMargin: marginMode === 'ISOLATED' ? openIM : 0,
      takeProfitPrice,
      stopLossPrice,
    },
  });

  await syncTpSlOrdersTx(tx, {
    userId,
    symbol,
    positionSide: intendedSide,
    quantity: remQty,
    marginMode,
    leverage,
    takeProfitPrice,
    stopLossPrice,
    createdAt: openTxDate,
  });

  const openTrade = await tx.trade.create({
    data: {
      userId,
      orderId,
      symbol,
      side,
      positionSide: intendedSide,
      action: 'OPEN',
      price: roundedFillPrice,
      quantity: remQty,
      notional: roundUsdt(roundedFillPrice * remQty),
      fee: openFee,
      feeRole,
      realizedPnl: 0,
      createdAt: openTxDate,
    },
  });

  await tx.ledgerEntry.create({
    data: {
      userId,
      type: 'FEE',
      amount: -openFee,
      balanceAfter: finalBalance,
      symbol,
      note: `${symbol} ${intendedSide} 반전 진입 수수료 (${feeRole})`,
      createdAt: openFeeTxDate,
    },
  });

  return { position: newPosition, trade: openTrade, realizedPnl: closePnl };
}

export async function clearPositionTpSlOnOrderCancelTx(
  tx: Prisma.TransactionClient,
  canceledOrders: Order[],
): Promise<void> {
  for (const order of canceledOrders) {
    if (order.type === 'TAKE_PROFIT_MARKET') {
      await tx.position.updateMany({
        where: { userId: order.userId, symbol: order.symbol },
        data: { takeProfitPrice: null },
      });
    } else if (order.type === 'STOP_MARKET') {
      await tx.position.updateMany({
        where: { userId: order.userId, symbol: order.symbol },
        data: { stopLossPrice: null },
      });
    }
  }
}
