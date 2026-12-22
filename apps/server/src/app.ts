import Fastify, { type FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import websocket from '@fastify/websocket';
import { ZodError } from 'zod';
import {
  SYMBOLS,
  type ApiErrorResponse,
  type HealthResponse,
} from '@crypto-futures-sim/shared';
import { registerAuthRoutes } from './auth/routes.js';
import { isHttpsSite, loadConfig, type AppConfig } from './config.js';
import { CopilotActionExecutor } from './copilot/action-executor.js';
import { CopilotContextBuilder } from './copilot/context-builder.js';
import { CopilotService } from './copilot/copilot-service.js';
import { BinanceDerivativesClient } from './copilot/derivatives-client.js';
import {
  createCopilotProvider,
  type CopilotProvider,
} from './copilot/provider.js';
import { CopilotRateLimiter } from './copilot/rate-limiter.js';
import { getPrisma } from './db/prisma.js';
import { FundingMonitor } from './engine/funding-monitor.js';
import { LiquidationMonitor } from './engine/liquidation-monitor.js';
import { TradingEngine } from './engine/trading-engine.js';
import { UserLock } from './engine/user-lock.js';
import { AppError } from './errors.js';
import { MarketHub } from './market/market-hub.js';
import { registerAccountRoutes } from './routes/account.js';
import { registerCopilotRoutes } from './routes/copilot.js';
import { registerLeaderboardRoutes } from './routes/leaderboard.js';
import { registerMarketRoutes } from './routes/market.js';
import { registerOrderRoutes } from './routes/orders.js';
import { registerPositionRoutes } from './routes/positions.js';
import { registerTestControlRoutes } from './routes/test-controls.js';
import { WsServer } from './ws/ws-server.js';

export interface BuildAppOptions {
  config?: AppConfig;
  logger?: boolean;
  prisma?: PrismaClient;
  marketHub?: MarketHub;
  copilotProvider?: CopilotProvider;
  startFeed?: boolean;
}

export interface ServerServices {
  prisma: PrismaClient;
  marketHub: MarketHub;
  userLock: UserLock;
  tradingEngine: TradingEngine;
  liquidationMonitor: LiquidationMonitor;
  fundingMonitor: FundingMonitor;
  wsServer: WsServer;
  copilotService: CopilotService;
}

declare module 'fastify' {
  interface FastifyInstance {
    services: ServerServices;
  }
}

interface ZodLikeIssue {
  message?: unknown;
}

interface ZodLikeError {
  issues: ZodLikeIssue[];
}

function isZodError(err: unknown): err is ZodLikeError {
  if (err instanceof ZodError) {
    return true;
  }
  if (
    err instanceof Error &&
    err.name === 'ZodError' &&
    'issues' in err &&
    Array.isArray((err as { issues?: unknown }).issues)
  ) {
    return true;
  }
  return false;
}

function isBadRequestError(err: unknown): boolean {
  if (err instanceof SyntaxError) {
    return true;
  }
  if (typeof err === 'object' && err !== null && 'statusCode' in err) {
    const statusCode = (err as { statusCode?: unknown }).statusCode;
    if (
      typeof statusCode === 'number' &&
      statusCode >= 400 &&
      statusCode < 500
    ) {
      return true;
    }
  }
  return false;
}

export async function buildApp(
  options: BuildAppOptions = {},
): Promise<FastifyInstance> {
  const config = options.config ?? loadConfig();
  const startedAt = Date.now();

  const app = Fastify({
    logger: options.logger ?? config.NODE_ENV === 'development',
    // Only listed proxies may set the client IP and protocol; other X-Forwarded-* is ignored.
    trustProxy: config.TRUST_PROXY.length > 0 ? config.TRUST_PROXY : false,
  });

  app.decorateRequest('userId', null);

  await app.register(cors, {
    origin: config.CLIENT_ORIGIN,
    credentials: true,
  });

  await app.register(cookie);

  await app.register(jwt, {
    secret: config.JWT_SECRET,
    cookie: {
      cookieName: 'cfs_token',
      signed: false,
    },
  });

  await app.register(websocket);

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) {
      const payload: ApiErrorResponse = {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      };
      return reply.status(err.statusCode).send(payload);
    }

    if (isZodError(err)) {
      const firstIssue = err.issues[0];
      const firstMessage =
        firstIssue && typeof firstIssue.message === 'string'
          ? firstIssue.message
          : undefined;
      const payload: ApiErrorResponse = {
        error: {
          code: 'VALIDATION_ERROR',
          message: firstMessage ?? '입력값이 올바르지 않습니다.',
          details: err.issues,
        },
      };
      return reply.status(400).send(payload);
    }

    if (isBadRequestError(err)) {
      const payload: ApiErrorResponse = {
        error: {
          code: 'VALIDATION_ERROR',
          message: '요청 JSON 형식이 올바르지 않습니다.',
        },
      };
      return reply.status(400).send(payload);
    }

    app.log.error(err);
    const payload: ApiErrorResponse = {
      error: {
        code: 'INTERNAL_ERROR',
        message: '서버 내부 오류가 발생했습니다.',
      },
    };
    return reply.status(500).send(payload);
  });

  app.setNotFoundHandler((_request, reply) => {
    const payload: ApiErrorResponse = {
      error: {
        code: 'NOT_FOUND',
        message: '요청한 경로를 찾을 수 없습니다.',
      },
    };
    return reply.status(404).send(payload);
  });

  const ownsPrisma = options.prisma === undefined;
  const prisma = options.prisma ?? getPrisma(config.DATABASE_URL);

  const ownsMarketHub = options.marketHub === undefined;
  const marketHub =
    options.marketHub ??
    new MarketHub({
      mode: config.MARKET_MODE,
      mockOptions: { autoTick: config.MOCK_AUTO_TICK },
    });

  if (options.startFeed !== false && ownsMarketHub) {
    await marketHub.start();
  }

  const userLock = new UserLock();
  const tradingEngine = new TradingEngine({
    prisma,
    marketHub,
    userLock,
  });
  const liquidationMonitor = new LiquidationMonitor({
    prisma,
    marketHub,
    userLock,
  });
  const fundingMonitor = new FundingMonitor({
    prisma,
    marketHub,
    userLock,
  });
  const wsServer = new WsServer(app, marketHub, tradingEngine, {
    clientOrigin: config.CLIENT_ORIGIN,
    production: config.NODE_ENV === 'production',
  });

  tradingEngine.setNotifier(wsServer);
  liquidationMonitor.setNotifier(wsServer);
  fundingMonitor.setNotifier(wsServer);

  const derivativesClient = new BinanceDerivativesClient({
    mode: marketHub.getMode(),
  });
  const copilotRateLimiter = new CopilotRateLimiter({
    minuteLimit: config.COPILOT_RATE_LIMIT_PER_MINUTE,
    dailyLimit: config.COPILOT_DAILY_LIMIT,
  });
  const copilotProvider =
    options.copilotProvider ??
    createCopilotProvider({
      copilotMode: config.COPILOT_MODE,
      marketMode: marketHub.getMode(),
      geminiApiKey: config.GEMINI_API_KEY,
      geminiModel: config.GEMINI_MODEL,
    });
  const copilotContextBuilder = new CopilotContextBuilder({
    marketHub,
    tradingEngine,
    derivativesClient,
  });
  const copilotActionExecutor = new CopilotActionExecutor({
    marketHub,
    tradingEngine,
  });
  const copilotService = new CopilotService({
    prisma,
    marketHub,
    provider: copilotProvider,
    contextBuilder: copilotContextBuilder,
    actionExecutor: copilotActionExecutor,
    rateLimiter: copilotRateLimiter,
  });

  app.decorate('services', {
    prisma,
    marketHub,
    userLock,
    tradingEngine,
    liquidationMonitor,
    fundingMonitor,
    wsServer,
    copilotService,
  });

  app.get('/api/health', async (): Promise<HealthResponse> => {
    const ok =
      marketHub.getMode() === 'live' ? marketHub.isReadyForTrading() : true;
    return {
      ok,
      feedSource: marketHub.getFeedSource(),
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      symbols: [...SYMBOLS],
    };
  });

  registerAuthRoutes(app, {
    prisma,
    tradingEngine,
    secureCookies: isHttpsSite(config),
  });
  registerMarketRoutes(app, marketHub);
  registerAccountRoutes(app, { prisma, tradingEngine });
  registerOrderRoutes(app, { prisma, tradingEngine });
  registerPositionRoutes(app, { prisma, tradingEngine });
  registerLeaderboardRoutes(app, tradingEngine);
  registerCopilotRoutes(app, {
    copilotService,
    clientOrigin: config.CLIENT_ORIGIN,
  });

  if (
    config.ENABLE_TEST_CONTROLS &&
    config.MARKET_MODE === 'mock' &&
    config.NODE_ENV !== 'production'
  ) {
    registerTestControlRoutes(app, {
      marketHub,
      liquidationMonitor,
      fundingMonitor,
    });
  }

  wsServer.register();

  liquidationMonitor.start();
  fundingMonitor.start();

  app.addHook('onClose', async () => {
    fundingMonitor.stop();
    liquidationMonitor.stop();
    wsServer.stop();
    if (ownsMarketHub) {
      await marketHub.stop();
    }
    await Promise.all([
      liquidationMonitor.waitForPending(),
      fundingMonitor.waitForPending(),
    ]);
    if (ownsPrisma) {
      await prisma.$disconnect();
    }
  });

  return app;
}
