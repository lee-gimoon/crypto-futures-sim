import WebSocket from 'ws';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  wsClientMessageSchema,
  type KlineInterval,
  type MarketTickerDto,
  type OrderBookDto,
  type SymbolCode,
  type WsServerMessage,
} from '@crypto-futures-sim/shared';
import { AUTH_COOKIE_NAME } from '../auth/jwt.js';
import type {
  AccountSnapshotPayload,
  EngineNotifier,
  UserEventPayload,
} from '../engine/mappers.js';
import type { TradingEngine } from '../engine/trading-engine.js';
import type { MarketHub } from '../market/market-hub.js';
import type {
  MarketKlineEvent,
  MarketHubStatusChangeEvent,
} from '../market/types.js';
import type { MarketTradeDto } from '@crypto-futures-sim/shared';

export interface WsServerOptions {
  /** Allowed browser origin of the web client (CLIENT_ORIGIN). */
  clientOrigin?: string;
  /** In production only clientOrigin / same-origin pages may open /ws. */
  production?: boolean;
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Cross-Site WebSocket Hijacking guard (mirrors the Spring server's
 * setAllowedOrigins): browsers always send Origin on a WebSocket handshake,
 * so a page from another site cannot open an authenticated /ws session.
 * Requests without Origin (non-browser clients) are allowed, as in Spring.
 */
export function isWsOriginAllowed(
  origin: string | undefined,
  host: string | undefined,
  options: WsServerOptions,
): boolean {
  if (!origin) return true;
  if (options.clientOrigin && origin === options.clientOrigin) return true;

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (host && parsed.host === host) return true;
  return !options.production && LOOPBACK_HOSTNAMES.has(parsed.hostname);
}

interface WsClientState {
  socket: WebSocket;
  userId: string | null;
  symbol: SymbolCode;
  interval: KlineInterval;
}

export class WsServer implements EngineNotifier {
  private readonly app: FastifyInstance;
  private readonly marketHub: MarketHub;
  private readonly tradingEngine: TradingEngine;
  private readonly options: WsServerOptions;
  private readonly clients = new Set<WsClientState>();
  private readonly userClients = new Map<string, Set<WsClientState>>();

  private readonly onTicker = (_ticker: MarketTickerDto): void => {
    this.broadcastTickers();
  };

  private readonly onStatusChange = (_ev: MarketHubStatusChangeEvent): void => {
    this.broadcastTickers();
  };

  private readonly onOrderBook = (orderbook: OrderBookDto): void => {
    const raw = JSON.stringify({ type: 'ORDERBOOK_UPDATE', orderbook } satisfies WsServerMessage);
    for (const client of [...this.clients]) {
      if (client.symbol === orderbook.symbol) {
        this.sendRaw(client, raw);
      }
    }
  };

  private readonly onTrade = (trade: MarketTradeDto): void => {
    const raw = JSON.stringify({ type: 'AGG_TRADE', trade } satisfies WsServerMessage);
    for (const client of [...this.clients]) {
      if (client.symbol === trade.symbol) {
        this.sendRaw(client, raw);
      }
    }
  };

  private readonly onKline = (ev: MarketKlineEvent): void => {
    const raw = JSON.stringify({
      type: 'KLINE_UPDATE',
      symbol: ev.symbol,
      interval: ev.interval,
      candle: ev.candle,
    } satisfies WsServerMessage);
    for (const client of [...this.clients]) {
      if (client.symbol === ev.symbol && client.interval === ev.interval) {
        this.sendRaw(client, raw);
      }
    }
  };

  constructor(
    app: FastifyInstance,
    marketHub: MarketHub,
    tradingEngine: TradingEngine,
    options: WsServerOptions = {},
  ) {
    this.app = app;
    this.marketHub = marketHub;
    this.tradingEngine = tradingEngine;
    this.options = options;
  }

  register(): void {
    this.marketHub.on('ticker', this.onTicker);
    this.marketHub.on('statusChange', this.onStatusChange);
    this.marketHub.on('orderbook', this.onOrderBook);
    this.marketHub.on('trade', this.onTrade);
    this.marketHub.on('kline', this.onKline);

    this.app.get(
      '/ws',
      {
        websocket: true,
        preValidation: async (req, reply) => {
          const origin = req.headers.origin;
          if (!isWsOriginAllowed(origin, req.headers.host, this.options)) {
            await reply.code(403).send({
              error: {
                code: 'UNAUTHORIZED',
                message: '허용되지 않은 출처(Origin)의 WebSocket 연결입니다.',
              },
            });
          }
        },
      },
      (socket, req) => {
      const userId = this.authenticateRequest(req);
      const client: WsClientState = {
        socket,
        userId,
        symbol: 'BTCUSDT',
        interval: '15m',
      };

      this.clients.add(client);
      if (userId) {
        let set = this.userClients.get(userId);
        if (!set) {
          set = new Set();
          this.userClients.set(userId, set);
        }
        set.add(client);
      }

      const cleanup = (): void => {
        this.removeClient(client);
      };

      socket.on('close', cleanup);
      socket.on('error', cleanup);

      socket.on('message', (raw: WebSocket.RawData) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw.toString());
        } catch {
          return;
        }
        const validated = wsClientMessageSchema.safeParse(parsed);
        if (!validated.success) return;

        const msg = validated.data;
        if (msg.type === 'PING') {
          this.sendJson(client, { type: 'PONG', ts: Date.now() });
          return;
        }

        client.symbol = msg.symbol;
        client.interval = msg.interval;
        this.sendSnapshot(client);
      });

