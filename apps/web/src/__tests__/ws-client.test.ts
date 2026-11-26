import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountSummaryDto, MarketTickerDto, WsServerMessage } from '@crypto-futures-sim/shared';
import { startWsBridge } from '../lib/ws-bridge';
import {
  WsClient,
  wsClient,
  type WsConnectionStatus,
  type WsSocketLike,
} from '../lib/ws-client';
import { useMarketStore } from '../stores/market-store';
import { useTradingStore } from '../stores/trading-store';

class FakeSocket implements WsSocketLike {
  public readyState = 0;
  public sent: string[] = [];
  public closedWith: { code?: number; reason?: string } | null = null;
  public onopen: ((ev: unknown) => void) | null = null;
  public onmessage: ((ev: { data: unknown }) => void) | null = null;
  public onclose: ((ev: unknown) => void) | null = null;
  public onerror: ((ev: unknown) => void) | null = null;

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason };
    this.readyState = 3;
    this.onclose?.({});
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  triggerMessage(payload: unknown): void {
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
    this.onmessage?.({ data });
  }

  triggerClose(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
}

describe('WsClient', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects, transitions status, and flushes active subscription on open', () => {
    const sockets: FakeSocket[] = [];
    const statuses: WsConnectionStatus[] = [];
    const client = new WsClient({
      url: 'ws://test/ws',
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
    });

    client.onStatusChange((s) => statuses.push(s));
    client.subscribeMarket('BTCUSDT', '1m');
    client.connect();

    expect(sockets).toHaveLength(1);
    expect(statuses).toContain('connecting');

    sockets[0]?.triggerOpen();
    expect(client.getStatus()).toBe('connected');
    expect(sockets[0]?.sent).toEqual([
      JSON.stringify({ type: 'SUBSCRIBE_MARKET', symbol: 'BTCUSDT', interval: '1m' }),
    ]);
  });

  it('schedules exponential backoff reconnects and re-subscribes after unexpected close', () => {
    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      url: 'ws://test/ws',
      baseReconnectDelayMs: 100,
      maxReconnectDelayMs: 250,
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
    });

    client.subscribeMarket('ETHUSDT', '5m');
    client.connect();
    sockets[0]?.triggerOpen();

    // First drop -> 100ms backoff
    sockets[0]?.triggerClose();
    expect(client.getStatus()).toBe('reconnecting');
    vi.advanceTimersByTime(99);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);

    // Second drop before open -> 200ms backoff
    sockets[1]?.triggerClose();
    vi.advanceTimersByTime(199);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);

    // Third drop -> capped at 250ms
    sockets[2]?.triggerClose();
    vi.advanceTimersByTime(249);
    expect(sockets).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(4);

    sockets[3]?.triggerOpen();
    expect(client.getStatus()).toBe('connected');
    expect(sockets[3]?.sent).toContain(
      JSON.stringify({ type: 'SUBSCRIBE_MARKET', symbol: 'ETHUSDT', interval: '5m' }),
    );
  });

  it('sends PING heartbeat and closes socket with 4000 when PONG times out', () => {
    const sockets: FakeSocket[] = [];
    const client = new WsClient({
      url: 'ws://test/ws',
      pingIntervalMs: 1000,
      pongTimeoutMs: 300,
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
    });

    client.connect();
    sockets[0]?.triggerOpen();

    // First ping receives PONG -> stays open
    vi.advanceTimersByTime(1000);
    expect(sockets[0]?.sent).toContain(JSON.stringify({ type: 'PING' }));
    sockets[0]?.triggerMessage({ type: 'PONG', ts: Date.now() });
    vi.advanceTimersByTime(300);
    expect(sockets[0]?.closedWith).toBeNull();

    // Second ping gets no PONG -> closes with 4000
    vi.advanceTimersByTime(700);
    vi.advanceTimersByTime(300);
    expect(sockets[0]?.closedWith).toEqual({ code: 4000, reason: 'pong timeout' });
  });

  it('dispatches valid server messages, ignores malformed JSON, and stops reconnecting on manual disconnect', () => {
    const sockets: FakeSocket[] = [];
    const received: WsServerMessage[] = [];
    const client = new WsClient({
      url: 'ws://test/ws',
      baseReconnectDelayMs: 50,
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
    });

    client.onMessage((msg) => received.push(msg));
    client.connect();
    sockets[0]?.triggerOpen();

    sockets[0]?.triggerMessage('not-valid-json');
    sockets[0]?.triggerMessage({ invalid: true });
    sockets[0]?.triggerMessage({ type: 'PONG', ts: 12345 });

    expect(received).toHaveLength(1);
    expect(received[0]).toEqual({ type: 'PONG', ts: 12345 });

    client.disconnect();
    expect(client.getStatus()).toBe('disconnected');
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(1);
  });
});

describe('startWsBridge', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useMarketStore.getState().resetStore();
    useTradingStore.getState().resetUserState();
  });

  it('routes WS status, TICKERS_UPDATE, and ACCOUNT_UPDATE into market and trading stores', () => {
    let statusCb: ((s: WsConnectionStatus) => void) | null = null;
    let msgCb: ((m: WsServerMessage) => void) | null = null;

    vi.spyOn(wsClient, 'onStatusChange').mockImplementation((cb) => {
      statusCb = cb;
      return () => {
        statusCb = null;
      };
    });
    vi.spyOn(wsClient, 'onMessage').mockImplementation((cb) => {
      msgCb = cb;
      return () => {
        msgCb = null;
      };
    });
    const connectSpy = vi.spyOn(wsClient, 'connect').mockImplementation(() => undefined);
    const disconnectSpy = vi.spyOn(wsClient, 'disconnect').mockImplementation(() => undefined);

    const stop = startWsBridge();
    expect(connectSpy).toHaveBeenCalledTimes(1);

    statusCb!('connected');
    expect(useMarketStore.getState().wsStatus).toBe('connected');

    const account: AccountSummaryDto = {
      walletBalance: 10_000,
      initialBalance: 10_000,
      availableBalance: 10_000,
      totalEquity: 10_000,
      unrealizedPnl: 0,
      realizedPnl: 0,
      roiPercent: 0,
      isolatedUsed: 0,
      crossInitialMargin: 0,
      orderLockedMargin: 0,
      crossEquity: 10_000,
      totalCrossMM: 0,
      marginRatio: 0,
      resetCount: 0,
    };

    msgCb!({
      type: 'ACCOUNT_UPDATE',
      account,
      positions: [],
      openOrders: [],
    });
    expect(useTradingStore.getState().account?.walletBalance).toBe(10_000);

    const ticker: MarketTickerDto = {
      symbol: 'BTCUSDT',
      lastPrice: 96_000,
      markPrice: 96_000,
      indexPrice: 96_000,
      priceChange24h: 1000,
      priceChangePercent24h: 1.05,
      high24h: 97_000,
      low24h: 94_000,
      volume24h: 1000,
      quoteVolume24h: 96_000_000,
      fundingRate: 0.0001,
      nextFundingTime: Date.now() + 3_600_000,
      ts: Date.now(),
    };

    msgCb!({
      type: 'TICKERS_UPDATE',
      feedSource: 'SIMULATED_FALLBACK',
      tickers: [ticker],
    });
    expect(useMarketStore.getState().tickers.BTCUSDT?.markPrice).toBe(96_000);

    stop();
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
  });
});
