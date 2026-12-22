import type {
  CopilotChoiceKind,
  CopilotMessageDto,
  CopilotPreferenceDto,
  CopilotRateLimitDto,
  CopilotRuntimeSource,
  CopilotSessionSummaryDto,
  CopilotStage,
  ExecuteCopilotActionRequest,
  PriceDriftDetailsDto,
  SymbolCode,
  UpdateCopilotPreferenceRequest,
} from '@crypto-futures-sim/shared';
import { create } from 'zustand';
import { ApiError, apiClient } from '../lib/api-client';
import { streamCopilotMessage } from '../lib/copilot-sse';
import {
  registerAccountResetListener,
  useTradingStore,
} from './trading-store';

export const COPILOT_MIN_WIDTH = 320;
export const COPILOT_MAX_WIDTH = 560;
export const COPILOT_DEFAULT_WIDTH = 380;
export const COPILOT_WIDTH_STORAGE_KEY = 'cfs:copilotPanelWidth';

export function clampCopilotPanelWidth(width: number): number {
  if (!Number.isFinite(width)) return COPILOT_DEFAULT_WIDTH;
  return Math.round(
    Math.min(COPILOT_MAX_WIDTH, Math.max(COPILOT_MIN_WIDTH, width)),
  );
}

function readStoredPanelWidth(): number {
  if (typeof window === 'undefined') return COPILOT_DEFAULT_WIDTH;
  try {
    const raw = window.localStorage.getItem(COPILOT_WIDTH_STORAGE_KEY);
    if (!raw) return COPILOT_DEFAULT_WIDTH;
    const parsed = Number(raw);
    return Number.isFinite(parsed)
      ? clampCopilotPanelWidth(parsed)
      : COPILOT_DEFAULT_WIDTH;
  } catch {
    return COPILOT_DEFAULT_WIDTH;
  }
}

function writeStoredPanelWidth(width: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(COPILOT_WIDTH_STORAGE_KEY, String(width));
  } catch {
    // Ignore storage quota or restricted context errors
  }
}

export interface CopilotStageItem {
  stage: CopilotStage;
  label: string;
}

export interface CopilotState {
  isOpen: boolean;
  panelWidth: number;
  showSettings: boolean;
  bootstrapped: boolean;
  preference: CopilotPreferenceDto | null;
  runtimeSource: CopilotRuntimeSource | null;
  model: string | null;
  rateLimit: CopilotRateLimitDto | null;
  sessions: CopilotSessionSummaryDto[];
  activeSessionId: string | null;
  activeSession: CopilotSessionSummaryDto | null;
  messages: CopilotMessageDto[];
  isLoadingSessions: boolean;
  isStreaming: boolean;
  /** Conversation the running reply belongs to; it may not be the one on screen. */
  streamingSessionId: string | null;
  streamingContent: string;
  stageTimeline: CopilotStageItem[];
  executingMessageId: string | null;
  priceDriftByMessageId: Record<string, PriceDriftDetailsDto>;
  error: string | null;

  openDrawer: (isAuthenticated: boolean) => void;
  closeDrawer: () => void;
  toggleDrawer: (isAuthenticated: boolean) => void;
  setPanelWidth: (width: number) => void;
  resetPanelWidth: () => void;
  setShowSettings: (show: boolean) => void;
  loadBootstrap: () => Promise<void>;
  selectSession: (sessionId: string) => Promise<void>;
  createNewSession: () => Promise<CopilotSessionSummaryDto | null>;
  deleteSession: (sessionId: string) => Promise<void>;
  updatePreferences: (body: UpdateCopilotPreferenceRequest) => Promise<void>;
  toggleAutoExecute: () => Promise<void>;
  sendMessage: (
    content: string,
    opts?: { selectedSymbol?: SymbolCode; choiceKind?: CopilotChoiceKind },
  ) => Promise<void>;
  cancelStream: () => void;
  executeAction: (
    messageId: string,
    opts?: ExecuteCopilotActionRequest,
  ) => Promise<boolean>;
  rejectAction: (messageId: string) => Promise<void>;
  refreshActiveSession: () => Promise<void>;
  clearError: () => void;
  resetState: () => void;
}

let activeStreamController: AbortController | null = null;
let optimisticSeq = 0;
/** Changes when a newer selection makes a pending conversation load obsolete. */
let sessionLoadSeq = 0;
let loadingSessionId: string | null = null;

const STREAM_IDLE = {
  isStreaming: false,
  streamingSessionId: null,
  streamingContent: '',
  stageTimeline: [],
} satisfies Partial<CopilotState>;

