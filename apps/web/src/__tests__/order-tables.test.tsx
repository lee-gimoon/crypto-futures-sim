// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrderDto, TradeDto } from '@crypto-futures-sim/shared';
import { RecentTrades } from '../components/orderbook/RecentTrades';
import { OpenOrdersTable } from '../components/positions/OpenOrdersTable';
import { OrderHistoryTable } from '../components/positions/OrderHistoryTable';
import { TradeHistoryTable } from '../components/positions/TradeHistoryTable';
import { ApiError } from '../lib/api-client';
import { useMarketStore } from '../stores/market-store';
import { useTradingStore } from '../stores/trading-store';

function order(overrides: Partial<OrderDto>): OrderDto {
  return {
    id: 'o1',
    symbol: 'BTCUSDT',
    side: 'BUY',
    type: 'LIMIT',
    marginMode: 'ISOLATED',
    leverage: 10,
    price: 90_000,
    triggerPrice: null,
    quantity: 0.1,
    filledQuantity: 0,
    avgFillPrice: null,
    reduceOnly: false,
    lockedMargin: 900,
    takeProfitPrice: null,
    stopLossPrice: null,
    status: 'OPEN',
    rejectReason: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    filledAt: null,
    ...overrides,
  };
}

function trade(overrides: Partial<TradeDto>): TradeDto {
  return {
    id: 't1',
    orderId: 'o1',
    symbol: 'BTCUSDT',
    side: 'BUY',
    positionSide: 'LONG',
    action: 'OPEN',
    price: 95_000,
    quantity: 0.1,
    notional: 9_500,
    fee: 4.75,
    feeRole: 'TAKER',
    realizedPnl: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const rows = () => screen.getAllByRole('row').slice(1);

describe('order and trade tables', () => {
  const initialTrading = useTradingStore.getState();

  beforeEach(() => {
    useTradingStore.setState(initialTrading, true);
    useMarketStore.getState().resetStore();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('shows empty states', () => {
    render(
      <>
        <OpenOrdersTable />
        <OrderHistoryTable />
        <TradeHistoryTable />
        <RecentTrades />
      </>,
    );
    expect(screen.getByText('미체결 주문이 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('주문 내역이 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('체결 내역이 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('체결 데이터를 기다리는 중입니다.')).toBeInTheDocument();
  });

  it('labels each open order type with its limit or trigger price', () => {
    useTradingStore.setState({
      openOrders: [
        order({}),
        order({ id: 'o2', side: 'SELL', type: 'TAKE_PROFIT_MARKET', price: null, triggerPrice: 99_000, reduceOnly: true }),
        order({ id: 'o3', side: 'SELL', type: 'STOP_MARKET', price: null, triggerPrice: 91_000, reduceOnly: true }),
        order({ id: 'o4', type: 'MARKET', price: null }),
      ],
    });
    render(<OpenOrdersTable />);
    const [limit, tp, sl, market] = rows();
    expect(limit).toHaveTextContent(/지정가 \(Limit\).*매수 \(BUY\).*90,000/);
    expect(limit).not.toHaveTextContent('Reduce');
    expect(tp).toHaveTextContent(/익절 \(TP\)Reduce.*매도 \(SELL\).*99,000/);
    expect(sl).toHaveTextContent(/손절 \(SL\)Reduce.*91,000/);
    expect(market).toHaveTextContent(/시장가 \(Market\)/);
  });

  it('reports the result of cancelling one or all orders', async () => {
    const user = userEvent.setup();
    const cancelOrder = vi.fn<(id: string) => Promise<void>>().mockResolvedValue();
    const cancelAllOrders = vi.fn<() => Promise<void>>().mockResolvedValue();
    useTradingStore.setState({ openOrders: [order({})], cancelOrder, cancelAllOrders });
    render(<OpenOrdersTable />);
    const lastToast = () => useTradingStore.getState().toasts.at(-1);

    await user.click(screen.getByTestId('cancel-order-btn'));
    expect(cancelOrder).toHaveBeenCalledWith('o1');
    expect(lastToast()).toMatchObject({ severity: 'info', title: '주문 취소' });

    cancelOrder.mockRejectedValueOnce(new ApiError(404, 'NOT_FOUND', '이미 체결된 주문입니다.'));
    await user.click(screen.getByTestId('cancel-order-btn'));
    expect(lastToast()).toMatchObject({ severity: 'error', message: '이미 체결된 주문입니다.' });
    cancelOrder.mockRejectedValueOnce(new Error('boom'));
    await user.click(screen.getByTestId('cancel-order-btn'));
    expect(lastToast()?.message).toBe('주문 취소에 실패했습니다.');

    await user.click(screen.getByTestId('cancel-all-orders-btn'));
    expect(lastToast()).toMatchObject({ severity: 'info', title: '전체 취소 완료' });
    cancelAllOrders.mockRejectedValueOnce(new Error('boom'));
    await user.click(screen.getByTestId('cancel-all-orders-btn'));
    expect(lastToast()).toMatchObject({ severity: 'error', title: '전체 취소 실패' });
    expect(screen.getByTestId('cancel-all-orders-btn')).toBeEnabled();
  });

  it('shows the fill price first and falls back to the order price in the history', () => {
    useTradingStore.setState({
      orderHistory: [
        order({ status: 'FILLED', avgFillPrice: 89_990, filledQuantity: 0.1 }),
        order({ id: 'o2', status: 'CANCELED', side: 'SELL' }),
        order({ id: 'o3', status: 'LIQUIDATED', price: null, type: 'MARKET' }),
      ],
    });
    render(<OrderHistoryTable />);
    const [filled, canceled, liquidated] = rows();
    expect(filled).toHaveTextContent('89,990');
    expect(canceled).toHaveTextContent('90,000');
    expect(within(liquidated!).getAllByRole('cell')[4]).toHaveTextContent('-');
    const badge = (text: string) => screen.getByText(text).className;
    expect(badge('FILLED')).toContain('#0ECB81');
    expect(badge('LIQUIDATED')).toContain('#F6465D');
    expect(badge('CANCELED')).toContain('#848E9C');
  });

  it('prefers the given trades over the store', () => {
    useTradingStore.setState({ trades: [trade({ symbol: 'ETHUSDT' })] });
    render(<TradeHistoryTable trades={[trade({ side: 'SELL', action: 'CLOSE', realizedPnl: -12.5 })]} />);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent(/BTCUSDT.*SELL \(CLOSE\).*-12\.50 USDT/);
  });

  it('sends a clicked trade price to the order form and highlights it briefly', () => {
    vi.useFakeTimers();
    useMarketStore.setState({
      recentTrades: [
        { id: 'a', symbol: 'BTCUSDT', price: 95_000, quantity: 0.1, isBuyerMaker: true, time: 1 },
        { id: 'b', symbol: 'BTCUSDT', price: 95_001, quantity: 0.1, isBuyerMaker: false, time: 2 },
      ],
    });
    render(<RecentTrades />);
    const [sold, bought] = screen.getAllByRole('button');
    act(() => sold!.click());
    act(() => bought!.click());
    expect(useMarketStore.getState().selectedOrderPrice?.price).toBe(95_001);
    expect(sold!.className).not.toContain('ring-1');
    expect(bought!.className).toContain('ring-1');
    act(() => vi.advanceTimersByTime(400));
    expect(bought!.className).not.toContain('ring-1');
  });
});
