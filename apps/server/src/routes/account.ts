import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import {
  listFundingQuerySchema,
  listLedgerQuerySchema,
  updatePreferenceSchema,
  type AccountSummaryResponse,
  type LedgerResponse,
  type ListFundingPaymentsResponse,
  type PortfolioResponse,
  type PreferencesResponse,
  type ResetAccountResponse,
  type UpdatePreferenceResponse,
} from '@crypto-futures-sim/shared';
import { requireAuth } from '../auth/jwt.js';
import { getUserLastResetAt } from '../engine/account-queries.js';
import { toFundingPaymentDto, toLedgerDto } from '../engine/mappers.js';
import type { TradingEngine } from '../engine/trading-engine.js';

export interface AccountRoutesDeps {
  prisma: PrismaClient;
  tradingEngine: TradingEngine;
}

export function registerAccountRoutes(
  app: FastifyInstance,
  deps: AccountRoutesDeps,
): void {
  const { prisma, tradingEngine } = deps;

  app.get(
    '/api/account/summary',
    { preHandler: [requireAuth] },
    async (request): Promise<AccountSummaryResponse> => {
      const account = await tradingEngine.getAccountSummary(request.userId!);
      return { account };
    },
  );

  app.get(
    '/api/account/preferences',
    { preHandler: [requireAuth] },
    async (request): Promise<PreferencesResponse> => {
      const preferences = await tradingEngine.getPreferences(request.userId!);
      return { preferences };
    },
  );

  app.patch(
    '/api/account/preferences',
    { preHandler: [requireAuth] },
    async (request): Promise<UpdatePreferenceResponse> => {
      const input = updatePreferenceSchema.parse(request.body);
      const preference = await tradingEngine.updatePreference(
        request.userId!,
        input,
      );
      return { preference };
    },
  );

  app.post(
    '/api/account/reset',
    { preHandler: [requireAuth] },
    async (request): Promise<ResetAccountResponse> => {
      return tradingEngine.resetAccount(request.userId!);
    },
  );

  app.get(
    '/api/account/portfolio',
    { preHandler: [requireAuth] },
    async (request): Promise<PortfolioResponse> => {
      const portfolio = await tradingEngine.getPortfolioStats(request.userId!);
      return { portfolio };
    },
  );

  app.get(
    '/api/account/ledger',
    { preHandler: [requireAuth] },
    async (request): Promise<LedgerResponse> => {
      const { limit } = listLedgerQuerySchema.parse(request.query);
      const rows = await prisma.ledgerEntry.findMany({
        where: { userId: request.userId! },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
      });
      return { entries: rows.map(toLedgerDto) };
    },
  );

  app.get(
    '/api/account/funding',
    { preHandler: [requireAuth] },
    async (request): Promise<ListFundingPaymentsResponse> => {
      const { symbol, limit } = listFundingQuerySchema.parse(request.query);
      const lastResetAt = await getUserLastResetAt(prisma, request.userId!);
      const rows = await prisma.fundingPayment.findMany({
        where: {
          userId: request.userId!,
          ...(symbol ? { symbol } : {}),
          ...(lastResetAt ? { createdAt: { gt: lastResetAt } } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
      });
      return { payments: rows.map(toFundingPaymentDto) };
    },
  );
}
