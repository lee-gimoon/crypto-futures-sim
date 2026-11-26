import { beforeEach, describe, expect, it, vi } from 'vitest';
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

  it('logout always clears local auth and trading state even if API fails', async () => {
    useAuthStore.setState({
      user: MOCK_USER,
      isAuthenticated: true,
      initialized: true,
    });
    useTradingStore.getState().setAccountSummary(MOCK_ACCOUNT);

    vi.spyOn(apiClient, 'logout').mockRejectedValue(new Error('network down'));
    const reconnectSpy = vi
      .spyOn(wsClient, 'reconnectIfActive')
      .mockImplementation(() => undefined);

    await useAuthStore.getState().logout();

    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useTradingStore.getState().account).toBeNull();
    expect(reconnectSpy).toHaveBeenCalledTimes(1);
  });
});