      this.sendSnapshot(client);

      if (userId) {
        void this.tradingEngine
          .getAccountSnapshot(userId)
          .then((snapshot) => {
            if (socket.readyState === WebSocket.OPEN) {
              this.sendJson(client, {
                type: 'ACCOUNT_UPDATE',
                account: snapshot.account,
                positions: snapshot.positions,
                openOrders: snapshot.openOrders,
              });
            }
          })
          .catch(() => {
            // Ignore transient snapshot error on closing socket
          });
      }
    });
  }

  private authenticateRequest(req: FastifyRequest): string | null {
    let token: string | null = null;
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string') {
      const match = /^Bearer\s+(.+)$/i.exec(authHeader);
      const bearer = match?.[1]?.trim();
      if (bearer) token = bearer;
    }

    if (!token && typeof req.cookies?.[AUTH_COOKIE_NAME] === 'string') {
      token = req.cookies[AUTH_COOKIE_NAME] || null;
    }

    if (!token && typeof req.headers.cookie === 'string') {
      const parsed = this.app.parseCookie(req.headers.cookie);
      const cookieVal = parsed[AUTH_COOKIE_NAME];
      if (typeof cookieVal === 'string' && cookieVal.length > 0) {
        token = cookieVal;
      }
    }

    if (!token) return null;
    try {
      const decoded = this.app.jwt.verify<{ userId?: string }>(token);
      return decoded.userId ?? null;
    } catch {
      return null;
    }
  }

  private removeClient(client: WsClientState): void {
    this.clients.delete(client);
    if (client.userId) {
      const set = this.userClients.get(client.userId);
      if (set) {
        set.delete(client);
        if (set.size === 0) {
          this.userClients.delete(client.userId);
        }
      }
    }
  }

  private sendSnapshot(client: WsClientState): void {
    this.sendJson(client, {
      type: 'MARKET_SNAPSHOT',
      feedSource: this.marketHub.getFeedSource(),
      tickers: this.marketHub.getAllTickers(),
      orderbook: this.marketHub.getOrderBook(client.symbol, 20),
      recentTrades: this.marketHub.getRecentTrades(client.symbol, 50),
    });
  }

  private broadcastTickers(): void {
    if (this.clients.size === 0) return;
    const raw = JSON.stringify({
      type: 'TICKERS_UPDATE',
      feedSource: this.marketHub.getFeedSource(),
      tickers: this.marketHub.getAllTickers(),
    } satisfies WsServerMessage);
    for (const client of [...this.clients]) {
      this.sendRaw(client, raw);
    }
  }

  notifyAccountUpdate(userId: string, payload: AccountSnapshotPayload): void {
    const sockets = this.userClients.get(userId);
    if (!sockets || sockets.size === 0) return;

    const raw = JSON.stringify({
      type: 'ACCOUNT_UPDATE',
      account: payload.account,
      positions: payload.positions,
      openOrders: payload.openOrders,
    } satisfies WsServerMessage);
    for (const client of [...sockets]) {
      this.sendRaw(client, raw);
    }
  }

  notifyUserEvent(userId: string, event: UserEventPayload): void {
    const sockets = this.userClients.get(userId);
    if (!sockets || sockets.size === 0) return;

    const raw = JSON.stringify({
      type: 'USER_EVENT',
      ...event,
      ts: Date.now(),
    } satisfies WsServerMessage);
    for (const client of [...sockets]) {
      this.sendRaw(client, raw);
    }
  }

  private sendRaw(client: WsClientState, raw: string): void {
    if (client.socket.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      client.socket.send(raw);
    } catch {
      this.removeClient(client);
    }
  }

  private sendJson(client: WsClientState, msg: WsServerMessage): void {
    if (client.socket.readyState !== WebSocket.OPEN) {
      return;
    }
    this.sendRaw(client, JSON.stringify(msg));
  }

  stop(): void {
    this.marketHub.off('ticker', this.onTicker);
    this.marketHub.off('statusChange', this.onStatusChange);
    this.marketHub.off('orderbook', this.onOrderBook);
    this.marketHub.off('trade', this.onTrade);
    this.marketHub.off('kline', this.onKline);

    for (const client of [...this.clients]) {
      if (
        client.socket.readyState === WebSocket.OPEN ||
        client.socket.readyState === WebSocket.CONNECTING
      ) {
        client.socket.close();
      }
    }
    this.clients.clear();
    this.userClients.clear();
  }
}
