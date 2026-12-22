// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountSummaryDto,
  LeaderboardEntryDto,
  PortfolioStatsDto,
} from '@crypto-futures-sim/shared';
import { ToastContainer } from '../components/common/ToastContainer';
import { ApiError, apiClient } from '../lib/api-client';
import { LeaderboardPage } from '../pages/LeaderboardPage';
import { PortfolioPage } from '../pages/PortfolioPage';
import { TradePage } from '../pages/TradePage';
import { useAuthStore } from '../stores/auth-store';
import { useMarketStore } from '../stores/market-store';
import { useTradingStore } from '../stores/trading-store';

const areaSetData = vi.hoisted(() => vi.fn());

vi.mock('lightweight-charts', () => ({
  ColorType: { Solid: 'solid' },
  createChart: () => ({
    addAreaSeries: () => ({ setData: areaSetData }),
    timeScale: () => ({ fitContent: vi.fn() }),
    resize: vi.fn(),
    remove: vi.fn(),
  }),
}));
vi.mock('../components/chart/FuturesChart', () => ({
  FuturesChart: () => <div data-testid="chart" />,
}));

const ACCOUNT: AccountSummaryDto = {
  walletBalance: 10_250,
  initialBalance: 10_000,
  availableBalance: 9_000,
  totalEquity: 10_500,
  unrealizedPnl: 250,
  realizedPnl: 250,
  roiPercent: 5,
  isolatedUsed: 0,
  crossInitialMargin: 0,
  orderLockedMargin: 0,
  crossEquity: 10_500,
  totalCrossMM: 0,
  marginRatio: 0,
  resetCount: 2,
};

const PORTFOLIO: PortfolioStatsDto = {
  account: ACCOUNT,
  totalTrades: 4,
  closingTrades: 2,
  winCount: 1,
  lossCount: 1,
  winRate: 50,
  profitFactor: 1.5,
  totalRealizedPnl: 250,
  totalFees: 12.34,
  totalFundingFee: -1.5,
  bestTradePnl: 300,
  worstTradePnl: -50,
  maxDrawdownPercent: 3,
  equityCurve: [
    { time: '2026-01-01T00:00:00.000Z', balance: 10_000, realizedPnlCumulative: 0 },
    { time: 'broken', balance: 1, realizedPnlCumulative: 0 },
    { time: '2026-01-01T00:00:00.500Z', balance: 10_250, realizedPnlCumulative: 250 },
  ],
};

let resizeTo: (width: number) => void = () => undefined;

