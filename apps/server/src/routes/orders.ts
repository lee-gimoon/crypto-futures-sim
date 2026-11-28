import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  cancelAllOrdersQuerySchema,
  createOrderSchema,
  listOrdersQuerySchema,
  type CancelAllOrdersResponse,
  type CancelOrderResponse,
  type CreateOrderResponse,
  type ListOrdersResponse,
} from '@crypto-futures-sim/shared';
import { requireAuth } from '../auth/jwt.js';
import { getUserLastResetAt } from '../engine/account-queries.js';
import { toOrderDto } from '../engine/mappers.js';
import type { TradingEngine } from '../engine/trading-engine.js';

export interface OrderRoutesDeps {
  prisma: PrismaClient;
  tradingEngine: TradingEngine;
}

const orderIdParamsSchema = z.object({
  id: z.string().min(1),
});

export function registerOrderRoutes(
  app: FastifyInstance,
  deps: OrderRoutesDeps,
): void {
  const { prisma, tradingEngine } = deps;

  app.post(
    '/api/orders',
    { preHandler: [requireAuth] },
    async (request, reply): Promise<CreateOrderResponse> => {
      const input = createOrderSchema.parse(request.body);
      const result = await tradingEngine.placeOrder(request.userId!, input);
      return reply.status(201).send(result);
    },
  );

  app.get(
    '/api/orders',
    { preHandler: [requireAuth] },
    async (request): Promise<ListOrdersResponse> => {
      const { status, symbol, limit } = listOrdersQuerySchema.parse(
        request.query,
      );
      const lastResetAt = await getUserLastResetAt(prisma, request.userId!);
      const rows = await prisma.order.findMany({
        where: {
          userId: request.userId!,
          ...(symbol ? { symbol } : {}),
          status: status === 'OPEN' ? 'OPEN' : { not: 'OPEN' },
          ...(lastResetAt ? { createdAt: { gt: lastResetAt } } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
      });
      return { orders: rows.map(toOrderDto) };
    },
  );

  app.delete(
    '/api/orders/:id',
    { preHandler: [requireAuth] },
    async (request): Promise<CancelOrderResponse> => {
      const { id } = orderIdParamsSchema.parse(request.params);
      return tradingEngine.cancelOrder(request.userId!, id);
    },
  );

  app.delete(
    '/api/orders',
    { preHandler: [requireAuth] },
    async (request): Promise<CancelAllOrdersResponse> => {
      const { symbol } = cancelAllOrdersQuerySchema.parse(request.query);
      return tradingEngine.cancelAllOrders(request.userId!, symbol);
    },
  );
}
