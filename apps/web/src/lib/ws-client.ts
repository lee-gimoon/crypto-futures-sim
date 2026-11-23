import type {
  KlineInterval,
  SymbolCode,
  WsClientMessage,
  WsServerMessage,
} from '@crypto-futures-sim/shared';

export type WsConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting';

export type WsMessageListener = (msg: WsServerMessage) => void;
export type WsStatusListener = (status: WsConnectionStatus) => void;

export interface WsSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface WsClientOptions {
  url?: string;
  createSocket?: (url: string) => WsSocketLike;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  baseReconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
}

const WS_CONNECTING = 0;
const WS_OPEN = 1;

function isWsServerMessage(value: unknown): value is WsServerMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof (value as { type: unknown }).type === 'string'
  );
}

export class WsClient {
  private socket: WsSocketLike | null = null;
  private status: WsConnectionStatus = 'disconnected';
  private manualDisconnect = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private currentSubscription: { symbol: SymbolCode; interval: KlineInterval } | null =
    null;

  private readonly messageListeners = new Set<WsMessageListener>();
  private readonly statusListeners = new Set<WsStatusListener>();
  private readonly options: Required<
    Pick<
      WsClientOptions,
      'pingIntervalMs' | 'pongTimeoutMs' | 'baseReconnectDelayMs' | 'maxReconnectDelayMs'
    >
  > &
    Pick<WsClientOptions, 'url' | 'createSocket'>;

  constructor(options: WsClientOptions = {}) {
    this.options = {
      url: options.url,
      createSocket: options.createSocket,
      pingIntervalMs: options.pingIntervalMs ?? 20_000,
      pongTimeoutMs: options.pongTimeoutMs ?? 15_000,
      baseReconnectDelayMs: options.baseReconnectDelayMs ?? 1_000,
      maxReconnectDelayMs: options.maxReconnectDelayMs ?? 30_000,
    };
  }

  getStatus(): WsConnectionStatus {
    return this.status;
  }

  connect(): void {
    if (
      this.socket &&
      (this.socket.readyState === WS_CONNECTING || this.socket.readyState === WS_OPEN)
    ) {
      return;
    }

    this.manualDisconnect = false;
    this.clearReconnectTimer();
    this.setStatus(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting');

    const url = this.resolveUrl();
    const socket = this.instantiateSocket(url);
    if (!socket) {
      this.scheduleReconnect();
      return;
    }

    this.socket = socket;

    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.reconnectAttempt = 0;
      this.setStatus('connected');

      if (this.currentSubscription) {
        this.send({
          type: 'SUBSCRIBE_MARKET',
          symbol: this.currentSubscription.symbol,
          interval: this.currentSubscription.interval,
        });
      }

      this.startHeartbeat();
    };

    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      if (typeof event.data !== 'string') return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!isWsServerMessage(parsed)) return;
      this.clearPongTimer();
      for (const listener of this.messageListeners) {
        listener(parsed);
      }
    };

    socket.onerror = () => {
      // Close handler manages reconnect scheduling
    };

    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.stopHeartbeat();
      this.socket = null;
      if (this.manualDisconnect) {
        this.setStatus('disconnected');
      } else {
        this.scheduleReconnect();
      }
    };
  }

  disconnect(): void {
    this.manualDisconnect = true;
    this.reconnectAttempt = 0;
    this.clearReconnectTimer();
    this.stopHeartbeat();

    const activeSocket = this.socket;
    this.socket = null;
    if (activeSocket) {
      activeSocket.onopen = null;
      activeSocket.onmessage = null;
      activeSocket.onclose = null;
      activeSocket.onerror = null;
      try {
        activeSocket.close(1000, 'client disconnect');
      } catch {
        // Ignore close errors
      }
    }

    this.setStatus('disconnected');
  }

  reconnect(): void {
    this.disconnect();
    this.connect();
  }

  reconnectIfActive(): void {
    if (
      this.status !== 'disconnected' ||
      this.socket !== null ||
      this.reconnectTimer !== null
    ) {
      this.reconnect();
    }
  }

  subscribeMarket(symbol: SymbolCode, interval: KlineInterval): void {
    this.currentSubscription = { symbol, interval };
    if (this.socket?.readyState === WS_OPEN) {
      this.send({ type: 'SUBSCRIBE_MARKET', symbol, interval });
    }
  }

  send(message: WsClientMessage): boolean {
    if (this.socket?.readyState !== WS_OPEN) {
      return false;
    }
    this.socket.send(JSON.stringify(message));
    return true;
  }

  onMessage(listener: WsMessageListener): () => void {
    this.messageListeners.add(listener);
    return () => {
      this.messageListeners.delete(listener);
    };
  }

  onStatusChange(listener: WsStatusListener): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private resolveUrl(): string {
    if (this.options.url) {
      return this.options.url;
    }
    if (typeof window !== 'undefined' && window.location) {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${protocol}//${window.location.host}/ws`;
    }
    return 'ws://localhost:4000/ws';
  }

  private instantiateSocket(url: string): WsSocketLike | null {
    if (this.options.createSocket) {
      return this.options.createSocket(url);
    }
    if (typeof globalThis.WebSocket !== 'undefined') {
      return new globalThis.WebSocket(url) as unknown as WsSocketLike;
    }
    return null;
  }

  private setStatus(next: WsConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    for (const listener of this.statusListeners) {
      listener(next);
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    this.setStatus('reconnecting');
    const delay = Math.min(
      this.options.maxReconnectDelayMs,
      this.options.baseReconnectDelayMs * 2 ** this.reconnectAttempt,
    );
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualDisconnect) {
        this.connect();
      }
    }, delay);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = setInterval(() => {
      if (this.socket?.readyState !== WS_OPEN) return;
      this.send({ type: 'PING' });
      this.clearPongTimer();
      this.pongTimer = setTimeout(() => {
        if (this.socket && this.socket.readyState === WS_OPEN) {
          try {
            this.socket.close(4000, 'pong timeout');
          } catch {
            // Ignore close errors
          }
        }
      }, this.options.pongTimeoutMs);
    }, this.options.pingIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.clearPongTimer();
  }

  private clearPongTimer(): void {
    if (this.pongTimer !== null) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}

export const wsClient = new WsClient();
