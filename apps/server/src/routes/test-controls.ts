import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SYMBOLS, SYMBOL_SPECS, symbolSchema } from '@crypto-futures-sim/shared';
import type { LiquidationMonitor } from '../engine/liquidation-monitor.js';
import type { MarketHub } from '../market/market-hub.js';

const setPriceBodySchema = z.object({
  symbol: symbolSchema,
  price: z.number().finite().positive(),
});

export interface TestControlRouteDeps {
  marketHub: MarketHub;
  liquidationMonitor: LiquidationMonitor;
}

export function registerTestControlRoutes(
  app: FastifyInstance,
  deps: TestControlRouteDeps,
): void {
  const { marketHub, liquidationMonitor } = deps;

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
    await liquidationMonitor.waitForPending();
    return {
      ok: true,
      prices: marketHub.getMarkPrices(),
    };
  });
}