function isPriceDriftDetails(value: unknown): value is PriceDriftDetailsDto {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.referenceMarkPrice === 'number' &&
    typeof rec.currentMarkPrice === 'number' &&
    typeof rec.driftPercent === 'number'
  );
}

function replaceMessage(
  list: CopilotMessageDto[],
  next: CopilotMessageDto,
): CopilotMessageDto[] {
  const idx = list.findIndex((m) => m.id === next.id);
  if (idx === -1) return [...list, next];
  return list.map((m, i) => (i === idx ? next : m));
}

/** Updates a card unless the user has moved on to another conversation. */
function withActionResult(
  state: CopilotState,
  message: CopilotMessageDto,
): CopilotMessageDto[] {
  return state.activeSessionId === message.sessionId
    ? replaceMessage(state.messages, message)
    : state.messages;
}

function describeStreamError(message: string, onScreen: boolean): string {
  return onScreen ? message : `다른 대화의 응답을 받지 못했습니다: ${message}`;
}

export const useCopilotStore = create<CopilotState>((set, get) => ({
  isOpen: false,
  panelWidth: readStoredPanelWidth(),
  showSettings: false,
  bootstrapped: false,
  preference: null,
  runtimeSource: null,
  model: null,
  rateLimit: null,
  sessions: [],
  activeSessionId: null,
  activeSession: null,
  messages: [],
  isLoadingSessions: false,
  ...STREAM_IDLE,
  executingMessageId: null,
  priceDriftByMessageId: {},
  error: null,

  openDrawer(isAuthenticated) {
    set({ isOpen: true });
    if (isAuthenticated && !get().bootstrapped) {
      void get().loadBootstrap();
    }
  },

  closeDrawer() {
    set({ isOpen: false });
  },

  toggleDrawer(isAuthenticated) {
    if (get().isOpen) {
      get().closeDrawer();
    } else {
      get().openDrawer(isAuthenticated);
    }
  },

  setPanelWidth(width) {
    const clamped = clampCopilotPanelWidth(width);
    writeStoredPanelWidth(clamped);
    set({ panelWidth: clamped });
  },

  resetPanelWidth() {
    writeStoredPanelWidth(COPILOT_DEFAULT_WIDTH);
    set({ panelWidth: COPILOT_DEFAULT_WIDTH });
  },

  setShowSettings(show) {
    set({ showSettings: show });
  },

  async loadBootstrap() {
    if (get().isLoadingSessions) return;
    set({ isLoadingSessions: true, error: null });
    try {
      const [prefRes, sessionsRes] = await Promise.all([
        apiClient.getCopilotPreferences(),
        apiClient.listCopilotSessions(),
      ]);
      const firstSession = sessionsRes.sessions[0] ?? null;
      set({
        bootstrapped: true,
        preference: prefRes.preference,
        runtimeSource: prefRes.runtimeSource,
        model: prefRes.model,
        rateLimit: prefRes.rateLimit,
        sessions: sessionsRes.sessions,
        isLoadingSessions: false,
      });

      const currentId = get().activeSessionId;
      if (currentId) {
        const exists = sessionsRes.sessions.some((s) => s.id === currentId);
        if (exists) {
          await get().selectSession(currentId);
          return;
        }
      }
      if (firstSession) {
        await get().selectSession(firstSession.id);
      }
    } catch (err) {
      set({
        isLoadingSessions: false,
        error:
          err instanceof ApiError
            ? err.message
            : '코파일럿 정보를 불러오지 못했습니다.',
      });
    }
  },

  async selectSession(sessionId) {
    const seq = ++sessionLoadSeq;
    loadingSessionId = sessionId;
    set({ isLoadingSessions: true, error: null });
    try {
      const res = await apiClient.getCopilotSession(sessionId);
      if (seq !== sessionLoadSeq) return;
      set({
        activeSessionId: res.session.id,
        activeSession: res.session,
        messages: res.messages,
        isLoadingSessions: false,
        priceDriftByMessageId: {},
      });
    } catch (err) {
      if (seq !== sessionLoadSeq) return;
      set({
        isLoadingSessions: false,
        error:
          err instanceof ApiError
            ? err.message
            : '대화 내역을 불러오지 못했습니다.',
      });
    } finally {
      if (seq === sessionLoadSeq) loadingSessionId = null;
    }
  },

  async createNewSession() {
    set({ error: null });
    try {
      const res = await apiClient.createCopilotSession({});
      sessionLoadSeq += 1;
      loadingSessionId = null;
      set((state) => ({
        sessions: [res.session, ...state.sessions].slice(0, 20),
        activeSessionId: res.session.id,
        activeSession: res.session,
        messages: [],
        isLoadingSessions: false,
        priceDriftByMessageId: {},
      }));
      return res.session;
    } catch (err) {
      set({
        error:
          err instanceof ApiError
            ? err.message
            : '새 대화를 생성하지 못했습니다.',
      });
      return null;
    }
  },

  async deleteSession(sessionId) {
    set({ error: null });
    try {
      await apiClient.deleteCopilotSession(sessionId);
      if (get().streamingSessionId === sessionId) {
        get().cancelStream();
      }
      const remaining = get().sessions.filter((s) => s.id !== sessionId);
      const deletingActive = get().activeSessionId === sessionId;
      set({
        sessions: remaining,
        ...(deletingActive
          ? {
              activeSessionId: null,
              activeSession: null,
              messages: [],
              priceDriftByMessageId: {},
            }
          : {}),
      });
      if (deletingActive && remaining[0]) {
        await get().selectSession(remaining[0].id);
      }
    } catch (err) {
      set({
        error:
          err instanceof ApiError
            ? err.message
            : '대화를 삭제하지 못했습니다.',
      });
    }
  },

  async updatePreferences(body) {
    set({ error: null });
    try {
      const res = await apiClient.updateCopilotPreferences(body);
      set({ preference: res.preference });
    } catch (err) {
      const message =
        err instanceof ApiError
          ? err.message
          : '코파일럿 설정 저장에 실패했습니다.';
      set({ error: message });
      throw err;
    }
  },

  async toggleAutoExecute() {
    const current = get().preference?.autoExecute ?? false;
    await get().updatePreferences({ autoExecute: !current });
  },

  async sendMessage(content, opts) {
    const trimmed = content.trim();
    if (!trimmed || get().isStreaming || get().isLoadingSessions) return;

    set({ error: null });

    let sessionId = get().activeSessionId;
    if (!sessionId) {
      const created = await get().createNewSession();
      if (!created) return;
      sessionId = created.id;
    }

    const optimisticUserMsg: CopilotMessageDto = {
      id: `local-user-${Date.now()}-${++optimisticSeq}`,
      sessionId,
      role: 'USER',
      content: trimmed,
      symbol: opts?.selectedSymbol ?? null,
      confidence: null,
      feedSource: null,
      referenceMarkPrice: null,
      sources: [],
      choices: [],
      actionProposal: null,
      actionStatus: null,
      actionResult: null,
      createdAt: new Date().toISOString(),
    };

    activeStreamController?.abort();
    const controller = new AbortController();
    activeStreamController = controller;
    const streamSessionId = sessionId;
    const isOnScreen = () => get().activeSessionId === streamSessionId;

    set((state) => ({
      messages: [...state.messages, optimisticUserMsg],
      isStreaming: true,
      streamingSessionId: streamSessionId,
      streamingContent: '',
      stageTimeline: [],
      error: null,
    }));

    try {
      await streamCopilotMessage({
        sessionId,
        body: {
          content: trimmed,
          ...(opts?.selectedSymbol ? { selectedSymbol: opts.selectedSymbol } : {}),
          ...(opts?.choiceKind ? { choiceKind: opts.choiceKind } : {}),
        },
        signal: controller.signal,
        onEvent: (event) => {
          if (controller.signal.aborted) return;
          if (event.type === 'stage') {
            set((state) => ({
              stageTimeline: [
                ...state.stageTimeline.filter((s) => s.stage !== event.stage),
                { stage: event.stage, label: event.label },
              ],
            }));
          } else if (event.type === 'text_delta') {
            set((state) => ({
              streamingContent: state.streamingContent + event.delta,
            }));
          } else if (event.type === 'message') {
            set((state) => {
              const onScreen = state.activeSessionId === event.sessionId;
              const updatedSession =
                onScreen && state.activeSession
                ? {
                    ...state.activeSession,
                    title: event.sessionTitle,
                    activeSymbol:
                      event.message.symbol ?? state.activeSession.activeSymbol,
                    updatedAt: event.message.createdAt,
                  }
                : state.activeSession;

              const nextSessions = state.sessions.map((s) =>
                s.id === event.sessionId
                  ? {
                      ...s,
                      title: event.sessionTitle,
                      activeSymbol: event.message.symbol ?? s.activeSymbol,
                      updatedAt: event.message.createdAt,
                      lastMessagePreview: event.message.content.slice(0, 80),
                    }
                  : s,
              );

              return {
                messages: onScreen
                  ? replaceMessage(state.messages, event.message)
                  : state.messages,
                streamingContent: '',
                activeSession: updatedSession,
                sessions: nextSessions,
              };
            });

            if (loadingSessionId === event.sessionId) {
              // That conversation is being opened right now and may miss this reply.
              void get().selectSession(event.sessionId);
            }

            if (event.accountSnapshot) {
              useTradingStore.getState().applyAccountUpdate(event.accountSnapshot);
              void useTradingStore.getState().fetchTradingData();
            }
          } else if (event.type === 'error') {
            set({ error: describeStreamError(event.message, isOnScreen()) });
          }
        },
      });

      if (controller.signal.aborted) return;

      if (
        isOnScreen() &&
        (opts?.choiceKind === 'LOW_CONFIDENCE_HOLD' ||
          opts?.choiceKind === 'LOW_CONFIDENCE_LIMIT' ||
          opts?.choiceKind === 'LOW_CONFIDENCE_SMALL_MARKET')
      ) {
        await get().refreshActiveSession();
      }

      // Refresh rateLimit/session metadata silently
      void apiClient
        .getCopilotPreferences()
        .then((prefRes) => {
          if (controller.signal.aborted) return;
          set({
            preference: prefRes.preference,
            runtimeSource: prefRes.runtimeSource,
            model: prefRes.model,
            rateLimit: prefRes.rateLimit,
          });
        })
        .catch(() => {
          // Ignore silent refresh errors
        });
    } catch (err) {
      if (controller.signal.aborted) return;
      const message =
        err instanceof ApiError
          ? err.message
          : '코파일럿 응답 수신 중 오류가 발생했습니다.';
      set({ error: describeStreamError(message, isOnScreen()) });
    } finally {
      // A stopped reply must not end the one that was started after it.
      if (activeStreamController === controller) {
        activeStreamController = null;
        set(STREAM_IDLE);
      }
    }
  },

  cancelStream() {
    activeStreamController?.abort();
    activeStreamController = null;
    set(STREAM_IDLE);
  },

  async executeAction(messageId, opts) {
    set({ executingMessageId: messageId, error: null });
    try {
      const res = await apiClient.executeCopilotAction(messageId, opts);
      set((state) => {
        const nextDrift = { ...state.priceDriftByMessageId };
        delete nextDrift[messageId];
        return {
          messages: withActionResult(state, res.message),
          priceDriftByMessageId: nextDrift,
          executingMessageId: null,
        };
      });

      useTradingStore.getState().applyAccountUpdate({
        account: res.account,
        positions: res.positions,
        openOrders: res.openOrders,
      });
      void useTradingStore.getState().fetchTradingData();
      return true;
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.code === 'PRICE_DRIFT' &&
        isPriceDriftDetails(err.details)
      ) {
        const details = err.details;
        set((state) => ({
          executingMessageId: null,
          error: err.message,
          priceDriftByMessageId: {
            ...state.priceDriftByMessageId,
            [messageId]: details,
          },
        }));
        return false;
      }

      set({
        executingMessageId: null,
        error:
          err instanceof ApiError
            ? err.message
            : '주문 실행 중 오류가 발생했습니다.',
      });
      await get().refreshActiveSession();
      return false;
    }
  },

  async rejectAction(messageId) {
    set({ executingMessageId: messageId, error: null });
    try {
      const res = await apiClient.rejectCopilotAction(messageId);
      set((state) => {
        const nextDrift = { ...state.priceDriftByMessageId };
        delete nextDrift[messageId];
        return {
          messages: withActionResult(state, res.message),
          priceDriftByMessageId: nextDrift,
          executingMessageId: null,
        };
      });
    } catch (err) {
      set({
        executingMessageId: null,
        error:
          err instanceof ApiError
            ? err.message
            : '제안 거절 처리 중 오류가 발생했습니다.',
      });
    }
  },

  async refreshActiveSession() {
    const activeId = get().activeSessionId;
    if (!activeId) return;
    try {
      const res = await apiClient.getCopilotSession(activeId);
      if (get().activeSessionId !== activeId) return;
      set({
        activeSession: res.session,
        messages: res.messages,
        priceDriftByMessageId: {},
      });
    } catch {
      // Ignore refresh failure if logged out or deleted
    }
  },

  clearError() {
    set({ error: null });
  },

  resetState() {
    activeStreamController?.abort();
    activeStreamController = null;
    sessionLoadSeq += 1;
    loadingSessionId = null;
    set({
      isOpen: false,
      showSettings: false,
      bootstrapped: false,
      preference: null,
      runtimeSource: null,
      model: null,
      rateLimit: null,
      sessions: [],
      activeSessionId: null,
      activeSession: null,
      messages: [],
      isLoadingSessions: false,
      ...STREAM_IDLE,
      executingMessageId: null,
      priceDriftByMessageId: {},
      error: null,
    });
  },
}));

registerAccountResetListener(() => {
  void useCopilotStore.getState().refreshActiveSession();
});
