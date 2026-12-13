import {
  calculateAccountMetrics,
  DEFAULT_LEVERAGE,
  DEFAULT_MARGIN_MODE,
  SYMBOLS,
  type AccountSummaryDto,
  type AdjustPositionMarginRequest,
  type AdjustPositionMarginResponse,
  type ClosePositionResponse,
  type CreateOrderRequest,
  type CreateOrderResponse,
  type EnrichedPositionDto,
  type FundingPaymentDto,
  type MarketTickerDto,
  type OrderDto,
  type SymbolCode,
  type SymbolPreferenceDto,
  type TradeDto,
  type UpdatePreferenceRequest,
  type UpdateTpSlRequest,
  type WsServerMessage,
} from '@crypto-futures-sim/shared';
import { create } from 'zustand';
import { apiClient } from '../lib/api-client';

export type ToastSeverity = 'info' | 'success' | 'warning' | 'error';

export interface ToastItem {
  id: string;
  severity: ToastSeverity;
  title: string;
  message: string;
  symbol?: SymbolCode;
  pnl?: number;
  pnlLabel?: string;
  ts: number;
}

type AccountUpdatePayload = Pick<
  Extract<WsServerMessage, { type: 'ACCOUNT_UPDATE' }>,
  'account' | 'positions' | 'openOrders'
>;

type UserEventPayload = Extract<WsServerMessage, { type: 'USER_EVENT' }>;

export interface TradingState {
  account: AccountSummaryDto | null;
  preferences: Record<SymbolCode, SymbolPreferenceDto>;
  positions: EnrichedPositionDto[];
  openOrders: OrderDto[];
  orderHistory: OrderDto[];
  trades: TradeDto[];
  fundingPayments: FundingPaymentDto[];
  toasts: ToastItem[];
  isLoading: boolean;
  isSubmitting: boolean;

  setAccountSummary: (account: AccountSummaryDto | null) => void;
  applyAccountUpdate: (payload: AccountUpdatePayload) => void;
  applyTickersUpdate: (tickers: MarketTickerDto[]) => void;
  handleUserEvent: (event: UserEventPayload) => Promise<void>;
  addToast: (toast: Omit<ToastItem, 'id' | 'ts'> & { ts?: number }) => void;
  dismissToast: (id: string) => void;

  fetchTradingData: () => Promise<void>;
  fetchOrderHistory: (symbol?: SymbolCode) => Promise<void>;
  fetchTrades: (symbol?: SymbolCode) => Promise<void>;
  fetchFundingPayments: (symbol?: SymbolCode) => Promise<void>;
  updatePreference: (body: UpdatePreferenceRequest) => Promise<SymbolPreferenceDto>;
  placeOrder: (body: CreateOrderRequest) => Promise<CreateOrderResponse>;
  cancelOrder: (orderId: string) => Promise<void>;
  cancelAllOrders: (symbol?: SymbolCode) => Promise<void>;
  closePosition: (symbol: SymbolCode, quantity?: number) => Promise<ClosePositionResponse>;
  updatePositionTpSl: (symbol: SymbolCode, body: UpdateTpSlRequest) => Promise<void>;
  adjustPositionMargin: (
    symbol: SymbolCode,
    body: AdjustPositionMarginRequest,
  ) => Promise<AdjustPositionMarginResponse>;
  resetAccount: () => Promise<void>;
  resetUserState: () => void;
}

let toastSeq = 0;
const accountResetListeners = new Set<() => void>();

export function registerAccountResetListener(listener: () => void): () => void {
  accountResetListeners.add(listener);
  return () => {
    accountResetListeners.delete(listener);
  };
}

export function createDefaultPreferences(): Record<SymbolCode, SymbolPreferenceDto> {
  return {
    BTCUSDT: {
      symbol: 'BTCUSDT',
      leverage: DEFAULT_LEVERAGE,
      marginMode: DEFAULT_MARGIN_MODE,
    },
    ETHUSDT: {
      symbol: 'ETHUSDT',
      leverage: DEFAULT_LEVERAGE,
      marginMode: DEFAULT_MARGIN_MODE,
    },
    SOLUSDT: {
      symbol: 'SOLUSDT',
      leverage: DEFAULT_LEVERAGE,
      marginMode: DEFAULT_MARGIN_MODE,
    },
  };
}

function upsertById<T extends { id: string }>(list: T[], item: T): T[] {
  const filtered = list.filter((existing) => existing.id !== item.id);
  return [item, ...filtered];
}

function upsertPositionBySymbol(
  positions: EnrichedPositionDto[],
  next: EnrichedPositionDto,
): EnrichedPositionDto[] {
  const idx = positions.findIndex((p) => p.symbol === next.symbol);
  if (idx === -1) return [...positions, next];
  return positions.map((p, i) => (i === idx ? next : p));
}

