// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountSummaryDto,
  EnrichedPositionDto,
  TradeDto,
} from '@crypto-futures-sim/shared';
import { PositionsTable } from '../components/positions/PositionsTable';
import { useMarketStore } from '../stores/market-store';
import { useTradingStore } from '../stores/trading-store';

function makePosition(
  overrides: Partial<EnrichedPositionDto> = {},
): EnrichedPositionDto {
  return {
    id: 'pos-btc',
    symbol: 'BTCUSDT',
    side: 'LONG',
    marginMode: 'ISOLATED',
    leverage: 10,
    quantity: 0.1,
    entryPrice: 95_000,
    markPrice: 96_000,
    notional: 9_600,
    initialMargin: 950,
    isolatedMargin: 950,
    maintenanceMargin: 38.4,
    unrealizedPnl: 100,
    roePercent: 10.53,
    liquidationPrice: 85_843.4,
    marginRatio: 3.66,
    takeProfitPrice: 99_000,
    stopLossPrice: 91_000,
    openedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const BASE_ACCOUNT: AccountSummaryDto = {
  walletBalance: 10_000,
  initialBalance: 10_000,
  availableBalance: 9_050,
  totalEquity: 10_100,
  unrealizedPnl: 100,
  realizedPnl: 0,
  roiPercent: 1,
  isolatedUsed: 950,
  crossInitialMargin: 0,
  orderLockedMargin: 0,
  crossEquity: 9_050,
  totalCrossMM: 0,
  marginRatio: 3.66,
  resetCount: 0,
};

const CLOSE_TRADE: TradeDto = {
  id: 'trd-close',
  orderId: 'ord-close',
  symbol: 'BTCUSDT',
  side: 'SELL',
  positionSide: 'LONG',
  action: 'CLOSE',
  price: 96_000,
  quantity: 0.1,
  notional: 9_600,
  fee: 4.8,
  feeRole: 'TAKER',
  realizedPnl: 100,
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('PositionsTable component', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useMarketStore.getState().resetStore();
    useTradingStore.getState().resetUserState();
    useTradingStore.setState({ toasts: [] });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders empty state when no open positions exist', () => {
    render(<PositionsTable />);
    expect(screen.getByText('보유 중인 포지션이 없습니다.')).toBeInTheDocument();
  });

  it('renders position metrics and saves updated TP/SL via TpSlModal', async () => {
    const user = userEvent.setup();
    const pos = makePosition();
    useTradingStore.setState({ positions: [pos], account: BASE_ACCOUNT });

    const updateSpy = vi
      .spyOn(useTradingStore.getState(), 'updatePositionTpSl')
      .mockResolvedValue(undefined);

    render(<PositionsTable />);

    expect(screen.getByText('BTCUSDT')).toBeInTheDocument();
    expect(screen.getByText('LONG')).toBeInTheDocument();
    expect(screen.getByText('격리 10x')).toBeInTheDocument();

    await user.click(screen.getByTestId('position-tpsl-btn-BTCUSDT'));
    expect(screen.getByTestId('tpsl-modal')).toBeInTheDocument();

    const tpInput = screen.getByTestId('tpsl-modal-tp-input');
    const slInput = screen.getByTestId('tpsl-modal-sl-input');
    await user.clear(tpInput);
    await user.type(tpInput, '100000');
    await user.clear(slInput);
    await user.type(slInput, '92000');
    await user.click(screen.getByTestId('tpsl-modal-confirm-btn'));

    expect(updateSpy).toHaveBeenCalledWith('BTCUSDT', {
      takeProfitPrice: 100_000,
      stopLossPrice: 92_000,
    });
    expect(useTradingStore.getState().toasts[0]?.severity).toBe('success');
  });

  it('closes position and respects WS toast deduplication invariant', async () => {
    const user = userEvent.setup();
    useTradingStore.setState({ positions: [makePosition()], account: BASE_ACCOUNT });
    useMarketStore.setState({ wsStatus: 'connected' });

    const closeSpy = vi
      .spyOn(useTradingStore.getState(), 'closePosition')
      .mockResolvedValue({
        position: null,
        trade: CLOSE_TRADE,
        account: BASE_ACCOUNT,
      });

    render(<PositionsTable />);
    await user.click(screen.getByTestId('position-close-btn-BTCUSDT'));

    expect(closeSpy).toHaveBeenCalledWith('BTCUSDT');
    // No duplicate client toast while WS is connected
    expect(useTradingStore.getState().toasts).toHaveLength(0);

    // When WS is disconnected, fallback client toast is emitted
    useMarketStore.setState({ wsStatus: 'disconnected' });
    await user.click(screen.getByTestId('position-close-btn-BTCUSDT'));
    expect(useTradingStore.getState().toasts).toHaveLength(1);
    expect(useTradingStore.getState().toasts[0]?.title).toBe('포지션 청산 완료');
  });
});
