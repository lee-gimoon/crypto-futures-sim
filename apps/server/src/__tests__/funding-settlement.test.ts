import { execSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { WebSocketServer } from 'ws';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AuthResponse,
  LedgerResponse,
  ListFundingPaymentsResponse,
  ListPositionsResponse,
  PortfolioResponse,
  SymbolCode,
} from '@crypto-futures-sim/shared';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import { getPrisma } from '../db/prisma.js';
import { FundingMonitor } from '../engine/funding-monitor.js';
import { UserLock } from '../engine/user-lock.js';
import { MarketHub } from '../market/market-hub.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..', '..');

let userCounter = 0;

async function registerUser(
  app: FastifyInstance,
  prefix: string,
): Promise<{ cookie: string; userId: string }> {
  userCounter += 1;
  const email = `${prefix}_${userCounter}_${Date.now()}@test.local`;
  const nickname = `${prefix}_${userCounter}`.slice(0, 20);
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

describe('Funding Fee Settlement Engine, Routes & Live Rollover', () => {
  const dbPath = path.join(
    os.tmpdir(),
    `cfs-funding-test-${process.pid}-${Date.now()}.db`,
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

  it('settles positive & negative funding rates accurately for LONG and SHORT, enforces idempotency, and separates totalFundingFee from realizedPnl', async () => {
    const longUser = await registerUser(app, 'fnd_long');
    const shortUser = await registerUser(app, 'fnd_short');

    // Open 0.1 BTCUSDT LONG (ISOLATED 10x @ 95,000 -> notional 9,500)
    const openLong = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie: longUser.cookie },
      payload: {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
      },
    });
    expect(openLong.statusCode).toBe(201);

    // Open 0.1 BTCUSDT SHORT (CROSS 10x @ 95,000 -> notional 9,500)
    const openShort = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie: shortUser.cookie },
      payload: {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'CROSS',
        leverage: 10,
        quantity: 0.1,
      },
    });
    expect(openShort.statusCode).toBe(201);

    const longBefore = (await prisma.user.findUnique({ where: { id: longUser.userId } }))!
      .walletBalance;
    const shortBefore = (await prisma.user.findUnique({ where: { id: shortUser.userId } }))!
      .walletBalance;

    // Update mock funding rate via test control endpoint
    const rateRes = await app.inject({
      method: 'POST',
      url: '/api/test/funding-rate',
      payload: { symbol: 'BTCUSDT', fundingRate: 0.001 },
    });
    expect(rateRes.statusCode).toBe(200);
    expect(app.services.marketHub.getTicker('BTCUSDT').fundingRate).toBe(0.001);

    const slot1 = Date.now() + 5_000;
    const settle1 = await app.inject({
      method: 'POST',
      url: '/api/test/funding',
      payload: { symbol: 'BTCUSDT', fundingTime: slot1 },
    });
    expect(settle1.statusCode).toBe(200);
    const settle1Body = settle1.json<{ settledCount: number; liquidatedCount: number }>();
    expect(settle1Body.settledCount).toBe(2);
    expect(settle1Body.liquidatedCount).toBe(0);

    // Idempotency: re-triggering exact same fundingTime settles 0 records
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/test/funding',
      payload: { symbol: 'BTCUSDT', fundingTime: slot1 },
    });
    expect(dupRes.statusCode).toBe(200);
    expect(dupRes.json<{ settledCount: number }>().settledCount).toBe(0);

    // Positive rate 0.001 on 9,500 notional => LONG pays -9.5, SHORT receives +9.5
    const longAfter1 = (await prisma.user.findUnique({ where: { id: longUser.userId } }))!
      .walletBalance;
    const shortAfter1 = (await prisma.user.findUnique({ where: { id: shortUser.userId } }))!
      .walletBalance;
    expect(longAfter1).toBeCloseTo(longBefore - 9.5, 4);
    expect(shortAfter1).toBeCloseTo(shortBefore + 9.5, 4);

    // Isolated margin remains unchanged because availableBalance covered -9.5
    const longPos1 = await prisma.position.findUnique({
      where: { userId_symbol: { userId: longUser.userId, symbol: 'BTCUSDT' } },
    });
    expect(longPos1?.isolatedMargin).toBeCloseTo(950, 4);

    // Second slot with negative rate -0.0005 => LONG receives +4.75, SHORT pays -4.75
    const slot2 = slot1 + 60_000;
    const settle2 = await app.inject({
      method: 'POST',
      url: '/api/test/funding',
      payload: { symbol: 'BTCUSDT', fundingRate: -0.0005, fundingTime: slot2 },
    });
    expect(settle2.statusCode).toBe(200);
    expect(settle2.json<{ settledCount: number }>().settledCount).toBe(2);

    // Zero funding rate is skipped cleanly
    const slotZero = slot2 + 60_000;
    const settleZero = await app.inject({
      method: 'POST',
      url: '/api/test/funding',
      payload: { symbol: 'BTCUSDT', fundingRate: 0, fundingTime: slotZero },
    });
    expect(settleZero.json<{ settledCount: number }>().settledCount).toBe(0);

    // Position opened AFTER fundingTime is NOT charged
    const pastSlot = Date.now() - 60_000;
    const settlePast = await app.inject({
      method: 'POST',
      url: '/api/test/funding',
      payload: { symbol: 'BTCUSDT', fundingRate: 0.001, fundingTime: pastSlot },
    });
    expect(settlePast.json<{ settledCount: number }>().settledCount).toBe(0);

    // Check REST GET /api/account/funding and Portfolio stats separation
    const fundingRes = await app.inject({
      method: 'GET',
      url: '/api/account/funding?symbol=BTCUSDT',
      headers: { cookie: longUser.cookie },
    });
    expect(fundingRes.statusCode).toBe(200);
    const fundingBody = fundingRes.json<ListFundingPaymentsResponse>();
    expect(fundingBody.payments).toHaveLength(2);
    expect(fundingBody.payments[0]?.amount).toBeCloseTo(4.75, 4);
    expect(fundingBody.payments[1]?.amount).toBeCloseTo(-9.5, 4);

    const portfolioRes = await app.inject({
      method: 'GET',
      url: '/api/account/portfolio',
      headers: { cookie: longUser.cookie },
    });
    expect(portfolioRes.statusCode).toBe(200);
    const portfolio = portfolioRes.json<PortfolioResponse>().portfolio;
    expect(portfolio.totalRealizedPnl).toBe(0);
    expect(portfolio.totalFundingFee).toBeCloseTo(-4.75, 4);
    expect(portfolio.equityCurve.length).toBeGreaterThanOrEqual(4);

    const ledgerRes = await app.inject({
      method: 'GET',
      url: '/api/account/ledger',
      headers: { cookie: longUser.cookie },
    });
    expect(ledgerRes.statusCode).toBe(200);
    const fundingLedger = ledgerRes
      .json<LedgerResponse>()
      .entries.filter((e) => e.type === 'FUNDING_FEE');
    expect(fundingLedger).toHaveLength(2);

    // Account reset scopes GET /api/account/funding and totalFundingFee to post-reset round,
    // while GET /api/account/ledger retains full audit history
    const resetRes = await app.inject({
      method: 'POST',
      url: '/api/account/reset',
      headers: { cookie: longUser.cookie },
    });
    expect(resetRes.statusCode).toBe(200);

    const postResetFunding = await app.inject({
      method: 'GET',
      url: '/api/account/funding',
      headers: { cookie: longUser.cookie },
    });
    expect(postResetFunding.json<ListFundingPaymentsResponse>().payments).toHaveLength(0);

    const postResetPortfolio = await app.inject({
      method: 'GET',
      url: '/api/account/portfolio',
      headers: { cookie: longUser.cookie },
    });
    expect(
      postResetPortfolio.json<PortfolioResponse>().portfolio.totalFundingFee,
    ).toBe(0);

    const postResetLedger = await app.inject({
      method: 'GET',
      url: '/api/account/ledger',
      headers: { cookie: longUser.cookie },
    });
    expect(
      postResetLedger
        .json<LedgerResponse>()
        .entries.filter((e) => e.type === 'FUNDING_FEE'),
    ).toHaveLength(2);
  });

  it('deducts ISOLATED shortfall from isolatedMargin and triggers immediate liquidation when margin falls below MMR while preserving other isolated positions', async () => {
    const { cookie, userId } = await registerUser(app, 'fnd_iso');

    // Open safe ISOLATED ETHUSDT position (10x, 1 ETH @ 3,400 -> IM = 340 USDT)
    const openEth = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'ETHUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 1,
      },
    });
    expect(openEth.statusCode).toBe(201);

    // Open near-max ISOLATED BTCUSDT position (100x, 9.6 BTC @ 95,000 -> notional 912,000, IM 9,120, fee 456 -> avail ~82.3)
    const openBtc = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 100,
        quantity: 9.6,
      },
    });
    expect(openBtc.statusCode).toBe(201);

    const posBefore = await prisma.position.findUnique({
      where: { userId_symbol: { userId, symbol: 'BTCUSDT' } },
    });
    expect(posBefore).not.toBeNull();
    const initialIsoMargin = posBefore!.isolatedMargin;

    // 1. Moderate funding fee (rate 0.0005 -> cost = 456 USDT > available ~82.3)
    // Should exhaust availableBalance and pull ~373.7 from BTC isolatedMargin without liquidating yet
    const slot1 = Date.now() + 5_000;
    const partialRes = await app.inject({
      method: 'POST',
      url: '/api/test/funding',
      payload: { symbol: 'BTCUSDT', fundingRate: 0.0005, fundingTime: slot1 },
    });
    expect(partialRes.statusCode).toBe(200);
    expect(partialRes.json<{ liquidatedCount: number }>().liquidatedCount).toBe(0);

    const posMid = await prisma.position.findUnique({
      where: { userId_symbol: { userId, symbol: 'BTCUSDT' } },
    });
    expect(posMid).not.toBeNull();
    expect(posMid!.isolatedMargin).toBeLessThan(initialIsoMargin);

    const paymentsAfter1 = (
      await app.inject({
        method: 'GET',
        url: '/api/account/funding?symbol=BTCUSDT',
        headers: { cookie },
      })
    ).json<ListFundingPaymentsResponse>().payments;
    expect(paymentsAfter1[0]?.isolatedMarginDelta).toBeLessThan(0);

    // 2. Heavy funding fee (rate 0.008 -> cost = 7,296 USDT) drops isolatedMargin below MMR (3,648) -> immediate ISOLATED liquidation!
    const slot2 = slot1 + 60_000;
    const liqRes = await app.inject({
      method: 'POST',
      url: '/api/test/funding',
      payload: { symbol: 'BTCUSDT', fundingRate: 0.008, fundingTime: slot2 },
    });
    expect(liqRes.statusCode).toBe(200);
    expect(liqRes.json<{ liquidatedCount: number }>().liquidatedCount).toBe(1);

    // BTCUSDT liquidated, ETHUSDT isolated position strictly preserved
    const positions = (
      await app.inject({
        method: 'GET',
        url: '/api/positions',
        headers: { cookie },
      })
    ).json<ListPositionsResponse>().positions;
    expect(positions.map((p) => p.symbol)).toEqual(['ETHUSDT']);
    expect(positions[0]?.isolatedMargin).toBeCloseTo(340, 4);

    // Wallet balance invariant: walletBalance >= remaining isolatedUsed (340)
    const userAfter = await prisma.user.findUnique({ where: { id: userId } });
    expect(userAfter!.walletBalance).toBeGreaterThanOrEqual(340 - 1e-6);
  });

  it('orders funding credits (+) before debits (-) across multiple positions and triggers CROSS liquidation when cross equity falls below MM', async () => {
    const { cookie, userId } = await registerUser(app, 'fnd_multi');

    // Open BTCUSDT SHORT (CROSS 100x, 5 BTC @ 95,000 -> notional 475,000, IM 4,750, fee 237.5)
    // and ETHUSDT LONG (CROSS 100x, 100 ETH @ 3,400 -> notional 340,000, IM 3,400, fee 170)
    // Total Cross MM = 1,900 + 1,700 = 3,600; walletBalance after fees = 9,592.5
    const openBtc = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'CROSS',
        leverage: 100,
        quantity: 5,
      },
    });
    expect(openBtc.statusCode).toBe(201);

    const openEth = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'ETHUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'CROSS',
        leverage: 100,
        quantity: 100,
      },
    });
    expect(openEth.statusCode).toBe(201);

    // Multi-symbol funding with negative rate -0.05:
    // ETH LONG receives +17,000 FIRST, then BTC SHORT pays -23,750 -> wallet 2,842.5 <= 3,600 MM -> triggers CROSS liquidation!
    const res = await app.inject({
      method: 'POST',
      url: '/api/test/funding',
      payload: { fundingRate: -0.05, fundingTime: Date.now() + 5_000 },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      settledCount: number;
      liquidatedCount: number;
      payments: Array<{ symbol: SymbolCode; amount: number }>;
    }>();
    expect(body.settledCount).toBe(2);
    // Credit (ETHUSDT +17,000) must be processed before debit (BTCUSDT -23,750)
    expect(body.payments[0]?.symbol).toBe('ETHUSDT');
    expect(body.payments[0]?.amount).toBeGreaterThan(0);
    expect(body.payments[1]?.symbol).toBe('BTCUSDT');
    expect(body.payments[1]?.amount).toBeLessThan(0);
    expect(body.liquidatedCount).toBe(2);

    const remainingPositions = await prisma.position.findMany({ where: { userId } });
    expect(remainingPositions).toHaveLength(0);
  });

  it('settles on Binance live markPrice nextFundingTime rollover using pre-rollover fundingRate and skips stale offline gaps', async () => {
    const restServer = http.createServer((req, res) => {
      const url = req.url ?? '';
      res.setHeader('Content-Type', 'application/json');
      if (url.startsWith('/fapi/v1/ticker/24hr')) {
        res.end(
          JSON.stringify([
            {
              symbol: 'BTCUSDT',
              lastPrice: '95000',
              priceChange: '0',
              priceChangePercent: '0',
              highPrice: '96000',
              lowPrice: '94000',
              volume: '100',
              quoteVolume: '9500000',
              closeTime: Date.now(),
            },
          ]),
        );
        return;
      }
      if (url.startsWith('/fapi/v1/premiumIndex')) {
        res.end(
          JSON.stringify([
            {
              symbol: 'BTCUSDT',
              markPrice: '95000',
              indexPrice: '95000',
              lastFundingRate: '0.002',
              nextFundingTime: Date.now() + 2_000,
              time: Date.now(),
            },
          ]),
        );
        return;
      }
      if (url.startsWith('/fapi/v1/depth')) {
        res.end(JSON.stringify({ bids: [['94999', '1']], asks: [['95001', '1']], E: Date.now() }));
        return;
      }
      if (url.startsWith('/fapi/v1/trades')) {
        res.end(JSON.stringify([]));
        return;
      }
      if (url.startsWith('/fapi/v1/klines')) {
        res.end(JSON.stringify([]));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });

    await new Promise<void>((resolve) => restServer.listen(0, '127.0.0.1', resolve));
    const restAddr = restServer.address();
    const restPort = typeof restAddr === 'object' && restAddr ? restAddr.port : 0;

    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => wss.once('listening', resolve));
    const wsAddr = wss.address();
    const wsPort = typeof wsAddr === 'object' && wsAddr ? wsAddr.port : 0;

    const hub = new MarketHub({
      mode: 'live',
      binanceOptions: {
        restBaseUrl: `http://127.0.0.1:${restPort}`,
        wsBaseUrl: `ws://127.0.0.1:${wsPort}/market/stream?streams=`,
        publicWsBaseUrl: `ws://127.0.0.1:${wsPort}/public/stream?streams=`,
      },
    });

    const userLock = new UserLock();
    const monitor = new FundingMonitor({
      prisma,
      marketHub: hub,
      userLock,
      checkIntervalMs: 60_000,
    });

    try {
      await hub.start();
      monitor.start();

      // Seed a user with an open BTCUSDT LONG position opened well before rollover
      const user = await prisma.user.create({
        data: {
          email: `live_roll_${Date.now()}@test.local`,
          nickname: `live_roll_${Date.now()}`.slice(0, 20),
          passwordHash: 'hash',
          walletBalance: 10_000,
        },
      });
      await prisma.position.create({
        data: {
          userId: user.id,
          symbol: 'BTCUSDT',
          side: 'LONG',
          marginMode: 'CROSS',
          leverage: 10,
          quantity: 0.1,
          entryPrice: 95_000,
          isolatedMargin: 0,
          openedAt: new Date(Date.now() - 10_000),
        },
      });

      const liveFundingTime = hub.getTicker('BTCUSDT').nextFundingTime;
      const client = [...wss.clients][0]!;

      // Tick 1: pre-rollover confirmed rate = 0.0025 at T = liveFundingTime
      client.send(
        JSON.stringify({
          stream: 'btcusdt@markPrice@1s',
          data: {
            e: 'markPriceUpdate',
            E: liveFundingTime - 1_000,
            s: 'BTCUSDT',
            p: '95000',
            P: '95000',
            r: '0.0025',
            T: liveFundingTime,
          },
        }),
      );

      // Tick 2: exact rollover to next 8h period with new rate 0.0001 -> must settle using PRE-rollover 0.0025!
      const nextPeriod = liveFundingTime + 8 * 60 * 60 * 1000;
      client.send(
        JSON.stringify({
          stream: 'btcusdt@markPrice@1s',
          data: {
            e: 'markPriceUpdate',
            E: liveFundingTime + 500,
            s: 'BTCUSDT',
            p: '95000',
            P: '95000',
            r: '0.0001',
            T: nextPeriod,
          },
        }),
      );

      // Tick 3: stale jump (2 hours after nextPeriod) simulating offline gap -> must NOT settle
      client.send(
        JSON.stringify({
          stream: 'btcusdt@markPrice@1s',
          data: {
            e: 'markPriceUpdate',
            E: nextPeriod + 2 * 60 * 60 * 1000,
            s: 'BTCUSDT',
            p: '95000',
            P: '95000',
            r: '0.005',
            T: nextPeriod + 8 * 60 * 60 * 1000,
          },
        }),
      );

      // Wait briefly for WS processing + async settlement
      await new Promise((r) => setTimeout(r, 150));
      await monitor.waitForPending();

      const payments = await prisma.fundingPayment.findMany({
        where: { userId: user.id },
      });
      expect(payments).toHaveLength(1);
      expect(payments[0]?.fundingRate).toBe(0.0025);
      // -(95,000 * 0.1 * 0.0025) = -23.75 USDT
      expect(payments[0]?.amount).toBeCloseTo(-23.75, 4);
    } finally {
      monitor.stop();
      await monitor.waitForPending();
      await hub.stop();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => restServer.close(() => resolve()));
    }
  });

  describe('per-user failure isolation', () => {
    const fundingTime = Date.now();
    let hub: MarketHub;
    let userLock: UserLock;
    let monitor: FundingMonitor;
    let failuresLeft: number;
    let brokenUserId: string | null;

    beforeEach(async () => {
      hub = new MarketHub({ mode: 'mock', mockOptions: { autoTick: false } });
      await hub.start();
      userLock = new UserLock();
      brokenUserId = null;
      // Fail whichever user is settled first, `failuresLeft` times
      const realWithLock = userLock.withLock.bind(userLock);
      vi.spyOn(userLock, 'withLock').mockImplementation((userId, action) => {
        brokenUserId ??= userId;
        if (userId === brokenUserId && failuresLeft > 0) {
          failuresLeft -= 1;
          return Promise.reject(new Error('boom'));
        }
        return realWithLock(userId, action);
      });
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      monitor = new FundingMonitor({
        prisma,
        marketHub: hub,
        userLock,
        checkIntervalMs: 60_000,
        retryBaseDelayMs: 20,
      });
      monitor.start();

      for (const name of ['a', 'b', 'c']) {
        const user = await prisma.user.create({
          data: {
            email: `isolate_${name}@test.local`,
            nickname: `isolate_${name}`,
            passwordHash: 'hash',
            walletBalance: 10_000,
          },
        });
        await prisma.position.create({
          data: {
            userId: user.id,
            symbol: 'BTCUSDT',
            side: 'LONG',
            marginMode: 'CROSS',
            leverage: 10,
            quantity: 0.1,
            entryPrice: 95_000,
            isolatedMargin: 0,
            openedAt: new Date(fundingTime - 10_000),
          },
        });
      }
    });

    afterEach(async () => {
      monitor.stop();
      await monitor.waitForPending().catch(() => undefined);
      await hub.stop();
      vi.restoreAllMocks();
    });

    const emitFunding = () =>
      hub.emit('funding', {
        symbol: 'BTCUSDT',
        fundingTime,
        fundingRate: 0.001,
        markPrice: 95_000,
      });

    it('settles every other user and retries the failed one exactly once per slot', async () => {
      failuresLeft = 2;
      emitFunding();
      await monitor.waitForPending();

      const payments = await prisma.fundingPayment.findMany();
      expect(payments).toHaveLength(3);
      expect(new Set(payments.map((p) => p.userId)).size).toBe(3);
      const wallets = await prisma.user.findMany({ select: { walletBalance: true } });
      expect(wallets.map((u) => u.walletBalance)).toEqual([9990.5, 9990.5, 9990.5]);
    });

    it('stops promptly while a retry is waiting', async () => {
      failuresLeft = Number.POSITIVE_INFINITY;
      const slow = new FundingMonitor({
        prisma,
        marketHub: hub,
        userLock,
        checkIntervalMs: 60_000,
        retryBaseDelayMs: 60_000,
      });
      monitor.stop();
      slow.start();
      emitFunding();
      const deadline = Date.now() + 3000;
      while ((await prisma.fundingPayment.count()) < 2 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      await new Promise((r) => setTimeout(r, 50));

      const startedAt = Date.now();
      slow.stop();
      await slow.waitForPending().catch(() => undefined);
      expect(Date.now() - startedAt).toBeLessThan(1000);
      expect(await prisma.fundingPayment.count()).toBe(2);
    });

    it('reports failures from the manual trigger after settling the other users', async () => {
      failuresLeft = 1;
      await expect(
        monitor.settleFundingNow({ symbol: 'BTCUSDT', fundingRate: 0.001, fundingTime }),
      ).rejects.toThrow('Funding settlement failed for 1 user(s)');
      expect(await prisma.fundingPayment.count()).toBe(2);
    });
  });
});
