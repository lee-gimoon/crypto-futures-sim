import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  AdjustPositionMarginResponse,
  AuthResponse,
  ClosePositionResponse,
  CreateOrderResponse,
  LedgerResponse,
  ListOrdersResponse,
  ListPositionsResponse,
  UpdatePreferenceResponse,
} from '@crypto-futures-sim/shared';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import { getPrisma } from '../db/prisma.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..', '..');

let seq = 0;

async function registerUser(
  app: FastifyInstance,
  prefix: string,
): Promise<{ cookie: string; userId: string }> {
  seq += 1;
  const email = `${prefix}_${seq}_${Date.now()}@test.local`;
  const nickname = `${prefix}_${seq}`.slice(0, 20);
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { email, password: 'Password123!', nickname },
  });
  expect(res.statusCode).toBe(201);
  const setCookie = res.headers['set-cookie'];
  const rawCookie = Array.isArray(setCookie) ? setCookie[0]! : String(setCookie);
  const cookie = rawCookie.split(';')[0]!;
  const body = res.json<AuthResponse>();
  return { cookie, userId: body.user.id };
}

describe('Position Management APIs (Adjust Isolated Margin, Live Leverage, Partial & Limit Close)', () => {
  const dbPath = path.join(
    os.tmpdir(),
    `cfs-pos-mgmt-${process.pid}-${Date.now()}.db`,
  );
  const dbUrl = `file:${dbPath}`;
  let prisma: PrismaClient;
  let app: FastifyInstance;

  beforeAll(async () => {
    execSync('npx prisma db push --skip-generate', {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: dbUrl },
      stdio: 'pipe',
    });
    prisma = getPrisma(dbUrl);
    app = await buildApp({
      config: loadConfig({
        ...process.env,
        JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars',
        MARKET_MODE: 'mock',
        MOCK_AUTO_TICK: 'false',
        ENABLE_TEST_CONTROLS: 'true',
        DATABASE_URL: dbUrl,
        NODE_ENV: 'test',
      }),
      logger: false,
      prisma,
    });
  }, 30_000);

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      fs.rmSync(`${dbPath}${suffix}`, { force: true });
    }
  });

  beforeEach(async () => {
    await app.inject({ method: 'POST', url: '/api/test/reset-prices' });
    await prisma.fundingPayment.deleteMany();
    await prisma.ledgerEntry.deleteMany();
    await prisma.trade.deleteMany();
    await prisma.order.deleteMany();
    await prisma.position.deleteMany();
    await prisma.userSymbolPreference.deleteMany();
    await prisma.user.deleteMany();
  });

  it('adds and removes ISOLATED margin following Binance rules, updates liquidation price without polluting walletBalance/Ledger, and enforces limits', async () => {
    const { cookie } = await registerUser(app, 'iso_mgn');

    // Missing position -> 404 NOT_FOUND
    const missingRes = await app.inject({
      method: 'PATCH',
      url: '/api/positions/BTCUSDT/margin',
      headers: { cookie },
      payload: { action: 'ADD', amount: 100 },
    });
    expect(missingRes.statusCode).toBe(404);

    // Open ISOLATED 10x LONG 0.1 BTC @ 95,000 -> isolatedMargin = 950
    const openRes = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
      },
    });
    expect(openRes.statusCode).toBe(201);
    const openBody = openRes.json<CreateOrderResponse>();
    const initialLiq = openBody.position!.liquidationPrice;
    const initialWallet = openBody.account.walletBalance;
    const initialAvail = openBody.account.availableBalance;

    // Cannot remove margin at entry (excess over requiredIM = 0)
    const removeZeroErr = await app.inject({
      method: 'PATCH',
      url: '/api/positions/BTCUSDT/margin',
      headers: { cookie },
      payload: { action: 'REMOVE', amount: 10 },
    });
    expect(removeZeroErr.statusCode).toBe(400);
    expect(removeZeroErr.json<{ error: { code: string } }>().error.code).toBe(
      'INSUFFICIENT_MARGIN',
    );

    // Add +500 USDT margin -> isolatedMargin becomes 1,450, liqPrice drops, walletBalance unchanged
    const addRes = await app.inject({
      method: 'PATCH',
      url: '/api/positions/BTCUSDT/margin',
      headers: { cookie },
      payload: { action: 'ADD', amount: 500 },
    });
    expect(addRes.statusCode).toBe(200);
    const addBody = addRes.json<AdjustPositionMarginResponse>();
    expect(addBody.position.isolatedMargin).toBeCloseTo(1_450, 4);
    expect(addBody.position.liquidationPrice).toBeLessThan(initialLiq);
    expect(addBody.account.walletBalance).toBeCloseTo(initialWallet, 4);
    expect(addBody.account.availableBalance).toBeCloseTo(initialAvail - 500, 4);

    // Drop markPrice to 93,000 -> uPnL = -200 -> maxRemovable = 500 - 200 = 300
    await app.inject({
      method: 'POST',
      url: '/api/test/price',
      payload: { symbol: 'BTCUSDT', price: 93_000 },
    });

    const overRemove = await app.inject({
      method: 'PATCH',
      url: '/api/positions/BTCUSDT/margin',
      headers: { cookie },
      payload: { action: 'REMOVE', amount: 350 },
    });
    expect(overRemove.statusCode).toBe(400);
    expect(overRemove.json<{ error: { code: string } }>().error.code).toBe(
      'INSUFFICIENT_MARGIN',
    );

    const okRemove = await app.inject({
      method: 'PATCH',
      url: '/api/positions/BTCUSDT/margin',
      headers: { cookie },
      payload: { action: 'REMOVE', amount: 250 },
    });
    expect(okRemove.statusCode).toBe(200);
    const remBody = okRemove.json<AdjustPositionMarginResponse>();
    expect(remBody.position.isolatedMargin).toBeCloseTo(1_200, 4);
    expect(remBody.account.walletBalance).toBeCloseTo(initialWallet, 4);

    // Over-adding above availableBalance -> 400 INSUFFICIENT_MARGIN
    const overAdd = await app.inject({
      method: 'PATCH',
      url: '/api/positions/BTCUSDT/margin',
      headers: { cookie },
      payload: { action: 'ADD', amount: 99_999 },
    });
    expect(overAdd.statusCode).toBe(400);
    expect(overAdd.json<{ error: { code: string } }>().error.code).toBe(
      'INSUFFICIENT_MARGIN',
    );

    // Verify ledger only contains INITIAL_SEED and entry FEE (no fake entries)
    const ledger = (
      await app.inject({
        method: 'GET',
        url: '/api/account/ledger',
        headers: { cookie },
      })
    ).json<LedgerResponse>().entries;
    expect(ledger.map((e) => e.type)).toEqual(['FEE', 'INITIAL_SEED']);

    // CROSS position rejects isolated margin adjustment with 400 INVALID_ORDER
    await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'ETHUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'CROSS',
        leverage: 10,
        quantity: 0.5,
      },
    });
    const crossErr = await app.inject({
      method: 'PATCH',
      url: '/api/positions/ETHUSDT/margin',
      headers: { cookie },
      payload: { action: 'ADD', amount: 100 },
    });
    expect(crossErr.statusCode).toBe(400);
    expect(crossErr.json<{ error: { code: string } }>().error.code).toBe(
      'INVALID_ORDER',
    );
  });

  it('supports live leverage adjustment on ISOLATED/CROSS positions + open LIMIT lock recalculation + manual withdrawal of unlocked excess margin', async () => {
    const { cookie } = await registerUser(app, 'live_lev');

    // Open ISOLATED 10x LONG 0.2 BTC @ 95,000 (IM = 1,900) with TP/SL
    const openBtc = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.2,
        takeProfitPrice: 100_000,
        stopLossPrice: 90_000,
      },
    });
    expect(openBtc.statusCode).toBe(201);

    // Place a resting non-reduceOnly LIMIT BUY order on BTCUSDT @ 90,000 for 0.1 BTC
    const openLimit = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'LIMIT',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
        price: 90_000,
      },
    });
    expect(openLimit.statusCode).toBe(201);
    const limOrderId = openLimit.json<CreateOrderResponse>().order.id;
    const oldLocked = openLimit.json<CreateOrderResponse>().order.lockedMargin;

    // 1. Raise ISOLATED leverage 10x -> 20x:
    //    - isolatedMargin preserved at 1,900
    //    - open LIMIT lockedMargin recalculated lower
    //    - TP/SL orders keep lockedMargin = 0 and sync leverage = 20
    const raiseRes = await app.inject({
      method: 'PATCH',
      url: '/api/account/preferences',
      headers: { cookie },
      payload: { symbol: 'BTCUSDT', leverage: 20 },
    });
    expect(raiseRes.statusCode).toBe(200);
    const raiseBody = raiseRes.json<UpdatePreferenceResponse>();
    expect(raiseBody.position?.leverage).toBe(20);
    expect(raiseBody.position?.isolatedMargin).toBeCloseTo(1_900, 4);
    const updatedLim = raiseBody.openOrders?.find((o) => o.id === limOrderId);
    expect(updatedLim?.leverage).toBe(20);
    expect(updatedLim?.lockedMargin).toBeLessThan(oldLocked);
    const tpOrder = raiseBody.openOrders?.find((o) => o.type === 'TAKE_PROFIT_MARKET');
    expect(tpOrder?.leverage).toBe(20);
    expect(tpOrder?.lockedMargin).toBe(0);

    // 2. Raising leverage unlocked 950 USDT excess (1,900 - 950) -> user can now REMOVE 950!
    const removeUnlocked = await app.inject({
      method: 'PATCH',
      url: '/api/positions/BTCUSDT/margin',
      headers: { cookie },
      payload: { action: 'REMOVE', amount: 950 },
    });
    expect(removeUnlocked.statusCode).toBe(200);
    expect(
      removeUnlocked.json<AdjustPositionMarginResponse>().position.isolatedMargin,
    ).toBeCloseTo(950, 4);

    // 3. Lowering leverage too far (20x -> 1x requires 19,000 + 9,000 > balance) -> 400 INSUFFICIENT_MARGIN
    const tooLow = await app.inject({
      method: 'PATCH',
      url: '/api/account/preferences',
      headers: { cookie },
      payload: { symbol: 'BTCUSDT', leverage: 1 },
    });
    expect(tooLow.statusCode).toBe(400);
    expect(tooLow.json<{ error: { code: string } }>().error.code).toBe(
      'INSUFFICIENT_MARGIN',
    );

    // 4. Lowering leverage within budget (20x -> 5x -> requiredIM = 3,800) tops up isolatedMargin
    const lowerRes = await app.inject({
      method: 'PATCH',
      url: '/api/account/preferences',
      headers: { cookie },
      payload: { symbol: 'BTCUSDT', leverage: 5 },
    });
    expect(lowerRes.statusCode).toBe(200);
    const lowerBody = lowerRes.json<UpdatePreferenceResponse>();
    expect(lowerBody.position?.leverage).toBe(5);
    expect(lowerBody.position?.isolatedMargin).toBeCloseTo(3_800, 4);

    // 5. CROSS leverage adjustment frees/consumes crossInitialMargin
    const openCross = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'ETHUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'CROSS',
        leverage: 10,
        quantity: 1,
      },
    });
    expect(openCross.statusCode).toBe(201);
    const availBeforeCrossRaise =
      openCross.json<CreateOrderResponse>().account.availableBalance;

    const raiseCross = await app.inject({
      method: 'PATCH',
      url: '/api/account/preferences',
      headers: { cookie },
      payload: { symbol: 'ETHUSDT', leverage: 20 },
    });
    expect(raiseCross.statusCode).toBe(200);
    const crossBody = raiseCross.json<UpdatePreferenceResponse>();
    expect(crossBody.position?.leverage).toBe(20);
    expect(crossBody.account!.availableBalance).toBeCloseTo(
      availBeforeCrossRaise + 170,
      2,
    );
  });

  it('supports partial market close and resting reduceOnly limit close filled by markPrice tick', async () => {
    const { cookie } = await registerUser(app, 'part_cls');

    // Open 0.2 BTCUSDT LONG @ 95,000
    const openRes = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.2,
      },
    });
    expect(openRes.statusCode).toBe(201);

    // 1. Partial market close 25% (0.05 BTC)
    const partialClose = await app.inject({
      method: 'POST',
      url: '/api/positions/BTCUSDT/close',
      headers: { cookie },
      payload: { quantity: 0.05 },
    });
    expect(partialClose.statusCode).toBe(200);
    const partialBody = partialClose.json<ClosePositionResponse>();
    expect(partialBody.position?.quantity).toBeCloseTo(0.15, 6);
    expect(partialBody.trade.action).toBe('PARTIAL_CLOSE');

    // 2. Resting reduceOnly LIMIT close for remaining 0.15 BTC @ 96,500
    const limitClose = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'LIMIT',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.15,
        price: 96_500,
        reduceOnly: true,
      },
    });
    expect(limitClose.statusCode).toBe(201);
    expect(limitClose.json<CreateOrderResponse>().order.status).toBe('OPEN');
    expect(limitClose.json<CreateOrderResponse>().order.lockedMargin).toBe(0);

    const openOrders = (
      await app.inject({
        method: 'GET',
        url: '/api/orders?status=OPEN',
        headers: { cookie },
      })
    ).json<ListOrdersResponse>().orders;
    expect(openOrders).toHaveLength(1);

    // 3. Price rallies to 96,500 -> resting reduceOnly LIMIT auto-fills at Maker fee and closes position
    await app.inject({
      method: 'POST',
      url: '/api/test/price',
      payload: { symbol: 'BTCUSDT', price: 96_500 },
    });

    const positionsAfter = (
      await app.inject({
        method: 'GET',
        url: '/api/positions',
        headers: { cookie },
      })
    ).json<ListPositionsResponse>().positions;
    expect(positionsAfter).toHaveLength(0);
  });
});
