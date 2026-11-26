// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountSummaryDto,
  CreateOrderResponse,
  MarketTickerDto,
  OrderDto,
} from '@crypto-futures-sim/shared';
import { OrderForm } from '../components/order/OrderForm';
import { ApiError } from '../lib/api-client';
import { useAuthStore } from '../stores/auth-store';
import { useMarketStore } from '../stores/market-store';
import { useTradingStore } from '../stores/trading-store';

const BTC_TICKER: MarketTickerDto = {
  symbol: 'BTCUSDT',
  lastPrice: 95_000,
  markPrice: 95_000,
  indexPrice: 95_000,
  priceChange24h: 500,
  priceChangePercent24h: 0.53,
  high24h: 96_000,
  low24h: 94_000,
  volume24h: 10_000,
  quoteVolume24h: 950_000_000,
  fundingRate: 0.0001,
  nextFundingTime: Date.now() + 3_600_000,
  ts: Date.now(),
};

const BASE_ACCOUNT: AccountSummaryDto = {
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

function makeOrderDto(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 'ord-1',
    symbol: 'BTCUSDT',
    side: 'BUY',
    type: 'MARKET',
    marginMode: 'ISOLATED',
    leverage: 10,
    price: null,
    triggerPrice: null,
    quantity: 0.1,
    filledQuantity: 0.1,
    avgFillPrice: 95_000,
    reduceOnly: false,
    lockedMargin: 0,
    takeProfitPrice: null,
    stopLossPrice: null,
    status: 'FILLED',
    rejectReason: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    filledAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function renderOrderForm() {
  return render(
    <MemoryRouter initialEntries={['/trade/BTCUSDT']}>
      <OrderForm />
    </MemoryRouter>,
  );
}

describe('OrderForm component', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useMarketStore.getState().resetStore();
    useMarketStore.setState({
      activeSymbol: 'BTCUSDT',
      tickers: {
        ...useMarketStore.getState().tickers,
        BTCUSDT: BTC_TICKER,
      },
      selectedOrderPrice: null,
      wsStatus: 'connected',
    });
    useAuthStore.setState({
      user: {
        id: 'u1',
        email: 'trader@example.com',
        nickname: '테스터',
        resetCount: 0,
        lastResetAt: null,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      isAuthenticated: true,
      initialized: true,
      isLoading: false,
      error: null,
    });
    useTradingStore.getState().resetUserState();
    useTradingStore.setState({ toasts: [] });
    useTradingStore.getState().setAccountSummary(BASE_ACCOUNT);
  });

  afterEach(() => {
    cleanup();
  });

  it('switches price input between readOnly MARKET display and editable LIMIT numeric field', async () => {
    const user = userEvent.setup();
    renderOrderForm();

    const marketPriceInput = screen.getByTestId('order-price-input') as HTMLInputElement;
    expect(marketPriceInput).toHaveAttribute('readonly');
    expect(marketPriceInput.value).toContain('시장가');

    await user.click(screen.getByTestId('order-type-LIMIT'));
    const limitPriceInput = screen.getByTestId('order-price-input') as HTMLInputElement;
    expect(limitPriceInput).not.toHaveAttribute('readonly');
    expect(limitPriceInput.value).toBe('95000.0');

    await user.click(screen.getByTestId('order-type-MARKET'));
    expect(screen.getByTestId('order-price-input')).toHaveAttribute('readonly');
  });

  it('populates quantity from % slider and avoids duplicate client toast on FILLED while WS is connected', async () => {
    const user = userEvent.setup();
    const filledRes: CreateOrderResponse = {
      order: makeOrderDto({ status: 'FILLED' }),
      position: null,
      trade: null,
      account: BASE_ACCOUNT,
    };
    const placeOrderSpy = vi
      .spyOn(useTradingStore.getState(), 'placeOrder')
      .mockResolvedValue(filledRes);

    renderOrderForm();

    await user.click(screen.getByTestId('order-pct-25'));
    const qtyInput = screen.getByTestId('order-qty-input') as HTMLInputElement;
    expect(Number(qtyInput.value)).toBeGreaterThan(0);

    await user.click(screen.getByTestId('submit-long-btn'));

    expect(placeOrderSpy).toHaveBeenCalledTimes(1);
    expect(placeOrderSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        reduceOnly: false,
      }),
    );
    // UX invariant: server USER_EVENT owns fill toasts when WS is connected
    expect(useTradingStore.getState().toasts).toHaveLength(0);
  });

  it('emits client toast for FILLED orders when WS is disconnected and for resting LIMIT orders', async () => {
    const user = userEvent.setup();
    useMarketStore.setState({ wsStatus: 'disconnected' });

    const placeOrderSpy = vi
      .spyOn(useTradingStore.getState(), 'placeOrder')
      .mockResolvedValueOnce({
        order: makeOrderDto({ status: 'FILLED' }),
        position: null,
        trade: null,
        account: BASE_ACCOUNT,
      })
      .mockResolvedValueOnce({
        order: makeOrderDto({ type: 'LIMIT', price: 93_000, status: 'OPEN', filledQuantity: 0 }),
        position: null,
        trade: null,
        account: BASE_ACCOUNT,
      });

    renderOrderForm();

    await user.type(screen.getByTestId('order-qty-input'), '0.01');
    await user.click(screen.getByTestId('submit-long-btn'));
    expect(useTradingStore.getState().toasts).toHaveLength(1);
    expect(useTradingStore.getState().toasts[0]?.title).toBe('주문 체결 완료');

    // Even when WS is connected, resting LIMIT (status OPEN) emits registration toast
    useMarketStore.setState({ wsStatus: 'connected' });
    useTradingStore.setState({ toasts: [] });
    await user.click(screen.getByTestId('order-type-LIMIT'));
    const priceInput = screen.getByTestId('order-price-input');
    await user.clear(priceInput);
    await user.type(priceInput, '93000');
    await user.type(screen.getByTestId('order-qty-input'), '0.01');
    await user.click(screen.getByTestId('submit-long-btn'));

    expect(placeOrderSpy).toHaveBeenCalledTimes(2);
    expect(useTradingStore.getState().toasts).toHaveLength(1);
    expect(useTradingStore.getState().toasts[0]?.title).toBe('지정가 주문 등록');
  });

  it('blocks reduce-only without position, oversized margin, and invalid TP/SL before calling placeOrder', async () => {
    const user = userEvent.setup();
    const placeOrderSpy = vi.spyOn(useTradingStore.getState(), 'placeOrder');
    renderOrderForm();

    const qtyInput = screen.getByTestId('order-qty-input');

    // 1. reduceOnly with no position
    await user.type(qtyInput, '0.01');
    await user.click(screen.getByTestId('reduce-only-checkbox'));
    await user.click(screen.getByTestId('submit-short-btn'));
    expect(placeOrderSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('order-form-error')).toHaveTextContent(
      /보유 포지션이 있을 때만/,
    );

    // 2. insufficient margin
    await user.click(screen.getByTestId('reduce-only-checkbox'));
    await user.clear(qtyInput);
    await user.type(qtyInput, '50');
    await user.click(screen.getByTestId('submit-long-btn'));
    expect(placeOrderSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('order-form-error')).toHaveTextContent(/부족/);

    // 3. invalid TP/SL for LONG (TP <= markPrice)
    await user.clear(qtyInput);
    await user.type(qtyInput, '0.01');
    await user.click(screen.getByTestId('tpsl-toggle'));
    await user.type(screen.getByTestId('order-tp-input'), '90000');
    await user.click(screen.getByTestId('submit-long-btn'));
    expect(placeOrderSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('order-form-error')).toHaveTextContent(/높아야/);
  });

  it('surfaces inline error and error toast when margin mode change fails with 409 POSITION_EXISTS', async () => {
    const user = userEvent.setup();
    vi.spyOn(useTradingStore.getState(), 'updatePreference').mockRejectedValue(
      new ApiError(409, 'POSITION_EXISTS', '열린 포지션이 있어 마진 모드를 변경할 수 없습니다.'),
    );

    renderOrderForm();

    await user.click(screen.getByTestId('margin-mode-btn'));
    await user.click(screen.getByTestId('margin-mode-CROSS'));

    expect(await screen.findByTestId('order-form-error')).toHaveTextContent(
      /열린 포지션이 있어 마진 모드를 변경할 수 없습니다/,
    );
    expect(useTradingStore.getState().toasts).toHaveLength(1);
    expect(useTradingStore.getState().toasts[0]?.severity).toBe('error');
  });

  it('shows login prompt for guest users and does not call placeOrder', async () => {
    const user = userEvent.setup();
    useAuthStore.setState({ user: null, isAuthenticated: false });
    const placeOrderSpy = vi.spyOn(useTradingStore.getState(), 'placeOrder');

    renderOrderForm();

    expect(screen.getByTestId('available-balance')).toHaveTextContent('-- USDT');
    expect(screen.getByText(/로그인 \(Login\)/)).toBeInTheDocument();
    await user.click(screen.getByTestId('submit-long-btn'));
    expect(placeOrderSpy).not.toHaveBeenCalled();
  });
});
