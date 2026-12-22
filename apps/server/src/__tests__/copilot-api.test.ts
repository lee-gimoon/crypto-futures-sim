import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import type {
  ApiErrorResponse,
  AuthResponse,
  CopilotPreferencesResponse,
  CopilotStreamEvent,
  CreateCopilotSessionResponse,
  DeleteCopilotSessionResponse,
  ExecuteCopilotActionResponse,
  GetCopilotSessionResponse,
  ListCopilotSessionsResponse,
  PriceDriftDetailsDto,
  RejectCopilotActionResponse,
  UpdateCopilotPreferenceResponse,
} from '@crypto-futures-sim/shared';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import { getPrisma } from '../db/prisma.js';
import type { CopilotProvider, RawCopilotPlan } from '../copilot/provider-types.js';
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
  throw new Error('cfs_token cookie not found');
}

function parseSseEvents(rawBody: string): CopilotStreamEvent[] {
  const events: CopilotStreamEvent[] = [];
  for (const chunk of rawBody.split('\n\n')) {
    const line = chunk
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith('data:'));
    if (!line) continue;
    const json = line.slice(5).trim();
    if (json.length > 0) {
      events.push(JSON.parse(json) as CopilotStreamEvent);
    }
  }
  return events;
}

describe('Copilot API & SSE integration tests', () => {
  const dbPath = path.join(
    os.tmpdir(),
    `cfs-copilot-${process.pid}-${Date.now()}.db`,
  );
  const dbUrl = `file:${dbPath}`;

  let prisma: PrismaClient;
  let marketHub: MarketHub;
  let app: FastifyInstance;

  async function registerUser(
    email: string,
    nickname: string,
  ): Promise<{ cookie: string; body: AuthResponse }> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email, nickname, password: 'password123' },
    });
    expect(res.statusCode).toBe(201);
    return {
      cookie: extractCfsCookie(res.headers['set-cookie']),
      body: res.json<AuthResponse>(),
    };
  }

  async function createSession(
    cookie: string,
    payload: Record<string, unknown> = {},
  ): Promise<CreateCopilotSessionResponse['session']> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/copilot/sessions',
      headers: { cookie },
      payload,
    });
    expect(res.statusCode).toBe(201);
    return res.json<CreateCopilotSessionResponse>().session;
  }

  async function sendStream(
    cookie: string,
    sessionId: string,
    payload: Record<string, unknown>,
  ): Promise<{ statusCode: number; events: CopilotStreamEvent[]; raw: string }> {
    const res = await app.inject({
      method: 'POST',
      url: `/api/copilot/sessions/${sessionId}/messages/stream`,
      headers: {
        cookie,
        origin: 'http://localhost:5173',
      },
      payload,
    });
    return {
      statusCode: res.statusCode,
      events: res.statusCode === 200 ? parseSseEvents(res.body) : [],
      raw: res.body,
    };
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
        JWT_SECRET: 'test-copilot-jwt-secret-key-at-least-32-chars',
        MARKET_MODE: 'mock',
        COPILOT_MODE: 'auto',
        COPILOT_RATE_LIMIT_PER_MINUTE: '30',
        COPILOT_DAILY_LIMIT: '200',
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
    marketHub.setPrice('BTCUSDT', 95_000);
    marketHub.setPrice('ETHUSDT', 3_400);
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

  it('requires authentication and isolates sessions across users', async () => {
    const unauth = await app.inject({
      method: 'GET',
      url: '/api/copilot/preferences',
    });
    expect(unauth.statusCode).toBe(401);

    const alice = await registerUser('alice@test.local', 'alice');
    const bob = await registerUser('bob@test.local', 'bob');

    const session = await createSession(alice.cookie, { title: 'Alice Session' });

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/copilot/sessions',
      headers: { cookie: alice.cookie },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json<ListCopilotSessionsResponse>().sessions).toHaveLength(1);

    const bobRead = await app.inject({
      method: 'GET',
      url: `/api/copilot/sessions/${session.id}`,
      headers: { cookie: bob.cookie },
    });
    expect(bobRead.statusCode).toBe(404);

    const bobDel = await app.inject({
      method: 'DELETE',
      url: `/api/copilot/sessions/${session.id}`,
      headers: { cookie: bob.cookie },
    });
    expect(bobDel.statusCode).toBe(404);

    const aliceDel = await app.inject({
      method: 'DELETE',
      url: `/api/copilot/sessions/${session.id}`,
      headers: { cookie: alice.cookie },
    });
    expect(aliceDel.statusCode).toBe(200);
    expect(aliceDel.json<DeleteCopilotSessionResponse>().deletedId).toBe(session.id);
  });

  it('gets and updates copilot preferences with merged margin validation', async () => {
    const { cookie } = await registerUser('pref@test.local', 'prefuser');

    const getRes = await app.inject({
      method: 'GET',
      url: '/api/copilot/preferences',
      headers: { cookie },
    });
    expect(getRes.statusCode).toBe(200);
    const initial = getRes.json<CopilotPreferencesResponse>();
    expect(initial.runtimeSource).toBe('MOCK_COPILOT');
    expect(initial.preference.autoExecute).toBe(false);
    expect(initial.preference.defaultMarginPercent).toBe(10);
    expect(initial.preference.maxMarginPercent).toBe(25);
    expect(initial.rateLimit.minuteLimit).toBe(30);

    const badPatch = await app.inject({
      method: 'PATCH',
      url: '/api/copilot/preferences',
      headers: { cookie },
      payload: { defaultMarginPercent: 30 },
    });
    expect(badPatch.statusCode).toBe(400);

    const okPatch = await app.inject({
      method: 'PATCH',
      url: '/api/copilot/preferences',
      headers: { cookie },
      payload: {
        autoExecute: true,
        defaultMarginPercent: 15,
        maxMarginPercent: 30,
        maxLeverage: 25,
        defaultMarginMode: 'CROSS',
        requireStopLoss: true,
        defaultStopLossPercent: 2.5,
        defaultTakeProfitPercent: 7.5,
      },
    });
    expect(okPatch.statusCode).toBe(200);
    const updated = okPatch.json<UpdateCopilotPreferenceResponse>().preference;
    expect(updated.autoExecute).toBe(true);
    expect(updated.defaultMarginPercent).toBe(15);
    expect(updated.defaultMarginMode).toBe('CROSS');
  });

  it('prompts 0ms BTC/ETH/SOL choice on unspecified symbol, continues with pendingPrompt, and executes proposal', async () => {
    const { cookie } = await registerUser('flow@test.local', 'flowuser');
    const session = await createSession(cookie);

    // 1. Unspecified symbol -> 0ms instant choices, no stage events
    const step1 = await sendStream(cookie, session.id, {
      content: '지금 롱 진입 분석하고 플랜 짜줘',
    });
    expect(step1.statusCode).toBe(200);
    expect(step1.events.some((e) => e.type === 'stage')).toBe(false);
    const msg1Ev = step1.events.find((e) => e.type === 'message');
    expect(msg1Ev?.type).toBe('message');
    if (msg1Ev?.type === 'message') {
      expect(msg1Ev.message.choices.map((c) => c.symbol)).toEqual([
        'BTCUSDT',
        'ETHUSDT',
        'SOLUSDT',
      ]);
    }

    // 2. Click BTCUSDT choice -> SSE stages + sources + PENDING PLACE_ORDER card
    const step2 = await sendStream(cookie, session.id, {
      content: 'BTCUSDT 기준으로 진행해 줘',
      selectedSymbol: 'BTCUSDT',
      choiceKind: 'SELECT_SYMBOL',
    });
    expect(step2.statusCode).toBe(200);
    const stages = step2.events
      .filter((e) => e.type === 'stage')
      .map((e) => (e.type === 'stage' ? e.stage : ''));
    expect(stages).toEqual(['MARKET_DATA', 'WEB_SEARCH', 'RISK_CALC']);

    const msg2Ev = step2.events.find((e) => e.type === 'message');
    expect(msg2Ev?.type).toBe('message');
    if (msg2Ev?.type !== 'message') throw new Error('Expected message event');
    const proposalMsg = msg2Ev.message;
    expect(proposalMsg.symbol).toBe('BTCUSDT');
    expect(proposalMsg.sources.length).toBeGreaterThan(0);
    expect(proposalMsg.actionStatus).toBe('PENDING');
    expect(proposalMsg.actionProposal?.actionType).toBe('PLACE_ORDER');
    expect(proposalMsg.actionProposal?.orderParams?.side).toBe('BUY');

    // 3. Execute proposal -> opens BTCUSDT LONG position
    const execRes = await app.inject({
      method: 'POST',
      url: `/api/copilot/messages/${proposalMsg.id}/execute`,
      headers: { cookie },
      payload: {},
    });
    expect(execRes.statusCode).toBe(200);
    const execBody = execRes.json<ExecuteCopilotActionResponse>();
    expect(execBody.message.actionStatus).toBe('EXECUTED');
    expect(execBody.message.actionResult?.ok).toBe(true);
    expect(execBody.positions).toHaveLength(1);
    expect(execBody.positions[0]?.symbol).toBe('BTCUSDT');
    expect(execBody.positions[0]?.side).toBe('LONG');

    // 4. Re-executing same card returns 409 CONFLICT
    const dupExec = await app.inject({
      method: 'POST',
      url: `/api/copilot/messages/${proposalMsg.id}/execute`,
      headers: { cookie },
      payload: {},
    });
    expect(dupExec.statusCode).toBe(409);
  });

  it('auto-executes when Auto-Execute is ON, blocks opposite-side flip, and supports TP/SL, close, and order cancel actions', async () => {
    const { cookie } = await registerUser('auto@test.local', 'autouser');
    const session = await createSession(cookie);

    await app.inject({
      method: 'PATCH',
      url: '/api/copilot/preferences',
      headers: { cookie },
      payload: { autoExecute: true },
    });

    // 1. Auto-execute BTC LONG
    const openStream = await sendStream(cookie, session.id, {
      content: 'BTC 롱 시장가 진입해 줘',
    });
    const openMsgEv = openStream.events.find((e) => e.type === 'message');
    expect(openMsgEv?.type).toBe('message');
    if (openMsgEv?.type !== 'message') throw new Error('Expected message');
    expect(openMsgEv.message.actionStatus).toBe('EXECUTED');
    expect(openMsgEv.accountSnapshot?.positions).toHaveLength(1);

    // 2. Opposite-side SHORT flip must NOT auto-execute (hard guardrail)
    const flipStream = await sendStream(cookie, session.id, {
      content: 'BTC 숏으로 반전 진입해 줘',
    });
    const flipMsgEv = flipStream.events.find((e) => e.type === 'message');
    expect(flipMsgEv?.type).toBe('message');
    if (flipMsgEv?.type !== 'message') throw new Error('Expected message');
    expect(flipMsgEv.message.actionStatus).toBe('PENDING');
    expect(flipMsgEv.message.actionProposal?.requiresConfirmation).toBe(true);

    // Reject the flip proposal
    const rejRes = await app.inject({
      method: 'POST',
      url: `/api/copilot/messages/${flipMsgEv.message.id}/reject`,
      headers: { cookie },
    });
    expect(rejRes.statusCode).toBe(200);
    expect(rejRes.json<RejectCopilotActionResponse>().message.actionStatus).toBe(
      'REJECTED',
    );

    // 3. Auto-execute UPDATE_TPSL on held BTC LONG
    const tpslStream = await sendStream(cookie, session.id, {
      content: 'BTC 익절 102000 손절 91000으로 TP/SL 수정해 줘',
    });
    const tpslEv = tpslStream.events.find((e) => e.type === 'message');
    expect(tpslEv?.type).toBe('message');
    if (tpslEv?.type !== 'message') throw new Error('Expected message');
    expect(tpslEv.message.actionStatus).toBe('EXECUTED');
    expect(tpslEv.accountSnapshot?.positions[0]?.takeProfitPrice).toBe(102_000);
    expect(tpslEv.accountSnapshot?.positions[0]?.stopLossPrice).toBe(91_000);

    // 4. Auto-execute LIMIT order on ETH then CANCEL_ORDER and CANCEL_ALL_ORDERS
    const limitStream = await sendStream(cookie, session.id, {
      content: 'ETH 지정가 3200 롱 걸어줘',
    });
    const limitEv = limitStream.events.find((e) => e.type === 'message');
    expect(limitEv?.type).toBe('message');
    if (limitEv?.type !== 'message') throw new Error('Expected message');
    expect(limitEv.message.actionStatus).toBe('EXECUTED');
    expect(
      limitEv.accountSnapshot?.openOrders.some(
        (o) => o.symbol === 'ETHUSDT' && o.type === 'LIMIT',
      ),
    ).toBe(true);

    const cancelOne = await sendStream(cookie, session.id, {
      content: 'ETH 미체결 취소해 줘',
    });
    const cancelOneEv = cancelOne.events.find((e) => e.type === 'message');
    expect(cancelOneEv?.type).toBe('message');
    if (cancelOneEv?.type === 'message') {
      expect(cancelOneEv.message.actionProposal?.actionType).toBe('CANCEL_ORDER');
      expect(cancelOneEv.message.actionStatus).toBe('EXECUTED');
    }

    // 5. Auto-execute CLOSE_POSITION on BTC
    const closeStream = await sendStream(cookie, session.id, {
      content: 'BTC 포지션 전량 청산해 줘',
    });
    const closeEv = closeStream.events.find((e) => e.type === 'message');
    expect(closeEv?.type).toBe('message');
    if (closeEv?.type !== 'message') throw new Error('Expected message');
    expect(closeEv.message.actionStatus).toBe('EXECUTED');
    expect(closeEv.accountSnapshot?.positions).toHaveLength(0);

    // 6. Auto-execute UPDATE_PREFERENCE
    const prefStream = await sendStream(cookie, session.id, {
      content: 'BTC 레버리지 15x 교차 모드로 변경해 줘',
    });
    const prefEv = prefStream.events.find((e) => e.type === 'message');
    expect(prefEv?.type).toBe('message');
    if (prefEv?.type === 'message') {
      expect(prefEv.message.actionProposal?.actionType).toBe('UPDATE_PREFERENCE');
      expect(prefEv.message.actionStatus).toBe('EXECUTED');
    }
  });

  it('handles LOW confidence choices (hold, conditional limit, small market)', async () => {
    const { cookie } = await registerUser('low@test.local', 'lowuser');
    const session = await createSession(cookie);

    await app.inject({
      method: 'PATCH',
      url: '/api/copilot/preferences',
      headers: { cookie },
      payload: { autoExecute: true },
    });

    // Trigger LOW confidence -> held even with autoExecute=true
    const lowStream = await sendStream(cookie, session.id, {
      content: 'BTC 지표랑 뉴스가 충돌해서 애매한데 진입할까?',
    });
    const lowEv = lowStream.events.find((e) => e.type === 'message');
    expect(lowEv?.type).toBe('message');
    if (lowEv?.type !== 'message') throw new Error('Expected message');
    expect(lowEv.message.confidence).toBe('LOW');
    expect(lowEv.message.actionStatus).toBe('PENDING');
    expect(lowEv.message.choices).toHaveLength(3);

    // Choice 1: LOW_CONFIDENCE_HOLD -> 0ms hold & prior PENDING rejected
    const holdStream = await sendStream(cookie, session.id, {
      content: '관망 유지',
      selectedSymbol: 'BTCUSDT',
      choiceKind: 'LOW_CONFIDENCE_HOLD',
    });
    const holdEv = holdStream.events.find((e) => e.type === 'message');
    expect(holdEv?.type).toBe('message');
    if (holdEv?.type === 'message') {
      expect(holdEv.message.content).toContain('관망');
    }

    // Choice 2: LOW_CONFIDENCE_LIMIT -> places resting LIMIT order
    const limitStream = await sendStream(cookie, session.id, {
      content: '조건부 지정가 걸기',
      selectedSymbol: 'BTCUSDT',
      choiceKind: 'LOW_CONFIDENCE_LIMIT',
    });
    const limitEv = limitStream.events.find((e) => e.type === 'message');
    expect(limitEv?.type).toBe('message');
    if (limitEv?.type !== 'message') throw new Error('Expected message');
    expect(limitEv.message.actionProposal?.orderParams?.type).toBe('LIMIT');
    expect(limitEv.message.actionStatus).toBe('EXECUTED');

    // Choice 3: LOW_CONFIDENCE_SMALL_MARKET -> enters with half margin
    const smallStream = await sendStream(cookie, session.id, {
      content: '소액(절반 비중) 시장가 진입',
      selectedSymbol: 'SOLUSDT',
      choiceKind: 'LOW_CONFIDENCE_SMALL_MARKET',
    });
    const smallEv = smallStream.events.find((e) => e.type === 'message');
    expect(smallEv?.type).toBe('message');
    if (smallEv?.type !== 'message') throw new Error('Expected message');
    expect(smallEv.message.actionStatus).toBe('EXECUTED');
    expect(smallEv.accountSnapshot?.positions[0]?.symbol).toBe('SOLUSDT');
  });

  it('guards against >1% PRICE_DRIFT and allows forcePriceDrift confirmation, plus expires PENDING cards on resetAccount', async () => {
    const { cookie } = await registerUser('drift@test.local', 'driftuser');
    const session = await createSession(cookie);

    const stream = await sendStream(cookie, session.id, {
      content: 'BTC 롱 진입 제안해 줘',
    });
    const msgEv = stream.events.find((e) => e.type === 'message');
    if (msgEv?.type !== 'message') throw new Error('Expected message');
    const msgId = msgEv.message.id;

    // Spike BTC price by +2% (95,000 -> 96,900)
    marketHub.setPrice('BTCUSDT', 96_900);

    const driftRes = await app.inject({
      method: 'POST',
      url: `/api/copilot/messages/${msgId}/execute`,
      headers: { cookie },
      payload: {},
    });
    expect(driftRes.statusCode).toBe(409);
    const driftErr = driftRes.json<ApiErrorResponse>();
    expect(driftErr.error.code).toBe('PRICE_DRIFT');
    const details = driftErr.error.details as PriceDriftDetailsDto;
    expect(details.referenceMarkPrice).toBe(95_000);
    expect(details.currentMarkPrice).toBe(96_900);
    expect(details.driftPercent).toBe(2);

    // Re-confirm with forcePriceDrift: true -> executes cleanly
    const forceRes = await app.inject({
      method: 'POST',
      url: `/api/copilot/messages/${msgId}/execute`,
      headers: { cookie },
      payload: { forcePriceDrift: true, sizeMultiplier: 0.5 },
    });
    expect(forceRes.statusCode).toBe(200);
    expect(forceRes.json<ExecuteCopilotActionResponse>().message.actionStatus).toBe(
      'EXECUTED',
    );

    // Create another PENDING proposal then call resetAccount
    const stream2 = await sendStream(cookie, session.id, {
      content: 'ETH 롱 진입 제안해 줘',
    });
    const msg2Ev = stream2.events.find((e) => e.type === 'message');
    if (msg2Ev?.type !== 'message') throw new Error('Expected message');
    expect(msg2Ev.message.actionStatus).toBe('PENDING');

    const resetRes = await app.inject({
      method: 'POST',
      url: '/api/account/reset',
      headers: { cookie },
    });
    expect(resetRes.statusCode).toBe(200);

    // Session & messages preserved; EXECUTED stays EXECUTED; PENDING becomes EXPIRED
    const sessionRes = await app.inject({
      method: 'GET',
      url: `/api/copilot/sessions/${session.id}`,
      headers: { cookie },
    });
    expect(sessionRes.statusCode).toBe(200);
    const sessionData = sessionRes.json<GetCopilotSessionResponse>();
    const firstCard = sessionData.messages.find((m) => m.id === msgId);
    const secondCard = sessionData.messages.find((m) => m.id === msg2Ev.message.id);
    expect(firstCard?.actionStatus).toBe('EXECUTED');
    expect(secondCard?.actionStatus).toBe('EXPIRED');
  });

  it('enforces 503 COPILOT_UNAVAILABLE when live mode has no key and 429 RATE_LIMITED on quota breach', async () => {
    const liveApp = await buildApp({
      config: loadConfig({
        ...process.env,
        JWT_SECRET: 'test-live-copilot-jwt-secret-key-at-least-32-chars',
        MARKET_MODE: 'mock',
        COPILOT_MODE: 'live',
        GEMINI_API_KEY: '',
        COPILOT_RATE_LIMIT_PER_MINUTE: '1',
        COPILOT_DAILY_LIMIT: '5',
        NODE_ENV: 'test',
        DATABASE_URL: dbUrl,
      }),
      logger: false,
      prisma,
      marketHub,
    });

    try {
      const reg = await liveApp.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: {
          email: 'live@test.local',
          nickname: 'liveuser',
          password: 'password123',
        },
      });
      const cookie = extractCfsCookie(reg.headers['set-cookie']);
      const sessRes = await liveApp.inject({
        method: 'POST',
        url: '/api/copilot/sessions',
        headers: { cookie },
        payload: {},
      });
      const sessionId = sessRes.json<CreateCopilotSessionResponse>().session.id;

      const unavailable = await liveApp.inject({
        method: 'POST',
        url: `/api/copilot/sessions/${sessionId}/messages/stream`,
        headers: { cookie },
        payload: { content: 'BTC 분석해 줘' },
      });
      expect(unavailable.statusCode).toBe(503);
      expect(unavailable.json<ApiErrorResponse>().error.code).toBe(
        'COPILOT_UNAVAILABLE',
      );
    } finally {
      await liveApp.close();
    }

    // Separate app with minute limit = 1 in mock mode to verify 429 RATE_LIMITED
    const rlApp = await buildApp({
      config: loadConfig({
        ...process.env,
        JWT_SECRET: 'test-rl-copilot-jwt-secret-key-at-least-32-chars',
        MARKET_MODE: 'mock',
        COPILOT_MODE: 'mock',
        COPILOT_RATE_LIMIT_PER_MINUTE: '1',
        COPILOT_DAILY_LIMIT: '5',
        NODE_ENV: 'test',
        DATABASE_URL: dbUrl,
      }),
      logger: false,
      prisma,
      marketHub,
    });

    try {
      const reg = await rlApp.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: {
          email: 'rl@test.local',
          nickname: 'rluser',
          password: 'password123',
        },
      });
      const cookie = extractCfsCookie(reg.headers['set-cookie']);
      const sessRes = await rlApp.inject({
        method: 'POST',
        url: '/api/copilot/sessions',
        headers: { cookie },
        payload: {},
      });
      const sessionId = sessRes.json<CreateCopilotSessionResponse>().session.id;

      const first = await rlApp.inject({
        method: 'POST',
        url: `/api/copilot/sessions/${sessionId}/messages/stream`,
        headers: { cookie },
        payload: { content: 'BTC 시황 어때?' },
      });
      expect(first.statusCode).toBe(200);

      const second = await rlApp.inject({
        method: 'POST',
        url: `/api/copilot/sessions/${sessionId}/messages/stream`,
        headers: { cookie },
        payload: { content: 'BTC 롱 진입해 줘' },
      });
      expect(second.statusCode).toBe(429);
      expect(second.json<ApiErrorResponse>().error.code).toBe('RATE_LIMITED');
    } finally {
      await rlApp.close();
    }
  });

  describe('required stop loss', () => {
    /** Runs one plan as if the AI had returned it, with auto-execute on. */
    async function setup(nickname: string) {
      const { cookie } = await registerUser(`${nickname}@test.local`, nickname);
      const session = await createSession(cookie);
      const setPreference = (payload: Record<string, unknown>) =>
        app.inject({
          method: 'PATCH',
          url: '/api/copilot/preferences',
          headers: { cookie },
          payload,
        });
      await setPreference({ autoExecute: true });
      const order = await app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { cookie },
        payload: {
          symbol: 'BTCUSDT',
          side: 'BUY',
          type: 'MARKET',
          marginMode: 'ISOLATED',
          leverage: 10,
          quantity: 0.01,
          takeProfitPrice: 100_000,
          stopLossPrice: 92_000,
        },
      });
      expect(order.statusCode).toBe(201);

      let plan: RawCopilotPlan;
      const provider: CopilotProvider = {
        getRuntimeSource: () => 'MOCK_COPILOT',
        getModelName: () => 'scripted',
        analyzeAndPlan: async () => ({
          content: 'scripted',
          confidence: 'HIGH',
          sources: [],
          plan,
        }),
      };
      const scriptedApp = await buildApp({
        config: loadConfig({
          ...process.env,
          JWT_SECRET: 'test-copilot-jwt-secret-key-at-least-32-chars',
          MARKET_MODE: 'mock',
          NODE_ENV: 'test',
          DATABASE_URL: dbUrl,
        }),
        logger: false,
        prisma,
        marketHub,
        copilotProvider: provider,
      });

      const runPlan = async (params: Partial<RawCopilotPlan>) => {
        plan = {
          actionType: 'NO_TRADE',
          symbol: 'BTCUSDT',
          summary: 'AI 제안',
          reason: 'AI 근거',
          ...params,
        };
        const res = await scriptedApp.inject({
          method: 'POST',
          url: `/api/copilot/sessions/${session.id}/messages/stream`,
          headers: { cookie },
          payload: { content: 'BTC 정리해 줘' },
        });
        const ev = parseSseEvents(res.body).find((e) => e.type === 'message');
        if (ev?.type !== 'message') throw new Error('Expected message');
        return ev.message;
      };
      const execute = (messageId: string) =>
        app.inject({
          method: 'POST',
          url: `/api/copilot/messages/${messageId}/execute`,
          headers: { cookie },
          payload: {},
        });
      const position = () => prisma.position.findFirstOrThrow();
      const openTypes = async () =>
        (await prisma.order.findMany({ where: { status: 'OPEN' } }))
          .map((o) => o.type)
          .sort();
      const stopOrder = () =>
        prisma.order.findFirstOrThrow({
          where: { status: 'OPEN', type: 'STOP_MARKET' },
        });
      return { cookie, scriptedApp, setPreference, runPlan, execute, position, openTypes, stopOrder };
    }

    it('keeps the stop loss when the AI plan clears it', async () => {
      const t = await setup('keepsl');
      try {
        const msg = await t.runPlan({
          actionType: 'UPDATE_TPSL',
          tpSlParams: { takeProfitPrice: 101_000, stopLossPrice: null },
        });
        expect(msg.actionStatus).toBe('EXECUTED');
        expect(msg.actionProposal?.guardrailWarnings).toHaveLength(1);
        expect(await t.position()).toMatchObject({
          takeProfitPrice: 101_000,
          stopLossPrice: 92_000,
        });
        expect(await t.openTypes()).toEqual(['STOP_MARKET', 'TAKE_PROFIT_MARKET']);
      } finally {
        await t.scriptedApp.close();
      }
    });

    it('refuses to cancel the stop loss order, even when the user approves the card', async () => {
      const t = await setup('cancelsl');
      try {
        const msg = await t.runPlan({
          actionType: 'CANCEL_ORDER',
          cancelOrderId: (await t.stopOrder()).id,
        });
        expect(msg.actionStatus).toBe('PENDING');
        expect((await t.execute(msg.id)).statusCode).toBe(400);
        expect((await t.position()).stopLossPrice).toBe(92_000);
      } finally {
        await t.scriptedApp.close();
      }
    });

    it('cancels everything except the stop loss on CANCEL_ALL_ORDERS', async () => {
      const t = await setup('cancelall');
      try {
        const limit = await app.inject({
          method: 'POST',
          url: '/api/orders',
          headers: { cookie: t.cookie },
          payload: {
            symbol: 'BTCUSDT',
            side: 'BUY',
            type: 'LIMIT',
            price: 80_000,
            marginMode: 'ISOLATED',
            leverage: 10,
            quantity: 0.01,
          },
        });
        expect(limit.statusCode).toBe(201);
        const msg = await t.runPlan({ actionType: 'CANCEL_ALL_ORDERS' });
        expect(msg.actionStatus).toBe('EXECUTED');
        expect(await t.openTypes()).toEqual(['STOP_MARKET']);
        expect((await t.position()).stopLossPrice).toBe(92_000);
      } finally {
        await t.scriptedApp.close();
      }
    });

    it('applies the current setting to cards that were proposed while it was off', async () => {
      const t = await setup('latecard');
      try {
        await t.setPreference({ autoExecute: false, requireStopLoss: false });
        const clear = await t.runPlan({
          actionType: 'UPDATE_TPSL',
          tpSlParams: { takeProfitPrice: 101_000, stopLossPrice: null },
        });
        const unprotected = await t.runPlan({
          actionType: 'PLACE_ORDER',
          orderParams: { side: 'BUY', type: 'MARKET', quantity: 0.01 },
        });
        await t.setPreference({ requireStopLoss: true });
        expect((await t.execute(clear.id)).statusCode).toBe(400);
        expect((await t.execute(unprotected.id)).statusCode).toBe(400);
        expect(await t.position()).toMatchObject({ quantity: 0.01, stopLossPrice: 92_000 });
      } finally {
        await t.scriptedApp.close();
      }
    });

    it('never turns a reducing order into an unprotected entry', async () => {
      const t = await setup('reduceonly');
      try {
        const msg = await t.runPlan({
          actionType: 'PLACE_ORDER',
          orderParams: { side: 'SELL', type: 'MARKET', quantity: 0.01 },
        });
        expect(msg.actionStatus).toBe('PENDING');
        const closed = await app.inject({
          method: 'POST',
          url: '/api/positions/BTCUSDT/close',
          headers: { cookie: t.cookie },
          payload: {},
        });
        expect(closed.statusCode).toBe(200);
        expect((await t.execute(msg.id)).statusCode).toBe(400);
        expect(await prisma.position.count()).toBe(0);
      } finally {
        await t.scriptedApp.close();
      }
    });

    it('still removes the stop loss when the setting is off', async () => {
      const t = await setup('slallowed');
      try {
        await t.setPreference({ requireStopLoss: false });
        await t.runPlan({
          actionType: 'UPDATE_TPSL',
          tpSlParams: { takeProfitPrice: 101_000, stopLossPrice: null },
        });
        expect(await t.position()).toMatchObject({
          takeProfitPrice: 101_000,
          stopLossPrice: null,
        });
        await t.runPlan({ actionType: 'CANCEL_ALL_ORDERS' });
        expect(await t.openTypes()).toEqual([]);
      } finally {
        await t.scriptedApp.close();
      }
    });

    it('picks the resting limit order, not the stop loss, when asked to cancel', async () => {
      const t = await setup('picklimit');
      try {
        await app.inject({
          method: 'POST',
          url: '/api/orders',
          headers: { cookie: t.cookie },
          payload: {
            symbol: 'BTCUSDT',
            side: 'BUY',
            type: 'LIMIT',
            price: 80_000,
            marginMode: 'ISOLATED',
            leverage: 10,
            quantity: 0.01,
          },
        });
        // Re-creates the TP/SL orders so that they are newer than the limit order
        const tpsl = await app.inject({
          method: 'PATCH',
          url: '/api/positions/BTCUSDT/tpsl',
          headers: { cookie: t.cookie },
          payload: { takeProfitPrice: 101_000, stopLossPrice: 91_000 },
        });
        expect(tpsl.statusCode).toBe(200);
        const session = await createSession(t.cookie);
        await sendStream(t.cookie, session.id, { content: 'BTC 미체결 취소해 줘' });
        expect(await t.openTypes()).toEqual(['STOP_MARKET', 'TAKE_PROFIT_MARKET']);
      } finally {
        await t.scriptedApp.close();
      }
    });
  });
});
