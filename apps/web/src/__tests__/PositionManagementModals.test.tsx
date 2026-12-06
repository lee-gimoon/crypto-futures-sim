// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountSummaryDto,
  EnrichedPositionDto,
  MarketTickerDto,
  OrderDto,
  TradeDto,
} from '@crypto-futures-sim/shared';
import { PositionsTable } from '../components/positions/PositionsTable';
import { ApiError } from '../lib/api-client';
import { useMarketStore } from '../stores/market-store';
import { useTradingStore } from '../stores/trading-store';

function makeTicker(markPrice: number): MarketTickerDto {
  return {
    symbol: 'BTCUSDT',
    lastPrice: markPrice,
    markPrice,
    indexPrice: markPrice,
    priceChange24h: 0,
    priceChangePercent24h: 0,
    high24h: markPrice,
    low24h: markPrice,
    volume24h: 1_000,
    quoteVolume24h: 100_000_000,
    fundingRate: 0.0001,
    nextFundingTime: Date.now() + 3_600_000,
    ts: Date.now(),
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
    leverage: 10,
    quantity: 0.2,
    entryPrice: 95_000,
    markPrice: 95_000,
    notional: 19_000,
    initialMargin: 1_900,
    isolatedMargin: 1_900,
    maintenanceMargin: 76,
    unrealizedPnl: 0,
    roePercent: 0,
    liquidationPrice: 85_843.4,
    marginRatio: 4,
    takeProfitPrice: null,
    stopLossPrice: null,
    openedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const BASE_ACCOUNT: AccountSummaryDto = {
  walletBalance: 10_000,
  initialBalance: 10_000,
  availableBalance: 8_100,
  totalEquity: 10_000,
  unrealizedPnl: 0,
  realizedPnl: 0,
  roiPercent: 0,
  isolatedUsed: 1_900,
  crossInitialMargin: 0,
  orderLockedMargin: 0,
  crossEquity: 8_100,
  totalCrossMM: 0,
  marginRatio: 4,
  resetCount: 0,
};

const PARTIAL_TRADE: TradeDto = {
  id: 'trd-part',
  orderId: 'ord-part',
  symbol: 'BTCUSDT',
  side: 'SELL',
  positionSide: 'LONG',
  action: 'PARTIAL_CLOSE',
  price: 95_000,
  quantity: 0.1,
  notional: 9_500,
  fee: 4.75,
  feeRole: 'TAKER',
  realizedPnl: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const LIMIT_CLOSE_ORDER: OrderDto = {
  id: 'ord-lim-close',
  symbol: 'BTCUSDT',
  side: 'SELL',
  type: 'LIMIT',
  marginMode: 'ISOLATED',
  leverage: 10,
  price: 97_000,
  triggerPrice: null,
  quantity: 0.1,
  filledQuantity: 0,
  avgFillPrice: null,
  reduceOnly: true,
  lockedMargin: 0,
  takeProfitPrice: null,
  stopLossPrice: null,
  status: 'OPEN',
  rejectReason: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  filledAt: null,
};

describe('Position Management Modals (AdjustMarginModal, ClosePositionModal, Live LeverageModal)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useMarketStore.getState().resetStore();
    useMarketStore.setState({
      wsStatus: 'connected',
      tickers: { BTCUSDT: makeTicker(95_000) },
    });
    useTradingStore.getState().resetUserState();
    useTradingStore.setState({ toasts: [] });
  });

  afterEach(() => {
    cleanup();
  });

  it('opens AdjustMarginModal from ± button, validates limits, previews liqPrice, and calls adjustPositionMargin', async () => {
    const user = userEvent.setup();
    const pos = makePosition({ isolatedMargin: 2_400 }); // 500 excess over 1,900 IM
    useTradingStore.setState({
      account: { ...BASE_ACCOUNT, isolatedUsed: 2_400, availableBalance: 7_600 },
      positions: [pos],
    });

    const adjustSpy = vi
      .spyOn(useTradingStore.getState(), 'adjustPositionMargin')
      .mockResolvedValue({
        position: { ...pos, isolatedMargin: 2_900 },
        account: { ...BASE_ACCOUNT, isolatedUsed: 2_900, availableBalance: 7_100 },
      });

    render(<PositionsTable />);

    await user.click(screen.getByTestId('position-margin-btn-BTCUSDT'));
    expect(screen.getByTestId('adjust-margin-modal')).toBeInTheDocument();
    expect(screen.getByTestId('margin-max-amount')).toHaveTextContent('7,600.00 USDT');

    // Over-add client-side validation
    await user.type(screen.getByTestId('margin-amount-input'), '99999');
    await user.click(screen.getByTestId('margin-confirm-btn'));
    expect(adjustSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('margin-modal-error')).toHaveTextContent(/초과/);

    // Valid ADD submission
    await user.clear(screen.getByTestId('margin-amount-input'));
    await user.type(screen.getByTestId('margin-amount-input'), '500');
    await user.click(screen.getByTestId('margin-confirm-btn'));

    expect(adjustSpy).toHaveBeenCalledWith('BTCUSDT', {
      action: 'ADD',
      amount: 500,
    });
    expect(screen.queryByTestId('adjust-margin-modal')).not.toBeInTheDocument();
    expect(useTradingStore.getState().toasts[0]?.severity).toBe('success');

    // Reopen and switch to REMOVE tab -> max removable should be 500.00 USDT
    await user.click(screen.getByTestId('position-margin-btn-BTCUSDT'));
    await user.click(screen.getByTestId('margin-action-REMOVE'));
    expect(screen.getByTestId('margin-max-amount')).toHaveTextContent('500.00 USDT');
    await user.click(screen.getByTestId('margin-pct-50'));
    expect(screen.getByTestId('margin-amount-input')).toHaveValue(250);
  });

  it('opens ClosePositionModal for partial MARKET close and resting LIMIT reduceOnly close', async () => {
    const user = userEvent.setup();
    const pos = makePosition({ quantity: 0.2, entryPrice: 95_000, markPrice: 95_000 });
    useTradingStore.setState({ account: BASE_ACCOUNT, positions: [pos] });

    const closeSpy = vi
      .spyOn(useTradingStore.getState(), 'closePosition')
      .mockResolvedValue({
        position: { ...pos, quantity: 0.1 },
        trade: PARTIAL_TRADE,
        account: BASE_ACCOUNT,
      });
    const placeSpy = vi
      .spyOn(useTradingStore.getState(), 'placeOrder')
      .mockResolvedValue({
        order: LIMIT_CLOSE_ORDER,
        position: pos,
        trade: null,
        account: BASE_ACCOUNT,
      });

    render(<PositionsTable />);

    // 1. Partial 50% MARKET close
    await user.click(screen.getByTestId('position-partial-close-btn-BTCUSDT'));
    expect(screen.getByTestId('close-position-modal')).toBeInTheDocument();
    await user.click(screen.getByTestId('close-pct-50'));
    expect(screen.getByTestId('close-qty-input')).toHaveValue(0.1);
    await user.click(screen.getByTestId('close-confirm-btn'));

    expect(closeSpy).toHaveBeenCalledWith('BTCUSDT', 0.1);
    expect(screen.queryByTestId('close-position-modal')).not.toBeInTheDocument();

    // 2. Resting LIMIT close with 50% qty @ 97,000
    await user.click(screen.getByTestId('position-partial-close-btn-BTCUSDT'));
    await user.click(screen.getByTestId('close-mode-LIMIT'));
    const priceInput = screen.getByTestId('close-price-input');
    await user.clear(priceInput);
    await user.type(priceInput, '97000');
    await user.click(screen.getByTestId('close-pct-50'));

    // Preview reflects positive Est. PnL (+200 USDT) and MAKER fee
    expect(screen.getByTestId('close-preview')).toHaveTextContent('+200.00 USDT');
    expect(screen.getByTestId('close-preview')).toHaveTextContent('MAKER');

    await user.click(screen.getByTestId('close-confirm-btn'));
    expect(placeSpy).toHaveBeenCalledWith({
      symbol: 'BTCUSDT',
      side: 'SELL',
      type: 'LIMIT',
      marginMode: 'ISOLATED',
      leverage: 10,
      quantity: 0.1,
      price: 97_000,
      reduceOnly: true,
    });
    // Resting OPEN limit emits info toast
    expect(useTradingStore.getState().toasts.at(-1)?.title).toBe(
      '지정가 청산 주문 등록',
    );
  });

  it('opens LeverageModal directly from PositionsTable leverage badge with live preview and surfaces errors', async () => {
    const user = userEvent.setup();
    const pos = makePosition({ leverage: 10, isolatedMargin: 1_900 });
    useTradingStore.setState({ account: BASE_ACCOUNT, positions: [pos] });

    const updateSpy = vi
      .spyOn(useTradingStore.getState(), 'updatePreference')
      .mockResolvedValueOnce({ symbol: 'BTCUSDT', leverage: 20, marginMode: 'ISOLATED' })
      .mockRejectedValueOnce(
        new ApiError(400, 'INSUFFICIENT_MARGIN', '가용 증거금이 부족해 레버리지를 낮출 수 없습니다.'),
      );

    render(<PositionsTable />);

    await user.click(screen.getByTestId('position-leverage-btn-BTCUSDT'));
    expect(screen.getByTestId('leverage-modal')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '20x' }));
    expect(screen.getByTestId('leverage-preview')).toBeInTheDocument();
    expect(screen.getByTestId('leverage-position-notice')).toHaveTextContent(
      /초과분은 마진 제거로 직접 회수/,
    );

    await user.click(screen.getByTestId('leverage-confirm-btn'));
    expect(updateSpy).toHaveBeenCalledWith({ symbol: 'BTCUSDT', leverage: 20 });
    expect(screen.queryByTestId('leverage-modal')).not.toBeInTheDocument();

    // Error handling when lowering fails with 400 INSUFFICIENT_MARGIN
    await user.click(screen.getByTestId('position-leverage-btn-BTCUSDT'));
    await user.click(screen.getByRole('button', { name: '1x' }));
    await user.click(screen.getByTestId('leverage-confirm-btn'));
    expect(await screen.findByTestId('leverage-error')).toHaveTextContent(/가용 증거금이 부족/);
  });
});
