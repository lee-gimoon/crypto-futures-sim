import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  adjustPositionMarginSchema,
  closePositionSchema,
  listTradesQuerySchema,
  symbolSchema,
  updateTpSlSchema,
  type AdjustPositionMarginResponse,
  type ClosePositionResponse,
  type ListPositionsResponse,
  type ListTradesResponse,
  type UpdateTpSlResponse,
} from '@crypto-futures-sim/shared';
import { requireAuth } from '../auth/jwt.js';
import { getUserLastResetAt } from '../engine/account-queries.js';
import { toTradeDto } from '../engine/mappers.js';
import type { TradingEngine } from '../engine/trading-engine.js';

export interface PositionRoutesDeps {
  prisma: PrismaClient;
  tradingEngine: TradingEngine;
}

const symbolParamsSchema = z.object({
  symbol: symbolSchema,
});

export function registerPositionRoutes(
  app: FastifyInstance,
  deps: PositionRoutesDeps,
): void {
  const { prisma, tradingEngine } = deps;

  app.get(
    '/api/positions',
    { preHandler: [requireAuth] },
    async (request): Promise<ListPositionsResponse> => {
      const positions = await tradingEngine.getPositions(request.userId!);
      return { positions };
    },
  );

  app.post(
    '/api/positions/:symbol/close',
    { preHandler: [requireAuth] },
    async (request): Promise<ClosePositionResponse> => {
      const { symbol } = symbolParamsSchema.parse(request.params);
      const body = closePositionSchema.parse(request.body ?? {});
      return tradingEngine.closePosition(
        request.userId!,
        symbol,
        body.quantity,
      );
    },
  );

  app.patch(
    '/api/positions/:symbol/tpsl',
    { preHandler: [requireAuth] },
    async (request): Promise<UpdateTpSlResponse> => {
      const { symbol } = symbolParamsSchema.parse(request.params);
      const body = updateTpSlSchema.parse(request.body);
      return tradingEngine.updatePositionTpSl(request.userId!, symbol, body);
    },
  );

  app.patch(
    '/api/positions/:symbol/margin',
    { preHandler: [requireAuth] },
    async (request): Promise<AdjustPositionMarginResponse> => {
      const { symbol } = symbolParamsSchema.parse(request.params);
      const body = adjustPositionMarginSchema.parse(request.body);
      return tradingEngine.adjustPositionMargin(request.userId!, symbol, body);
    },
  );

  app.get(
    '/api/trades',
    { preHandler: [requireAuth] },
    async (request): Promise<ListTradesResponse> => {
      const { symbol, limit } = listTradesQuerySchema.parse(request.query);
      const lastResetAt = await getUserLastResetAt(prisma, request.userId!);
      const rows = await prisma.trade.findMany({
        where: {
          userId: request.userId!,
          ...(symbol ? { symbol } : {}),
          ...(lastResetAt ? { createdAt: { gt: lastResetAt } } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
      });
      return { trades: rows.map(toTradeDto) };
    },
  );
}
