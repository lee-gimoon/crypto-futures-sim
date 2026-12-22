import type {
  LoginRequest,
  RegisterRequest,
  UserDto,
} from '@crypto-futures-sim/shared';
import { create } from 'zustand';
import { ApiError, apiClient } from '../lib/api-client';
import { wsClient } from '../lib/ws-client';
import { useCopilotStore } from './copilot-store';
import { useTradingStore } from './trading-store';

export interface AuthState {
  user: UserDto | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  /** True once the server has answered whether there is a session. */
  initialized: boolean;
  /** The first session check could not reach the server and is being retried. */
  sessionCheckFailed: boolean;
  error: string | null;

  fetchMe: () => Promise<UserDto | null>;
  login: (input: LoginRequest) => Promise<UserDto>;
  register: (input: RegisterRequest) => Promise<UserDto>;
  /** Returns false when the server could not end the session, which then stays active. */
  logout: () => Promise<boolean>;
  clearError: () => void;
  resetStore: () => void;
}

const SESSION_RETRY_BASE_MS = 1_000;
const SESSION_RETRY_MAX_MS = 10_000;

let sessionRetryTimer: ReturnType<typeof setTimeout> | null = null;
let sessionRetryAttempt = 0;
/** Changes when a newer check or a login/logout makes a pending check obsolete. */
let sessionSeq = 0;

function supersedeSessionCheck(): number {
  if (sessionRetryTimer !== null) {
    clearTimeout(sessionRetryTimer);
    sessionRetryTimer = null;
  }
  return ++sessionSeq;
}

function isUnauthorized(err: unknown): boolean {
  return err instanceof ApiError && err.status === 401;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  isAuthenticated: false,
  isLoading: false,
  initialized: false,
  sessionCheckFailed: false,
  error: null,

  async fetchMe() {
    const seq = supersedeSessionCheck();
    if (!get().sessionCheckFailed) {
      set({ isLoading: true });
    }
    try {
      const res = await apiClient.getMe();
      if (seq !== sessionSeq) return get().user;
      sessionRetryAttempt = 0;
      set({
        user: res.user,
        isAuthenticated: true,
        isLoading: false,
        initialized: true,
        sessionCheckFailed: false,
        error: null,
      });
      useTradingStore.getState().setAccountSummary(res.account);
      void useTradingStore.getState().fetchTradingData();
      return res.user;
    } catch (err) {
      if (seq !== sessionSeq) return get().user;
      if (!isUnauthorized(err)) {
        // No answer about the session: keep what we know and ask again if we know nothing.
        const unknown = !get().initialized;
        set({ isLoading: false, sessionCheckFailed: unknown });
        if (unknown) {
          const delay = Math.min(
            SESSION_RETRY_MAX_MS,
            SESSION_RETRY_BASE_MS * 2 ** sessionRetryAttempt,
          );
          sessionRetryAttempt += 1;
          sessionRetryTimer = setTimeout(() => void get().fetchMe(), delay);
        }
        return get().user;
      }
      sessionRetryAttempt = 0;
      set({
        user: null,
        isAuthenticated: false,
        isLoading: false,
        initialized: true,
        sessionCheckFailed: false,
      });
      useTradingStore.getState().resetUserState();
      useCopilotStore.getState().resetState();
      return null;
    }
  },

  async login(input) {
    set({ isLoading: true, error: null });
    try {
      const res = await apiClient.login(input);
      supersedeSessionCheck();
      set({
        user: res.user,
        isAuthenticated: true,
        isLoading: false,
        initialized: true,
        sessionCheckFailed: false,
        error: null,
      });
      useTradingStore.getState().setAccountSummary(res.account);
      wsClient.reconnectIfActive();
      await useTradingStore.getState().fetchTradingData();
      return res.user;
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : '로그인에 실패했습니다.';
      set({
        isLoading: false,
        error: message,
      });
      throw err;
    }
  },

  async register(input) {
    set({ isLoading: true, error: null });
    try {
      const res = await apiClient.register(input);
      supersedeSessionCheck();
      set({
        user: res.user,
        isAuthenticated: true,
        isLoading: false,
        initialized: true,
        sessionCheckFailed: false,
        error: null,
      });
      useTradingStore.getState().setAccountSummary(res.account);
      wsClient.reconnectIfActive();
      await useTradingStore.getState().fetchTradingData();
      return res.user;
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : '회원가입에 실패했습니다.';
      set({
        isLoading: false,
        error: message,
      });
      throw err;
    }
  },

  async logout() {
    try {
      await apiClient.logout();
    } catch (err) {
      if (!isUnauthorized(err)) {
        // Only the server can remove the HttpOnly cookie, so the user is still logged in.
        useTradingStore.getState().addToast({
          severity: 'error',
          title: '로그아웃하지 못했습니다',
          message:
            '서버가 처리하지 못해 아직 로그인된 상태입니다. 잠시 후 다시 시도해 주세요.',
        });
        return false;
      }
    }
    supersedeSessionCheck();
    set({
      user: null,
      isAuthenticated: false,
      isLoading: false,
      initialized: true,
      sessionCheckFailed: false,
      error: null,
    });
    useTradingStore.getState().resetUserState();
    useCopilotStore.getState().resetState();
    wsClient.reconnectIfActive();
    return true;
  },

  clearError() {
    set({ error: null });
  },

  resetStore() {
    supersedeSessionCheck();
    sessionRetryAttempt = 0;
    set({
      user: null,
      isAuthenticated: false,
      isLoading: false,
      initialized: false,
      sessionCheckFailed: false,
      error: null,
    });
  },
}));
