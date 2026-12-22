import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INITIAL_BALANCE_USDT,
  calculateFee,
  calculateInitialMargin,
  calculateIsolatedLiquidationPrice,
  calculateOrderLockedMargin,
  calculateUnrealizedPnl,
  roundPrice,
  roundQuantity,
  roundUsdt,
} from '@crypto-futures-sim/shared';
import { hashPassword } from '../auth/password.js';
import { getPrisma } from '../db/prisma.js';
import { LiquidationMonitor } from '../engine/liquidation-monitor.js';
import { settleUserLiquidations } from '../engine/liquidation-settlement.js';
import { TradingEngine } from '../engine/trading-engine.js';
import { UserLock } from '../engine/user-lock.js';
import { AppError } from '../errors.js';
import { MarketHub } from '../market/market-hub.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..', '..');

describe('TradingEngine & LiquidationMonitor integration tests', () => {
  const dbPath = path.join(
    os.tmpdir(),
    `cfs-engine-${process.pid}-${Date.now()}.db`,
  );
  const dbUrl = `file:${dbPath}`;

  let prisma: PrismaClient;
  let marketHub: MarketHub;
  let userLock: UserLock;
  let engine: TradingEngine;
  let monitor: LiquidationMonitor;

  async function createTestUser(
    suffix: string,
    walletBalance = INITIAL_BALANCE_USDT,
  ): Promise<string> {
    const user = await prisma.user.create({
      data: {
        email: `engine-${suffix}@test.local`,
        nickname: `eng_${suffix}`,
        passwordHash: hashPassword('password123'),
        walletBalance,
        initialBalance: walletBalance,
      },
    });
    await prisma.ledgerEntry.create({
      data: {
        userId: user.id,
        type: 'INITIAL_SEED',
        amount: walletBalance,
        balanceAfter: walletBalance,
      },
    });
    return user.id;
  }

  beforeAll(async () => {
    execSync('npx prisma db push --skip-generate', {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: dbUrl },
      stdio: 'pipe',
    });

    prisma = getPrisma(dbUrl);
    marketHub = new MarketHub({
      mode: 'mock',
      mockOptions: { autoTick: false },
    });
    await marketHub.start();

    userLock = new UserLock();
    engine = new TradingEngine({ prisma, marketHub, userLock });
    monitor = new LiquidationMonitor({ prisma, marketHub, userLock });
    monitor.start();
  }, 30_000);

  beforeEach(async () => {
    await prisma.user.deleteMany();
    marketHub.setPrice('BTCUSDT', 95000);
    marketHub.setPrice('ETHUSDT', 3400);
    marketHub.setPrice('SOLUSDT', 210);
    await monitor.waitForPending();
  });

  afterAll(async () => {
    monitor.stop();
    await monitor.waitForPending();
    await marketHub.stop();
    await prisma.$disconnect();
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      fs.rmSync(`${dbPath}${suffix}`, { force: true });
    }
  });

  it('opens MARKET LONG and SHORT positions with Taker 0.05% fee and ledger entries', async () => {
    const u1 = await createTestUser('mkt1');
    const resLong = await engine.placeOrder(u1, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
    });

    const feeLong = calculateFee(95000, 0.1, 'TAKER');
    expect(resLong.order.status).toBe('FILLED');
    expect(resLong.trade?.action).toBe('OPEN');
    expect(resLong.trade?.feeRole).toBe('TAKER');
    expect(resLong.trade?.fee).toBe(feeLong);
    expect(resLong.position?.side).toBe('LONG');
    expect(resLong.position?.isolatedMargin).toBe(calculateInitialMargin(95000, 0.1, 10));
    expect(resLong.account.walletBalance).toBe(roundUsdt(10_000 - feeLong));

    const resShort = await engine.placeOrder(u1, {
      symbol: 'ETHUSDT',
      side: 'SELL',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 1,
    });
    const feeShort = calculateFee(3400, 1, 'TAKER');
    expect(resShort.position?.side).toBe('SHORT');
    expect(resShort.position?.marginMode).toBe('CROSS');
    expect(resShort.account.walletBalance).toBe(
      roundUsdt(10_000 - feeLong - feeShort),
    );
  });

  it('handles One-Way ADD, PARTIAL_CLOSE, FULL_CLOSE (canceling TP/SL), and FLIP', async () => {
    const userId = await createTestUser('oneway');

    // 1. Open LONG 0.1 @ 95000 with TP/SL
    await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
      takeProfitPrice: 99000,
      stopLossPrice: 91000,
    });

    // 2. ADD 0.1 @ 97000 -> weighted entry = 96000
    marketHub.setPrice('BTCUSDT', 97000);
    await monitor.waitForPending();
    const addRes = await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
    });
    expect(addRes.trade?.action).toBe('ADD');
    expect(addRes.position?.quantity).toBe(0.2);
    expect(addRes.position?.entryPrice).toBe(96000);

    // 3. PARTIAL_CLOSE 0.05 @ 98000 -> PnL = (98000 - 96000)*0.05 = 100
    marketHub.setPrice('BTCUSDT', 98000);
    await monitor.waitForPending();
    const partialRes = await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'SELL',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.05,
    });
    expect(partialRes.trade?.action).toBe('PARTIAL_CLOSE');
    expect(partialRes.trade?.realizedPnl).toBe(
      calculateUnrealizedPnl('LONG', 96000, 98000, 0.05),
    );
    expect(partialRes.position?.quantity).toBe(0.15);

    // 4. FLIP SELL 0.25 @ 98000 -> closes 0.15 LONG (cancels old TP/SL) + opens 0.1 SHORT
    const flipRes = await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'SELL',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.25,
    });
    expect(flipRes.position?.side).toBe('SHORT');
    expect(flipRes.position?.quantity).toBe(0.1);
    expect(flipRes.position?.entryPrice).toBe(98000);
    expect(flipRes.position?.takeProfitPrice).toBeNull();
    expect(flipRes.position?.stopLossPrice).toBeNull();

    // 5. FULL_CLOSE remaining 0.1 SHORT via closePosition
    const closeRes = await engine.closePosition(userId, 'BTCUSDT');
    expect(closeRes.position).toBeNull();
    expect(closeRes.trade.action).toBe('CLOSE');
  });

  it('handles resting LIMIT lockedMargin, cancel, Maker auto-fill on mark cross, and Marketable LIMIT', async () => {
    const userId = await createTestUser('limit');

    // Resting BUY LIMIT @ 90000 (below mark 95000)
    const resting = await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'LIMIT',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
      price: 90000,
    });
    const expectedLock = calculateOrderLockedMargin(90000, 0.1, 10, false);
    expect(resting.order.status).toBe('OPEN');
    expect(resting.order.lockedMargin).toBe(expectedLock);
    expect(resting.account.availableBalance).toBe(
      roundUsdt(10_000 - expectedLock),
    );

    // Cancel restores availableBalance
    const canceled = await engine.cancelOrder(userId, resting.order.id);
    expect(canceled.order.status).toBe('CANCELED');
    expect(canceled.account.availableBalance).toBe(10_000);

    // Create another resting BUY LIMIT @ 93000 and trigger via setPrice(93000)
    const resting2 = await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'LIMIT',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
      price: 93000,
    });
    marketHub.setPrice('BTCUSDT', 93000);
    await monitor.waitForPending();

    const filledOrder = await prisma.order.findUnique({
      where: { id: resting2.order.id },
    });
    expect(filledOrder?.status).toBe('FILLED');
    expect(filledOrder?.avgFillPrice).toBe(93000);

    const makerFee = calculateFee(93000, 0.1, 'MAKER');
    const summaryAfterMaker = await engine.getAccountSummary(userId);
    expect(summaryAfterMaker.walletBalance).toBe(roundUsdt(10_000 - makerFee));

    // Marketable SELL LIMIT @ 92000 when markPrice is 93000 -> immediate TAKER fill at 93000
    const mktLimit = await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'SELL',
      type: 'LIMIT',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
      price: 92000,
    });
    expect(mktLimit.order.status).toBe('FILLED');
    expect(mktLimit.order.avgFillPrice).toBe(93000);
    expect(mktLimit.trade?.feeRole).toBe('TAKER');
    expect(mktLimit.position).toBeNull();
  });

  it('rejects reduceOnly violations, insufficient margin, invalid precision/minQty, and marginMode switch with open position', async () => {
    const userId = await createTestUser('guard');

    // reduceOnly without position
    await expect(
      engine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
        reduceOnly: true,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ORDER' });

    // Invalid tickSize / stepSize / minNotional
    await expect(
      engine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'LIMIT',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
        price: 94000.05,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ORDER' });

    await expect(
      engine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.0005,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ORDER' });

    // Insufficient margin
    await expect(
      engine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 1,
        quantity: 1,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INSUFFICIENT_MARGIN' });

    // Open position then test reduceOnly wrong side, excess qty, and 409 marginMode switch
    await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
    });

    await expect(
      engine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.05,
        reduceOnly: true,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ORDER' });

    await expect(
      engine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.2,
        reduceOnly: true,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ORDER' });

    await expect(
      engine.updatePreference(userId, {
        symbol: 'BTCUSDT',
        marginMode: 'CROSS',
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'POSITION_EXISTS' });
  });

  it('validates TP/SL prices and triggers OCO TP/SL execution for LONG and SHORT', async () => {
    const userId = await createTestUser('tpsl');

    // Invalid TP/SL on LONG (TP below markPrice)
    await expect(
      engine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
        takeProfitPrice: 90000,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_TPSL' });

    // Open LONG with TP 97000, SL 93000 -> hit TP
    await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
      takeProfitPrice: 97000,
      stopLossPrice: 93000,
    });

    marketHub.setPrice('BTCUSDT', 97000);
    await monitor.waitForPending();

    const posAfterTp = await engine.getPositions(userId);
    expect(posAfterTp).toHaveLength(0);
    const tpOrders = await prisma.order.findMany({
      where: { userId, symbol: 'BTCUSDT', type: { in: ['TAKE_PROFIT_MARKET', 'STOP_MARKET'] } },
    });
    expect(tpOrders.find((o) => o.type === 'TAKE_PROFIT_MARKET')?.status).toBe('TRIGGERED');
    expect(tpOrders.find((o) => o.type === 'STOP_MARKET')?.status).toBe('CANCELED');

    // Open SHORT @ 3400 on ETHUSDT with TP 3200, SL 3500 -> hit SL
    await engine.placeOrder(userId, {
      symbol: 'ETHUSDT',
      side: 'SELL',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 1,
      takeProfitPrice: 3200,
      stopLossPrice: 3500,
    });

    marketHub.setPrice('ETHUSDT', 3500);
    await monitor.waitForPending();

    const posAfterSl = await engine.getPositions(userId);
    expect(posAfterSl).toHaveLength(0);
    const slOrders = await prisma.order.findMany({
      where: { userId, symbol: 'ETHUSDT', type: { in: ['TAKE_PROFIT_MARKET', 'STOP_MARKET'] } },
    });
    expect(slOrders.find((o) => o.type === 'STOP_MARKET')?.status).toBe('TRIGGERED');
    expect(slOrders.find((o) => o.type === 'TAKE_PROFIT_MARKET')?.status).toBe('CANCELED');
  });

  it('executes ISOLATED liquidation while protecting other symbol positions and remaining balance', async () => {
    const userId = await createTestUser('iso-liq');

    // Open BTCUSDT ISOLATED LONG 0.2 @ 95000 (10x -> IM = 1900)
    const btcOpen = await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.2,
    });
    // Open ETHUSDT ISOLATED LONG 1 @ 3400 (10x -> IM = 340)
    const ethOpen = await engine.placeOrder(userId, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 1,
    });

    const balanceBeforeLiq = ethOpen.account.walletBalance;
    const liqPrice = btcOpen.position!.liquidationPrice;
    expect(liqPrice).toBe(
      calculateIsolatedLiquidationPrice('BTCUSDT', 'LONG', 95000, 0.2, 1900),
    );

    // Crash BTCUSDT below liquidationPrice
    marketHub.setPrice('BTCUSDT', roundPrice('BTCUSDT', liqPrice - 50));
    await monitor.waitForPending();

    const remainingPositions = await engine.getPositions(userId);
    expect(remainingPositions).toHaveLength(1);
    expect(remainingPositions[0]?.symbol).toBe('ETHUSDT');

    const summary = await engine.getAccountSummary(userId);
    expect(summary.walletBalance).toBe(roundUsdt(balanceBeforeLiq - 1900));

    const liqTrade = await prisma.trade.findFirst({
      where: { userId, symbol: 'BTCUSDT', action: 'LIQUIDATION' },
    });
    expect(liqTrade?.realizedPnl).toBe(-1900);
  });

  it('executes CROSS liquidation when crossEquity <= totalCrossMM and clamps balance >= isolatedUsed', async () => {
    const userId = await createTestUser('cross-liq', 2000);

    // Open small ISOLATED position on SOLUSDT (IM = 21)
    await engine.placeOrder(userId, {
      symbol: 'SOLUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 1,
    });

    // Open large CROSS LONG on BTCUSDT: 0.5 BTC @ 95000 (50x -> IM = 950)
    await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 50,
      quantity: 0.5,
    });

    // Resting non-reduceOnly LIMIT order should also be canceled on CROSS liquidation
    const restingOrder = await engine.placeOrder(userId, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'LIMIT',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
      price: 2500,
    });
    expect(restingOrder.order.status).toBe('OPEN');

    // Crash BTCUSDT sharply to force crossEquity <= 0 (and < totalCrossMM)
    marketHub.setPrice('BTCUSDT', 90000);
    await monitor.waitForPending();

    const positions = await engine.getPositions(userId);
    expect(positions).toHaveLength(1);
    expect(positions[0]?.symbol).toBe('SOLUSDT');

    const summary = await engine.getAccountSummary(userId);
    expect(summary.walletBalance).toBeGreaterThanOrEqual(summary.isolatedUsed);
    expect(summary.walletBalance).toBe(21);

    const canceledLimit = await prisma.order.findUnique({
      where: { id: restingOrder.order.id },
    });
    expect(canceledLimit?.status).toBe('CANCELED');
  });

  it('serializes concurrent Promise.all order operations per user via UserLock', async () => {
    const userId = await createTestUser('lock');

    const tasks = Array.from({ length: 8 }, (_, idx) => {
      if (idx % 2 === 0) {
        return engine.placeOrder(userId, {
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.01,
        });
      }
      return engine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'LIMIT',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.01,
        price: 90000,
      });
    });

    const results = await Promise.all(tasks);
    expect(results).toHaveLength(8);
    expect(userLock.activeLockCount).toBe(0);

    const positions = await engine.getPositions(userId);
    expect(positions).toHaveLength(1);
    expect(positions[0]?.quantity).toBe(roundQuantity('BTCUSDT', 0.04));

    const openOrders = await prisma.order.findMany({
      where: { userId, status: 'OPEN' },
    });
    expect(openOrders).toHaveLength(4);

    const feePerMarket = calculateFee(95000, 0.01, 'TAKER');
    const summary = await engine.getAccountSummary(userId);
    expect(summary.walletBalance).toBe(roundUsdt(10_000 - feePerMarket * 4));
    expect(summary.availableBalance).toBeGreaterThan(0);

    // Ensure AppError type check usage stays clean
    const err = new AppError(400, 'INVALID_ORDER', 'check');
    expect(err.code).toBe('INVALID_ORDER');
  });

  it('blocks CROSS FLIP (P2d) and ISOLATED FLIP (P9) when negative crossUPnL clamps availableBalance to 0', async () => {
    // P2d: CROSS FLIP blocked when raw free margin < 0 despite clamped availableBalance === 0
    const uP2d = await createTestUser('p2d', 1000);
    await engine.placeOrder(uP2d, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 10,
      quantity: 0.08,
    });

    marketHub.setPrice('BTCUSDT', 88000);
    await monitor.waitForPending();

    const snapP2d = await engine.getAccountSummary(uP2d);
    expect(snapP2d.availableBalance).toBe(0);

    await expect(
      engine.placeOrder(uP2d, {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'CROSS',
        leverage: 10,
        quantity: 0.16,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INSUFFICIENT_MARGIN' });

    const posP2d = await engine.getPositions(uP2d);
    expect(posP2d).toHaveLength(1);
    expect(posP2d[0]?.side).toBe('LONG');
    expect(posP2d[0]?.quantity).toBe(0.08);

    // P9: ISOLATED FLIP blocked when CROSS loss clamps availableBalance === 0
    marketHub.setPrice('BTCUSDT', 95000);
    await monitor.waitForPending();

    const uP9 = await createTestUser('p9', 1000);
    await engine.placeOrder(uP9, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
    });
    await engine.placeOrder(uP9, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 10,
      quantity: 0.08,
    });

    marketHub.setPrice('BTCUSDT', 89000);
    await monitor.waitForPending();

    const snapP9 = await engine.getAccountSummary(uP9);
    expect(snapP9.availableBalance).toBe(0);

    await expect(
      engine.placeOrder(uP9, {
        symbol: 'ETHUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.18,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INSUFFICIENT_MARGIN' });

    const ethPosP9 = (await engine.getPositions(uP9)).find(
      (p) => p.symbol === 'ETHUSDT',
    );
    expect(ethPosP9?.side).toBe('LONG');
    expect(ethPosP9?.quantity).toBe(0.1);
  });

  it('rejects resting LIMIT (P3c) and LIMIT FLIP when negative crossUPnL makes unclamped free margin insufficient', async () => {
    // P3c: Resting LIMIT rejected when rawFreeMargin + lockedMargin < required
    const uP3c = await createTestUser('p3c', 1000);
    const restingEth = await engine.placeOrder(uP3c, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'LIMIT',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.5,
      price: 3000,
    });
    expect(restingEth.order.status).toBe('OPEN');

    await engine.placeOrder(uP3c, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 10,
      quantity: 0.08,
    });

    marketHub.setPrice('BTCUSDT', 89000);
    await monitor.waitForPending();

    const snapBeforeTrigger = await engine.getAccountSummary(uP3c);
    expect(snapBeforeTrigger.availableBalance).toBe(0);

    marketHub.setPrice('ETHUSDT', 3000);
    await monitor.waitForPending();

    const rejectedOrder = await prisma.order.findUnique({
      where: { id: restingEth.order.id },
    });
    expect(rejectedOrder?.status).toBe('REJECTED');
    expect(rejectedOrder?.lockedMargin).toBe(0);
    const ethPosAfterReject = (await engine.getPositions(uP3c)).find(
      (p) => p.symbol === 'ETHUSDT',
    );
    expect(ethPosAfterReject).toBeUndefined();

    // LIMIT FLIP also rejected when CROSS loss clamps availableBalance === 0
    marketHub.setPrice('BTCUSDT', 95000);
    marketHub.setPrice('ETHUSDT', 3400);
    await monitor.waitForPending();

    const uLimFlip = await createTestUser('lim-flip', 1000);
    await engine.placeOrder(uLimFlip, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
    });
    const restingFlip = await engine.placeOrder(uLimFlip, {
      symbol: 'ETHUSDT',
      side: 'SELL',
      type: 'LIMIT',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.18,
      price: 3450,
    });
    await engine.placeOrder(uLimFlip, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 10,
      quantity: 0.08,
    });

    marketHub.setPrice('BTCUSDT', 89000);
    await monitor.waitForPending();
    marketHub.setPrice('ETHUSDT', 3450);
    await monitor.waitForPending();

    const rejectedFlip = await prisma.order.findUnique({
      where: { id: restingFlip.order.id },
    });
    expect(rejectedFlip?.status).toBe('REJECTED');
    expect(rejectedFlip?.lockedMargin).toBe(0);
  });

  it('validates minNotional < 5 (including Marketable LIMIT against markPrice) and out-of-range leverage (0 / 101)', async () => {
    const userId = await createTestUser('limits');

    // Out-of-range leverage (0 and 101)
    await expect(
      engine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 0,
        quantity: 0.01,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ORDER' });

    await expect(
      engine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 101,
        quantity: 0.01,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ORDER' });

    await expect(
      engine.updatePreference(userId, {
        symbol: 'BTCUSDT',
        leverage: 0,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });

    await expect(
      engine.updatePreference(userId, {
        symbol: 'BTCUSDT',
        leverage: 101,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });

    // Resting LIMIT with notional < 5 USDT (0.1 SOL * 49 = 4.9 < 5)
    await expect(
      engine.placeOrder(userId, {
        symbol: 'SOLUSDT',
        side: 'BUY',
        type: 'LIMIT',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
        price: 49,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ORDER' });

    // MARKET and Marketable BUY LIMIT with fillPrice (markPrice = 49) * 0.1 = 4.9 < 5
    // even when LIMIT price = 55 (55 * 0.1 = 5.5 >= 5)
    marketHub.setPrice('SOLUSDT', 49);
    await monitor.waitForPending();

    await expect(
      engine.placeOrder(userId, {
        symbol: 'SOLUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ORDER' });

    await expect(
      engine.placeOrder(userId, {
        symbol: 'SOLUSDT',
        side: 'BUY',
        type: 'LIMIT',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
        price: 55,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ORDER' });

    // Marketable SELL LIMIT with price = 45 (4.5 < 5) when markPrice = 50 (5.0 >= 5) succeeds at fillPrice 50
    marketHub.setPrice('SOLUSDT', 50);
    await monitor.waitForPending();

    const okMktLimit = await engine.placeOrder(userId, {
      symbol: 'SOLUSDT',
      side: 'SELL',
      type: 'LIMIT',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
      price: 45,
    });
    expect(okMktLimit.order.status).toBe('FILLED');
    expect(okMktLimit.order.avgFillPrice).toBe(50);
  });

  it('rejects CROSS LIMIT FLIP across price gaps (EXP-1a, EXP-1b, EXP-1c) using limitPrice closePnl instead of markPrice uPnL', async () => {
    // EXP-1a: CROSS -> ISOLATED LIMIT FLIP across price gap (markPrice 125_000 > limitPrice 96_000)
    const u1a = await createTestUser('exp1a', 10_000);
    await engine.placeOrder(u1a, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 10,
      quantity: 0.05,
    });
    const flip1a = await engine.placeOrder(u1a, {
      symbol: 'BTCUSDT',
      side: 'SELL',
      type: 'LIMIT',
      marginMode: 'ISOLATED',
      leverage: 2,
      quantity: 0.13,
      price: 96000,
    });
    expect(flip1a.order.status).toBe('OPEN');

    await engine.placeOrder(u1a, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 5,
    });
    marketHub.setPrice('ETHUSDT', 2100);
    await monitor.waitForPending();
    await engine.closePosition(u1a, 'ETHUSDT');

    marketHub.setPrice('BTCUSDT', 125_000);
    await monitor.waitForPending();

    const order1a = await prisma.order.findUnique({
      where: { id: flip1a.order.id },
    });
    expect(order1a?.status).toBe('REJECTED');
    expect(order1a?.lockedMargin).toBe(0);
    const pos1a = await engine.getPositions(u1a);
    expect(pos1a).toHaveLength(1);
    expect(pos1a[0]?.side).toBe('LONG');
    expect(pos1a[0]?.quantity).toBe(0.05);
    expect(pos1a[0]?.marginMode).toBe('CROSS');
    const summary1a = await engine.getAccountSummary(u1a);
    expect(summary1a.walletBalance).toBeGreaterThanOrEqual(summary1a.isolatedUsed);

    // EXP-1b: CROSS -> CROSS LIMIT FLIP across price gap (markPrice 99_000 > limitPrice 96_000)
    marketHub.setPrice('BTCUSDT', 95000);
    marketHub.setPrice('ETHUSDT', 3400);
    await monitor.waitForPending();

    const u1b = await createTestUser('exp1b', 2000);
    await engine.placeOrder(u1b, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 10,
      quantity: 0.05,
    });
    const flip1b = await engine.placeOrder(u1b, {
      symbol: 'BTCUSDT',
      side: 'SELL',
      type: 'LIMIT',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 0.13,
      price: 96000,
    });
    expect(flip1b.order.status).toBe('OPEN');

    await engine.placeOrder(u1b, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 2,
    });
    marketHub.setPrice('ETHUSDT', 2550);
    await monitor.waitForPending();
    await engine.closePosition(u1b, 'ETHUSDT');

    marketHub.setPrice('BTCUSDT', 99000);
    await monitor.waitForPending();

    const order1b = await prisma.order.findUnique({
      where: { id: flip1b.order.id },
    });
    expect(order1b?.status).toBe('REJECTED');
    expect(order1b?.lockedMargin).toBe(0);
    const pos1b = await engine.getPositions(u1b);
    expect(pos1b).toHaveLength(1);
    expect(pos1b[0]?.side).toBe('LONG');
    expect(pos1b[0]?.quantity).toBe(0.05);

    // EXP-1c: CROSS -> ISOLATED LIMIT FLIP gap + open CROSS drawdown must reject instead of minting equity via isolatedUsed floor
    marketHub.setPrice('BTCUSDT', 95000);
    marketHub.setPrice('ETHUSDT', 3400);
    await monitor.waitForPending();

    const u1c = await createTestUser('exp1c', 10_000);
    await engine.placeOrder(u1c, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 1,
    });
    await engine.placeOrder(u1c, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 5,
    });

    marketHub.setPrice('ETHUSDT', 6000);
    await monitor.waitForPending();

    const flip1c = await engine.placeOrder(u1c, {
      symbol: 'BTCUSDT',
      side: 'SELL',
      type: 'LIMIT',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 1.6,
      price: 96000,
    });
    expect(flip1c.order.status).toBe('OPEN');

    marketHub.setPrice('ETHUSDT', 1800);
    await monitor.waitForPending();
    marketHub.setPrice('BTCUSDT', 105_000);
    await monitor.waitForPending();

    const order1c = await prisma.order.findUnique({
      where: { id: flip1c.order.id },
    });
    expect(order1c?.status).toBe('REJECTED');
    expect(order1c?.lockedMargin).toBe(0);
    const summary1c = await engine.getAccountSummary(u1c);
    expect(summary1c.isolatedUsed).toBe(0);
    const pos1c = await engine.getPositions(u1c);
    expect(pos1c).toHaveLength(2);
    expect(pos1c.find((p) => p.symbol === 'BTCUSDT')?.side).toBe('LONG');
    expect(pos1c.find((p) => p.symbol === 'BTCUSDT')?.marginMode).toBe('CROSS');
  });

  it('preserves negative walletBalance and LedgerEntry continuity in multi-position CROSS accounts (Finding 1)', async () => {
    const u = await createTestUser('cross-neg-bal', 1000);
    await engine.placeOrder(u, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 1.0,
    });
    await engine.placeOrder(u, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 0.05,
    });

    marketHub.setPrice('ETHUSDT', 8400);
    marketHub.setPrice('BTCUSDT', 65000);
    await monitor.waitForPending();

    const btcClose = await engine.closePosition(u, 'BTCUSDT');
    expect(btcClose.account.walletBalance).toBe(-505.7);

    const portfolioMid = await engine.getPortfolioStats(u);
    expect(portfolioMid.maxDrawdownPercent).toBeLessThanOrEqual(100);

    const ethClose = await engine.closePosition(u, 'ETHUSDT');
    expect(ethClose.account.walletBalance).toBe(4490.1);

    const entries = await prisma.ledgerEntry.findMany({
      where: { userId: u },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(entries.length).toBeGreaterThanOrEqual(6);
    for (let i = 1; i < entries.length; i++) {
      expect(roundUsdt(entries[i - 1]!.balanceAfter + entries[i]!.amount)).toBe(
        entries[i]!.balanceAfter,
      );
    }
    expect(entries.at(-1)!.balanceAfter).toBe(4490.1);

    // TP/SL trigger sub-case
    marketHub.setPrice('BTCUSDT', 95000);
    marketHub.setPrice('ETHUSDT', 3400);
    await monitor.waitForPending();

    const uTpSl = await createTestUser('cross-neg-tpsl', 1000);
    await engine.placeOrder(uTpSl, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 1.0,
    });
    await engine.placeOrder(uTpSl, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 0.05,
      stopLossPrice: 65000,
    });

    marketHub.setPrice('ETHUSDT', 8400);
    marketHub.setPrice('BTCUSDT', 65000);
    await monitor.waitForPending();

    const summaryAfterSl = await engine.getAccountSummary(uTpSl);
    expect(summaryAfterSl.walletBalance).toBe(-505.7);

    const ethCloseTpSl = await engine.closePosition(uTpSl, 'ETHUSDT');
    expect(ethCloseTpSl.account.walletBalance).toBe(4490.1);

    const entriesTpSl = await prisma.ledgerEntry.findMany({
      where: { userId: uTpSl },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    for (let i = 1; i < entriesTpSl.length; i++) {
      expect(
        roundUsdt(entriesTpSl[i - 1]!.balanceAfter + entriesTpSl[i]!.amount),
      ).toBe(entriesTpSl[i]!.balanceAfter);
    }
    expect(entriesTpSl.at(-1)!.balanceAfter).toBe(4490.1);
  });

  it('preserves CROSS debt across ISOLATED liquidation when open CROSS positions exist (Finding 2)', async () => {
    const u = await createTestUser('iso-liq-cross-debt', 2000);
    await engine.placeOrder(u, {
      symbol: 'SOLUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 2,
      quantity: 10,
    });
    await engine.placeOrder(u, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 1.0,
    });
    await engine.placeOrder(u, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 0.05,
    });

    marketHub.setPrice('ETHUSDT', 5000);
    marketHub.setPrice('BTCUSDT', 70000);
    await monitor.waitForPending();

    const btcClose = await engine.closePosition(u, 'BTCUSDT');
    expect(btcClose.account.walletBalance).toBe(743.125);

    marketHub.setPrice('SOLUSDT', 100);
    await monitor.waitForPending();

    const positionsAfterSolLiq = await engine.getPositions(u);
    expect(positionsAfterSolLiq).toHaveLength(1);
    expect(positionsAfterSolLiq[0]?.symbol).toBe('ETHUSDT');

    const summaryAfterLiq = await engine.getAccountSummary(u);
    expect(summaryAfterLiq.walletBalance).toBe(-306.875);

    const ethClose = await engine.closePosition(u, 'ETHUSDT');
    expect(ethClose.account.walletBalance).toBe(1290.625);

    const entries = await prisma.ledgerEntry.findMany({
      where: { userId: u },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    for (let i = 1; i < entries.length; i++) {
      expect(roundUsdt(entries[i - 1]!.balanceAfter + entries[i]!.amount)).toBe(
        entries[i]!.balanceAfter,
      );
    }
    expect(entries.at(-1)!.balanceAfter).toBe(1290.625);
  });

  it('settles liquidatable ISOLATED (ADV-2a) and CROSS (ADV-2b) positions inside UserLock before closePosition or reduceOnly', async () => {
    // ADV-2a: ISOLATED position past bankruptcy with monitor.start() active
    const u2a = await createTestUser('adv2a', 10_000);
    await engine.placeOrder(u2a, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 2,
      quantity: 4.0,
    });
    await engine.placeOrder(u2a, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 100,
      quantity: 0.9,
    });

    marketHub.setPrice('BTCUSDT', 85000);
    await expect(engine.closePosition(u2a, 'BTCUSDT')).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
    });
    await monitor.waitForPending();

    const pos2a = await engine.getPositions(u2a);
    expect(pos2a).toHaveLength(1);
    expect(pos2a[0]?.symbol).toBe('ETHUSDT');
    const summary2a = await engine.getAccountSummary(u2a);
    expect(summary2a.isolatedUsed).toBe(6800);
    expect(summary2a.walletBalance).toBe(roundUsdt(10_000 - 6.8 - 42.75 - 855));
    const liq2a = await prisma.trade.findFirst({
      where: { userId: u2a, symbol: 'BTCUSDT', action: 'LIQUIDATION' },
    });
    expect(liq2a?.realizedPnl).toBe(-855);

    // Also verify reduceOnly rejects 400 INVALID_ORDER when position is already liquidatable
    marketHub.setPrice('BTCUSDT', 95000);
    await monitor.waitForPending();
    const u2aReduce = await createTestUser('adv2a-reduce', 10_000);
    await engine.placeOrder(u2aReduce, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 100,
      quantity: 0.9,
    });
    marketHub.setPrice('BTCUSDT', 85000);
    await expect(
      engine.placeOrder(u2aReduce, {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 100,
        quantity: 0.9,
        reduceOnly: true,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_ORDER',
    });
    await monitor.waitForPending();

    // ADV-2b: CROSS position past crossEquity <= 0 with ETHUSDT ISOLATED 6,800 open
    marketHub.setPrice('BTCUSDT', 95000);
    await monitor.waitForPending();

    const u2b = await createTestUser('adv2b', 10_000);
    await engine.placeOrder(u2b, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 2,
      quantity: 4.0,
    });
    await engine.placeOrder(u2b, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 100,
      quantity: 0.9,
    });

    marketHub.setPrice('BTCUSDT', 85000);
    await expect(engine.closePosition(u2b, 'BTCUSDT')).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
    });
    await monitor.waitForPending();

    const pos2b = await engine.getPositions(u2b);
    expect(pos2b).toHaveLength(1);
    expect(pos2b[0]?.symbol).toBe('ETHUSDT');
    const summary2b = await engine.getAccountSummary(u2b);
    expect(summary2b.isolatedUsed).toBe(6800);
    expect(summary2b.walletBalance).toBe(6800);
  });

  it('does not resurrect DB-CANCELED reduceOnly order from stale openLimits array in same tick (ADV-1)', async () => {
    const u = await createTestUser('adv1', 10_000);
    await engine.placeOrder(u, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 10,
      quantity: 0.1,
    });

    monitor.stop();
    try {
      const o1 = await engine.placeOrder(u, {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'LIMIT',
        marginMode: 'CROSS',
        leverage: 10,
        quantity: 0.2,
        price: 95500,
      });

      await new Promise((r) => setTimeout(r, 5));
      marketHub.setPrice('BTCUSDT', 97000);
      const o2 = await engine.placeOrder(u, {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'LIMIT',
        marginMode: 'CROSS',
        leverage: 10,
        quantity: 0.2,
        price: 96500,
      });

      await new Promise((r) => setTimeout(r, 5));
      marketHub.setPrice('BTCUSDT', 95000);
      const o3 = await engine.placeOrder(u, {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'LIMIT',
        marginMode: 'CROSS',
        leverage: 10,
        quantity: 0.1,
        price: 96000,
        reduceOnly: true,
      });

      marketHub.setPrice('BTCUSDT', 96000);
      await monitor.processTick('BTCUSDT');

      const orders = await prisma.order.findMany({
        where: { id: { in: [o1.order.id, o2.order.id, o3.order.id] } },
      });
      const byId = new Map(orders.map((o) => [o.id, o]));
      expect(byId.get(o1.order.id)?.status).toBe('FILLED');
      expect(byId.get(o2.order.id)?.status).toBe('FILLED');
      expect(byId.get(o3.order.id)?.status).toBe('CANCELED');

      const positions = await engine.getPositions(u);
      expect(positions).toHaveLength(1);
      expect(positions[0]?.side).toBe('LONG');
      expect(positions[0]?.quantity).toBe(0.1);
    } finally {
      monitor.start();
    }
  });

  it('covers EXP-1 SHORT->LONG & ISOLATED->CROSS LIMIT FLIP gaps, sub-tick tpslRef rounding, and repeated PARTIAL_CLOSE isolatedMargin consistency', async () => {
    // 5a: SHORT -> LONG downward gap (CROSS -> CROSS)
    const u5a = await createTestUser('exp1-short-long', 2000);
    await engine.placeOrder(u5a, {
      symbol: 'BTCUSDT',
      side: 'SELL',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 10,
      quantity: 0.05,
    });
    const flip5a = await engine.placeOrder(u5a, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'LIMIT',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 0.13,
      price: 94000,
    });
    await engine.placeOrder(u5a, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 2,
    });
    marketHub.setPrice('ETHUSDT', 2550);
    await monitor.waitForPending();
    await engine.closePosition(u5a, 'ETHUSDT');

    marketHub.setPrice('BTCUSDT', 65000);
    await monitor.waitForPending();

    const order5a = await prisma.order.findUnique({ where: { id: flip5a.order.id } });
    expect(order5a?.status).toBe('REJECTED');
    expect(order5a?.lockedMargin).toBe(0);
    const pos5a = await engine.getPositions(u5a);
    expect(pos5a).toHaveLength(1);
    expect(pos5a[0]?.side).toBe('SHORT');
    expect(pos5a[0]?.quantity).toBe(0.05);

    // 5b: ISOLATED -> CROSS LIMIT FLIP upward gap
    marketHub.setPrice('BTCUSDT', 95000);
    marketHub.setPrice('ETHUSDT', 3400);
    await monitor.waitForPending();

    const u5b = await createTestUser('exp1-iso-cross', 3000);
    await engine.placeOrder(u5b, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.05,
    });
    const flip5b = await engine.placeOrder(u5b, {
      symbol: 'BTCUSDT',
      side: 'SELL',
      type: 'LIMIT',
      marginMode: 'CROSS',
      leverage: 10,
      quantity: 0.13,
      price: 96000,
    });
    await engine.placeOrder(u5b, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 2,
    });
    marketHub.setPrice('ETHUSDT', 2250);
    await monitor.waitForPending();
    await engine.closePosition(u5b, 'ETHUSDT');

    marketHub.setPrice('BTCUSDT', 125_000);
    await monitor.waitForPending();

    const order5b = await prisma.order.findUnique({ where: { id: flip5b.order.id } });
    expect(order5b?.status).toBe('REJECTED');
    expect(order5b?.lockedMargin).toBe(0);
    const pos5b = await engine.getPositions(u5b);
    expect(pos5b).toHaveLength(1);
    expect(pos5b[0]?.side).toBe('LONG');
    expect(pos5b[0]?.marginMode).toBe('ISOLATED');
    expect(pos5b[0]?.quantity).toBe(0.05);

    // 5c: Sub-tick markPrice TP/SL validation uses roundPrice(symbol, markPrice)
    marketHub.setPrice('BTCUSDT', 95000);
    marketHub.setPrice('ETHUSDT', 3400);
    await monitor.waitForPending();

    const u5c = await createTestUser('subtick-tpsl', 10_000);
    const markSpy = vi.spyOn(marketHub, 'getMarkPrice').mockReturnValue(95000.04);
    try {
      await expect(
        engine.placeOrder(u5c, {
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
          stopLossPrice: 95000.0,
        }),
      ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_TPSL' });

      await engine.placeOrder(u5c, {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
      });
      await expect(
        engine.updatePositionTpSl(u5c, 'BTCUSDT', {
          takeProfitPrice: null,
          stopLossPrice: 95000.0,
        }),
      ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_TPSL' });
    } finally {
      markSpy.mockRestore();
    }

    // 5d: Repeated fractional PARTIAL_CLOSE isolatedMargin & LedgerEntry consistency
    const u5d = await createTestUser('repeat-partial', 10_000);
    await engine.placeOrder(u5d, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 1.0,
    });
    const openBtc = await engine.placeOrder(u5d, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 7,
      quantity: 0.07,
    });
    expect(openBtc.position?.isolatedMargin).toBe(950);

    for (let step = 1; step <= 6; step++) {
      marketHub.setPrice('BTCUSDT', 95000 + step * 100);
      await monitor.waitForPending();
      const part = await engine.placeOrder(u5d, {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 7,
        quantity: 0.01,
      });
      const remQty = roundQuantity('BTCUSDT', 0.07 - step * 0.01);
      expect(part.position).not.toBeNull();
      expect(part.position!.isolatedMargin).toBeGreaterThan(0);
      expect(
        Math.abs(part.position!.isolatedMargin - roundUsdt(950 * (remQty / 0.07))),
      ).toBeLessThan(1e-4);
    }

    const finalClose = await engine.closePosition(u5d, 'BTCUSDT');
    expect(finalClose.position).toBeNull();
    expect(finalClose.account.isolatedUsed).toBe(340);

    // Also verify ETHUSDT otherIsolatedUsed remains untouched if a partially closed BTCUSDT ISOLATED position is later liquidated
    const u5dLiq = await createTestUser('repeat-partial-liq', 1000);
    await engine.placeOrder(u5dLiq, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 1.0, // IM = 340
    });
    await engine.placeOrder(u5dLiq, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 15,
      quantity: 0.07, // IM = roundUsdt(95000*0.07/15) = 443.333333
    });
    for (let step = 1; step <= 4; step++) {
      await engine.placeOrder(u5dLiq, {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 15,
        quantity: 0.01,
      });
    }
    marketHub.setPrice('BTCUSDT', 80000);
    await monitor.waitForPending();
    const posAfterPartLiq = await engine.getPositions(u5dLiq);
    expect(posAfterPartLiq).toHaveLength(1);
    expect(posAfterPartLiq[0]?.symbol).toBe('ETHUSDT');
    const summaryAfterPartLiq = await engine.getAccountSummary(u5dLiq);
    expect(summaryAfterPartLiq.isolatedUsed).toBe(340);
    expect(summaryAfterPartLiq.walletBalance).toBeGreaterThanOrEqual(340);

    const entries5d = await prisma.ledgerEntry.findMany({
      where: { userId: u5d },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    for (let i = 1; i < entries5d.length; i++) {
      expect(
        roundUsdt(entries5d[i - 1]!.balanceAfter + entries5d[i]!.amount),
      ).toBe(entries5d[i]!.balanceAfter);
    }
    expect(entries5d.at(-1)!.balanceAfter).toBe(finalClose.account.walletBalance);
  }, 15_000);

  it('rejects trading mutations with 503 MARKET_UNAVAILABLE when MarketHub is not ready while allowing cancel/preferences/TP-SL clear (#4, #6)', async () => {
    const userId = await createTestUser('ready-guard');
    await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
      takeProfitPrice: 99000,
    });
    const resting = await engine.placeOrder(userId, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'LIMIT',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.5,
      price: 3000,
    });

    const readySpy = vi
      .spyOn(marketHub, 'isReadyForTrading')
      .mockReturnValue(false);
    try {
      await expect(
        engine.placeOrder(userId, {
          symbol: 'SOLUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 1,
        }),
      ).rejects.toMatchObject({ statusCode: 503, code: 'MARKET_UNAVAILABLE' });

      await expect(
        engine.placeOrder(userId, {
          symbol: 'SOLUSDT',
          side: 'BUY',
          type: 'LIMIT',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 1,
          price: 180,
        }),
      ).rejects.toMatchObject({ statusCode: 503, code: 'MARKET_UNAVAILABLE' });

      await expect(
        engine.closePosition(userId, 'BTCUSDT'),
      ).rejects.toMatchObject({ statusCode: 503, code: 'MARKET_UNAVAILABLE' });

      await expect(
        engine.updatePositionTpSl(userId, 'BTCUSDT', {
          takeProfitPrice: 99500,
          stopLossPrice: null,
        }),
      ).rejects.toMatchObject({ statusCode: 503, code: 'MARKET_UNAVAILABLE' });

      // Clearing TP/SL to null/null does not use markPrice and remains allowed
      const cleared = await engine.updatePositionTpSl(userId, 'BTCUSDT', {
        takeProfitPrice: null,
        stopLossPrice: null,
      });
      expect(cleared.position.takeProfitPrice).toBeNull();

      // Cancel, preference update (no ETH position), and reads remain unblocked
      const canceled = await engine.cancelOrder(userId, resting.order.id);
      expect(canceled.order.status).toBe('CANCELED');

      const pref = await engine.updatePreference(userId, {
        symbol: 'ETHUSDT',
        leverage: 15,
      });
      expect(pref.leverage).toBe(15);

      const positions = await engine.getPositions(userId);
      expect(positions).toHaveLength(1);
    } finally {
      readySpy.mockRestore();
    }

    // Real unstarted live-mode MarketHub also rejects orders with 503 MARKET_UNAVAILABLE
    const liveHub = new MarketHub({ mode: 'live' });
    const liveEngine = new TradingEngine({
      prisma,
      marketHub: liveHub,
      userLock,
    });
    await expect(
      liveEngine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.01,
      }),
    ).rejects.toMatchObject({ statusCode: 503, code: 'MARKET_UNAVAILABLE' });
  });

  it('pauses settleUserLiquidations across direct and TradingEngine entrypoints when isLiquidationMonitoringActive is false (#4, #6)', async () => {
    const userId = await createTestUser('liq-pause', 10_000);
    await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 20,
      quantity: 0.2,
    });
    await engine.placeOrder(userId, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.5,
    });

    const activeSpy = vi
      .spyOn(marketHub, 'isLiquidationMonitoringActive')
      .mockReturnValue(false);
    try {
      // Drop BTCUSDT well below liquidation price while monitoring is paused (e.g., SIMULATED_FALLBACK)
      marketHub.setPrice('BTCUSDT', 80000);
      await monitor.waitForPending();

      const directRes = await settleUserLiquidations(
        prisma,
        marketHub,
        userId,
        'BTCUSDT',
      );
      expect(directRes).toEqual({ mutated: false, events: [], snapshot: null });

      // TradingEngine mutations call settleUserLiquidations internally; underwater BTC must NOT liquidate
      await engine.updatePreference(userId, { symbol: 'SOLUSDT', leverage: 5 });
      // New exposure is refused while paused (SIMULATED_FALLBACK), after the pre-settle pass ran
      await expect(
        engine.placeOrder(userId, {
          symbol: 'SOLUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 5,
          quantity: 1,
        }),
      ).rejects.toMatchObject({ statusCode: 503, code: 'MARKET_UNAVAILABLE' });
      await engine.updatePositionTpSl(userId, 'ETHUSDT', {
        takeProfitPrice: 3600,
        stopLossPrice: null,
      });
      await engine.closePosition(userId, 'ETHUSDT');

      const positionsDuringPause = await engine.getPositions(userId);
      expect(positionsDuringPause.some((p) => p.symbol === 'BTCUSDT')).toBe(
        true,
      );
    } finally {
      activeSpy.mockRestore();
    }

    // Once active again, settlement executes the overdue BTCUSDT liquidation
    const settled = await settleUserLiquidations(
      prisma,
      marketHub,
      userId,
      'BTCUSDT',
    );
    expect(settled.mutated).toBe(true);
    const positionsAfter = await engine.getPositions(userId);
    expect(positionsAfter.some((p) => p.symbol === 'BTCUSDT')).toBe(false);
  });

  it('adjusts leverage live while holding a position (preserving ISOLATED margin on raise, topping up on lower, recalculating open LIMIT locks, keeping marginMode 409)', async () => {
    const userId = await createTestUser('lev-live');
    await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
    });

    // Margin mode change while holding a position still blocks with 409 POSITION_EXISTS
    await expect(
      engine.updatePreference(userId, {
        symbol: 'BTCUSDT',
        marginMode: 'CROSS',
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'POSITION_EXISTS' });

    // Raising ISOLATED leverage 10x -> 20x succeeds and preserves isolatedMargin (950 USDT)
    const raised = await engine.updatePreferenceWithSnapshot(userId, {
      symbol: 'BTCUSDT',
      leverage: 20,
    });
    expect(raised.preference.leverage).toBe(20);
    expect(raised.position?.leverage).toBe(20);
    expect(raised.position?.isolatedMargin).toBeCloseTo(950, 4);

    // Lowering ISOLATED leverage 20x -> 5x tops up isolatedMargin to 1,900 USDT
    const lowered = await engine.updatePreferenceWithSnapshot(userId, {
      symbol: 'BTCUSDT',
      leverage: 5,
    });
    expect(lowered.preference.leverage).toBe(5);
    expect(lowered.position?.leverage).toBe(5);
    expect(lowered.position?.isolatedMargin).toBeCloseTo(1_900, 4);

    // Same-value leverage update remains allowed
    const samePref = await engine.updatePreference(userId, {
      symbol: 'BTCUSDT',
      leverage: 5,
    });
    expect(samePref.leverage).toBe(5);

    // Resting LIMIT order without an open position on ETHUSDT recalculates lockedMargin cleanly
    const limRes = await engine.placeOrder(userId, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'LIMIT',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.5,
      price: 3000,
    });
    const ethUpdated = await engine.updatePreferenceWithSnapshot(userId, {
      symbol: 'ETHUSDT',
      leverage: 25,
    });
    expect(ethUpdated.preference.leverage).toBe(25);
    const updatedOrder = ethUpdated.openOrders?.find(
      (o) => o.id === limRes.order.id,
    );
    expect(updatedOrder?.leverage).toBe(25);
    expect(updatedOrder?.lockedMargin).toBeLessThan(limRes.order.lockedMargin);
  });

  it('rejects non-reduceOnly reducing/closing orders with TP/SL (400 INVALID_ORDER) while allowing flips and adds (#11.2)', async () => {
    const userId = await createTestUser('close-tpsl');
    await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
    });

    // Partial close MARKET without reduceOnly + SL -> 400 INVALID_ORDER
    await expect(
      engine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.05,
        reduceOnly: false,
        stopLossPrice: 96000,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ORDER' });

    // Exact close MARKET without reduceOnly + TP -> 400 INVALID_ORDER
    await expect(
      engine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
        takeProfitPrice: 93000,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ORDER' });

    // Partial close LIMIT without reduceOnly + TP -> 400 INVALID_ORDER
    await expect(
      engine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'LIMIT',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.05,
        price: 96000,
        reduceOnly: false,
        takeProfitPrice: 93000,
      }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_ORDER' });

    // Same-side ADD with TP/SL -> allowed
    const addRes = await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.05,
      takeProfitPrice: 99000,
    });
    expect(addRes.position?.quantity).toBe(0.15);

    // Flipping order (quantity > 0.15) with TP/SL -> allowed
    const flipRes = await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'SELL',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.25,
      reduceOnly: false,
      takeProfitPrice: 92000,
      stopLossPrice: 97000,
    });
    expect(flipRes.position?.side).toBe('SHORT');
    expect(flipRes.position?.quantity).toBe(0.1);
    expect(flipRes.position?.takeProfitPrice).toBe(92000);
    expect(flipRes.position?.stopLossPrice).toBe(97000);
  });

  it('aligns liquidated Trade.realizedPnl with LedgerEntry.amount on ISOLATED and single/multi-position CROSS balance clamps (#11.6)', async () => {
    // 1. Pass 1 ISOLATED clamp (!hasCrossPositions, otherIsolatedUsed > currentBalance - loss)
    const uIso = await createTestUser('clamp-iso', 1000);
    await engine.placeOrder(uIso, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 1.0, // IM = 340
    });
    await engine.placeOrder(uIso, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.05, // IM = 475
    });
    // Simulate prior realized loss leaving walletBalance below ETH IM (340) + BTC IM (475)
    await prisma.user.update({
      where: { id: uIso },
      data: { walletBalance: 600 },
    });

    marketHub.setPrice('BTCUSDT', 80000);
    await monitor.waitForPending();

    const isoSummary = await engine.getAccountSummary(uIso);
    expect(isoSummary.walletBalance).toBe(340);
    const isoLiqTrade = await prisma.trade.findFirst({
      where: { userId: uIso, symbol: 'BTCUSDT', action: 'LIQUIDATION' },
    });
    const isoLiqLedger = await prisma.ledgerEntry.findFirst({
      where: { userId: uIso, symbol: 'BTCUSDT', type: 'LIQUIDATION' },
    });
    expect(isoLiqTrade?.realizedPnl).toBe(isoLiqLedger?.amount);
    expect(isoLiqTrade?.realizedPnl).toBe(-260);

    const isoPortfolio = await engine.getPortfolioStats(uIso);
    expect(isoPortfolio.totalRealizedPnl).toBe(
      isoPortfolio.equityCurve.at(-1)!.realizedPnlCumulative,
    );

    // Reset prices before next sub-case
    marketHub.setPrice('BTCUSDT', 95000);
    marketHub.setPrice('ETHUSDT', 3400);
    marketHub.setPrice('SOLUSDT', 210);
    await monitor.waitForPending();

    // 2. Pass 2 CROSS single-position clamp
    const uCrossSingle = await createTestUser('clamp-cross-1', 10_000);
    await engine.placeOrder(uCrossSingle, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 2,
      quantity: 4.0, // IM = 6800
    });
    await engine.placeOrder(uCrossSingle, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 100,
      quantity: 0.9,
    });
    marketHub.setPrice('BTCUSDT', 85000);
    await monitor.waitForPending();

    const singleTrade = await prisma.trade.findFirst({
      where: { userId: uCrossSingle, symbol: 'BTCUSDT', action: 'LIQUIDATION' },
    });
    const singleLedger = await prisma.ledgerEntry.findFirst({
      where: { userId: uCrossSingle, type: 'LIQUIDATION' },
    });
    expect(singleTrade?.realizedPnl).toBe(singleLedger?.amount);

    const singlePortfolio = await engine.getPortfolioStats(uCrossSingle);
    expect(singlePortfolio.totalRealizedPnl).toBe(
      singlePortfolio.equityCurve.at(-1)!.realizedPnlCumulative,
    );

    // 3. Pass 2 CROSS multi-position clamp (1 winning + 2 losing with non-divisible loss ratio)
    marketHub.setPrice('BTCUSDT', 95000);
    marketHub.setPrice('ETHUSDT', 3400);
    marketHub.setPrice('SOLUSDT', 210);
    await monitor.waitForPending();

    const uCrossMulti = await createTestUser('clamp-cross-n', 2000);
    monitor.stop();
    try {
      await engine.placeOrder(uCrossMulti, {
        symbol: 'SOLUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'CROSS',
        leverage: 20,
        quantity: 2.0,
      });
      await engine.placeOrder(uCrossMulti, {
        symbol: 'ETHUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'CROSS',
        leverage: 50,
        quantity: 2.0,
      });
      await engine.placeOrder(uCrossMulti, {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'CROSS',
        leverage: 50,
        quantity: 0.3,
      });

      // SOL wins (+500), ETH loses (-3000), BTC loses (-6999.99) -> raw balance < 0 -> clamped to 0
      marketHub.setPrice('SOLUSDT', 460);
      marketHub.setPrice('ETHUSDT', 1900);
      marketHub.setPrice('BTCUSDT', 71666.7);

      const settled = await settleUserLiquidations(
        prisma,
        marketHub,
        uCrossMulti,
        'BTCUSDT',
      );
      expect(settled.mutated).toBe(true);

      const multiTrades = await prisma.trade.findMany({
        where: { userId: uCrossMulti, action: 'LIQUIDATION' },
      });
      const multiLedger = await prisma.ledgerEntry.findFirst({
        where: { userId: uCrossMulti, type: 'LIQUIDATION' },
      });
      expect(multiTrades).toHaveLength(3);

      const solTrade = multiTrades.find((t) => t.symbol === 'SOLUSDT');
      const ethTrade = multiTrades.find((t) => t.symbol === 'ETHUSDT');
      const btcTrade = multiTrades.find((t) => t.symbol === 'BTCUSDT');
      expect(solTrade?.realizedPnl).toBe(500);
      expect(ethTrade?.realizedPnl).toBeLessThan(0);
      expect(ethTrade?.realizedPnl).toBeGreaterThan(-3000);
      expect(btcTrade?.realizedPnl).toBeLessThan(0);
      expect(btcTrade?.realizedPnl).toBeGreaterThan(-6999.99);

      const sumTrades = roundUsdt(
        multiTrades.reduce((acc, t) => acc + t.realizedPnl, 0),
      );
      expect(sumTrades).toBe(multiLedger?.amount);

      const multiPortfolio = await engine.getPortfolioStats(uCrossMulti);
      expect(multiPortfolio.totalRealizedPnl).toBe(
        multiPortfolio.equityCurve.at(-1)!.realizedPnlCumulative,
      );
    } finally {
      monitor.start();
    }
  });

  it('T5-03: handles multi-CROSS clamp to non-zero isolatedUsed, simultaneous Pass 1+2 liquidation else-clamp, and LIMIT leverage inheritance + same-tick postLiq', async () => {
    // (a) Multi-position CROSS liquidation clamping to non-zero isolatedUsed
    const uMultiCrossIso = await createTestUser('t503-multi-cross-iso', 1000);
    await engine.placeOrder(uMultiCrossIso, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 1.0, // IM = 340
    });
    await engine.placeOrder(uMultiCrossIso, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 50,
      quantity: 0.2,
    });
    await engine.placeOrder(uMultiCrossIso, {
      symbol: 'SOLUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 1.0,
    });

    const beforeCrashBal = (await engine.getAccountSummary(uMultiCrossIso)).walletBalance;
    marketHub.setPrice('BTCUSDT', 90000);
    await monitor.waitForPending();

    const afterMultiClamp = await engine.getAccountSummary(uMultiCrossIso);
    expect(afterMultiClamp.walletBalance).toBe(340);
    expect(afterMultiClamp.isolatedUsed).toBe(340);

    const remainingPositions = await engine.getPositions(uMultiCrossIso);
    expect(remainingPositions).toHaveLength(1);
    expect(remainingPositions[0]?.symbol).toBe('ETHUSDT');

    const multiCrossLiqTrades = await prisma.trade.findMany({
      where: { userId: uMultiCrossIso, action: 'LIQUIDATION' },
    });
    const multiCrossLiqLedger = await prisma.ledgerEntry.findFirst({
      where: { userId: uMultiCrossIso, type: 'LIQUIDATION' },
    });
    expect(multiCrossLiqTrades).toHaveLength(2);
    const sumMultiTrades = roundUsdt(
      multiCrossLiqTrades.reduce((acc, t) => acc + t.realizedPnl, 0),
    );
    expect(sumMultiTrades).toBe(multiCrossLiqLedger?.amount);
    expect(sumMultiTrades).toBe(roundUsdt(340 - beforeCrashBal));

    // Reset prices for (b)
    marketHub.setPrice('BTCUSDT', 95000);
    marketHub.setPrice('ETHUSDT', 3400);
    marketHub.setPrice('SOLUSDT', 210);
    await monitor.waitForPending();

    // (b) Simultaneous Pass 1 ISOLATED + Pass 2 CROSS liquidation hitting else-clamp (losingIndices.length === 0)
    const uPass12 = await createTestUser('t503-pass12-else', 1000);
    await engine.placeOrder(uPass12, {
      symbol: 'ETHUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 1.0, // IM = 340
    });
    await engine.placeOrder(uPass12, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.05, // IM = 475
    });
    await engine.placeOrder(uPass12, {
      symbol: 'SOLUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'CROSS',
      leverage: 20,
      quantity: 1.0,
    });
    await prisma.user.update({
      where: { id: uPass12 },
      data: { walletBalance: 600 },
    });

    monitor.stop();
    try {
      marketHub.setPrice('BTCUSDT', 80000);
      await monitor.processTick('BTCUSDT');
    } finally {
      monitor.start();
    }

    const summaryPass12 = await engine.getAccountSummary(uPass12);
    expect(summaryPass12.walletBalance).toBe(340);
    expect(summaryPass12.isolatedUsed).toBe(340);
    expect((await engine.getPositions(uPass12)).map((p) => p.symbol)).toEqual(['ETHUSDT']);

    const liqTrades12 = await prisma.trade.findMany({
      where: { userId: uPass12, action: 'LIQUIDATION' },
    });
    const liqLedgers12 = await prisma.ledgerEntry.findMany({
      where: { userId: uPass12, type: 'LIQUIDATION' },
    });
    expect(liqTrades12).toHaveLength(2);
    expect(liqLedgers12).toHaveLength(2);

    const solLiqTrade = liqTrades12.find((t) => t.symbol === 'SOLUSDT');
    const solLiqLedger = liqLedgers12.find((l) => l.symbol === 'SOLUSDT');
    expect(solLiqTrade?.realizedPnl).toBe(215);
    expect(solLiqLedger?.amount).toBe(215);

    const sumLiqTrades12 = roundUsdt(
      liqTrades12.reduce((acc, t) => acc + t.realizedPnl, 0),
    );
    const sumLiqLedgers12 = roundUsdt(
      liqLedgers12.reduce((acc, l) => acc + l.amount, 0),
    );
    expect(sumLiqTrades12).toBe(-260);
    expect(sumLiqLedgers12).toBe(-260);

    // Reset prices for (c)
    marketHub.setPrice('BTCUSDT', 95000);
    await monitor.waitForPending();

    // (c1) Step 1 LIMIT fill inherits existingPos.leverage (10x instead of order.leverage 50x)
    const uInheritReject = await createTestUser('t503-inherit-rej', 1350);
    // Place resting 50x LIMIT first while no position exists (order.leverage = 50)
    const limHighLev = await engine.placeOrder(uInheritReject, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'LIMIT',
      marginMode: 'ISOLATED',
      leverage: 50,
      quantity: 0.05,
      price: 93000, // 50x locked ~95.33; 10x req ~465.93 (> 395.25 -> REJECTED in monitor)
    });
    // Then open 10x LONG position before the LIMIT fills
    await engine.placeOrder(uInheritReject, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1, // IM = 950, availWithRelease ~ 395.25
    });

    const uInheritFill = await createTestUser('t503-inherit-fill', 2500);
    const limFillOk = await engine.placeOrder(uInheritFill, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'LIMIT',
      marginMode: 'ISOLATED',
      leverage: 50,
      quantity: 0.05,
      price: 93000,
    });
    await engine.placeOrder(uInheritFill, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
    });

    marketHub.setPrice('BTCUSDT', 93000);
    await monitor.waitForPending();

    const rejOrderRow = await prisma.order.findUnique({ where: { id: limHighLev.order.id } });
    expect(rejOrderRow?.status).toBe('REJECTED');
    const filledOrderRow = await prisma.order.findUnique({ where: { id: limFillOk.order.id } });
    expect(filledOrderRow?.status).toBe('FILLED');
    const posAfterInherit = (await engine.getPositions(uInheritFill))[0];
    expect(posAfterInherit?.leverage).toBe(10);
    expect(posAfterInherit?.quantity).toBe(0.15);
    expect(posAfterInherit?.isolatedMargin).toBe(roundUsdt(950 + 465));

    // (c2) Step 1 LIMIT fill + same-tick Step 2/3 postLiq
    marketHub.setPrice('BTCUSDT', 95000);
    await monitor.waitForPending();

    const uPostLiq = await createTestUser('t503-same-tick-postliq', 1500);
    const limPostLiq = await engine.placeOrder(uPostLiq, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'LIMIT',
      marginMode: 'ISOLATED',
      leverage: 100,
      quantity: 0.5,
      price: 93000,
    });

    monitor.stop();
    try {
      marketHub.setPrice('BTCUSDT', 80000);
      await monitor.processTick('BTCUSDT');
    } finally {
      monitor.start();
    }

    const postLiqOrder = await prisma.order.findUnique({ where: { id: limPostLiq.order.id } });
    expect(postLiqOrder?.status).toBe('FILLED');
    expect(await engine.getPositions(uPostLiq)).toHaveLength(0);
    const postLiqTrades = await prisma.trade.findMany({
      where: { userId: uPostLiq, symbol: 'BTCUSDT' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(postLiqTrades.map((t) => t.action)).toEqual(['OPEN', 'LIQUIDATION']);
  });

  it('T5-04: verifies gap STOP_MARKET SL slippage and liquidation-over-SL precedence on a single tick', async () => {
    // (a) Gap STOP_MARKET SL slippage: LONG @ 95000, SL=93000, gap to 92500 -> CLOSE @ 92500
    const uGapSl = await createTestUser('t504-gap-sl', 10_000);
    await engine.placeOrder(uGapSl, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
      stopLossPrice: 93000,
    });

    marketHub.setPrice('BTCUSDT', 92500);
    await monitor.waitForPending();

    expect(await engine.getPositions(uGapSl)).toHaveLength(0);
    const slOrder = await prisma.order.findFirst({
      where: { userId: uGapSl, type: 'STOP_MARKET' },
    });
    expect(slOrder?.status).toBe('TRIGGERED');
    expect(slOrder?.avgFillPrice).toBe(92500);

    const slCloseTrade = await prisma.trade.findFirst({
      where: { userId: uGapSl, action: 'CLOSE' },
    });
    expect(slCloseTrade?.price).toBe(92500);
    expect(slCloseTrade?.realizedPnl).toBe(-250);
    expect(slCloseTrade?.feeRole).toBe('TAKER');

    // (b) Liquidation-over-SL precedence: single tick past both SL (94800) and liqPrice (~94430)
    marketHub.setPrice('BTCUSDT', 95000);
    await monitor.waitForPending();

    const uLiqPrecedence = await createTestUser('t504-liq-over-sl', 10_000);
    await engine.placeOrder(uLiqPrecedence, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 100,
      quantity: 0.5,
      stopLossPrice: 94800,
    });

    monitor.stop();
    try {
      marketHub.setPrice('BTCUSDT', 90000);
      await monitor.processTick('BTCUSDT');
    } finally {
      monitor.start();
    }

    expect(await engine.getPositions(uLiqPrecedence)).toHaveLength(0);
    const liqSlOrder = await prisma.order.findFirst({
      where: { userId: uLiqPrecedence, type: 'STOP_MARKET' },
    });
    expect(liqSlOrder?.status).toBe('LIQUIDATED');

    const tradesPrecedence = await prisma.trade.findMany({
      where: { userId: uLiqPrecedence },
    });
    expect(tradesPrecedence.some((t) => t.action === 'CLOSE')).toBe(false);
    const liqTrade = tradesPrecedence.find((t) => t.action === 'LIQUIDATION');
    expect(liqTrade).toBeDefined();
    expect(liqTrade?.fee).toBe(0);
  });

  it('accepts only risk-reducing orders while liquidation monitoring is paused (SIMULATED_FALLBACK)', async () => {
    const userId = await createTestUser('fallback-policy', 10_000);
    await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
    });

    const activeSpy = vi
      .spyOn(marketHub, 'isLiquidationMonitoringActive')
      .mockReturnValue(false);
    try {
      const blocked = { statusCode: 503, code: 'MARKET_UNAVAILABLE' };
      // Adding to the position, flipping it, and resting new-entry LIMITs are refused
      await expect(
        engine.placeOrder(userId, {
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.01,
        }),
      ).rejects.toMatchObject(blocked);
      await expect(
        engine.placeOrder(userId, {
          symbol: 'BTCUSDT',
          side: 'SELL',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.2,
        }),
      ).rejects.toMatchObject(blocked);
      await expect(
        engine.placeOrder(userId, {
          symbol: 'ETHUSDT',
          side: 'BUY',
          type: 'LIMIT',
          price: 3000,
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
        }),
      ).rejects.toMatchObject(blocked);

      // Withdrawing isolated margin is refused; reducing the position is allowed
      await expect(
        engine.adjustPositionMargin(userId, 'BTCUSDT', { action: 'REMOVE', amount: 1 }),
      ).rejects.toMatchObject(blocked);
      await engine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.05,
      });
      const [reduced] = await engine.getPositions(userId);
      expect(reduced?.quantity).toBeCloseTo(0.05, 9);

      // A position already past its liquidation condition is left for the liquidation engine
      marketHub.setPrice('BTCUSDT', 80000);
      const walletBefore = (await engine.getAccountSummary(userId)).walletBalance;
      await expect(engine.closePosition(userId, 'BTCUSDT')).rejects.toMatchObject(blocked);
      await expect(
        engine.placeOrder(userId, {
          symbol: 'BTCUSDT',
          side: 'SELL',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.05,
          reduceOnly: true,
        }),
      ).rejects.toMatchObject(blocked);
      expect((await engine.getAccountSummary(userId)).walletBalance).toBe(walletBefore);
      expect(await engine.getPositions(userId)).toHaveLength(1);
    } finally {
      activeSpy.mockRestore();
    }
  });

  it('blocks margin-mode changes while open orders exist on the symbol', async () => {
    const userId = await createTestUser('mode-open-orders', 10_000);
    const resting = await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'LIMIT',
      price: 90000,
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.01,
    });

    await expect(
      engine.updatePreference(userId, { symbol: 'BTCUSDT', marginMode: 'CROSS' }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });
    // Leverage-only changes and other symbols are unaffected
    await engine.updatePreference(userId, { symbol: 'BTCUSDT', leverage: 5 });
    await engine.updatePreference(userId, { symbol: 'ETHUSDT', marginMode: 'CROSS' });

    await engine.cancelOrder(userId, resting.order.id);
    const updated = await engine.updatePreference(userId, {
      symbol: 'BTCUSDT',
      marginMode: 'CROSS',
    });
    expect(updated.marginMode).toBe('CROSS');
  });

  it('shrinks resting reduceOnly LIMIT orders to the remaining position after a partial close', async () => {
    const userId = await createTestUser('reduce-only-shrink', 10_000);
    await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
    });
    const resting = await engine.placeOrder(userId, {
      symbol: 'BTCUSDT',
      side: 'SELL',
      type: 'LIMIT',
      price: 100000,
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
      reduceOnly: true,
    });

    await engine.closePosition(userId, 'BTCUSDT', 0.04);
    const shrunk = await prisma.order.findUniqueOrThrow({ where: { id: resting.order.id } });
    expect(shrunk.status).toBe('OPEN');
    expect(shrunk.quantity).toBeCloseTo(0.06, 9);

    marketHub.setPrice('BTCUSDT', 100000);
    await monitor.processTick('BTCUSDT');
    const filled = await prisma.order.findUniqueOrThrow({ where: { id: resting.order.id } });
    expect(filled.status).toBe('FILLED');
    expect(filled.filledQuantity).toBeCloseTo(filled.quantity, 9);
    expect(await engine.getPositions(userId)).toHaveLength(0);
  });

  it('keeps the exact weighted-average entry price when adding to a position', async () => {
    const userId = await createTestUser('merged-entry', 10_000);
    const base = {
      symbol: 'BTCUSDT' as const,
      side: 'BUY' as const,
      type: 'MARKET' as const,
      marginMode: 'CROSS' as const,
      leverage: 10,
    };
    await engine.placeOrder(userId, { ...base, quantity: 0.001 });
    marketHub.setPrice('BTCUSDT', 95000.2);
    await monitor.waitForPending();
    await engine.placeOrder(userId, { ...base, quantity: 0.002 });

    const [pos] = await engine.getPositions(userId);
    // (95000 * 0.001 + 95000.2 * 0.002) / 0.003 = 95000.1333..., not snapped to the 0.1 tick
    expect(pos?.entryPrice).toBeCloseTo(95000.13333333, 8);
  });

  describe('ISOLATED entries backed by unrealized CROSS profit', () => {
    async function openProfitableCross(suffix: string): Promise<string> {
      const userId = await createTestUser(suffix, 10_000);
      await engine.placeOrder(userId, {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'CROSS',
        leverage: 20,
        quantity: 1,
      });
      marketHub.setPrice('BTCUSDT', 105_000);
      await monitor.waitForPending();
      const summary = await engine.getAccountSummary(userId);
      expect(summary.walletBalance).toBe(9_952.5);
      expect(summary.availableBalance).toBe(15_202.5);
      return userId;
    }

    const eth = { symbol: 'ETHUSDT' as const, side: 'BUY' as const, leverage: 1 };

    it('rejects MARKET and resting LIMIT orders above the realized wallet, but keeps CROSS and affordable ISOLATED entries', async () => {
      const userId = await openProfitableCross('iso-cap');
      await expect(
        engine.placeOrder(userId, {
          ...eth,
          type: 'MARKET',
          marginMode: 'ISOLATED',
          quantity: 4,
        }),
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_MARGIN' });
      await expect(
        engine.placeOrder(userId, {
          ...eth,
          type: 'LIMIT',
          price: 3_300,
          marginMode: 'ISOLATED',
          quantity: 4,
        }),
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_MARGIN' });

      const isolated = await engine.placeOrder(userId, {
        ...eth,
        type: 'MARKET',
        marginMode: 'ISOLATED',
        quantity: 2,
      });
      expect(isolated.position?.isolatedMargin).toBe(6_800);

      const crossUser = await openCrossAtBase('cross-cap');
      const cross = await engine.placeOrder(crossUser, {
        ...eth,
        type: 'MARKET',
        marginMode: 'CROSS',
        quantity: 4,
      });
      expect(cross.order.status).toBe('FILLED');
    });

    async function openCrossAtBase(suffix: string): Promise<string> {
      marketHub.setPrice('BTCUSDT', 95_000);
      await monitor.waitForPending();
      return openProfitableCross(suffix);
    }

    it('re-checks the cap when resting ISOLATED LIMIT orders fill one after another', async () => {
      const userId = await openProfitableCross('iso-limit-cap');
      const first = await engine.placeOrder(userId, {
        ...eth,
        type: 'LIMIT',
        price: 3_300,
        marginMode: 'ISOLATED',
        quantity: 2,
      });
      const second = await engine.placeOrder(userId, {
        symbol: 'SOLUSDT',
        side: 'BUY',
        type: 'LIMIT',
        price: 200,
        marginMode: 'ISOLATED',
        leverage: 1,
        quantity: 30,
      });
      marketHub.setPrice('ETHUSDT', 3_300);
      await monitor.waitForPending();
      marketHub.setPrice('SOLUSDT', 200);
      await monitor.waitForPending();

      const statusOf = async (id: string) =>
        (await prisma.order.findUniqueOrThrow({ where: { id } })).status;
      expect(await statusOf(first.order.id)).toBe('FILLED');
      expect(await statusOf(second.order.id)).toBe('REJECTED');
      const summary = await engine.getAccountSummary(userId);
      expect(summary.isolatedUsed).toBeLessThanOrEqual(summary.walletBalance);
    });

    it('applies the cap to the re-opened remainder of an ISOLATED flip', async () => {
      const userId = await openProfitableCross('iso-flip-cap');
      const market = {
        ...eth,
        type: 'MARKET' as const,
        marginMode: 'ISOLATED' as const,
      };
      await engine.placeOrder(userId, { ...market, quantity: 1 });
      await expect(
        engine.placeOrder(userId, { ...market, side: 'SELL', quantity: 4 }),
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_MARGIN' });
      const flipped = await engine.placeOrder(userId, {
        ...market,
        side: 'SELL',
        quantity: 3,
      });
      expect(flipped.position?.side).toBe('SHORT');
      expect(flipped.position?.quantity).toBe(2);
    });

    it('gives no windfall when the CROSS profit disappears in a single price gap', async () => {
      const userId = await openProfitableCross('iso-gap');
      await engine.placeOrder(userId, {
        ...eth,
        type: 'MARKET',
        marginMode: 'ISOLATED',
        quantity: 2.9,
      });
      const before = await engine.getAccountSummary(userId);
      marketHub.setPrice('BTCUSDT', 95_000);
      await monitor.waitForPending();
      const after = await engine.getAccountSummary(userId);
      expect(after.walletBalance).toBeLessThanOrEqual(before.walletBalance);
      expect(after.totalEquity).toBeLessThan(10_000);
    });
  });

  it('rejects order quantity or price large enough to overflow margin math', async () => {
    const userId = await createTestUser('overflow', 10_000);
    const order = {
      symbol: 'BTCUSDT' as const,
      side: 'BUY' as const,
      type: 'MARKET' as const,
      marginMode: 'ISOLATED' as const,
      leverage: 10,
    };
    for (const quantity of [2e303, Number.POSITIVE_INFINITY, Number.NaN]) {
      await expect(
        engine.placeOrder(userId, { ...order, quantity }),
      ).rejects.toMatchObject({ code: 'INVALID_ORDER' });
    }
    await expect(
      engine.placeOrder(userId, {
        ...order,
        side: 'SELL',
        type: 'LIMIT',
        price: 1e300,
        quantity: 1,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_ORDER' });
    await expect(
      engine.placeOrder(userId, { ...order, quantity: 1_000_000_000 }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_MARGIN' });
    expect(await engine.getPositions(userId)).toHaveLength(0);
  });

  it('keeps liquidating other users when evaluating one user throws', async () => {
    const order = {
      symbol: 'BTCUSDT' as const,
      side: 'BUY' as const,
      type: 'MARKET' as const,
      marginMode: 'ISOLATED' as const,
      leverage: 20,
      quantity: 0.1,
    };
    const userIds = [
      await createTestUser('isolate-a'),
      await createTestUser('isolate-b'),
      await createTestUser('isolate-c'),
    ];
    for (const userId of userIds) await engine.placeOrder(userId, order);

    // Fail whichever user the monitor visits first
    let brokenUserId: string | null = null;
    const realWithLock = userLock.withLock.bind(userLock);
    const lockSpy = vi.spyOn(userLock, 'withLock').mockImplementation((userId, action) => {
      brokenUserId ??= userId;
      return userId === brokenUserId
        ? Promise.reject(new Error('boom'))
        : realWithLock(userId, action);
    });
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      marketHub.setPrice('BTCUSDT', 80000);
      await monitor.waitForPending();

      const open = await prisma.position.findMany({ select: { userId: true } });
      expect(open).toEqual([{ userId: brokenUserId }]);
      expect(errorLog).toHaveBeenCalled();
    } finally {
      lockSpy.mockRestore();
      errorLog.mockRestore();
    }

    // The failed user recovers on the next tick
    await monitor.processTick('BTCUSDT');
    expect(await prisma.position.count()).toBe(0);
  });

  it('fills orders placed by many users at the same moment', async () => {
    const userIds: string[] = [];
    for (let i = 0; i < 40; i++) userIds.push(await createTestUser(`burst-${i}`));

    const results = await Promise.all(
      userIds.map((userId) =>
        engine.placeOrder(userId, {
          symbol: 'ETHUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
        }),
      ),
    );
    expect(results.every((r) => r.order.status === 'FILLED')).toBe(true);
    expect(await prisma.position.count()).toBe(40);
  }, 30_000);
});
