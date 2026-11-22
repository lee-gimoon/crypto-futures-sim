import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import websocket from '@fastify/websocket';
import { ZodError } from 'zod';
import {
  SYMBOLS,
  type ApiErrorResponse,
  type FeedSource,
  type HealthResponse,
} from '@crypto-futures-sim/shared';
import { loadConfig, type AppConfig } from './config.js';
import { AppError } from './errors.js';

export interface BuildAppOptions {
  config?: AppConfig;
  logger?: boolean;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = options.config ?? loadConfig();
  const startedAt = Date.now();

  const app = Fastify({
    logger: options.logger ?? config.NODE_ENV === 'development',
  });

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

    if (err instanceof ZodError) {
      const payload: ApiErrorResponse = {
        error: {
          code: 'VALIDATION_ERROR',
          message: err.issues[0]?.message ?? '입력값이 올바르지 않습니다.',
          details: err.issues,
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

  app.get('/api/health', async (): Promise<HealthResponse> => {
    const feedSource: FeedSource =
      config.MARKET_MODE === 'mock' ? 'SIMULATED_FALLBACK' : 'BINANCE_LIVE';
    return {
      ok: true,
      feedSource,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      symbols: [...SYMBOLS],
    };
  });

  return app;
}
