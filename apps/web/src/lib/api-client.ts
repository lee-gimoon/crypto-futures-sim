import type {
  AccountSummaryResponse,
  AdjustPositionMarginRequest,
  AdjustPositionMarginResponse,
  ApiErrorCode,
  ApiErrorResponse,
  AuthResponse,
  CancelAllOrdersResponse,
  CancelOrderResponse,
  ClosePositionRequest,
  ClosePositionResponse,
  CopilotPreferencesResponse,
  CreateCopilotSessionRequest,
  CreateCopilotSessionResponse,
  CreateOrderRequest,
  CreateOrderResponse,
  DeleteCopilotSessionResponse,
  ExecuteCopilotActionRequest,
  ExecuteCopilotActionResponse,
  GetCopilotSessionResponse,
  HealthResponse,
  KlineInterval,
  LeaderboardResponse,
  LeaderboardSortBy,
  LedgerResponse,
  ListCopilotSessionsResponse,
  ListFundingPaymentsResponse,
  ListOrdersResponse,
  ListPositionsResponse,
  ListTradesResponse,
  LoginRequest,
  LogoutResponse,
  MarketKlinesResponse,
  MarketOrderBookResponse,
  MarketSymbolsResponse,
  MarketTradesResponse,
  PortfolioResponse,
  PreferencesResponse,
  RegisterRequest,
  RejectCopilotActionResponse,
  ResetAccountResponse,
  SymbolCode,
  UpdateCopilotPreferenceRequest,
  UpdateCopilotPreferenceResponse,
  UpdatePreferenceRequest,
  UpdatePreferenceResponse,
  UpdateTpSlRequest,
  UpdateTpSlResponse,
} from '@crypto-futures-sim/shared';

export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode | 'NETWORK_ERROR';
  readonly details?: unknown;

  constructor(
    status: number,
    code: ApiErrorCode | 'NETWORK_ERROR',
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isApiErrorResponse(value: unknown): value is ApiErrorResponse {
  if (!isRecord(value) || !('error' in value)) return false;
  const err = value.error;
  if (!isRecord(err)) return false;
  return typeof err.code === 'string' && typeof err.message === 'string';
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  signal?: AbortSignal;
}

function buildUrl(
  path: string,
  query?: Record<string, string | number | undefined>,
): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, val] of Object.entries(query)) {
    if (val !== undefined) {
      params.set(key, String(val));
    }
  }
  const qs = params.toString();
  return qs.length > 0 ? `${path}?${qs}` : path;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, query, signal } = options;
  const url = buildUrl(path, query);
  const headers: Record<string, string> = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: 'include',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', '서버와 연결할 수 없습니다.');
  }

  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }

  if (!res.ok) {
    if (isApiErrorResponse(parsed)) {
      throw new ApiError(
        res.status,
        parsed.error.code,
        parsed.error.message,
        parsed.error.details,
      );
    }
    throw new ApiError(
      res.status,
      'INTERNAL_ERROR',
      res.statusText || '요청 처리 중 오류가 발생했습니다.',
    );
  }

  return parsed as T;
}