class FakeResizeObserver {
  constructor(callback: ResizeObserverCallback) {
    resizeTo = (width) =>
      callback(
        [{ contentRect: { width, height: 400 } } as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      );
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

describe('pages', () => {
  const initialTrading = useTradingStore.getState();

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    useTradingStore.setState(initialTrading, true);
    useMarketStore.getState().resetStore();
    useAuthStore.getState().resetStore();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  describe('LeaderboardPage', () => {
    const entry = (overrides: Partial<LeaderboardEntryDto>): LeaderboardEntryDto => ({
      rank: 1,
      userId: 'u1',
      nickname: '일등',
      totalEquity: 12_000,
      walletBalance: 12_000,
      unrealizedPnl: 0,
      realizedPnl: 2_000,
      roiPercent: 20,
      winRate: 75,
      totalTrades: 8,
      resetCount: 0,
      ...overrides,
    });

    it('lists traders, marks the current user, and reloads when the sort changes', async () => {
      const me = entry({ rank: 2, userId: 'u2', nickname: '나야나', isMe: true, roiPercent: -3 });
      const getLeaderboard = vi.spyOn(apiClient, 'getLeaderboard').mockResolvedValue({
        updatedAt: '2026-01-01T00:00:00.000Z',
        entries: [entry({}), me],
        myRank: me,
      });
      render(<LeaderboardPage />);
      expect(screen.getByText('리더보드 불러오는 중...')).toBeInTheDocument();

      const rows = await screen.findAllByTestId('leaderboard-row');
      expect(rows[0]).toHaveTextContent('일등');
      expect(rows[0]).not.toHaveTextContent('ME');
      expect(rows[1]).toHaveTextContent('나야나ME');
      expect(screen.getByTestId('my-rank-card')).toHaveTextContent('#2');

      await userEvent.click(screen.getByRole('button', { name: '승률' }));
      expect(getLeaderboard).toHaveBeenLastCalledWith({ sortBy: 'winRate', limit: 50 });
    });

    it('shows the empty state when loading fails', async () => {
      vi.spyOn(apiClient, 'getLeaderboard').mockRejectedValue(new Error('down'));
      render(<LeaderboardPage />);
      expect(await screen.findByText('등록된 트레이더가 없습니다.')).toBeInTheDocument();
      expect(screen.queryByTestId('my-rank-card')).not.toBeInTheDocument();
    });
  });

  describe('PortfolioPage', () => {
    function stubPortfolio(portfolio: PortfolioStatsDto = PORTFOLIO) {
      vi.spyOn(apiClient, 'listTrades').mockResolvedValue({ trades: [] });
      vi.spyOn(apiClient, 'listFundingPayments').mockResolvedValue({ payments: [] });
      vi.spyOn(apiClient, 'getLedger').mockResolvedValue({
        entries: [
          { id: 'l1', type: 'INITIAL_SEED', amount: 10_000, balanceAfter: 10_000, symbol: null, note: null, createdAt: '2026-01-01T00:00:00.000Z' },
          { id: 'l2', type: 'REALIZED_PNL', amount: -50, balanceAfter: 9_950, symbol: 'BTCUSDT', note: '손절', createdAt: '2026-01-02T00:00:00.000Z' },
        ],
      });
      return vi.spyOn(apiClient, 'getPortfolio').mockResolvedValue({ portfolio });
    }

    it('shows account statistics, an ordered equity curve, and each history tab', async () => {
      stubPortfolio();
      render(<PortfolioPage />);
      const stats = await screen.findByTestId('portfolio-stats');
      expect(stats).toHaveTextContent('10,500.00 USDT');
      expect(stats).toHaveTextContent('PF: 1.50');
      expect(screen.getByTestId('portfolio-total-funding')).toHaveTextContent('-1.5000 USDT');

      // Broken dates are skipped and equal seconds are kept strictly increasing for the chart.
      const start = Date.parse('2026-01-01T00:00:00.000Z') / 1000;
      expect(areaSetData).toHaveBeenLastCalledWith([
        { time: start, value: 10_000 },
        { time: start + 1, value: 10_250 },
      ]);

      expect(screen.getByText('체결 내역이 없습니다.')).toBeInTheDocument();
      await userEvent.click(screen.getByTestId('portfolio-tab-funding'));
      expect(screen.queryByText('체결 내역이 없습니다.')).not.toBeInTheDocument();
      await userEvent.click(screen.getByTestId('portfolio-tab-ledger'));
      expect(screen.getByText('INITIAL_SEED').closest('tr')).toHaveTextContent(/INITIAL_SEED-.*USDT-$/);
      expect(screen.getByText('REALIZED_PNL').closest('tr')).toHaveTextContent(/BTCUSDT.*손절$/);
    });

    it('resets the account only after confirmation and reports a failure', async () => {
      const getPortfolio = stubPortfolio({ ...PORTFOLIO, profitFactor: null, equityCurve: [] });
      const resetAccount = vi.fn<() => Promise<void>>().mockResolvedValue();
      useTradingStore.setState({ resetAccount });
      render(
        <>
          <PortfolioPage />
          <ToastContainer />
        </>,
      );
      expect(await screen.findByTestId('portfolio-stats')).toHaveTextContent('PF: -');
      expect(screen.getByText('아직 수익 곡선 데이터가 없습니다.')).toBeInTheDocument();

      await userEvent.click(screen.getByTestId('reset-account-btn'));
      expect(resetAccount).not.toHaveBeenCalled();
      await userEvent.click(screen.getByTestId('confirm-reset-btn'));
      expect(await screen.findByTestId('toast-success')).toHaveTextContent('계좌 리셋 완료');
      expect(getPortfolio).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId('confirm-reset-btn')).not.toBeInTheDocument();

      resetAccount.mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', '서버 오류'));
      await userEvent.click(screen.getByTestId('reset-account-btn'));
      await userEvent.click(screen.getByTestId('confirm-reset-btn'));
      expect(await screen.findByTestId('toast-error')).toHaveTextContent('서버 오류');
      expect(screen.getByTestId('confirm-reset-btn')).toBeEnabled();
    });

    it('tells the user when the portfolio cannot be loaded', async () => {
      stubPortfolio().mockRejectedValue(new Error('down'));
      render(
        <>
          <PortfolioPage />
          <ToastContainer />
        </>,
      );
      expect(await screen.findByTestId('toast-error')).toHaveTextContent(
        '데이터를 불러오지 못했습니다.',
      );
      expect(screen.queryByTestId('portfolio-stats')).not.toBeInTheDocument();
    });
  });

  describe('TradePage', () => {
    function renderAt(path: string) {
      return render(
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/trade/:symbol" element={<TradePage />} />
          </Routes>
        </MemoryRouter>,
      );
    }

    it('opens the symbol in the address and falls back to BTC for an unknown one', async () => {
      const setSymbol = vi.fn((symbol: 'BTCUSDT' | 'ETHUSDT' | 'SOLUSDT') => {
        useMarketStore.setState({ activeSymbol: symbol });
        return Promise.resolve();
      });
      useMarketStore.setState({ setSymbol });
      renderAt('/trade/ETHUSDT');
      expect(setSymbol).toHaveBeenCalledWith('ETHUSDT');
      cleanup();
      renderAt('/trade/DOGEUSDT');
      await waitFor(() => expect(setSymbol).toHaveBeenLastCalledWith('BTCUSDT'));
    });

    it('switches between the wide, compact and stacked layouts', async () => {
      renderAt('/trade/BTCUSDT');
      const workspace = screen.getByTestId('trade-workspace');
      act(() => resizeTo(1400));
      expect(workspace).toHaveAttribute('data-layout-mode', 'wide');
      expect(screen.queryByTestId('compact-workspace-tabs')).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: '최근 체결 (Trades)' }));
      expect(screen.getByText('체결 데이터를 기다리는 중입니다.')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: '호가 (Order Book)' }));
      expect(screen.queryByText('체결 데이터를 기다리는 중입니다.')).not.toBeInTheDocument();

      act(() => resizeTo(900));
      expect(workspace).toHaveAttribute('data-layout-mode', 'compact');
      expect(screen.queryByTestId('orderbook-panel')).not.toBeInTheDocument();
      await userEvent.click(screen.getByTestId('compact-tab-trades'));
      expect(screen.getByText('체결 데이터를 기다리는 중입니다.')).toBeInTheDocument();
      await userEvent.click(screen.getByTestId('compact-tab-orderbook'));
      expect(screen.getByTestId('orderbook-panel')).toBeInTheDocument();
      await userEvent.click(screen.getByTestId('compact-tab-chart'));
      expect(screen.queryByTestId('orderbook-panel')).not.toBeInTheDocument();

      act(() => resizeTo(0));
      expect(workspace).toHaveAttribute('data-layout-mode', 'compact');
      act(() => resizeTo(400));
      expect(workspace).toHaveAttribute('data-layout-mode', 'stacked');
    });

    it('refreshes the history tabs only for a logged-in user', async () => {
      const fetchOrderHistory = vi.fn<() => Promise<void>>().mockRejectedValue(new Error('down'));
      const fetchTrades = vi.fn<() => Promise<void>>().mockResolvedValue();
      const fetchFundingPayments = vi.fn<() => Promise<void>>().mockResolvedValue();
      useTradingStore.setState({ fetchOrderHistory, fetchTrades, fetchFundingPayments });
      renderAt('/trade/BTCUSDT');

      const openEveryTab = async () => {
        for (const tab of ['open-orders', 'order-history', 'trade-history', 'funding-history', 'positions']) {
          await userEvent.click(screen.getByTestId(`tab-${tab}`));
        }
      };
      await openEveryTab();
      expect(fetchOrderHistory).not.toHaveBeenCalled();
      expect(fetchTrades).not.toHaveBeenCalled();

      act(() => useAuthStore.setState({ isAuthenticated: true, initialized: true }));
      await openEveryTab();
      expect(fetchOrderHistory).toHaveBeenCalledTimes(1);
      expect(fetchTrades).toHaveBeenCalledTimes(1);
      expect(fetchFundingPayments).toHaveBeenCalledTimes(1);
    });
  });
});
