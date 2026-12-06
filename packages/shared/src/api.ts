import type { KlineInterval, SymbolCode } from './constants.js';

export type MarginMode = 'ISOLATED' | 'CROSS';
export type MarginAdjustmentAction = 'ADD' | 'REMOVE';
export type PositionSide = 'LONG' | 'SHORT';
export type OrderSide = 'BUY' | 'SELL';
export type OrderType = 'MARKET' | 'LIMIT' | 'TAKE_PROFIT_MARKET' | 'STOP_MARKET';
export type OrderStatus =
  | 'OPEN'
  | 'FILLED'
  | 'CANCELED'
  | 'TRIGGERED'
  | 'LIQUIDATED'
  | 'REJECTED';
export type TradeAction = 'OPEN' | 'ADD' | 'PARTIAL_CLOSE' | 'CLOSE' | 'LIQUIDATION';
export type FeeRole = 'MAKER' | 'TAKER' | 'LIQUIDATION';
export type LedgerType =
  | 'INITIAL_SEED'
  | 'REALIZED_PNL'
  | 'FEE'
  | 'FUNDING_FEE'
  | 'LIQUIDATION'
  | 'RESET';
export type FeedSource =
  | 'BINANCE_LIVE'
  | 'SIMULATED_FALLBACK'
  | 'CONNECTING'
  | 'DISCONNECTED';
export type LeaderboardSortBy = 'roi' | 'realizedPnl' | 'winRate';
export type UserEventType =
  | 'ORDER_FILLED'
  | 'TPSL_TRIGGERED'
  | 'LIQUIDATION'
  | 'FUNDING_SETTLED';

export type ApiErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'CONFLICT'
  | 'NOT_FOUND'
  | 'MARKET_UNAVAILABLE'
  | 'INSUFFICIENT_MARGIN'
  | 'INVALID_ORDER'
  | 'INVALID_TPSL'
  | 'POSITION_EXISTS'
  | 'INTERNAL_ERROR';

export interface ApiErrorResponse {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: unknown;
  };
}

export interface HealthResponse {
  ok: boolean;
  feedSource: FeedSource;
  uptimeSec: number;
  symbols: SymbolCode[];
}

export interface UserDto {
  id: string;
  email: string;
  nickname: string;
  resetCount: number;
  lastResetAt: string | null;
  createdAt: string;
}

export interface AccountSummaryDto {
  walletBalance: number;
  initialBalance: number;
  availableBalance: number;
  totalEquity: number;
  unrealizedPnl: number;
  realizedPnl: number;
  roiPercent: number;
  isolatedUsed: number;
  crossInitialMargin: number;
  orderLockedMargin: number;
  crossEquity: number;
  totalCrossMM: number;
  marginRatio: number;
  resetCount: number;
}

export interface SymbolPreferenceDto {
  symbol: SymbolCode;
  leverage: number;
  marginMode: MarginMode;
}

export interface MarketTickerDto {
  symbol: SymbolCode;
  lastPrice: number;
  markPrice: number;
  indexPrice: number;
  priceChange24h: number;
  priceChangePercent24h: number;
  high24h: number;
  low24h: number;
  volume24h: number;
  quoteVolume24h: number;
  fundingRate: number;
  nextFundingTime: number;
  ts: number;
}