export const useTradingStore = create<TradingState>((set, get) => ({
  account: null,
  preferences: createDefaultPreferences(),
  positions: [],
  openOrders: [],
  orderHistory: [],
  trades: [],
  fundingPayments: [],
  toasts: [],
  isLoading: false,
  isSubmitting: false,

  setAccountSummary(account) {
    set({ account });
  },

  applyAccountUpdate(payload) {
    set({
      account: payload.account,
      positions: payload.positions,
      openOrders: payload.openOrders,
    });
  },

  applyTickersUpdate(tickers) {
    const state = get();
    if (!state.account || state.positions.length === 0 || tickers.length === 0) {
      return;
    }

    const markPrices: Partial<Record<SymbolCode, number>> = {};
    for (const pos of state.positions) {
      markPrices[pos.symbol] = pos.markPrice;
    }
    for (const ticker of tickers) {
      markPrices[ticker.symbol] = ticker.markPrice;
    }

    const computed = calculateAccountMetrics({
      walletBalance: state.account.walletBalance,
      initialBalance: state.account.initialBalance,
      realizedPnl: state.account.realizedPnl,
      resetCount: state.account.resetCount,
      positions: state.positions,
      openOrders: state.openOrders,
      markPrices,
    });

    const updatedPositions = state.positions.map((pos) => {
      const metrics = computed.positionMetrics.get(pos.id);
      if (!metrics) return pos;
      return {
        ...pos,
        markPrice: metrics.markPrice,
        notional: metrics.notional,
        initialMargin: metrics.initialMargin,
        maintenanceMargin: metrics.maintenanceMargin,
        unrealizedPnl: metrics.unrealizedPnl,
        roePercent: metrics.roePercent,
        liquidationPrice: metrics.liquidationPrice,
        marginRatio: metrics.marginRatio,
      };
    });

    set({
      account: computed.account,
      positions: updatedPositions,
    });
  },

  async handleUserEvent(event) {
    let severity: ToastSeverity = 'info';
    let pnlLabel: string | undefined;
    if (event.eventType === 'LIQUIDATION') {
      severity = 'error';
    } else if (event.eventType === 'TPSL_TRIGGERED') {
      severity = (event.pnl ?? 0) >= 0 ? 'success' : 'warning';
    } else if (event.eventType === 'FUNDING_SETTLED') {
      severity = (event.pnl ?? 0) >= 0 ? 'success' : 'info';
      pnlLabel = '펀딩비 (Funding)';
    }

    get().addToast({
      severity,
      title: event.title,
      message: event.message,
      symbol: event.symbol,
      pnl: event.pnl,
      pnlLabel,
      ts: event.ts,
    });

    const [historyResult, tradesResult, fundingResult] = await Promise.allSettled([
      apiClient.listOrders({ status: 'HISTORY', limit: 50 }),
      apiClient.listTrades({ limit: 100 }),
      apiClient.listFundingPayments({ limit: 100 }),
    ]);

    set((state) => ({
      orderHistory:
        historyResult.status === 'fulfilled'
          ? historyResult.value.orders
          : state.orderHistory,
      trades:
        tradesResult.status === 'fulfilled' ? tradesResult.value.trades : state.trades,
      fundingPayments:
        fundingResult.status === 'fulfilled'
          ? fundingResult.value.payments
          : state.fundingPayments,
    }));
  },

  addToast(toast) {
    const ts = toast.ts ?? Date.now();
    const id = `toast-${ts}-${++toastSeq}`;
    const item: ToastItem = {
      id,
      severity: toast.severity,
      title: toast.title,
      message: toast.message,
      symbol: toast.symbol,
      pnl: toast.pnl,
      pnlLabel: toast.pnlLabel,
      ts,
    };
    set((state) => ({
      toasts: [...state.toasts, item].slice(-5),
    }));
  },

  dismissToast(id) {
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    }));
  },

  async fetchTradingData() {
    set({ isLoading: true });
    try {
      const [
        summaryRes,
        prefsRes,
        posRes,
        openOrdersRes,
        historyRes,
        tradesRes,
        fundingRes,
      ] = await Promise.all([
        apiClient.getAccountSummary(),
        apiClient.getPreferences(),
        apiClient.listPositions(),
        apiClient.listOrders({ status: 'OPEN', limit: 50 }),
        apiClient.listOrders({ status: 'HISTORY', limit: 50 }),
        apiClient.listTrades({ limit: 100 }),
        apiClient.listFundingPayments({ limit: 100 }),
      ]);

      const mergedPrefs = createDefaultPreferences();
      for (const pref of prefsRes.preferences) {
        if ((SYMBOLS as readonly string[]).includes(pref.symbol)) {
          mergedPrefs[pref.symbol] = pref;
        }
      }

      set({
        account: summaryRes.account,
        preferences: mergedPrefs,
        positions: posRes.positions,
        openOrders: openOrdersRes.orders,
        orderHistory: historyRes.orders,
        trades: tradesRes.trades,
        fundingPayments: fundingRes.payments,
        isLoading: false,
      });
    } catch {
      set({ isLoading: false });
    }
  },

  async fetchOrderHistory(symbol) {
    const res = await apiClient.listOrders({ status: 'HISTORY', symbol, limit: 50 });
    set({ orderHistory: res.orders });
  },

  async fetchTrades(symbol) {
    const res = await apiClient.listTrades({ symbol, limit: 100 });
    set({ trades: res.trades });
  },

  async fetchFundingPayments(symbol) {
    const res = await apiClient.listFundingPayments({ symbol, limit: 100 });
    set({ fundingPayments: res.payments });
  },

  async updatePreference(body) {
    const res = await apiClient.updatePreference(body);
    set((state) => ({
      preferences: {
        ...state.preferences,
        [body.symbol]: res.preference,
      },
      ...(res.account ? { account: res.account } : {}),
      ...(res.position !== undefined
        ? {
            positions:
              res.position !== null
                ? upsertPositionBySymbol(state.positions, res.position)
                : state.positions.filter((p) => p.symbol !== body.symbol),
          }
        : {}),
      ...(res.openOrders !== undefined ? { openOrders: res.openOrders } : {}),
    }));
    return res.preference;
  },

  async placeOrder(body) {
    set({ isSubmitting: true });
    try {
      const res = await apiClient.createOrder(body);
      set((state) => {
        const nextPositions =
          res.position !== null
            ? upsertPositionBySymbol(state.positions, res.position)
            : res.order.status === 'FILLED'
              ? state.positions.filter((p) => p.symbol !== body.symbol)
              : state.positions;

        const nextOpenOrders =
          res.order.status === 'OPEN'
            ? upsertById(state.openOrders, res.order)
            : state.openOrders;

        const nextOrderHistory =
          res.order.status !== 'OPEN'
            ? upsertById(state.orderHistory, res.order)
            : state.orderHistory;

        const nextTrades =
          res.trade !== null ? upsertById(state.trades, res.trade) : state.trades;

        return {
          account: res.account,
          positions: nextPositions,
          openOrders: nextOpenOrders,
          orderHistory: nextOrderHistory,
          trades: nextTrades,
        };
      });

      if (res.order.status === 'FILLED' && res.position === null) {
        void Promise.allSettled([apiClient.listOrders({ status: 'OPEN', limit: 50 })]).then(
          ([openRes]) => {
            if (openRes && openRes.status === 'fulfilled') {
              set({ openOrders: openRes.value.orders });
            }
          },
        );
      }

      return res;
    } finally {
      set({ isSubmitting: false });
    }
  },

  async cancelOrder(orderId) {
    const res = await apiClient.cancelOrder(orderId);
    set((state) => ({
      account: res.account,
      openOrders: state.openOrders.filter((o) => o.id !== orderId),
      orderHistory: upsertById(state.orderHistory, res.order),
    }));
  },

  async cancelAllOrders(symbol) {
    const res = await apiClient.cancelAllOrders(symbol ? { symbol } : undefined);
    set((state) => ({
      account: res.account,
      openOrders: symbol
        ? state.openOrders.filter((o) => o.symbol !== symbol)
        : [],
    }));
    const [historyRes] = await Promise.allSettled([
      apiClient.listOrders({ status: 'HISTORY', limit: 50 }),
    ]);
    if (historyRes && historyRes.status === 'fulfilled') {
      set({ orderHistory: historyRes.value.orders });
    }
  },

  async closePosition(symbol, quantity) {
    const res = await apiClient.closePosition(
      symbol,
      quantity !== undefined ? { quantity } : undefined,
    );
    set((state) => ({
      account: res.account,
      positions:
        res.position !== null
          ? upsertPositionBySymbol(state.positions, res.position)
          : state.positions.filter((p) => p.symbol !== symbol),
      trades: upsertById(state.trades, res.trade),
    }));

    const [openRes, historyRes] = await Promise.allSettled([
      apiClient.listOrders({ status: 'OPEN', limit: 50 }),
      apiClient.listOrders({ status: 'HISTORY', limit: 50 }),
    ]);
    set((state) => ({
      openOrders:
        openRes.status === 'fulfilled' ? openRes.value.orders : state.openOrders,
      orderHistory:
        historyRes.status === 'fulfilled'
          ? historyRes.value.orders
          : state.orderHistory,
    }));

    return res;
  },

  async updatePositionTpSl(symbol, body) {
    const res = await apiClient.updatePositionTpSl(symbol, body);
    set((state) => ({
      positions: upsertPositionBySymbol(state.positions, res.position),
    }));
  },

  async adjustPositionMargin(symbol, body) {
    const res = await apiClient.adjustPositionMargin(symbol, body);
    set((state) => ({
      account: res.account,
      positions: upsertPositionBySymbol(state.positions, res.position),
    }));
    return res;
  },

  async resetAccount() {
    const res = await apiClient.resetAccount();
    set({
      account: res.account,
      positions: [],
      openOrders: [],
      orderHistory: [],
      trades: [],
      fundingPayments: [],
    });
    for (const listener of accountResetListeners) {
      listener();
    }
  },

  resetUserState() {
    set({
      account: null,
      preferences: createDefaultPreferences(),
      positions: [],
      openOrders: [],
      orderHistory: [],
      trades: [],
      fundingPayments: [],
      isLoading: false,
      isSubmitting: false,
    });
  },
}));