export const apiClient = {
  getHealth(): Promise<HealthResponse> {
    return request<HealthResponse>('/api/health');
  },

  register(body: RegisterRequest): Promise<AuthResponse> {
    return request<AuthResponse>('/api/auth/register', { method: 'POST', body });
  },

  login(body: LoginRequest): Promise<AuthResponse> {
    return request<AuthResponse>('/api/auth/login', { method: 'POST', body });
  },

  logout(): Promise<LogoutResponse> {
    return request<LogoutResponse>('/api/auth/logout', { method: 'POST' });
  },

  getMe(): Promise<AuthResponse> {
    return request<AuthResponse>('/api/auth/me');
  },

  getMarketSymbols(): Promise<MarketSymbolsResponse> {
    return request<MarketSymbolsResponse>('/api/market/symbols');
  },

  getKlines(params: {
    symbol: SymbolCode;
    interval?: KlineInterval;
    limit?: number;
  }): Promise<MarketKlinesResponse> {
    return request<MarketKlinesResponse>('/api/market/klines', {
      query: {
        symbol: params.symbol,
        interval: params.interval,
        limit: params.limit,
      },
    });
  },

  getOrderBook(params: {
    symbol: SymbolCode;
    limit?: number;
  }): Promise<MarketOrderBookResponse> {
    return request<MarketOrderBookResponse>('/api/market/orderbook', {
      query: {
        symbol: params.symbol,
        limit: params.limit,
      },
    });
  },

  getMarketTrades(params: {
    symbol: SymbolCode;
    limit?: number;
  }): Promise<MarketTradesResponse> {
    return request<MarketTradesResponse>('/api/market/trades', {
      query: {
        symbol: params.symbol,
        limit: params.limit,
      },
    });
  },

  getAccountSummary(): Promise<AccountSummaryResponse> {
    return request<AccountSummaryResponse>('/api/account/summary');
  },

  getPreferences(): Promise<PreferencesResponse> {
    return request<PreferencesResponse>('/api/account/preferences');
  },

  updatePreference(body: UpdatePreferenceRequest): Promise<UpdatePreferenceResponse> {
    return request<UpdatePreferenceResponse>('/api/account/preferences', {
      method: 'PATCH',
      body,
    });
  },

  resetAccount(): Promise<ResetAccountResponse> {
    return request<ResetAccountResponse>('/api/account/reset', { method: 'POST' });
  },

  getPortfolio(): Promise<PortfolioResponse> {
    return request<PortfolioResponse>('/api/account/portfolio');
  },

  getLedger(params?: { limit?: number }): Promise<LedgerResponse> {
    return request<LedgerResponse>('/api/account/ledger', {
      query: { limit: params?.limit },
    });
  },

  listFundingPayments(params?: {
    symbol?: SymbolCode;
    limit?: number;
  }): Promise<ListFundingPaymentsResponse> {
    return request<ListFundingPaymentsResponse>('/api/account/funding', {
      query: {
        symbol: params?.symbol,
        limit: params?.limit,
      },
    });
  },

  createOrder(body: CreateOrderRequest): Promise<CreateOrderResponse> {
    return request<CreateOrderResponse>('/api/orders', { method: 'POST', body });
  },

  listOrders(params?: {
    status?: 'OPEN' | 'HISTORY';
    symbol?: SymbolCode;
    limit?: number;
  }): Promise<ListOrdersResponse> {
    return request<ListOrdersResponse>('/api/orders', {
      query: {
        status: params?.status,
        symbol: params?.symbol,
        limit: params?.limit,
      },
    });
  },

  cancelOrder(id: string): Promise<CancelOrderResponse> {
    return request<CancelOrderResponse>(`/api/orders/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  cancelAllOrders(params?: {
    symbol?: SymbolCode;
  }): Promise<CancelAllOrdersResponse> {
    return request<CancelAllOrdersResponse>('/api/orders', {
      method: 'DELETE',
      query: { symbol: params?.symbol },
    });
  },

  listPositions(): Promise<ListPositionsResponse> {
    return request<ListPositionsResponse>('/api/positions');
  },

  closePosition(
    symbol: SymbolCode,
    body?: ClosePositionRequest,
  ): Promise<ClosePositionResponse> {
    return request<ClosePositionResponse>(
      `/api/positions/${encodeURIComponent(symbol)}/close`,
      {
        method: 'POST',
        body: body ?? {},
      },
    );
  },

  updatePositionTpSl(
    symbol: SymbolCode,
    body: UpdateTpSlRequest,
  ): Promise<UpdateTpSlResponse> {
    return request<UpdateTpSlResponse>(
      `/api/positions/${encodeURIComponent(symbol)}/tpsl`,
      {
        method: 'PATCH',
        body,
      },
    );
  },

  adjustPositionMargin(
    symbol: SymbolCode,
    body: AdjustPositionMarginRequest,
  ): Promise<AdjustPositionMarginResponse> {
    return request<AdjustPositionMarginResponse>(
      `/api/positions/${encodeURIComponent(symbol)}/margin`,
      {
        method: 'PATCH',
        body,
      },
    );
  },

  listTrades(params?: {
    symbol?: SymbolCode;
    limit?: number;
  }): Promise<ListTradesResponse> {
    return request<ListTradesResponse>('/api/trades', {
      query: {
        symbol: params?.symbol,
        limit: params?.limit,
      },
    });
  },

  getLeaderboard(params?: {
    sortBy?: LeaderboardSortBy;
    limit?: number;
  }): Promise<LeaderboardResponse> {
    return request<LeaderboardResponse>('/api/leaderboard', {
      query: {
        sortBy: params?.sortBy,
        limit: params?.limit,
      },
    });
  },

  getCopilotPreferences(): Promise<CopilotPreferencesResponse> {
    return request<CopilotPreferencesResponse>('/api/copilot/preferences');
  },

  updateCopilotPreferences(
    body: UpdateCopilotPreferenceRequest,
  ): Promise<UpdateCopilotPreferenceResponse> {
    return request<UpdateCopilotPreferenceResponse>('/api/copilot/preferences', {
      method: 'PATCH',
      body,
    });
  },

  listCopilotSessions(): Promise<ListCopilotSessionsResponse> {
    return request<ListCopilotSessionsResponse>('/api/copilot/sessions');
  },

  createCopilotSession(
    body?: CreateCopilotSessionRequest,
  ): Promise<CreateCopilotSessionResponse> {
    return request<CreateCopilotSessionResponse>('/api/copilot/sessions', {
      method: 'POST',
      body: body ?? {},
    });
  },

  getCopilotSession(id: string): Promise<GetCopilotSessionResponse> {
    return request<GetCopilotSessionResponse>(
      `/api/copilot/sessions/${encodeURIComponent(id)}`,
    );
  },

  deleteCopilotSession(id: string): Promise<DeleteCopilotSessionResponse> {
    return request<DeleteCopilotSessionResponse>(
      `/api/copilot/sessions/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
  },

  executeCopilotAction(
    messageId: string,
    body?: ExecuteCopilotActionRequest,
  ): Promise<ExecuteCopilotActionResponse> {
    return request<ExecuteCopilotActionResponse>(
      `/api/copilot/messages/${encodeURIComponent(messageId)}/execute`,
      {
        method: 'POST',
        body: body ?? {},
      },
    );
  },

  rejectCopilotAction(messageId: string): Promise<RejectCopilotActionResponse> {
    return request<RejectCopilotActionResponse>(
      `/api/copilot/messages/${encodeURIComponent(messageId)}/reject`,
      { method: 'POST', body: {} },
    );
  },
};
