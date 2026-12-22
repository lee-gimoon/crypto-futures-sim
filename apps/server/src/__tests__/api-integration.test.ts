import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { ZodError } from 'zod';
import type {
  AccountSummaryResponse,
  ApiErrorResponse,
  AuthResponse,
  CancelAllOrdersResponse,
  CancelOrderResponse,
  ClosePositionResponse,
  CreateOrderResponse,
  HealthResponse,
  LeaderboardResponse,
  LedgerResponse,
  ListOrdersResponse,
  ListPositionsResponse,
  ListTradesResponse,
  MarketKlinesResponse,
  MarketOrderBookResponse,
  MarketSymbolsResponse,
  MarketTradesResponse,
  PortfolioResponse,
  PreferencesResponse,
  ResetAccountResponse,
  UpdatePreferenceResponse,
  UpdateTpSlResponse,
  WsServerMessage,
} from '@crypto-futures-sim/shared';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import { getPrisma } from '../db/prisma.js';
import { queryLeaderboard } from '../engine/account-queries.js';
import { MarketHub } from '../market/market-hub.js';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..', '..');

function extractCfsCookie(setCookieHeader: string | string[] | undefined): string {
  const arr = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const raw of arr) {
    const first = raw.split(';')[0]?.trim();
    if (first && first.startsWith('cfs_token=')) {
      return first;
    }
  }
  throw new Error('cfs_token cookie not found in response');
}

async function connectWs(
  app: FastifyInstance,
  cookie?: string,
): Promise<{
  ws: WebSocket;
  messages: WsServerMessage[];
  waitForMessage: (
    predicate: (m: WsServerMessage) => boolean,
    timeoutMs?: number,
  ) => Promise<WsServerMessage>;
}> {
  const messages: WsServerMessage[] = [];
  const waiters: Array<{
    predicate: (m: WsServerMessage) => boolean;
    resolve: (m: WsServerMessage) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  const waitForMessage = (
    predicate: (m: WsServerMessage) => boolean,
    timeoutMs = 3000,
  ): Promise<WsServerMessage> => {
    const existing = messages.find(predicate);
    if (existing) {
      return Promise.resolve(existing);
    }
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        rej(new Error('Timed out waiting for WS message'));
      }, timeoutMs);
      waiters.push({ predicate, resolve: res, reject: rej, timer });
    });
  };

  const ws = await app.injectWS(
    '/ws',
    cookie ? { headers: { cookie } } : undefined,
    {
      onInit: (clientSocket) => {
        clientSocket.on('message', (raw) => {
          const parsed = JSON.parse(raw.toString()) as WsServerMessage;
          messages.push(parsed);
          for (let i = waiters.length - 1; i >= 0; i--) {
            const w = waiters[i]!;
            if (w.predicate(parsed)) {
              clearTimeout(w.timer);
              waiters.splice(i, 1);
              w.resolve(parsed);
            }
          }
        });
      },
    },
  );

  return { ws, messages, waitForMessage };
}

