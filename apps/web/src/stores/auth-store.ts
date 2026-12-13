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
  initialized: boolean;
  error: string | null;

  fetchMe: () => Promise<UserDto | null>;
  login: (input: LoginRequest) => Promise<UserDto>;
  register: (input: RegisterRequest) => Promise<UserDto>;
  logout: () => Promise<void>;
  clearError: () => void;
  resetStore: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  isAuthenticated: false,
  isLoading: false,
  initialized: false,
  error: null,

  async fetchMe() {
    set({ isLoading: true });
    try {
      const res = await apiClient.getMe();
      set({
        user: res.user,
        isAuthenticated: true,
        isLoading: false,
        initialized: true,
        error: null,
      });
      useTradingStore.getState().setAccountSummary(res.account);
      void useTradingStore.getState().fetchTradingData();
      return res.user;
    } catch {
      set({
        user: null,
        isAuthenticated: false,
        isLoading: false,
        initialized: true,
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
      set({
        user: res.user,
        isAuthenticated: true,
        isLoading: false,
        initialized: true,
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
      set({
        user: res.user,
        isAuthenticated: true,
        isLoading: false,
        initialized: true,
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
    } catch {
      // Always clear client session state
    } finally {
      set({
        user: null,
        isAuthenticated: false,
        isLoading: false,
        initialized: true,
        error: null,
      });
      useTradingStore.getState().resetUserState();
      useCopilotStore.getState().resetState();
      wsClient.reconnectIfActive();
    }
  },

  clearError() {
    set({ error: null });
  },

  resetStore() {
    set({
      user: null,
      isAuthenticated: false,
      isLoading: false,
      initialized: false,
      error: null,
    });
  },
}));