export interface CandleDto {
  time: number; // Unix timestamp in seconds (TradingView Lightweight Charts compatible)
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type OrderBookLevel = [price: number, quantity: number];

export interface OrderBookDto {
  symbol: SymbolCode;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  ts: number;
}

export interface MarketTradeDto {
  id: string;
  symbol: SymbolCode;
  price: number;
  quantity: number;
  isBuyerMaker: boolean;
  time: number;
}

export interface EnrichedPositionDto {
  id: string;
  symbol: SymbolCode;
  side: PositionSide;
  marginMode: MarginMode;
  leverage: number;
  quantity: number;
  entryPrice: number;
  markPrice: number;
  notional: number;
  initialMargin: number;
  isolatedMargin: number;
  maintenanceMargin: number;
  unrealizedPnl: number;
  roePercent: number;
  liquidationPrice: number;
  marginRatio: number;
  takeProfitPrice: number | null;
  stopLossPrice: number | null;
  openedAt: string;
  updatedAt: string;
}

export interface OrderDto {
  id: string;
  symbol: SymbolCode;
  side: OrderSide;
  type: OrderType;
  marginMode: MarginMode;
  leverage: number;
  price: number | null;
  triggerPrice: number | null;
  quantity: number;
  filledQuantity: number;
  avgFillPrice: number | null;
  reduceOnly: boolean;
  lockedMargin: number;
  takeProfitPrice: number | null;
  stopLossPrice: number | null;
  status: OrderStatus;
  rejectReason: string | null;
  createdAt: string;
  updatedAt: string;
  filledAt: string | null;
}

export interface TradeDto {
  id: string;
  orderId: string | null;
  symbol: SymbolCode;
  side: OrderSide;
  positionSide: PositionSide;
  action: TradeAction;
  price: number;
  quantity: number;
  notional: number;
  fee: number;
  feeRole: FeeRole;
  realizedPnl: number;
  createdAt: string;
}

export interface LedgerEntryDto {
  id: string;
  type: LedgerType;
  amount: number;
  balanceAfter: number;
  symbol: SymbolCode | null;
  note: string | null;
  createdAt: string;
}

export interface FundingPaymentDto {
  id: string;
  symbol: SymbolCode;
  positionSide: PositionSide;
  marginMode: MarginMode;
  quantity: number;
  markPrice: number;
  fundingRate: number;
  amount: number;
  isolatedMarginDelta: number;
  fundingTime: string;
  createdAt: string;
}

export interface EquityPointDto {
  time: string;
  balance: number;
  realizedPnlCumulative: number;
}

export interface PortfolioStatsDto {
  account: AccountSummaryDto;
  totalTrades: number;
  closingTrades: number;
  winCount: number;
  lossCount: number;
  winRate: number;
  profitFactor: number | null;
  totalRealizedPnl: number;
  totalFees: number;
  totalFundingFee: number;
  bestTradePnl: number;
  worstTradePnl: number;
  maxDrawdownPercent: number;
  equityCurve: EquityPointDto[];
}

export interface LeaderboardEntryDto {
  rank: number;
  userId: string;
  nickname: string;
  totalEquity: number;
  walletBalance: number;
  unrealizedPnl: number;
  realizedPnl: number;
  roiPercent: number;
  winRate: number;
  totalTrades: number;
  resetCount: number;
  isMe?: boolean;
}

// ============================================================================
// REST Requests & Responses
// ============================================================================

export interface RegisterRequest {
  email: string;
  password: string;
  nickname: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface AuthResponse {
  user: UserDto;
  account: AccountSummaryDto;
}

export interface LogoutResponse {
  ok: true;
}

export interface MarketSymbolsResponse {
  feedSource: FeedSource;
  symbols: MarketTickerDto[];
}

export interface MarketKlinesResponse {
  symbol: SymbolCode;
  interval: KlineInterval;
  candles: CandleDto[];
}

export type MarketOrderBookResponse = OrderBookDto;

export interface MarketTradesResponse {
  symbol: SymbolCode;
  trades: MarketTradeDto[];
}

export interface AccountSummaryResponse {
  account: AccountSummaryDto;
}

export interface PreferencesResponse {
  preferences: SymbolPreferenceDto[];
}

export interface UpdatePreferenceRequest {
  symbol: SymbolCode;
  leverage?: number;
  marginMode?: MarginMode;
}

export interface UpdatePreferenceResponse {
  preference: SymbolPreferenceDto;
  account?: AccountSummaryDto;
  position?: EnrichedPositionDto | null;
  openOrders?: OrderDto[];
}

export interface ResetAccountResponse {
  account: AccountSummaryDto;
  resetCount: number;
}

export interface PortfolioResponse {
  portfolio: PortfolioStatsDto;
}

export interface LedgerResponse {
  entries: LedgerEntryDto[];
}

export interface ListFundingPaymentsResponse {
  payments: FundingPaymentDto[];
}

export interface CreateOrderRequest {
  symbol: SymbolCode;
  side: OrderSide;
  type: 'MARKET' | 'LIMIT';
  marginMode: MarginMode;
  leverage: number;
  quantity: number;
  price?: number;
  reduceOnly?: boolean;
  takeProfitPrice?: number | null;
  stopLossPrice?: number | null;
}

export interface CreateOrderResponse {
  order: OrderDto;
  position: EnrichedPositionDto | null;
  trade: TradeDto | null;
  account: AccountSummaryDto;
}

export interface ListOrdersResponse {
  orders: OrderDto[];
}

export interface CancelOrderResponse {
  order: OrderDto;
  account: AccountSummaryDto;
}

export interface CancelAllOrdersResponse {
  canceledCount: number;
  account: AccountSummaryDto;
}

export interface ListPositionsResponse {
  positions: EnrichedPositionDto[];
}

export interface ClosePositionRequest {
  quantity?: number;
}

export interface ClosePositionResponse {
  position: EnrichedPositionDto | null;
  trade: TradeDto;
  account: AccountSummaryDto;
}

export interface UpdateTpSlRequest {
  takeProfitPrice: number | null;
  stopLossPrice: number | null;
}

export interface UpdateTpSlResponse {
  position: EnrichedPositionDto;
}

export interface AdjustPositionMarginRequest {
  action: MarginAdjustmentAction;
  amount: number;
}

export interface AdjustPositionMarginResponse {
  position: EnrichedPositionDto;
  account: AccountSummaryDto;
}

export interface ListTradesResponse {
  trades: TradeDto[];
}

export interface LeaderboardResponse {
  updatedAt: string;
  entries: LeaderboardEntryDto[];
  myRank: LeaderboardEntryDto | null;
}

// ============================================================================
// WebSocket (/ws) Protocol Messages
// ============================================================================

export type WsClientMessage =
  | { type: 'SUBSCRIBE_MARKET'; symbol: SymbolCode; interval: KlineInterval }
  | { type: 'PING' };

export type WsServerMessage =
  | {
      type: 'MARKET_SNAPSHOT';
      feedSource: FeedSource;
      tickers: MarketTickerDto[];
      orderbook: OrderBookDto;
      recentTrades: MarketTradeDto[];
    }
  | {
      type: 'TICKERS_UPDATE';
      feedSource: FeedSource;
      tickers: MarketTickerDto[];
    }
  | {
      type: 'ORDERBOOK_UPDATE';
      orderbook: OrderBookDto;
    }
  | {
      type: 'AGG_TRADE';
      trade: MarketTradeDto;
    }
  | {
      type: 'KLINE_UPDATE';
      symbol: SymbolCode;
      interval: KlineInterval;
      candle: CandleDto;
    }
  | {
      type: 'ACCOUNT_UPDATE';
      account: AccountSummaryDto;
      positions: EnrichedPositionDto[];
      openOrders: OrderDto[];
    }
  | {
      type: 'USER_EVENT';
      eventType: UserEventType;
      title: string;
      message: string;
      symbol: SymbolCode;
      pnl?: number;
      ts: number;
    }
  | {
      type: 'PONG';
      ts: number;
    };