describe('API & WebSocket Layer 2 integration tests', () => {
  const dbPath = path.join(
    os.tmpdir(),
    `cfs-api-${process.pid}-${Date.now()}.db`,
  );
  const dbUrl = `file:${dbPath}`;

  let prisma: PrismaClient;
  let marketHub: MarketHub;
  let app: FastifyInstance;

  async function registerUser(
    email: string,
    nickname: string,
    password = 'password123',
  ): Promise<{ cookie: string; body: AuthResponse }> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email, nickname, password },
    });
    expect(res.statusCode).toBe(201);
    const cookie = extractCfsCookie(res.headers['set-cookie']);
    return { cookie, body: res.json<AuthResponse>() };
  }

  beforeAll(async () => {
    const prismaBin = createRequire(import.meta.url).resolve(
      'prisma/build/index.js',
    );
    await execFileAsync(
      process.execPath,
      [prismaBin, 'db', 'push', '--skip-generate'],
      {
        cwd: serverRoot,
        env: { ...process.env, DATABASE_URL: dbUrl },
      },
    );

    prisma = getPrisma(dbUrl);
    marketHub = new MarketHub({
      mode: 'mock',
      mockOptions: { autoTick: false },
    });
    await marketHub.start();

    app = await buildApp({
      config: loadConfig({
        ...process.env,
        JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars',
        MARKET_MODE: 'mock',
        NODE_ENV: 'test',
        DATABASE_URL: dbUrl,
      }),
      logger: false,
      prisma,
      marketHub,
    });
  }, 60_000);

  beforeEach(async () => {
    await prisma.user.deleteMany();
    marketHub.setPrice('BTCUSDT', 95000);
    marketHub.setPrice('ETHUSDT', 3400);
    marketHub.setPrice('SOLUSDT', 210);
    await app.services.liquidationMonitor.waitForPending();
  });

  afterAll(async () => {
    await app.close();
    await marketHub.stop();
    await prisma.$disconnect();
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      fs.rmSync(`${dbPath}${suffix}`, { force: true });
    }
  });

  it('serves /api/health and /api/market/* endpoints with Zod validation', async () => {
    const healthRes = await app.inject({ method: 'GET', url: '/api/health' });
    expect(healthRes.statusCode).toBe(200);
    const health = healthRes.json<HealthResponse>();
    expect(health.ok).toBe(true);
    expect(health.feedSource).toBe('SIMULATED_FALLBACK');
    expect(health.symbols).toEqual(['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);

    const symsRes = await app.inject({
      method: 'GET',
      url: '/api/market/symbols',
    });
    expect(symsRes.statusCode).toBe(200);
    const syms = symsRes.json<MarketSymbolsResponse>();
    expect(syms.symbols).toHaveLength(3);

    const klinesRes = await app.inject({
      method: 'GET',
      url: '/api/market/klines?symbol=BTCUSDT&interval=15m&limit=50',
    });
    expect(klinesRes.statusCode).toBe(200);
    const klines = klinesRes.json<MarketKlinesResponse>();
    expect(klines.candles).toHaveLength(50);
    expect(klines.candles[0]!.time).toBeLessThan(1e12);

    const obRes = await app.inject({
      method: 'GET',
      url: '/api/market/orderbook?symbol=ETHUSDT&limit=10',
    });
    expect(obRes.statusCode).toBe(200);
    const ob = obRes.json<MarketOrderBookResponse>();
    expect(ob.bids).toHaveLength(10);
    expect(ob.asks).toHaveLength(10);

    const tradesRes = await app.inject({
      method: 'GET',
      url: '/api/market/trades?symbol=SOLUSDT&limit=20',
    });
    expect(tradesRes.statusCode).toBe(200);
    const trades = tradesRes.json<MarketTradesResponse>();
    expect(trades.trades).toHaveLength(20);
    expect(trades.trades[0]!.time).toBeGreaterThanOrEqual(trades.trades[1]!.time);

    const badKlines = await app.inject({
      method: 'GET',
      url: '/api/market/klines?symbol=INVALID&interval=15m',
    });
    expect(badKlines.statusCode).toBe(400);
  });

  it('handles register (10,000 USDT + INITIAL_SEED), duplicate 409, login 401/200, Bearer/Cookie me, and logout', async () => {
    const unauthMe = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(unauthMe.statusCode).toBe(401);

    const { cookie, body: reg } = await registerUser('alice@example.com', 'alice');
    expect(reg.user.email).toBe('alice@example.com');
    expect(reg.account.walletBalance).toBe(10_000);

    const ledgerRes = await app.inject({
      method: 'GET',
      url: '/api/account/ledger',
      headers: { cookie },
    });
    expect(ledgerRes.statusCode).toBe(200);
    const ledger = ledgerRes.json<LedgerResponse>();
    expect(ledger.entries[0]?.type).toBe('INITIAL_SEED');
    expect(ledger.entries[0]?.amount).toBe(10_000);

    // Duplicate email and duplicate nickname -> 409 CONFLICT
    const dupEmail = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: 'alice@example.com',
        nickname: 'alice2',
        password: 'password123',
      },
    });
    expect(dupEmail.statusCode).toBe(409);

    const dupNick = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: 'alice2@example.com',
        nickname: 'alice',
        password: 'password123',
      },
    });
    expect(dupNick.statusCode).toBe(409);

    // Wrong password -> 401
    const badLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'alice@example.com', password: 'wrongpassword' },
    });
    expect(badLogin.statusCode).toBe(401);

    // Valid login & Bearer token test
    const okLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'alice@example.com', password: 'password123' },
    });
    expect(okLogin.statusCode).toBe(200);
    const loginCookie = extractCfsCookie(okLogin.headers['set-cookie']);
    const jwtVal = loginCookie.replace('cfs_token=', '');

    const meBearer = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${jwtVal}` },
    });
    expect(meBearer.statusCode).toBe(200);

    // Logout clears cookie
    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: loginCookie },
    });
    expect(logoutRes.statusCode).toBe(200);
    expect(String(logoutRes.headers['set-cookie'])).toContain('cfs_token=;');
  });

  it('manages preferences, 409 POSITION_EXISTS, orders, positions, TP/SL, close, and trades', async () => {
    const { cookie } = await registerUser('trader@example.com', 'trader');

    const prefsRes = await app.inject({
      method: 'GET',
      url: '/api/account/preferences',
      headers: { cookie },
    });
    expect(prefsRes.statusCode).toBe(200);
    expect(prefsRes.json<PreferencesResponse>().preferences).toHaveLength(3);

    const patchPref = await app.inject({
      method: 'PATCH',
      url: '/api/account/preferences',
      headers: { cookie },
      payload: { symbol: 'BTCUSDT', leverage: 20, marginMode: 'ISOLATED' },
    });
    expect(patchPref.statusCode).toBe(200);
    expect(patchPref.json<UpdatePreferenceResponse>().preference.leverage).toBe(20);

    // Create MARKET order
    const openRes = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 20,
        quantity: 0.1,
      },
    });
    expect(openRes.statusCode).toBe(201);
    expect(openRes.json<CreateOrderResponse>().position?.quantity).toBe(0.1);

    // Changing marginMode with open position -> 409 POSITION_EXISTS
    const conflictPref = await app.inject({
      method: 'PATCH',
      url: '/api/account/preferences',
      headers: { cookie },
      payload: { symbol: 'BTCUSDT', marginMode: 'CROSS' },
    });
    expect(conflictPref.statusCode).toBe(409);

    // Update TP/SL (invalid -> 400, valid -> 200, missing symbol -> 404)
    const badTpSl = await app.inject({
      method: 'PATCH',
      url: '/api/positions/BTCUSDT/tpsl',
      headers: { cookie },
      payload: { takeProfitPrice: 90000, stopLossPrice: null },
    });
    expect(badTpSl.statusCode).toBe(400);

    const okTpSl = await app.inject({
      method: 'PATCH',
      url: '/api/positions/BTCUSDT/tpsl',
      headers: { cookie },
      payload: { takeProfitPrice: 98000, stopLossPrice: 92000 },
    });
    expect(okTpSl.statusCode).toBe(200);
    expect(okTpSl.json<UpdateTpSlResponse>().position.takeProfitPrice).toBe(98000);

    const notFoundTpSl = await app.inject({
      method: 'PATCH',
      url: '/api/positions/ETHUSDT/tpsl',
      headers: { cookie },
      payload: { takeProfitPrice: 3600, stopLossPrice: null },
    });
    expect(notFoundTpSl.statusCode).toBe(404);

    // Resting LIMIT orders + list + single cancel + cancel all
    const lim1 = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'ETHUSDT',
        side: 'BUY',
        type: 'LIMIT',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.5,
        price: 3000,
      },
    });
    expect(lim1.statusCode).toBe(201);
    const lim1Id = lim1.json<CreateOrderResponse>().order.id;

    await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'SOLUSDT',
        side: 'BUY',
        type: 'LIMIT',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 1,
        price: 180,
      },
    });

    const openOrdersRes = await app.inject({
      method: 'GET',
      url: '/api/orders?status=OPEN&symbol=ETHUSDT',
      headers: { cookie },
    });
    expect(openOrdersRes.json<ListOrdersResponse>().orders).toHaveLength(1);

    const cancelOne = await app.inject({
      method: 'DELETE',
      url: `/api/orders/${lim1Id}`,
      headers: { cookie },
    });
    expect(cancelOne.statusCode).toBe(200);
    expect(cancelOne.json<CancelOrderResponse>().order.status).toBe('CANCELED');

    const cancelAll = await app.inject({
      method: 'DELETE',
      url: '/api/orders?symbol=SOLUSDT',
      headers: { cookie },
    });
    expect(cancelAll.statusCode).toBe(200);
    expect(cancelAll.json<CancelAllOrdersResponse>().canceledCount).toBe(1);

    // Partial close then full close position
    marketHub.setPrice('BTCUSDT', 96000);
    await app.services.liquidationMonitor.waitForPending();

    const partialClose = await app.inject({
      method: 'POST',
      url: '/api/positions/BTCUSDT/close',
      headers: { cookie },
      payload: { quantity: 0.04 },
    });
    expect(partialClose.statusCode).toBe(200);
    expect(partialClose.json<ClosePositionResponse>().position?.quantity).toBe(0.06);

    const fullClose = await app.inject({
      method: 'POST',
      url: '/api/positions/BTCUSDT/close',
      headers: { cookie },
      payload: {},
    });
    expect(fullClose.statusCode).toBe(200);
    expect(fullClose.json<ClosePositionResponse>().position).toBeNull();

    const posList = await app.inject({
      method: 'GET',
      url: '/api/positions',
      headers: { cookie },
    });
    expect(posList.json<ListPositionsResponse>().positions).toHaveLength(0);

    const histOrders = await app.inject({
      method: 'GET',
      url: '/api/orders?status=HISTORY',
      headers: { cookie },
    });
    expect(histOrders.json<ListOrdersResponse>().orders.length).toBeGreaterThanOrEqual(4);

    const tradesList = await app.inject({
      method: 'GET',
      url: '/api/trades',
      headers: { cookie },
    });
    expect(tradesList.json<ListTradesResponse>().trades).toHaveLength(3);
  });

  it('computes portfolio stats, live leaderboard rankings, and account reset accurately', async () => {
    const u1 = await registerUser('winner@example.com', 'winner');
    const u2 = await registerUser('holder@example.com', 'holder');

    // Winner: 1 winning trade (+200) and 1 losing trade (-100)
    await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie: u1.cookie },
      payload: {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
      },
    });
    marketHub.setPrice('BTCUSDT', 97000);
    await app.services.liquidationMonitor.waitForPending();
    await app.inject({
      method: 'POST',
      url: '/api/positions/BTCUSDT/close',
      headers: { cookie: u1.cookie },
      payload: {},
    });

    await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie: u1.cookie },
      payload: {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
      },
    });
    marketHub.setPrice('BTCUSDT', 96000);
    await app.services.liquidationMonitor.waitForPending();
    await app.inject({
      method: 'POST',
      url: '/api/positions/BTCUSDT/close',
      headers: { cookie: u1.cookie },
      payload: {},
    });

    const portRes = await app.inject({
      method: 'GET',
      url: '/api/account/portfolio',
      headers: { cookie: u1.cookie },
    });
    expect(portRes.statusCode).toBe(200);
    const pf = portRes.json<PortfolioResponse>().portfolio;
    expect(pf.closingTrades).toBe(2);
    expect(pf.winCount).toBe(1);
    expect(pf.lossCount).toBe(1);
    expect(pf.winRate).toBe(50);
    expect(pf.profitFactor).toBe(2);
    expect(pf.totalRealizedPnl).toBe(100);
    expect(pf.bestTradePnl).toBe(200);
    expect(pf.worstTradePnl).toBe(-100);
    expect(pf.maxDrawdownPercent).toBeGreaterThan(0);
    expect(pf.equityCurve.length).toBeGreaterThanOrEqual(5);

    // Holder opens 0.5 ETHUSDT LONG @ 3400, then price rallies to 4400 -> +500 uPnL overtakes winner
    await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie: u2.cookie },
      payload: {
        symbol: 'ETHUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.5,
      },
    });
    marketHub.setPrice('ETHUSDT', 4400);
    await app.services.liquidationMonitor.waitForPending();

    // Unauthenticated leaderboard -> myRank is null
    const lbAnon = await app.inject({
      method: 'GET',
      url: '/api/leaderboard?sortBy=roi&limit=50',
    });
    expect(lbAnon.statusCode).toBe(200);
    const lbAnonBody = lbAnon.json<LeaderboardResponse>();
    expect(lbAnonBody.myRank).toBeNull();
    expect(lbAnonBody.entries[0]?.nickname).toBe('holder');

    // Authenticated winner with limit=1 -> myRank still populated with rank 2
    const lbWinner = await app.inject({
      method: 'GET',
      url: '/api/leaderboard?sortBy=roi&limit=1',
      headers: { cookie: u1.cookie },
    });
    const lbWinnerBody = lbWinner.json<LeaderboardResponse>();
    expect(lbWinnerBody.entries).toHaveLength(1);
    expect(lbWinnerBody.myRank?.nickname).toBe('winner');
    expect(lbWinnerBody.myRank?.rank).toBe(2);

    // Reset account for winner -> restores 10,000 USDT, increments resetCount, resets portfolio metrics
    const resetRes = await app.inject({
      method: 'POST',
      url: '/api/account/reset',
      headers: { cookie: u1.cookie },
    });
    expect(resetRes.statusCode).toBe(200);
    const resetBody = resetRes.json<ResetAccountResponse>();
    expect(resetBody.resetCount).toBe(1);
    expect(resetBody.account.walletBalance).toBe(10_000);
    expect(resetBody.account.realizedPnl).toBe(0);

    const summaryAfterReset = await app.inject({
      method: 'GET',
      url: '/api/account/summary',
      headers: { cookie: u1.cookie },
    });
    expect(summaryAfterReset.json<AccountSummaryResponse>().account.resetCount).toBe(1);

    const pfAfterReset = await app.inject({
      method: 'GET',
      url: '/api/account/portfolio',
      headers: { cookie: u1.cookie },
    });
    const pfReset = pfAfterReset.json<PortfolioResponse>().portfolio;
    expect(pfReset.totalTrades).toBe(0);
    expect(pfReset.winRate).toBe(0);
    expect(pfReset.totalRealizedPnl).toBe(0);
  });

  it('streams public and authenticated private events over /ws', async () => {
    // 1. Public WS client: MARKET_SNAPSHOT, PING/PONG, SUBSCRIBE_MARKET
    const pub = await connectWs(app);
    try {
      const snap1 = await pub.waitForMessage((m) => m.type === 'MARKET_SNAPSHOT');
      expect(snap1.type).toBe('MARKET_SNAPSHOT');
      if (snap1.type === 'MARKET_SNAPSHOT') {
        expect(snap1.orderbook.symbol).toBe('BTCUSDT');
      }

      pub.ws.send(JSON.stringify({ type: 'PING' }));
      const pong = await pub.waitForMessage((m) => m.type === 'PONG');
      expect(pong.type).toBe('PONG');

      pub.messages.length = 0;
      pub.ws.send(
        JSON.stringify({
          type: 'SUBSCRIBE_MARKET',
          symbol: 'ETHUSDT',
          interval: '5m',
        }),
      );
      const snapEth = await pub.waitForMessage(
        (m) =>
          m.type === 'MARKET_SNAPSHOT' && m.orderbook.symbol === 'ETHUSDT',
      );
      expect(snapEth.type).toBe('MARKET_SNAPSHOT');
    } finally {
      pub.ws.terminate();
    }

    // 2. Authenticated WS client: initial ACCOUNT_UPDATE + live LIMIT fill USER_EVENT
    const { cookie } = await registerUser('wsuser@example.com', 'wsuser');
    const priv = await connectWs(app, cookie);
    try {
      const initAcc = await priv.waitForMessage(
        (m) => m.type === 'ACCOUNT_UPDATE',
      );
      expect(initAcc.type).toBe('ACCOUNT_UPDATE');

      priv.messages.length = 0;
      await app.inject({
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
          price: 93000,
        },
      });

      await priv.waitForMessage(
        (m) => m.type === 'ACCOUNT_UPDATE' && m.openOrders.length === 1,
      );

      marketHub.setPrice('BTCUSDT', 93000);
      await app.services.liquidationMonitor.waitForPending();

      const userEv = await priv.waitForMessage((m) => m.type === 'USER_EVENT');
      expect(userEv.type).toBe('USER_EVENT');
      if (userEv.type === 'USER_EVENT') {
        expect(userEv.eventType).toBe('ORDER_FILLED');
        expect(userEv.symbol).toBe('BTCUSDT');
      }

      const accUpdated = await priv.waitForMessage(
        (m) => m.type === 'ACCOUNT_UPDATE' && m.positions.length === 1,
      );
      expect(accUpdated.type).toBe('ACCOUNT_UPDATE');
    } finally {
      priv.ws.terminate();
    }
  });

  it('maintains monotonic equityCurve and accurate maxDrawdownPercent across same-millisecond winning trades', async () => {
    const frozenMs = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(frozenMs);
    try {
      const { cookie } = await registerUser('samems@example.com', 'samems');

      // Trade 1: +2,000 gross (1.0 BTC @ 95000 -> 97000)
      const open1 = await app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { cookie },
        payload: {
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 1,
        },
      });
      expect(open1.statusCode).toBe(201);

      marketHub.setPrice('BTCUSDT', 97000);
      await app.services.liquidationMonitor.waitForPending();

      const close1 = await app.inject({
        method: 'POST',
        url: '/api/positions/BTCUSDT/close',
        headers: { cookie },
        payload: {},
      });
      expect(close1.statusCode).toBe(200);

      // Trade 2: +6,000 gross (1.0 BTC @ 97000 -> 103000) in the same millisecond
      const open2 = await app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { cookie },
        payload: {
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 1,
        },
      });
      expect(open2.statusCode).toBe(201);

      marketHub.setPrice('BTCUSDT', 103000);
      await app.services.liquidationMonitor.waitForPending();

      const close2 = await app.inject({
        method: 'POST',
        url: '/api/positions/BTCUSDT/close',
        headers: { cookie },
        payload: {},
      });
      expect(close2.statusCode).toBe(200);

      const pfRes = await app.inject({
        method: 'GET',
        url: '/api/account/portfolio',
        headers: { cookie },
      });
      expect(pfRes.statusCode).toBe(200);
      const pf = pfRes.json<PortfolioResponse>().portfolio;

      expect(pf.winCount).toBe(2);
      expect(pf.lossCount).toBe(0);
      expect(pf.totalRealizedPnl).toBe(8000);
      expect(pf.maxDrawdownPercent).toBeLessThan(1);

      // Verify strictly monotonic timestamps and non-scrambled equityCurve balances
      for (let i = 1; i < pf.equityCurve.length; i++) {
        const prevMs = new Date(pf.equityCurve[i - 1]!.time).getTime();
        const currMs = new Date(pf.equityCurve[i]!.time).getTime();
        expect(currMs).toBeGreaterThan(prevMs);
      }

      const balances = pf.equityCurve.map((pt) => pt.balance);
      // Initial -> Open1 fee -> Close1 PnL -> Close1 fee -> Open2 fee -> Close2 PnL -> Close2 fee
      expect(balances).toHaveLength(7);
      expect(balances[2]!).toBeGreaterThan(balances[0]!);
      expect(balances[4]!).toBeGreaterThan(balances[2]! - 200);
      expect(balances[5]!).toBeGreaterThan(balances[3]!);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('returns 400 VALIDATION_ERROR for malformed JSON bodies and cross-realm ZodError instances', async () => {
    // Malformed JSON request bodies -> 400 VALIDATION_ERROR (not 500)
    const badLoginJson = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: '{bad json',
    });
    expect(badLoginJson.statusCode).toBe(400);
    expect(
      badLoginJson.json<{ error: { code: string } }>().error.code,
    ).toBe('VALIDATION_ERROR');

    const { cookie } = await registerUser('jsonerr@example.com', 'jsonerr');
    const badOrderJson = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie, 'content-type': 'application/json' },
      payload: '{"symbol":',
    });
    expect(badOrderJson.statusCode).toBe(400);
    expect(
      badOrderJson.json<{ error: { code: string } }>().error.code,
    ).toBe('VALIDATION_ERROR');

    // Standard ZodError from route validation -> 400 VALIDATION_ERROR
    const badRegister = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'bad', password: '12', nickname: '!' },
    });
    expect(badRegister.statusCode).toBe(400);
    expect(
      badRegister.json<{ error: { code: string } }>().error.code,
    ).toBe('VALIDATION_ERROR');

    // Distinct Error instance mimicking a cross-realm / dual-module ZodError (err instanceof ZodError === false)
    const testApp = await buildApp({
      config: loadConfig({
        ...process.env,
        JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars',
        MARKET_MODE: 'mock',
        NODE_ENV: 'test',
        DATABASE_URL: dbUrl,
      }),
      logger: false,
      prisma,
      marketHub,
      startFeed: false,
    });
    try {
      testApp.get('/__test-cross-realm-zod', async () => {
        const crossRealmErr = Object.assign(new Error('Validation failed'), {
          name: 'ZodError',
          issues: [{ path: ['symbol'], message: 'cross-realm zod issue' }],
        });
        expect(crossRealmErr instanceof ZodError).toBe(false);
        throw crossRealmErr;
      });

      const crossRes = await testApp.inject({
        method: 'GET',
        url: '/__test-cross-realm-zod',
      });
      expect(crossRes.statusCode).toBe(400);
      const crossBody = crossRes.json<{
        error: { code: string; message: string; details?: unknown[] };
      }>();
      expect(crossBody.error.code).toBe('VALIDATION_ERROR');
      expect(crossBody.error.message).toBe('cross-realm zod issue');
      expect(crossBody.error.details).toHaveLength(1);
    } finally {
      await testApp.close();
    }
  });

  it('serializes concurrent HTTP mutations under UserLock with clean ledger continuity', async () => {
    const { cookie } = await registerUser('httpconc@example.com', 'httpconc');

    const initPos = await app.inject({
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
    expect(initPos.statusCode).toBe(201);

    const ethLim = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'ETHUSDT',
        side: 'BUY',
        type: 'LIMIT',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.5,
        price: 3000,
      },
    });
    expect(ethLim.statusCode).toBe(201);
    const ethLimId = ethLim.json<CreateOrderResponse>().order.id;

    const solLim = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'SOLUSDT',
        side: 'BUY',
        type: 'LIMIT',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 1,
        price: 180,
      },
    });
    expect(solLim.statusCode).toBe(201);

    const responses = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { cookie },
        payload: {
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.05,
        },
      }),
      app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { cookie },
        payload: {
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'LIMIT',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.05,
          price: 90000,
        },
      }),
      app.inject({
        method: 'DELETE',
        url: `/api/orders/${ethLimId}`,
        headers: { cookie },
      }),
      app.inject({
        method: 'PATCH',
        url: '/api/positions/BTCUSDT/tpsl',
        headers: { cookie },
        payload: { takeProfitPrice: 99000, stopLossPrice: 91000 },
      }),
      app.inject({
        method: 'POST',
        url: '/api/positions/BTCUSDT/close',
        headers: { cookie },
        payload: { quantity: 0.02 },
      }),
    ]);

    for (const r of responses) {
      expect(r.statusCode).toBeLessThan(500);
    }
    expect(app.services.userLock.activeLockCount).toBe(0);

    const summaryRes = await app.inject({
      method: 'GET',
      url: '/api/account/summary',
      headers: { cookie },
    });
    expect(summaryRes.statusCode).toBe(200);
    const summary = summaryRes.json<AccountSummaryResponse>().account;
    expect(summary.availableBalance).toBeGreaterThanOrEqual(0);

    const ledgerRes = await app.inject({
      method: 'GET',
      url: '/api/account/ledger?limit=50',
      headers: { cookie },
    });
    expect(ledgerRes.statusCode).toBe(200);
    const chronological = [...ledgerRes.json<LedgerResponse>().entries].reverse();
    expect(chronological.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < chronological.length; i++) {
      expect(
        Math.round((chronological[i - 1]!.balanceAfter + chronological[i]!.amount) * 1e6) /
          1e6,
      ).toBe(chronological[i]!.balanceAfter);
    }
    expect(chronological.at(-1)!.balanceAfter).toBe(summary.walletBalance);
  });

  it('handles multi-socket /ws concurrency, invalid JSON/schema, and synchronous socket send failures without HTTP 500 or sibling starvation', async () => {
    const { cookie } = await registerUser('wsconc@example.com', 'wsconc');
    const ws1 = await connectWs(app, cookie);
    const ws2 = await connectWs(app, cookie);
    const wsPub = await connectWs(app);

    try {
      await Promise.all([
        ws1.waitForMessage((m) => m.type === 'MARKET_SNAPSHOT'),
        ws2.waitForMessage((m) => m.type === 'MARKET_SNAPSHOT'),
        wsPub.waitForMessage((m) => m.type === 'MARKET_SNAPSHOT'),
        ws1.waitForMessage((m) => m.type === 'ACCOUNT_UPDATE'),
        ws2.waitForMessage((m) => m.type === 'ACCOUNT_UPDATE'),
      ]);

      // Invalid JSON / schema / binary on wsPub must not drop connection
      wsPub.ws.send('{bad json');
      wsPub.ws.send(JSON.stringify({ type: 'UNKNOWN_CMD' }));
      wsPub.ws.send(Buffer.from([0xff, 0xfe]));
      wsPub.ws.send(JSON.stringify({ type: 'PING' }));
      const pong = await wsPub.waitForMessage((m) => m.type === 'PONG');
      expect(pong.type).toBe('PONG');

      // Simulate synchronous socket.send failure on first recipient during USER_EVENT broadcast
      ws2.messages.length = 0;
      const origSend = WebSocket.prototype.send;
      let threwOnce = false;
      const sendSpy = vi
        .spyOn(WebSocket.prototype, 'send')
        .mockImplementation(function (
          this: WebSocket,
          data: unknown,
          ...rest: unknown[]
        ) {
          const text = typeof data === 'string' ? data : String(data);
          if (!threwOnce && text.includes('"ORDER_FILLED"')) {
            threwOnce = true;
            throw new Error('ERR_STREAM_DESTROYED');
          }
          return (origSend as (...args: unknown[]) => void).apply(this, [
            data,
            ...rest,
          ]);
        });

      try {
        const orderRes = await app.inject({
          method: 'POST',
          url: '/api/orders',
          headers: { cookie },
          payload: {
            symbol: 'BTCUSDT',
            side: 'BUY',
            type: 'MARKET',
            marginMode: 'ISOLATED',
            leverage: 10,
            quantity: 0.05,
          },
        });
        expect(orderRes.statusCode).toBe(201);
        expect(threwOnce).toBe(true);
      } finally {
        sendSpy.mockRestore();
      }

      // Healthy sibling ws2 still receives ACCOUNT_UPDATE and USER_EVENT
      const ws2Acc = await ws2.waitForMessage(
        (m) => m.type === 'ACCOUNT_UPDATE' && m.positions.length === 1,
      );
      expect(ws2Acc.type).toBe('ACCOUNT_UPDATE');
      const ws2Ev = await ws2.waitForMessage(
        (m) => m.type === 'USER_EVENT' && m.eventType === 'ORDER_FILLED',
      );
      expect(ws2Ev.type).toBe('USER_EVENT');

      // Public ticker broadcast reaches wsPub and ws2 without leaking private messages to wsPub
      wsPub.messages.length = 0;
      marketHub.setPrice('BTCUSDT', 95100);
      await app.services.liquidationMonitor.waitForPending();

      const pubTicker = await wsPub.waitForMessage(
        (m) => m.type === 'TICKERS_UPDATE',
      );
      expect(pubTicker.type).toBe('TICKERS_UPDATE');
      expect(
        wsPub.messages.some(
          (m) => m.type === 'ACCOUNT_UPDATE' || m.type === 'USER_EVENT',
        ),
      ).toBe(false);
    } finally {
      ws1.ws.terminate();
      ws2.ws.terminate();
      wsPub.ws.terminate();
    }
  });

  it('returns 404 NOT_FOUND ApiErrorResponse for unknown routes (#11.1)', async () => {
    const getUnknown = await app.inject({
      method: 'GET',
      url: '/api/nonexistent-endpoint',
    });
    expect(getUnknown.statusCode).toBe(404);
    expect(getUnknown.json()).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: expect.any(String),
      },
    });

    const postUnknown = await app.inject({
      method: 'POST',
      url: '/unknown/route',
      payload: { hello: 'world' },
    });
    expect(postUnknown.statusCode).toBe(404);
    expect(postUnknown.json()).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: expect.any(String),
      },
    });
  });

  it('enforces HTTP 503 MARKET_UNAVAILABLE, 409 POSITION_EXISTS on leverage change, and 400 INVALID_ORDER on closing order with TP/SL (#4, #5, #6, #11.2)', async () => {
    const { cookie } = await registerUser('httperrs@example.com', 'httperrs');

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

    // Live leverage change while position is open -> 200 OK (preserving isolatedMargin on raise)
    const levRaise = await app.inject({
      method: 'PATCH',
      url: '/api/account/preferences',
      headers: { cookie },
      payload: { symbol: 'BTCUSDT', leverage: 20 },
    });
    expect(levRaise.statusCode).toBe(200);
    const levRaiseBody = levRaise.json<UpdatePreferenceResponse>();
    expect(levRaiseBody.preference.leverage).toBe(20);
    expect(levRaiseBody.position?.leverage).toBe(20);
    expect(levRaiseBody.position?.isolatedMargin).toBeCloseTo(950, 4);

    // Margin mode change while position is open -> still 409 POSITION_EXISTS
    const modeConflict = await app.inject({
      method: 'PATCH',
      url: '/api/account/preferences',
      headers: { cookie },
      payload: { symbol: 'BTCUSDT', marginMode: 'CROSS' },
    });
    expect(modeConflict.statusCode).toBe(409);
    expect(modeConflict.json<{ error: { code: string } }>().error.code).toBe(
      'POSITION_EXISTS',
    );

    // #11.2: Non-reduceOnly reducing/closing order with TP/SL -> 400 INVALID_ORDER
    const closeTpSlErr = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.05,
        reduceOnly: false,
        stopLossPrice: 96000,
      },
    });
    expect(closeTpSlErr.statusCode).toBe(400);
    expect(closeTpSlErr.json<{ error: { code: string } }>().error.code).toBe(
      'INVALID_ORDER',
    );

    // #4/#6: MarketHub not ready -> 503 MARKET_UNAVAILABLE
    const readySpy = vi
      .spyOn(marketHub, 'isReadyForTrading')
      .mockReturnValue(false);
    try {
      const order503 = await app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { cookie },
        payload: {
          symbol: 'ETHUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
        },
      });
      expect(order503.statusCode).toBe(503);
      expect(order503.json<{ error: { code: string } }>().error.code).toBe(
        'MARKET_UNAVAILABLE',
      );

      const close503 = await app.inject({
        method: 'POST',
        url: '/api/positions/BTCUSDT/close',
        headers: { cookie },
        payload: {},
      });
      expect(close503.statusCode).toBe(503);
      expect(close503.json<{ error: { code: string } }>().error.code).toBe(
        'MARKET_UNAVAILABLE',
      );

      const tpsl503 = await app.inject({
        method: 'PATCH',
        url: '/api/positions/BTCUSDT/tpsl',
        headers: { cookie },
        payload: { takeProfitPrice: 99000, stopLossPrice: null },
      });
      expect(tpsl503.statusCode).toBe(503);
      expect(tpsl503.json<{ error: { code: string } }>().error.code).toBe(
        'MARKET_UNAVAILABLE',
      );
    } finally {
      readySpy.mockRestore();
    }
  });

  it('aggregates leaderboard via SQL without loading user.trades or passwordHash, preserving pre/post-reset and breakeven semantics (#10)', async () => {
    const uZero = await registerUser('lbzero@example.com', 'lbzero');
    const uMixed = await registerUser('lbmixed@example.com', 'lbmixed');
    const uReset = await registerUser('lbreset@example.com', 'lbreset');

    // uReset: pre-reset win (+200), then reset, then 1 win (+100)
    await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie: uReset.cookie },
      payload: {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
      },
    });
    marketHub.setPrice('BTCUSDT', 97000);
    await app.services.liquidationMonitor.waitForPending();
    await app.inject({
      method: 'POST',
      url: '/api/positions/BTCUSDT/close',
      headers: { cookie: uReset.cookie },
      payload: {},
    });
    await app.inject({
      method: 'POST',
      url: '/api/account/reset',
      headers: { cookie: uReset.cookie },
    });

    marketHub.setPrice('BTCUSDT', 95000);
    await app.services.liquidationMonitor.waitForPending();
    await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie: uReset.cookie },
      payload: {
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
      },
    });
    marketHub.setPrice('BTCUSDT', 96000);
    await app.services.liquidationMonitor.waitForPending();
    await app.inject({
      method: 'POST',
      url: '/api/positions/BTCUSDT/close',
      headers: { cookie: uReset.cookie },
      payload: {},
    });

    // uMixed: 1 breakeven close (0), 1 winning close (+100), 1 losing close (-50) -> winRate = 33.33%, realizedPnl = 50, totalTrades = 6
    marketHub.setPrice('ETHUSDT', 3400);
    await app.services.liquidationMonitor.waitForPending();
    // Breakeven close
    await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie: uMixed.cookie },
      payload: {
        symbol: 'ETHUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 1,
      },
    });
    await app.inject({
      method: 'POST',
      url: '/api/positions/ETHUSDT/close',
      headers: { cookie: uMixed.cookie },
      payload: {},
    });
    // Winning close (+100)
    await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie: uMixed.cookie },
      payload: {
        symbol: 'ETHUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 1,
      },
    });
    marketHub.setPrice('ETHUSDT', 3500);
    await app.services.liquidationMonitor.waitForPending();
    await app.inject({
      method: 'POST',
      url: '/api/positions/ETHUSDT/close',
      headers: { cookie: uMixed.cookie },
      payload: {},
    });
    // Losing close (-50)
    await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie: uMixed.cookie },
      payload: {
        symbol: 'ETHUSDT',
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 1,
      },
    });
    marketHub.setPrice('ETHUSDT', 3450);
    await app.services.liquidationMonitor.waitForPending();
    await app.inject({
      method: 'POST',
      url: '/api/positions/ETHUSDT/close',
      headers: { cookie: uMixed.cookie },
      payload: {},
    });

    const capturedFindManyArgs: unknown[] = [];
    let rawQueryCount = 0;
    const proxiedPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === '$queryRaw') {
          return (...args: unknown[]) => {
            rawQueryCount += 1;
            return (target.$queryRaw as (...a: unknown[]) => unknown)(...args);
          };
        }
        if (prop === 'user') {
          const userDelegate = target.user;
          return new Proxy(userDelegate, {
            get(uTarget, uProp) {
              if (uProp === 'findMany') {
                return (args: unknown) => {
                  capturedFindManyArgs.push(args);
                  return uTarget.findMany(args as never);
                };
              }
              const val = Reflect.get(uTarget, uProp);
              return typeof val === 'function' ? val.bind(uTarget) : val;
            },
          });
        }
        const val = Reflect.get(target, prop, receiver);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });

    const lbWinRes = await app.inject({
      method: 'GET',
      url: '/api/leaderboard?sortBy=winRate&limit=10',
      headers: { cookie: uZero.cookie },
    });
    expect(lbWinRes.statusCode).toBe(200);
    const lbWin = lbWinRes.json<LeaderboardResponse>();

    const spyLb = await queryLeaderboard(
      proxiedPrisma,
      marketHub,
      'winRate',
      10,
      uZero.body.user.id,
    );
    expect(spyLb.entries).toEqual(lbWin.entries);
    expect(rawQueryCount).toBe(1);
    expect(capturedFindManyArgs).toHaveLength(1);
    const findManyArg = capturedFindManyArgs[0] as
      | { include?: Record<string, unknown>; select?: Record<string, unknown> }
      | undefined;
    expect(findManyArg?.include).toBeUndefined();
    expect(findManyArg?.select?.trades).toBeUndefined();
    expect(findManyArg?.select?.passwordHash).toBeUndefined();
    expect(findManyArg?.select?.email).toBeUndefined();

    const resetEntry = lbWin.entries.find((e) => e.nickname === 'lbreset');
    const mixedEntry = lbWin.entries.find((e) => e.nickname === 'lbmixed');
    const zeroEntry = lbWin.entries.find((e) => e.nickname === 'lbzero');

    expect(resetEntry?.realizedPnl).toBe(100);
    expect(resetEntry?.winRate).toBe(100);
    expect(resetEntry?.totalTrades).toBe(2);
    expect(resetEntry?.resetCount).toBe(1);

    expect(mixedEntry?.realizedPnl).toBe(50);
    expect(mixedEntry?.winRate).toBe(33.33);
    expect(mixedEntry?.totalTrades).toBe(6);

    expect(zeroEntry?.realizedPnl).toBe(0);
    expect(zeroEntry?.winRate).toBe(0);
    expect(zeroEntry?.totalTrades).toBe(0);
    expect(lbWin.myRank?.nickname).toBe('lbzero');
    expect(lbWin.myRank?.rank).toBe(3);

    const lbPnlRes = await app.inject({
      method: 'GET',
      url: '/api/leaderboard?sortBy=realizedPnl&limit=10',
    });
    expect(lbPnlRes.statusCode).toBe(200);
    const lbPnl = lbPnlRes.json<LeaderboardResponse>();
    expect(lbPnl.entries.map((e) => e.nickname)).toEqual([
      'lbreset',
      'lbmixed',
      'lbzero',
    ]);
  });

  it('filters GET /api/orders and GET /api/trades after lastResetAt while keeping ledger unfiltered and post-reset orders visible under frozen clock (#11.5)', async () => {
    // 1. Normal clock: pre-reset filled MARKET + OPEN LIMIT canceled by reset must both be hidden after reset
    const { cookie } = await registerUser('postreset@example.com', 'postreset');

    await app.inject({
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
    await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: {
        symbol: 'ETHUSDT',
        side: 'BUY',
        type: 'LIMIT',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.5,
        price: 3000,
      },
    });
    await app.inject({
      method: 'POST',
      url: '/api/positions/BTCUSDT/close',
      headers: { cookie },
      payload: { quantity: 0.05 },
    });

    const resetRes = await app.inject({
      method: 'POST',
      url: '/api/account/reset',
      headers: { cookie },
    });
    expect(resetRes.statusCode).toBe(200);

    const openAfterReset = await app.inject({
      method: 'GET',
      url: '/api/orders?status=OPEN',
      headers: { cookie },
    });
    expect(openAfterReset.json<ListOrdersResponse>().orders).toHaveLength(0);

    const histAfterReset = await app.inject({
      method: 'GET',
      url: '/api/orders?status=HISTORY',
      headers: { cookie },
    });
    expect(histAfterReset.json<ListOrdersResponse>().orders).toHaveLength(0);

    const tradesAfterReset = await app.inject({
      method: 'GET',
      url: '/api/trades',
      headers: { cookie },
    });
    expect(tradesAfterReset.json<ListTradesResponse>().trades).toHaveLength(0);

    const ledgerAfterReset = await app.inject({
      method: 'GET',
      url: '/api/account/ledger?limit=50',
      headers: { cookie },
    });
    const ledgerTypes = ledgerAfterReset
      .json<LedgerResponse>()
      .entries.map((e) => e.type);
    expect(ledgerTypes).toContain('INITIAL_SEED');
    expect(ledgerTypes).toContain('RESET');

    // 2. Frozen clock: pre-reset monotonic bumps push lastResetAt ahead of Date.now();
    // immediate post-reset orders (LIMIT, MARKET, TP/SL, closePosition) must still be visible!
    const frozenMs = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(frozenMs);
    try {
      const { cookie: frozenCookie } = await registerUser(
        'frozenreset@example.com',
        'frozenreset',
      );

      await app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { cookie: frozenCookie },
        payload: {
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
        },
      });
      await app.inject({
        method: 'POST',
        url: '/api/positions/BTCUSDT/close',
        headers: { cookie: frozenCookie },
        payload: {},
      });
      await app.inject({
        method: 'POST',
        url: '/api/account/reset',
        headers: { cookie: frozenCookie },
      });

      // Immediately after reset in the exact same frozen millisecond:
      const postLimit = await app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { cookie: frozenCookie },
        payload: {
          symbol: 'ETHUSDT',
          side: 'BUY',
          type: 'LIMIT',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.5,
          price: 3000,
        },
      });
      expect(postLimit.statusCode).toBe(201);

      const postMarket = await app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { cookie: frozenCookie },
        payload: {
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.1,
        },
      });
      expect(postMarket.statusCode).toBe(201);

      const postTpSl = await app.inject({
        method: 'PATCH',
        url: '/api/positions/BTCUSDT/tpsl',
        headers: { cookie: frozenCookie },
        payload: { takeProfitPrice: 99000, stopLossPrice: null },
      });
      expect(postTpSl.statusCode).toBe(200);

      const postClose = await app.inject({
        method: 'POST',
        url: '/api/positions/BTCUSDT/close',
        headers: { cookie: frozenCookie },
        payload: {},
      });
      expect(postClose.statusCode).toBe(200);

      const frozenOpen = await app.inject({
        method: 'GET',
        url: '/api/orders?status=OPEN',
        headers: { cookie: frozenCookie },
      });
      // ETHUSDT resting LIMIT + BTCUSDT TP order (canceled by closePosition? Wait: TP is canceled by closePosition, so ETHUSDT LIMIT remains OPEN!)
      expect(frozenOpen.json<ListOrdersResponse>().orders).toHaveLength(1);
      expect(frozenOpen.json<ListOrdersResponse>().orders[0]?.symbol).toBe(
        'ETHUSDT',
      );

      const frozenHist = await app.inject({
        method: 'GET',
        url: '/api/orders?status=HISTORY',
        headers: { cookie: frozenCookie },
      });
      const frozenHistOrders = frozenHist.json<ListOrdersResponse>().orders;
      // Post-reset MARKET open, TP order (canceled on close), closePosition order -> 3 orders, 0 pre-reset orders
      expect(frozenHistOrders).toHaveLength(3);

      const frozenTrades = await app.inject({
        method: 'GET',
        url: '/api/trades',
        headers: { cookie: frozenCookie },
      });
      expect(frozenTrades.json<ListTradesResponse>().trades).toHaveLength(2);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('T5-06: orders winRate and roi leaderboard tie-breakers deterministically (totalTrades, roiPercent, totalEquity, nickname) (#10)', async () => {
    const moreTrades = await registerUser('moretrades@example.com', 'z_more');
    const higherRoi = await registerUser('higherroi@example.com', 'z_high');
    const alphaWin = await registerUser('alphawin@example.com', 'alpha_win');
    const betaWin = await registerUser('betawin@example.com', 'beta_win');
    const eqHigh = await registerUser('eqhigh@example.com', 'z_eq20k');
    await registerUser('alphaeq@example.com', 'alpha_eq');
    await registerUser('betaeq@example.com', 'beta_eq');

    const seedWinTrades = async (
      userId: string,
      pairCount: number,
      pnlPerClose: number,
      walletBalance: number,
    ) => {
      await prisma.user.update({
        where: { id: userId },
        data: { walletBalance },
      });
      for (let i = 0; i < pairCount; i++) {
        await prisma.trade.create({
          data: {
            userId,
            symbol: 'BTCUSDT',
            side: 'BUY',
            positionSide: 'LONG',
            action: 'OPEN',
            price: 95000,
            quantity: 0.1,
            notional: 9500,
            fee: 0,
            feeRole: 'TAKER',
            realizedPnl: 0,
          },
        });
        await prisma.trade.create({
          data: {
            userId,
            symbol: 'BTCUSDT',
            side: 'SELL',
            positionSide: 'LONG',
            action: 'CLOSE',
            price: 95000 + pnlPerClose * 10,
            quantity: 0.1,
            notional: (95000 + pnlPerClose * 10) * 0.1,
            fee: 0,
            feeRole: 'TAKER',
            realizedPnl: pnlPerClose,
          },
        });
      }
    };

    // winRate=100 group:
    // z_more: totalTrades=4, roi=1%
    // z_high: totalTrades=2, roi=2%
    // alpha_win: totalTrades=2, roi=1%
    // beta_win: totalTrades=2, roi=1%
    await seedWinTrades(moreTrades.body.user.id, 2, 50, 10_100);
    await seedWinTrades(higherRoi.body.user.id, 1, 200, 10_200);
    await seedWinTrades(alphaWin.body.user.id, 1, 100, 10_100);
    await seedWinTrades(betaWin.body.user.id, 1, 100, 10_100);

    // roi=0 group (no trades, tie-broken by totalEquity desc then nickname asc):
    await prisma.user.update({
      where: { id: eqHigh.body.user.id },
      data: { walletBalance: 20_000, initialBalance: 20_000 },
    });

    const winRateRes = await app.inject({
      method: 'GET',
      url: '/api/leaderboard?sortBy=winRate&limit=20',
    });
    expect(winRateRes.statusCode).toBe(200);
    const winRateNicks = winRateRes
      .json<LeaderboardResponse>()
      .entries.map((e) => e.nickname);
    expect(winRateNicks).toEqual([
      'z_more',
      'z_high',
      'alpha_win',
      'beta_win',
      'alpha_eq',
      'beta_eq',
      'z_eq20k',
    ]);

    const roiRes = await app.inject({
      method: 'GET',
      url: '/api/leaderboard?sortBy=roi&limit=20',
    });
    expect(roiRes.statusCode).toBe(200);
    const roiEntries = roiRes.json<LeaderboardResponse>().entries;
    expect(roiEntries.map((e) => e.nickname)).toEqual([
      'z_high',
      'alpha_win',
      'beta_win',
      'z_more',
      'z_eq20k',
      'alpha_eq',
      'beta_eq',
    ]);
  });

  it('throttles repeated failed logins per email and hides unknown accounts', async () => {
    await registerUser('throttle@test.local', 'throttle_user');
    const login = (email: string, password: string) =>
      app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email, password },
      });

    const unknown = await login('nobody@test.local', 'whatever123');
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json<ApiErrorResponse>().error.message).toBe(
      '이메일 또는 비밀번호가 올바르지 않습니다.',
    );

    for (let i = 0; i < 10; i++) {
      expect((await login('throttle@test.local', 'wrong-password')).statusCode).toBe(401);
    }
    // Even the correct password is refused once the email is throttled
    const throttled = await login('throttle@test.local', 'password123');
    expect(throttled.statusCode).toBe(429);
    expect(throttled.json<ApiErrorResponse>().error.code).toBe('RATE_LIMITED');
  });

  it('enforces login limits for concurrent attempts without throttling correct logins', async () => {
    await registerUser('race@test.local', 'race_user');
    const loginAll = async (count: number, password: (i: number) => string, ip: string) => {
      const responses = await Promise.all(
        Array.from({ length: count }, (_, i) =>
          app.inject({
            method: 'POST',
            url: '/api/auth/login',
            remoteAddress: ip,
            payload: { email: 'race@test.local', password: password(i) },
          }),
        ),
      );
      const counts: Record<number, number> = {};
      for (const { statusCode } of responses) {
        counts[statusCode] = (counts[statusCode] ?? 0) + 1;
      }
      return counts;
    };

    // More than both the per-email (10) and per-IP (30) limits
    expect(await loginAll(40, () => 'password123', '10.0.0.1')).toEqual({ 200: 40 });
    expect(await loginAll(100, (i) => `wrong-${i}`, '10.0.0.2')).toEqual({ 401: 10, 429: 90 });
  }, 30_000);

  it('limits concurrent failed logins per IP across different emails', async () => {
    const responses = await Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        app.inject({
          method: 'POST',
          url: '/api/auth/login',
          remoteAddress: '10.0.0.3',
          payload: { email: `spray${i}@test.local`, password: 'wrong-password' },
        }),
      ),
    );
    expect(responses.filter((r) => r.statusCode === 401)).toHaveLength(30);
    expect(responses.filter((r) => r.statusCode === 429)).toHaveLength(30);
  }, 30_000);

  it('rejects /ws handshakes from foreign browser origins', async () => {
    await expect(
      app.injectWS('/ws', { headers: { origin: 'https://evil.example' } }),
    ).rejects.toThrow();

    const allowed = await app.injectWS('/ws', {
      headers: { origin: 'http://localhost:5173' },
    });
    allowed.terminate();
  });
});
