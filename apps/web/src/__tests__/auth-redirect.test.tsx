// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountSummaryDto, UserDto } from '@crypto-futures-sim/shared';
import { ProtectedRoute } from '../components/common/ProtectedRoute';
import { ToastContainer } from '../components/common/ToastContainer';
import { TopNav } from '../components/layout/TopNav';
import { ApiError, apiClient } from '../lib/api-client';
import { DEFAULT_AUTH_REDIRECT, resolveRedirectTarget } from '../lib/auth-redirect';
import { LoginPage } from '../pages/LoginPage';
import { RegisterPage } from '../pages/RegisterPage';
import { useAuthStore } from '../stores/auth-store';
import { useTradingStore } from '../stores/trading-store';

const MOCK_USER: UserDto = {
  id: 'u1',
  email: 'trader@example.com',
  nickname: '테스터',
  resetCount: 0,
  lastResetAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const MOCK_ACCOUNT: AccountSummaryDto = {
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

function LocationProbe({ label }: { label: string }) {
  const loc = useLocation();
  return (
    <div data-testid={`route-${label}`}>
      {loc.pathname}
      {loc.search}
      {loc.hash}
    </div>
  );
}

describe('auth redirect preservation & sanitization (#11.8)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState({
      user: null,
      isAuthenticated: false,
      initialized: true,
      isLoading: false,
      error: null,
    });
    useTradingStore.getState().resetUserState();
  });

  afterEach(() => {
    cleanup();
  });

  it('resolveRedirectTarget allows only safe internal paths and rejects open redirects/auth loops', () => {
    expect(
      resolveRedirectTarget({
        from: { pathname: '/portfolio', search: '?tab=ledger', hash: '#top' },
      }),
    ).toBe('/portfolio?tab=ledger#top');
    expect(resolveRedirectTarget({ from: '/leaderboard?sort=roi' })).toBe(
      '/leaderboard?sort=roi',
    );

    expect(resolveRedirectTarget({ from: 'https://evil.com' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '//evil.com' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: { pathname: '//evil.com' } })).toBe(
      DEFAULT_AUTH_REDIRECT,
    );
    expect(resolveRedirectTarget({ from: '/\\evil.com' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: 'javascript:alert(1)' })).toBe(
      DEFAULT_AUTH_REDIRECT,
    );
    expect(resolveRedirectTarget({ from: '/login' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/login?next=/' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/register' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/LOGIN' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/LOGIN/' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/Register?a=1' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/REGISTER/sub' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/./login' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/%6cogin' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/%4cogin' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/%72egister' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/%2e/login' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/%2e%2e/login' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/%2f/evil.com' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/%09/evil.com' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/%zz' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/portfolio?next=//evil.com' })).toBe(
      '/portfolio?next=//evil.com',
    );
    expect(resolveRedirectTarget({ from: '/trade/ETHUSDT#chart' })).toBe(
      '/trade/ETHUSDT#chart',
    );
    expect(resolveRedirectTarget({ from: '/\t/evil.com' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/\n/evil.com' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/\r/evil.com' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: '/\u0000/evil.com' })).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({ from: { pathname: '/\t/evil.com' } })).toBe(
      DEFAULT_AUTH_REDIRECT,
    );
    expect(
      resolveRedirectTarget({ from: { pathname: '/portfolio', search: '?a=1\n2' } }),
    ).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget(null)).toBe(DEFAULT_AUTH_REDIRECT);
    expect(resolveRedirectTarget({})).toBe(DEFAULT_AUTH_REDIRECT);
  });

  it('prevents redirect loop when state.from is uppercase /LOGIN (#11.8)', async () => {
    const user = userEvent.setup();
    vi.spyOn(apiClient, 'login').mockResolvedValue({
      user: MOCK_USER,
      account: MOCK_ACCOUNT,
    });
    vi.spyOn(useTradingStore.getState(), 'fetchTradingData').mockResolvedValue(undefined);

    render(
      <MemoryRouter
        initialEntries={[{ pathname: '/login', state: { from: '/LOGIN' } }]}
      >
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/trade/:symbol" element={<LocationProbe label="trade" />} />
        </Routes>
      </MemoryRouter>,
    );

    await user.type(screen.getByTestId('auth-email-input'), 'trader@example.com');
    await user.type(screen.getByTestId('auth-password-input'), 'secret123');
    await user.click(screen.getByTestId('auth-submit-btn'));

    expect(await screen.findByTestId('route-trade')).toHaveTextContent('/trade/BTCUSDT');
  });

  it('prevents redirect loop when state.from is percent-encoded /%6cogin (#11.8)', async () => {
    const user = userEvent.setup();
    vi.spyOn(apiClient, 'login').mockResolvedValue({
      user: MOCK_USER,
      account: MOCK_ACCOUNT,
    });
    vi.spyOn(useTradingStore.getState(), 'fetchTradingData').mockResolvedValue(undefined);

    render(
      <MemoryRouter
        initialEntries={[{ pathname: '/login', state: { from: '/%6cogin' } }]}
      >
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/trade/:symbol" element={<LocationProbe label="trade" />} />
        </Routes>
      </MemoryRouter>,
    );

    await user.type(screen.getByTestId('auth-email-input'), 'trader@example.com');
    await user.type(screen.getByTestId('auth-password-input'), 'secret123');
    await user.click(screen.getByTestId('auth-submit-btn'));

    expect(await screen.findByTestId('route-trade')).toHaveTextContent('/trade/BTCUSDT');
    expect(screen.queryByTestId('auth-submit-btn')).not.toBeInTheDocument();
  });

  it('preserves state.from through ProtectedRoute and redirects back after login', async () => {
    const user = userEvent.setup();
    vi.spyOn(apiClient, 'login').mockResolvedValue({
      user: MOCK_USER,
      account: MOCK_ACCOUNT,
    });
    vi.spyOn(useTradingStore.getState(), 'fetchTradingData').mockResolvedValue(undefined);

    render(
      <MemoryRouter initialEntries={['/portfolio?tab=ledger#top']}>
        <Routes>
          <Route
            path="/portfolio"
            element={
              <ProtectedRoute>
                <LocationProbe label="portfolio" />
              </ProtectedRoute>
            }
          />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/trade/:symbol" element={<LocationProbe label="trade" />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId('auth-submit-btn')).toBeInTheDocument();

    await user.type(screen.getByTestId('auth-email-input'), 'trader@example.com');
    await user.type(screen.getByTestId('auth-password-input'), 'secret123');
    await user.click(screen.getByTestId('auth-submit-btn'));

    expect(await screen.findByTestId('route-portfolio')).toHaveTextContent(
      '/portfolio?tab=ledger#top',
    );
  });

  it('forwards state.from across Login <-> Register link and restores after registration', async () => {
    const user = userEvent.setup();
    vi.spyOn(apiClient, 'register').mockResolvedValue({
      user: MOCK_USER,
      account: MOCK_ACCOUNT,
    });
    vi.spyOn(useTradingStore.getState(), 'fetchTradingData').mockResolvedValue(undefined);

    render(
      <MemoryRouter initialEntries={['/portfolio?tab=trades']}>
        <Routes>
          <Route
            path="/portfolio"
            element={
              <ProtectedRoute>
                <LocationProbe label="portfolio" />
              </ProtectedRoute>
            }
          />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/trade/:symbol" element={<LocationProbe label="trade" />} />
        </Routes>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('link', { name: /회원가입/ }));
    await user.type(screen.getByTestId('auth-email-input'), 'trader@example.com');
    await user.type(screen.getByTestId('auth-nickname-input'), '테스터');
    await user.type(screen.getByTestId('auth-password-input'), 'secret123');
    await user.click(screen.getByTestId('auth-submit-btn'));

    expect(await screen.findByTestId('route-portfolio')).toHaveTextContent(
      '/portfolio?tab=trades',
    );
  });

  it('redirects direct /login and unsafe state.from targets to /trade/BTCUSDT', async () => {
    const user = userEvent.setup();
    vi.spyOn(apiClient, 'login').mockResolvedValue({
      user: MOCK_USER,
      account: MOCK_ACCOUNT,
    });
    vi.spyOn(useTradingStore.getState(), 'fetchTradingData').mockResolvedValue(undefined);

    render(
      <MemoryRouter
        initialEntries={[
          { pathname: '/login', state: { from: { pathname: '//evil.com' } } },
        ]}
      >
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/trade/:symbol" element={<LocationProbe label="trade" />} />
        </Routes>
      </MemoryRouter>,
    );

    await user.type(screen.getByTestId('auth-email-input'), 'trader@example.com');
    await user.type(screen.getByTestId('auth-password-input'), 'secret123');
    await user.click(screen.getByTestId('auth-submit-btn'));

    expect(await screen.findByTestId('route-trade')).toHaveTextContent('/trade/BTCUSDT');
  });

  it('preserves state.from across a failed login attempt and redirects back on subsequent success (#11.8)', async () => {
    const user = userEvent.setup();
    vi.spyOn(apiClient, 'login')
      .mockRejectedValueOnce(
        new ApiError(401, 'UNAUTHORIZED', '이메일 또는 비밀번호가 올바르지 않습니다.'),
      )
      .mockResolvedValueOnce({
        user: MOCK_USER,
        account: MOCK_ACCOUNT,
      });
    vi.spyOn(useTradingStore.getState(), 'fetchTradingData').mockResolvedValue(undefined);

    render(
      <MemoryRouter initialEntries={['/portfolio?tab=ledger#top']}>
        <Routes>
          <Route
            path="/portfolio"
            element={
              <ProtectedRoute>
                <LocationProbe label="portfolio" />
              </ProtectedRoute>
            }
          />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/trade/:symbol" element={<LocationProbe label="trade" />} />
        </Routes>
      </MemoryRouter>,
    );

    await user.type(screen.getByTestId('auth-email-input'), 'trader@example.com');
    await user.type(screen.getByTestId('auth-password-input'), 'wrongpass');
    await user.click(screen.getByTestId('auth-submit-btn'));

    expect(await screen.findByTestId('auth-error')).toHaveTextContent(
      '이메일 또는 비밀번호가 올바르지 않습니다.',
    );

    const passwordInput = screen.getByTestId('auth-password-input');
    await user.clear(passwordInput);
    await user.type(passwordInput, 'secret123');
    await user.click(screen.getByTestId('auth-submit-btn'));

    expect(await screen.findByTestId('route-portfolio')).toHaveTextContent(
      '/portfolio?tab=ledger#top',
    );
  });

  it('stays on the page with a waiting notice while the server is unreachable', async () => {
    vi.spyOn(useTradingStore.getState(), 'fetchTradingData').mockResolvedValue(undefined);
    useAuthStore.getState().resetStore();
    const getMe = vi
      .spyOn(apiClient, 'getMe')
      .mockRejectedValue(new ApiError(0, 'NETWORK_ERROR', '서버와 연결할 수 없습니다.'));

    render(
      <MemoryRouter initialEntries={['/portfolio']}>
        <TopNav />
        <Routes>
          <Route
            path="/portfolio"
            element={
              <ProtectedRoute>
                <LocationProbe label="portfolio" />
              </ProtectedRoute>
            }
          />
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await act(async () => {
      await useAuthStore.getState().fetchMe();
    });
    expect(screen.getByText(/다시 시도하고 있습니다/)).toBeInTheDocument();
    expect(screen.getByTestId('session-check-failed')).toBeInTheDocument();
    expect(screen.queryByTestId('auth-submit-btn')).not.toBeInTheDocument();

    getMe.mockResolvedValue({ user: MOCK_USER, account: MOCK_ACCOUNT });
    await act(async () => {
      await useAuthStore.getState().fetchMe();
    });
    expect(screen.getByTestId('route-portfolio')).toBeInTheDocument();
  });

  it('stays on the current page when logging out fails', async () => {
    const user = userEvent.setup();
    useAuthStore.setState({ user: MOCK_USER, isAuthenticated: true });
    vi.spyOn(apiClient, 'logout').mockRejectedValue(
      new ApiError(502, 'INTERNAL_ERROR', 'Bad Gateway'),
    );
    render(
      <MemoryRouter initialEntries={['/portfolio']}>
        <TopNav />
        <ToastContainer />
        <Routes>
          <Route path="/portfolio" element={<LocationProbe label="portfolio" />} />
          <Route path="/trade/:symbol" element={<LocationProbe label="trade" />} />
        </Routes>
      </MemoryRouter>,
    );

    await user.click(screen.getByTestId('logout-btn'));

    expect(await screen.findByTestId('toast-error')).toHaveTextContent(
      '로그아웃하지 못했습니다',
    );
    expect(screen.getByTestId('route-portfolio')).toBeInTheDocument();
    expect(screen.getByTestId('logout-btn')).toBeInTheDocument();
  });

  it('clears state.from when navigating via TopNav Login link so login redirects to /trade/BTCUSDT', async () => {
    const user = userEvent.setup();
    vi.spyOn(apiClient, 'login').mockResolvedValue({
      user: MOCK_USER,
      account: MOCK_ACCOUNT,
    });
    vi.spyOn(useTradingStore.getState(), 'fetchTradingData').mockResolvedValue(undefined);

    render(
      <MemoryRouter initialEntries={['/portfolio?tab=ledger']}>
        <TopNav />
        <Routes>
          <Route
            path="/portfolio"
            element={
              <ProtectedRoute>
                <LocationProbe label="portfolio" />
              </ProtectedRoute>
            }
          />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/trade/:symbol" element={<LocationProbe label="trade" />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId('auth-submit-btn')).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: '로그인 (Login)' }));
    await user.type(screen.getByTestId('auth-email-input'), 'trader@example.com');
    await user.type(screen.getByTestId('auth-password-input'), 'secret123');
    await user.click(screen.getByTestId('auth-submit-btn'));

    expect(await screen.findByTestId('route-trade')).toHaveTextContent('/trade/BTCUSDT');
  });
});
