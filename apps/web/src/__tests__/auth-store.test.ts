import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountSummaryDto, UserDto } from '@crypto-futures-sim/shared';
import { ApiError, apiClient } from '../lib/api-client';
import { wsClient } from '../lib/ws-client';
import { useAuthStore } from '../stores/auth-store';
import { useTradingStore } from '../stores/trading-store';

const MOCK_USER: UserDto = {
  id: 'u1',
  email: 'trader@example.com',
  nickname: '트레이더',
  resetCount: 0,
  lastResetAt: null,
  createdAt: new Date().toISOString(),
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

describe('useAuthStore', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAuthStore.getState().resetStore();
    useTradingStore.getState().resetUserState();
  });

  afterEach(() => {
    useAuthStore.getState().resetStore();
    vi.useRealTimers();
  });

  it('fetchMe populates user/account and triggers fetchTradingData on success', async () => {
    vi.spyOn(apiClient, 'getMe').mockResolvedValue({
      user: MOCK_USER,
      account: MOCK_ACCOUNT,
    });
    const fetchSpy = vi
      .spyOn(useTradingStore.getState(), 'fetchTradingData')
      .mockResolvedValue();

    const user = await useAuthStore.getState().fetchMe();

    expect(user).toEqual(MOCK_USER);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().initialized).toBe(true);
    expect(useTradingStore.getState().account?.walletBalance).toBe(10_000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('fetchMe clears session state when unauthenticated', async () => {
    vi.spyOn(apiClient, 'getMe').mockRejectedValue(
      new ApiError(401, 'UNAUTHORIZED', '로그인이 필요합니다.'),
    );

    const user = await useAuthStore.getState().fetchMe();

    expect(user).toBeNull();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().initialized).toBe(true);
  });

  it('fetchMe does not treat a network or server error as a logout', async () => {
    vi.spyOn(useTradingStore.getState(), 'fetchTradingData').mockResolvedValue();
    useAuthStore.setState({ user: MOCK_USER, isAuthenticated: true, initialized: true });
    useTradingStore.getState().setAccountSummary(MOCK_ACCOUNT);

    for (const error of [
      new ApiError(0, 'NETWORK_ERROR', '서버와 연결할 수 없습니다.'),
      new ApiError(502, 'INTERNAL_ERROR', 'Bad Gateway'),
    ]) {
      vi.spyOn(apiClient, 'getMe').mockRejectedValueOnce(error);
      await useAuthStore.getState().fetchMe();
      expect(useAuthStore.getState().isAuthenticated).toBe(true);
      expect(useAuthStore.getState().user).toEqual(MOCK_USER);
      expect(useTradingStore.getState().account).not.toBeNull();
    }
  });

  it('fetchMe retries the first session check until the server answers', async () => {
    vi.useFakeTimers();
    vi.spyOn(useTradingStore.getState(), 'fetchTradingData').mockResolvedValue();
    const getMe = vi
      .spyOn(apiClient, 'getMe')
      .mockRejectedValue(new ApiError(0, 'NETWORK_ERROR', '서버와 연결할 수 없습니다.'));

    await useAuthStore.getState().fetchMe();
    expect(useAuthStore.getState().initialized).toBe(false);
    expect(useAuthStore.getState().sessionCheckFailed).toBe(true);
    expect(useAuthStore.getState().isLoading).toBe(false);

    getMe.mockResolvedValue({ user: MOCK_USER, account: MOCK_ACCOUNT });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().sessionCheckFailed).toBe(false);

    const calls = getMe.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getMe).toHaveBeenCalledTimes(calls);
  });

  it('ignores a late session check once the user has logged in', async () => {
    vi.spyOn(wsClient, 'reconnectIfActive').mockImplementation(() => undefined);
    vi.spyOn(useTradingStore.getState(), 'fetchTradingData').mockResolvedValue();
    let rejectMe: (err: Error) => void = () => undefined;
    vi.spyOn(apiClient, 'getMe').mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectMe = reject;
        }),
    );
    vi.spyOn(apiClient, 'login').mockResolvedValue({
      user: MOCK_USER,
      account: MOCK_ACCOUNT,
    });

    const check = useAuthStore.getState().fetchMe();
    await useAuthStore.getState().login({
      email: 'trader@example.com',
      password: 'password123',
    });
    rejectMe(new ApiError(401, 'UNAUTHORIZED', '인증이 필요합니다.'));
    await check;

    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useTradingStore.getState().account).not.toBeNull();
  });

  it('login reconnects WS and stores ApiError message on failure', async () => {
    const reconnectSpy = vi
      .spyOn(wsClient, 'reconnectIfActive')
      .mockImplementation(() => undefined);
    vi.spyOn(useTradingStore.getState(), 'fetchTradingData').mockResolvedValue();
    vi.spyOn(apiClient, 'login').mockResolvedValueOnce({
      user: MOCK_USER,
      account: MOCK_ACCOUNT,
    });

    await useAuthStore.getState().login({
      email: 'trader@example.com',
      password: 'password123',
    });

    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(reconnectSpy).toHaveBeenCalledTimes(1);

    vi.spyOn(apiClient, 'login').mockRejectedValueOnce(
      new ApiError(401, 'UNAUTHORIZED', '이메일 또는 비밀번호가 올바르지 않습니다.'),
    );

    await expect(
      useAuthStore.getState().login({
        email: 'trader@example.com',
        password: 'wrong-password',
      }),
    ).rejects.toThrow(ApiError);
    expect(useAuthStore.getState().error).toBe(
      '이메일 또는 비밀번호가 올바르지 않습니다.',
    );
  });

  it('register populates session, reconnects WS, and stores ApiError on conflict', async () => {
    const reconnectSpy = vi
      .spyOn(wsClient, 'reconnectIfActive')
      .mockImplementation(() => undefined);
    const fetchSpy = vi
      .spyOn(useTradingStore.getState(), 'fetchTradingData')
      .mockResolvedValue();
    vi.spyOn(apiClient, 'register').mockResolvedValueOnce({
      user: MOCK_USER,
      account: MOCK_ACCOUNT,
    });

    const user = await useAuthStore.getState().register({
      email: 'trader@example.com',
      nickname: '트레이더',
      password: 'password123',
    });

    expect(user).toEqual(MOCK_USER);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(reconnectSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    vi.spyOn(apiClient, 'register').mockRejectedValueOnce(
      new ApiError(409, 'CONFLICT', '이미 사용 중인 이메일입니다.'),
    );

    await expect(
      useAuthStore.getState().register({
        email: 'trader@example.com',
        nickname: '트레이더2',
        password: 'password123',
      }),
    ).rejects.toThrow(ApiError);
    expect(useAuthStore.getState().error).toBe('이미 사용 중인 이메일입니다.');
  });

  it('logout keeps the session and reports the problem when the server cannot end it', async () => {
    useAuthStore.setState({ user: MOCK_USER, isAuthenticated: true, initialized: true });
    useTradingStore.getState().setAccountSummary(MOCK_ACCOUNT);
    vi.spyOn(apiClient, 'logout').mockRejectedValue(
      new ApiError(0, 'NETWORK_ERROR', '서버와 연결할 수 없습니다.'),
    );

    const ok = await useAuthStore.getState().logout();

    // The HttpOnly cookie is still valid, so showing "logged out" would be false.
    expect(ok).toBe(false);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useTradingStore.getState().account).not.toBeNull();
    expect(useTradingStore.getState().toasts).toEqual([
      expect.objectContaining({ severity: 'error', title: '로그아웃하지 못했습니다' }),
    ]);
  });

  it.each([
    ['succeeds', () => Promise.resolve({ ok: true as const })],
    [
      'reports that the session already ended',
      () => Promise.reject(new ApiError(401, 'UNAUTHORIZED', '인증이 필요합니다.')),
    ],
  ])('logout clears local auth and trading state when the API %s', async (_case, reply) => {
    useAuthStore.setState({
      user: MOCK_USER,
      isAuthenticated: true,
      initialized: true,
    });
    useTradingStore.getState().setAccountSummary(MOCK_ACCOUNT);

    vi.spyOn(apiClient, 'logout').mockImplementation(reply);
    const reconnectSpy = vi
      .spyOn(wsClient, 'reconnectIfActive')
      .mockImplementation(() => undefined);

    expect(await useAuthStore.getState().logout()).toBe(true);

    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useTradingStore.getState().account).toBeNull();
    expect(reconnectSpy).toHaveBeenCalledTimes(1);
  });
});
