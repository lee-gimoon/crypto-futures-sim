import type { FastifyInstance } from 'fastify';
import {
  leaderboardQuerySchema,
  type LeaderboardResponse,
} from '@crypto-futures-sim/shared';
import { optionalAuth } from '../auth/jwt.js';
import type { TradingEngine } from '../engine/trading-engine.js';

export function registerLeaderboardRoutes(
  app: FastifyInstance,
  tradingEngine: TradingEngine,
): void {
  app.get(
    '/api/leaderboard',
    { preHandler: [optionalAuth] },
    async (request): Promise<LeaderboardResponse> => {
      const { sortBy, limit } = leaderboardQuerySchema.parse(request.query);
      return tradingEngine.getLeaderboard(sortBy, limit, request.userId);
    },
  );
}
