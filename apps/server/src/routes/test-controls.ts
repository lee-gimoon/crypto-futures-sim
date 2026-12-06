import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SYMBOLS, SYMBOL_SPECS, symbolSchema } from '@crypto-futures-sim/shared';
import type { FundingMonitor } from '../engine/funding-monitor.js';
import type { LiquidationMonitor } from '../engine/liquidation-monitor.js';
import type { MarketHub } from '../market/market-hub.js';

const setPriceBodySchema = z.object({
  symbol: symbolSchema,
  price: z.number().finite().positive(),
});

const setFundingRateBodySchema = z.object({
  symbol: symbolSchema,
  fundingRate: z.number().finite().min(-1).max(1),
});

const triggerFundingBodySchema = z.object({
  symbol: symbolSchema.optional(),
  fundingRate: z.number().finite().min(-1).max(1).optional(),
  markPrice: z.number().finite().positive().optional(),
  fundingTime: z.number().int().positive().optional(),
});

export interface TestControlRouteDeps {
  marketHub: MarketHub;
  liquidationMonitor: LiquidationMonitor;
  fundingMonitor: FundingMonitor;
}

export function registerTestControlRoutes(
  app: FastifyInstance,
  deps: TestControlRouteDeps,
): void {
  const { marketHub, liquidationMonitor, fundingMonitor } = deps;

  app.post('/api/test/price', async (req) => {
    const body = setPriceBodySchema.parse(req.body);
    marketHub.setPrice(body.symbol, body.price);
    await liquidationMonitor.waitForPending();
    return {
      ok: true,
      symbol: body.symbol,
      markPrice: marketHub.getMarkPrice(body.symbol),
    };
  });

  app.post('/api/test/reset-prices', async () => {
    for (const symbol of SYMBOLS) {
      marketHub.setPrice(symbol, SYMBOL_SPECS[symbol].defaultReferencePrice);
    }
    marketHub.resetFundingRates();
    await liquidationMonitor.waitForPending();
    return {
      ok: true,
      prices: marketHub.getMarkPrices(),
    };
  });

  app.post('/api/test/funding-rate', async (req) => {
    const body = setFundingRateBodySchema.parse(req.body);
    marketHub.setFundingRate(body.symbol, body.fundingRate);
    return {
      ok: true,
      symbol: body.symbol,
      fundingRate: marketHub.getTicker(body.symbol).fundingRate,
    };
  });

  app.post('/api/test/funding', async (req) => {
    const body = triggerFundingBodySchema.parse(req.body ?? {});
    const result = await fundingMonitor.settleFundingNow(body);
    await liquidationMonitor.waitForPending();
    return {
      ok: true,
      ...result,
    };
  });
}
