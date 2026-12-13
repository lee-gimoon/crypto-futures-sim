// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountSummaryDto,
  CreateOrderResponse,
  EnrichedPositionDto,
  MarketTickerDto,
  OrderDto,
} from '@crypto-futures-sim/shared';
import { OrderForm } from '../components/order/OrderForm';
import { ApiError } from '../lib/api-client';
import { calculateSliderOrderQuantity } from '../lib/order-form-math';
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

function makePosition(
  overrides: Partial<EnrichedPositionDto> = {},
): EnrichedPositionDto {
  return {
    id: 'pos-btc',
    symbol: 'BTCUSDT',
    side: 'LONG',
    marginMode: 'ISOLATED',
    leverage: 20,
    quantity: 0.2,
    entryPrice: 95_000,
    markPrice: 95_000,
    notional: 19_000,
    initialMargin: 950,
    isolatedMargin: 950,
    maintenanceMargin: 76,
    unrealizedPnl: 0,
    roePercent: 0,
    liquidationPrice: 90_680,
    marginRatio: 8,
    takeProfitPrice: null,
    stopLossPrice: null,
    openedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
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

  it('uses open position effectiveLeverage for display, slider, modal, and surfaces 409 POSITION_EXISTS (#5)', async () => {
    const user = userEvent.setup();
    const openPos = makePosition({
      symbol: 'BTCUSDT',
      side: 'LONG',
      leverage: 20,
      quantity: 0.2,
    });
    useTradingStore.setState({ positions: [openPos] });

    const updatePrefSpy = vi
      .spyOn(useTradingStore.getState(), 'updatePreference')
      .mockRejectedValue(
        new ApiError(
          409,
          'POSITION_EXISTS',
          '열린 포지션이 있어 레버리지를 변경할 수 없습니다.',
        ),
      );

    renderOrderForm();

    // Button displays effectiveLeverage (20x), not default preference (10x)
    expect(screen.getByTestId('leverage-btn')).toHaveTextContent('20x');

    // % slider calculates quantity using effectiveLeverage (20x)
    await user.click(screen.getByTestId('order-pct-25'));
    const expected20xQty = calculateSliderOrderQuantity({
      symbol: 'BTCUSDT',
      availableBalance: BASE_ACCOUNT.availableBalance,
      price: BTC_TICKER.markPrice,
      leverage: 20,
      percent: 25,
    });
    expect(Number((screen.getByTestId('order-qty-input') as HTMLInputElement).value)).toBe(
      expected20xQty,
    );

    // Open LeverageModal -> shows 20 and non-blocking position notice
    await user.click(screen.getByTestId('leverage-btn'));
    expect(screen.getByTestId('leverage-modal')).toBeInTheDocument();
    expect(screen.getByTestId('leverage-input')).toHaveValue(20);
    expect(screen.getByTestId('leverage-position-notice')).toBeInTheDocument();

    // Select 50x preset and confirm -> 409 POSITION_EXISTS keeps modal open and surfaces inline + toast
    await user.click(screen.getByRole('button', { name: '50x' }));
    await user.click(screen.getByTestId('leverage-confirm-btn'));

    expect(updatePrefSpy).toHaveBeenCalledWith({ symbol: 'BTCUSDT', leverage: 50 });
    expect(screen.getByTestId('leverage-modal')).toBeInTheDocument();
    expect(await screen.findByTestId('leverage-error')).toHaveTextContent(
      /열린 포지션이 있어 레버리지를 변경할 수 없습니다/,
    );
    expect(useTradingStore.getState().toasts).toHaveLength(1);
    expect(useTradingStore.getState().toasts[0]?.severity).toBe('error');

    // Switching activeSymbol closes LeverageModal and clears stale prefError
    act(() => {
      useMarketStore.setState({ activeSymbol: 'ETHUSDT' });
    });
    expect(screen.queryByTestId('leverage-modal')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('leverage-btn'));
    expect(screen.queryByTestId('leverage-error')).not.toBeInTheDocument();
  });

  it('blocks non-reduceOnly reducing/closing orders with TP/SL while allowing flip orders (#11.2)', async () => {
    const user = userEvent.setup();
    const openPos = makePosition({
      symbol: 'BTCUSDT',
      side: 'LONG',
      leverage: 10,
      quantity: 0.2,
    });
    useTradingStore.setState({ positions: [openPos] });

    const placeOrderSpy = vi
      .spyOn(useTradingStore.getState(), 'placeOrder')
      .mockResolvedValue({
        order: makeOrderDto({ side: 'SELL', quantity: 0.4, status: 'FILLED' }),
        position: null,
        trade: null,
        account: BASE_ACCOUNT,
      });

    renderOrderForm();

    const qtyInput = screen.getByTestId('order-qty-input');
    await user.click(screen.getByTestId('tpsl-toggle'));
    await user.type(screen.getByTestId('order-tp-input'), '92000');
    await user.type(screen.getByTestId('order-sl-input'), '97000');

    // Partial reduce (0.1 < 0.2) without reduceOnly + TP/SL -> blocked
    await user.type(qtyInput, '0.1');
    await user.click(screen.getByTestId('submit-short-btn'));
    expect(placeOrderSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('order-form-error')).toHaveTextContent(/TP\/SL/);

    // Exact close (0.2 === 0.2) without reduceOnly + TP/SL -> blocked
    await user.clear(qtyInput);
    await user.type(qtyInput, '0.2');
    await user.click(screen.getByTestId('submit-short-btn'));
    expect(placeOrderSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('order-form-error')).toHaveTextContent(/TP\/SL/);

    // Flipping order (0.4 > 0.2) with valid SHORT TP/SL -> allowed
    await user.clear(qtyInput);
    await user.type(qtyInput, '0.4');
    await user.click(screen.getByTestId('submit-short-btn'));
    expect(placeOrderSpy).toHaveBeenCalledTimes(1);
    expect(placeOrderSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        side: 'SELL',
        quantity: 0.4,
        reduceOnly: false,
        takeProfitPrice: 92_000,
        stopLossPrice: 97_000,
      }),
    );
  });

  it('submits same-side ADD and reduceOnly PARTIAL_CLOSE with 0 margin preview and blocks oversized reduceOnly', async () => {
    const user = userEvent.setup();
    const openPos = makePosition({
      symbol: 'BTCUSDT',
      side: 'LONG',
      leverage: 20,
      quantity: 0.2,
      entryPrice: 95_000,
    });
    useTradingStore.setState({ positions: [openPos] });

    const placeOrderSpy = vi
      .spyOn(useTradingStore.getState(), 'placeOrder')
      .mockResolvedValueOnce({
        order: makeOrderDto({ side: 'BUY', quantity: 0.1, status: 'FILLED' }),
        position: makePosition({ quantity: 0.3 }),
        trade: null,
        account: BASE_ACCOUNT,
      })
      .mockResolvedValueOnce({
        order: makeOrderDto({
          side: 'SELL',
          quantity: 0.1,
          reduceOnly: true,
          status: 'FILLED',
        }),
        position: makePosition({ quantity: 0.1 }),
        trade: null,
        account: BASE_ACCOUNT,
      });

    renderOrderForm();

    // 1. Same-side ADD (BUY 0.1 while holding LONG 0.2)
    const qtyInput = screen.getByTestId('order-qty-input');
    await user.type(qtyInput, '0.1');
    await user.click(screen.getByTestId('submit-long-btn'));

    expect(placeOrderSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'MARKET',
        leverage: 20,
        quantity: 0.1,
        reduceOnly: false,
      }),
    );

    // 2. reduceOnly PARTIAL_CLOSE (50% of 0.2 -> 0.100, requiredMargin = 0)
    await user.click(screen.getByTestId('reduce-only-checkbox'));
    await user.click(screen.getByTestId('order-pct-50'));
    expect((qtyInput as HTMLInputElement).value).toBe('0.100');
    await user.click(screen.getByTestId('submit-short-btn'));

    expect(placeOrderSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        symbol: 'BTCUSDT',
        side: 'SELL',
        type: 'MARKET',
        quantity: 0.1,
        reduceOnly: true,
      }),
    );

    // 3. Oversized reduceOnly (0.3 > 0.2) is blocked cleanly
    await user.clear(qtyInput);
    await user.type(qtyInput, '0.3');
    await user.click(screen.getByTestId('submit-short-btn'));
    expect(placeOrderSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('order-form-error')).toHaveTextContent(/초과할 수 없/);
  });

  it('supports continuous size slider, last-price fill, TP/SL % presets, and separated long/short previews', async () => {
    const user = userEvent.setup();
    renderOrderForm();

    // Max open quantity displayed for authenticated user
    expect(screen.getByTestId('order-max-qty')).toHaveTextContent('BTC');

    // Click 50% button -> updates slider percent & separated long/short liquidation previews
    await user.click(screen.getByTestId('order-pct-50'));
    expect(screen.getByTestId('order-slider-percent')).toHaveTextContent('50%');
    expect(screen.getByTestId('order-est-fee')).toHaveTextContent('USDT');
    expect(screen.getByTestId('preview-long-margin')).not.toHaveTextContent('--');
    expect(screen.getByTestId('preview-long-liq')).not.toHaveTextContent('-');
    expect(screen.getByTestId('preview-short-liq')).not.toHaveTextContent('-');

    // Limit mode last-price 1-click fill
    await user.click(screen.getByTestId('order-type-LIMIT'));
    const priceInput = screen.getByTestId('order-price-input') as HTMLInputElement;
    await user.clear(priceInput);
    await user.type(priceInput, '90000');
    await user.click(screen.getByTestId('order-fill-last-price'));
    expect(priceInput.value).toBe('95000.0');

    // TP/SL quick % presets respect LONG vs SHORT direction
    await user.click(screen.getByTestId('tpsl-toggle'));
    await user.click(screen.getByTestId('tp-preset-5'));
    await user.click(screen.getByTestId('sl-preset-3'));
    const tpInput = screen.getByTestId('order-tp-input') as HTMLInputElement;
    const slInput = screen.getByTestId('order-sl-input') as HTMLInputElement;
    expect(Number(tpInput.value)).toBeGreaterThan(95_000);
    expect(Number(slInput.value)).toBeLessThan(95_000);

    await user.click(screen.getByTestId('tpsl-preset-side-SHORT'));
    await user.click(screen.getByTestId('tp-preset-5'));
    await user.click(screen.getByTestId('sl-preset-3'));
    expect(Number(tpInput.value)).toBeLessThan(95_000);
    expect(Number(slInput.value)).toBeGreaterThan(95_000);
  });
});
