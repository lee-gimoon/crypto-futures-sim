import type { FastifyInstance } from 'fastify';
import {
  klinesQuerySchema,
  marketTradesQuerySchema,
  orderbookQuerySchema,
  type MarketKlinesResponse,
  type MarketOrderBookResponse,
  type MarketSymbolsResponse,
  type MarketTradesResponse,
} from '@crypto-futures-sim/shared';
import type { MarketHub } from '../market/market-hub.js';

export function registerMarketRoutes(
  app: FastifyInstance,
  marketHub: MarketHub,
): void {
  app.get('/api/market/symbols', async (): Promise<MarketSymbolsResponse> => {
    return {
      feedSource: marketHub.getFeedSource(),
      symbols: marketHub.getAllTickers(),
    };
  });

  app.get(
    '/api/market/klines',
    async (request): Promise<MarketKlinesResponse> => {
      const { symbol, interval, limit } = klinesQuerySchema.parse(request.query);
      const candles = await marketHub.getKlines(symbol, interval, limit);
      return { symbol, interval, candles };
    },
  );

  app.get(
    '/api/market/orderbook',
    async (request): Promise<MarketOrderBookResponse> => {
      const { symbol, limit } = orderbookQuerySchema.parse(request.query);
      return marketHub.getOrderBook(symbol, limit);
    },
  );

  app.get(
    '/api/market/trades',
    async (request): Promise<MarketTradesResponse> => {
      const { symbol, limit } = marketTradesQuerySchema.parse(request.query);
      return {
        symbol,
        trades: marketHub.getRecentTrades(symbol, limit),
      };
    },
  );
}
