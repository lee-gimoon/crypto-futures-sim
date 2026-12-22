import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountSummaryDto,
  CopilotMessageDto,
  CopilotPreferenceDto,
  CopilotSessionSummaryDto,
  EnrichedPositionDto,
} from '@crypto-futures-sim/shared';
import { ApiError, apiClient } from '../lib/api-client';
import * as copilotSse from '../lib/copilot-sse';
import {
  COPILOT_DEFAULT_WIDTH,
  COPILOT_MAX_WIDTH,
  COPILOT_MIN_WIDTH,
  useCopilotStore,
} from '../stores/copilot-store';
import { useTradingStore } from '../stores/trading-store';

const BASE_PREF: CopilotPreferenceDto = {
  autoExecute: false,
  defaultMarginPercent: 10,
  maxMarginPercent: 25,
  maxLeverage: 20,
  defaultMarginMode: 'ISOLATED',
  requireStopLoss: true,
  defaultStopLossPercent: 3,
  defaultTakeProfitPercent: 6,
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const BASE_SESSION: CopilotSessionSummaryDto = {
  id: 'sess-1',
  title: '새 대화',
  activeSymbol: null,
  pendingPrompt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const BASE_ACCOUNT: AccountSummaryDto = {
  walletBalance: 10_000,
  initialBalance: 10_000,
  availableBalance: 9_000,
  totalEquity: 10_000,
  unrealizedPnl: 0,
  realizedPnl: 0,
  roiPercent: 0,
  isolatedUsed: 1_000,
  crossInitialMargin: 0,
  orderLockedMargin: 0,
  crossEquity: 9_000,
  totalCrossMM: 0,
  marginRatio: 4,
  resetCount: 0,
};

const BTC_POS: EnrichedPositionDto = {
  id: 'pos-btc',
  symbol: 'BTCUSDT',
  side: 'LONG',
  marginMode: 'ISOLATED',
  leverage: 10,
  quantity: 0.1,
  entryPrice: 95_000,
  markPrice: 95_000,
  notional: 9_500,
  initialMargin: 950,
  isolatedMargin: 950,
  maintenanceMargin: 38,
  unrealizedPnl: 0,
  roePercent: 0,
  liquidationPrice: 85_843.4,
  marginRatio: 4,
  takeProfitPrice: 100_700,
  stopLossPrice: 92_150,
  openedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function makeAssistantMessage(
  overrides: Partial<CopilotMessageDto> = {},
): CopilotMessageDto {
  return {
    id: 'msg-1',
    sessionId: 'sess-1',
    role: 'ASSISTANT',
    content: 'BTC 롱 진입 분석입니다.',
    symbol: 'BTCUSDT',
    confidence: 'HIGH',
    feedSource: 'SIMULATED_FALLBACK',
    referenceMarkPrice: 95_000,
    sources: [{ title: 'Binance', url: 'https://www.binance.com/en/futures/BTCUSDT' }],
    choices: [],
    actionProposal: {
      actionType: 'PLACE_ORDER',
      symbol: 'BTCUSDT',
      summary: 'BTCUSDT 롱 시장가 진입',
      reason: '추세 상승',
      referenceMarkPrice: 95_000,
      orderParams: {
        side: 'BUY',
        type: 'MARKET',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
        takeProfitPrice: 100_700,
        stopLossPrice: 92_150,
      },
      estimatedMargin: 954.75,
      estimatedLiquidationPrice: 85_843.4,
      guardrailWarnings: [],
      requiresConfirmation: true,
    },
    actionStatus: 'PENDING',
    actionResult: null,
    createdAt: '2026-01-01T00:00:01.000Z',
    ...overrides,
  };
}

describe('useCopilotStore', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useCopilotStore.getState().resetState();
    useTradingStore.getState().resetUserState();
  });

  it('bootstraps preferences & sessions, toggles autoExecute, and creates/deletes sessions', async () => {
    vi.spyOn(apiClient, 'getCopilotPreferences').mockResolvedValue({
      preference: BASE_PREF,
      runtimeSource: 'MOCK_COPILOT',
      model: 'mock-copilot-v1',
      rateLimit: { minuteRemaining: 6, dailyRemaining: 60, minuteLimit: 6, dailyLimit: 60 },
    });
    vi.spyOn(apiClient, 'listCopilotSessions').mockResolvedValue({
      sessions: [BASE_SESSION],
    });
    vi.spyOn(apiClient, 'getCopilotSession').mockResolvedValue({
      session: BASE_SESSION,
      messages: [makeAssistantMessage()],
    });

    await useCopilotStore.getState().loadBootstrap();

    expect(useCopilotStore.getState().bootstrapped).toBe(true);
    expect(useCopilotStore.getState().runtimeSource).toBe('MOCK_COPILOT');
    expect(useCopilotStore.getState().activeSessionId).toBe('sess-1');
    expect(useCopilotStore.getState().messages).toHaveLength(1);

    vi.spyOn(apiClient, 'updateCopilotPreferences').mockResolvedValue({
      preference: { ...BASE_PREF, autoExecute: true },
    });
    await useCopilotStore.getState().toggleAutoExecute();
    expect(useCopilotStore.getState().preference?.autoExecute).toBe(true);

    vi.spyOn(apiClient, 'createCopilotSession').mockResolvedValue({
      session: { ...BASE_SESSION, id: 'sess-2', title: '새 대화' },
    });
    await useCopilotStore.getState().createNewSession();
    expect(useCopilotStore.getState().activeSessionId).toBe('sess-2');

    vi.spyOn(apiClient, 'deleteCopilotSession').mockResolvedValue({
      deletedId: 'sess-2',
    });
    await useCopilotStore.getState().deleteSession('sess-2');
    expect(useCopilotStore.getState().activeSessionId).toBe('sess-1');
  });

  it('streams stages and assistant message, and syncs accountSnapshot into useTradingStore', async () => {
    vi.spyOn(apiClient, 'createCopilotSession').mockResolvedValue({
      session: BASE_SESSION,
    });
    vi.spyOn(apiClient, 'getCopilotPreferences').mockResolvedValue({
      preference: { ...BASE_PREF, autoExecute: true },
      runtimeSource: 'MOCK_COPILOT',
      model: 'mock-copilot-v1',
      rateLimit: { minuteRemaining: 5, dailyRemaining: 59, minuteLimit: 6, dailyLimit: 60 },
    });
    vi.spyOn(useTradingStore.getState(), 'fetchTradingData').mockResolvedValue(
      undefined,
    );

    vi.spyOn(copilotSse, 'streamCopilotMessage').mockImplementation(
      async ({ onEvent }) => {
        onEvent({ type: 'stage', stage: 'MARKET_DATA', label: '수집 중' });
        onEvent({ type: 'text_delta', delta: 'BTC ' });
        expect(useCopilotStore.getState().streamingContent).toBe('BTC ');
        onEvent({ type: 'text_delta', delta: '롱 진입 분석입니다.' });
        expect(useCopilotStore.getState().streamingContent).toBe('BTC 롱 진입 분석입니다.');
        onEvent({
          type: 'message',
          sessionId: 'sess-1',
          sessionTitle: 'BTC 롱 진입',
          message: makeAssistantMessage({ actionStatus: 'EXECUTED' }),
          accountSnapshot: {
            account: BASE_ACCOUNT,
            positions: [BTC_POS],
            openOrders: [],
          },
        });
        expect(useCopilotStore.getState().streamingContent).toBe('');
        onEvent({ type: 'done' });
      },
    );

    await useCopilotStore.getState().sendMessage('BTC 롱 진입');

    expect(useCopilotStore.getState().isStreaming).toBe(false);
    expect(useCopilotStore.getState().messages).toHaveLength(2);
    expect(useCopilotStore.getState().activeSession?.title).toBe('BTC 롱 진입');
    expect(useTradingStore.getState().positions).toHaveLength(1);
    expect(useTradingStore.getState().positions[0]?.symbol).toBe('BTCUSDT');
  });

  it('handles PRICE_DRIFT retry, action execution, rejection, and account reset refresh', async () => {
    const pendingMsg = makeAssistantMessage();
    useCopilotStore.setState({
      activeSessionId: 'sess-1',
      activeSession: BASE_SESSION,
      messages: [pendingMsg],
    });

    vi.spyOn(apiClient, 'executeCopilotAction').mockRejectedValueOnce(
      new ApiError(409, 'PRICE_DRIFT', '가격 급변 감지', {
        referenceMarkPrice: 95_000,
        currentMarkPrice: 96_900,
        driftPercent: 2,
      }),
    );

    const firstOk = await useCopilotStore.getState().executeAction('msg-1');
    expect(firstOk).toBe(false);
    expect(useCopilotStore.getState().priceDriftByMessageId['msg-1']).toEqual({
      referenceMarkPrice: 95_000,
      currentMarkPrice: 96_900,
      driftPercent: 2,
    });

    vi.spyOn(apiClient, 'executeCopilotAction').mockResolvedValueOnce({
      message: makeAssistantMessage({
        actionStatus: 'EXECUTED',
        actionResult: { ok: true, summary: '체결 완료' },
      }),
      account: BASE_ACCOUNT,
      positions: [BTC_POS],
      openOrders: [],
    });
    vi.spyOn(useTradingStore.getState(), 'fetchTradingData').mockResolvedValue(
      undefined,
    );

    const secondOk = await useCopilotStore
      .getState()
      .executeAction('msg-1', { forcePriceDrift: true });
    expect(secondOk).toBe(true);
    expect(useCopilotStore.getState().priceDriftByMessageId['msg-1']).toBeUndefined();
    expect(useCopilotStore.getState().messages[0]?.actionStatus).toBe('EXECUTED');

    // Reject action
    vi.spyOn(apiClient, 'rejectCopilotAction').mockResolvedValueOnce({
      message: makeAssistantMessage({ id: 'msg-2', actionStatus: 'REJECTED' }),
    });
    await useCopilotStore.getState().rejectAction('msg-2');
    expect(
      useCopilotStore.getState().messages.find((m) => m.id === 'msg-2')?.actionStatus,
    ).toBe('REJECTED');

    // Account reset listener triggers refreshActiveSession -> reflects EXPIRED cards
    vi.spyOn(apiClient, 'resetAccount').mockResolvedValueOnce({
      account: { ...BASE_ACCOUNT, resetCount: 1 },
      resetCount: 1,
    });
    const refreshSpy = vi
      .spyOn(apiClient, 'getCopilotSession')
      .mockResolvedValueOnce({
        session: BASE_SESSION,
        messages: [makeAssistantMessage({ actionStatus: 'EXPIRED' })],
      });

    await useTradingStore.getState().resetAccount();
    await vi.waitFor(() => {
      expect(refreshSpy).toHaveBeenCalledWith('sess-1');
    });
    expect(useCopilotStore.getState().messages[0]?.actionStatus).toBe('EXPIRED');
  });

  describe('conversation isolation', () => {
    const OTHER_SESSION: CopilotSessionSummaryDto = {
      ...BASE_SESSION,
      id: 'sess-2',
      title: '다른 대화',
    };
    const otherMessage = makeAssistantMessage({ id: 'other-1', sessionId: 'sess-2' });

    beforeEach(() => {
      useCopilotStore.setState({
        sessions: [BASE_SESSION, OTHER_SESSION],
        activeSessionId: 'sess-1',
        activeSession: BASE_SESSION,
      });
      vi.spyOn(apiClient, 'getCopilotPreferences').mockResolvedValue({
        preference: BASE_PREF,
        runtimeSource: 'MOCK_COPILOT',
        model: 'mock-copilot-v1',
        rateLimit: { minuteRemaining: 5, dailyRemaining: 59, minuteLimit: 6, dailyLimit: 60 },
      });
      vi.spyOn(apiClient, 'getCopilotSession').mockImplementation((id) =>
        Promise.resolve(
          id === 'sess-2'
            ? { session: OTHER_SESSION, messages: [otherMessage] }
            : { session: BASE_SESSION, messages: [] },
        ),
      );
    });

    function holdStream() {
      let emit: Parameters<typeof copilotSse.streamCopilotMessage>[0]['onEvent'] = () =>
        undefined;
      let finish: () => void = () => undefined;
      vi.spyOn(copilotSse, 'streamCopilotMessage').mockImplementation(({ onEvent }) => {
        emit = onEvent;
        return new Promise((resolve) => {
          finish = resolve;
        });
      });
      return {
        emit: (event: Parameters<typeof emit>[0]) => emit(event),
        finish: () => finish(),
      };
    }

    it('does not put a reply into the conversation the user switched to', async () => {
      const stream = holdStream();
      const sending = useCopilotStore.getState().sendMessage('BTC 롱 진입');
      stream.emit({ type: 'text_delta', delta: 'BTC ' });

      await useCopilotStore.getState().selectSession('sess-2');
      stream.emit({
        type: 'message',
        sessionId: 'sess-1',
        sessionTitle: 'BTC 롱 진입',
        message: makeAssistantMessage(),
      });
      stream.emit({ type: 'done' });
      stream.finish();
      await sending;

      const state = useCopilotStore.getState();
      expect(state.activeSessionId).toBe('sess-2');
      expect(state.messages).toEqual([otherMessage]);
      expect(state.activeSession?.title).toBe('다른 대화');
      expect(state.sessions.find((s) => s.id === 'sess-1')?.title).toBe('BTC 롱 진입');
    });

    it('does not put an executed card into the conversation the user switched to', async () => {
      useCopilotStore.setState({ messages: [makeAssistantMessage()] });
      vi.spyOn(useTradingStore.getState(), 'fetchTradingData').mockResolvedValue(undefined);
      let finish: () => void = () => undefined;
      vi.spyOn(apiClient, 'executeCopilotAction').mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = () =>
              resolve({
                message: makeAssistantMessage({ actionStatus: 'EXECUTED' }),
                account: BASE_ACCOUNT,
                positions: [BTC_POS],
                openOrders: [],
              });
          }),
      );

      const executing = useCopilotStore.getState().executeAction('msg-1');
      await useCopilotStore.getState().selectSession('sess-2');
      finish();
      await executing;

      expect(useCopilotStore.getState().messages).toEqual([otherMessage]);
      expect(useTradingStore.getState().positions).toHaveLength(1);
    });

    it('shows the conversation picked last when responses arrive out of order', async () => {
      const resolvers = new Map<string, () => void>();
      vi.spyOn(apiClient, 'getCopilotSession').mockImplementation(
        (id) =>
          new Promise((resolve) => {
            const session = id === 'sess-2' ? OTHER_SESSION : BASE_SESSION;
            resolvers.set(id, () => resolve({ session, messages: [] }));
          }),
      );
      const first = useCopilotStore.getState().selectSession('sess-1');
      const second = useCopilotStore.getState().selectSession('sess-2');
      resolvers.get('sess-2')?.();
      await second;
      resolvers.get('sess-1')?.();
      await first;

      expect(useCopilotStore.getState().activeSessionId).toBe('sess-2');
      expect(useCopilotStore.getState().isLoadingSessions).toBe(false);
    });

    it('includes a reply that finishes while its conversation is being reopened', async () => {
      const stream = holdStream();
      const sending = useCopilotStore.getState().sendMessage('BTC 롱 진입');
      await useCopilotStore.getState().selectSession('sess-2');

      const reply = makeAssistantMessage();
      const loads: Array<() => void> = [];
      let saved: CopilotMessageDto[] = [];
      vi.spyOn(apiClient, 'getCopilotSession').mockImplementation(() => {
        const messages = saved;
        return new Promise((resolve) => {
          loads.push(() => resolve({ session: BASE_SESSION, messages }));
        });
      });
      const reopening = useCopilotStore.getState().selectSession('sess-1');
      saved = [reply];
      stream.emit({
        type: 'message',
        sessionId: 'sess-1',
        sessionTitle: 'BTC 롱 진입',
        message: reply,
      });
      stream.finish();
      await sending;
      loads.forEach((load) => load());
      await reopening;

      await vi.waitFor(() => {
        expect(useCopilotStore.getState().isLoadingSessions).toBe(false);
      });
      expect(useCopilotStore.getState().activeSessionId).toBe('sess-1');
      expect(useCopilotStore.getState().messages).toEqual([reply]);
    });

    it('a stopped reply does not end the next one', async () => {
      const firstStream = holdStream();
      const first = useCopilotStore.getState().sendMessage('첫 질문');
      const finishFirst = firstStream.finish;
      useCopilotStore.getState().cancelStream();

      const secondStream = holdStream();
      const second = useCopilotStore.getState().sendMessage('두 번째 질문');
      finishFirst();
      await first;
      expect(useCopilotStore.getState().isStreaming).toBe(true);

      secondStream.finish();
      await second;
      expect(useCopilotStore.getState().isStreaming).toBe(false);
    });

    it('stops the reply when its conversation is deleted', async () => {
      vi.spyOn(apiClient, 'deleteCopilotSession').mockResolvedValue({ deletedId: 'sess-1' });
      const stream = holdStream();
      const sending = useCopilotStore.getState().sendMessage('BTC 롱 진입');
      await useCopilotStore.getState().deleteSession('sess-1');

      expect(useCopilotStore.getState().isStreaming).toBe(false);
      expect(useCopilotStore.getState().activeSessionId).toBe('sess-2');
      stream.finish();
      await sending;
    });
  });

  it('clamps panelWidth within [min, max] bounds and resets to default width', () => {
    useCopilotStore.getState().setPanelWidth(100);
    expect(useCopilotStore.getState().panelWidth).toBe(COPILOT_MIN_WIDTH);

    useCopilotStore.getState().setPanelWidth(900);
    expect(useCopilotStore.getState().panelWidth).toBe(COPILOT_MAX_WIDTH);

    useCopilotStore.getState().setPanelWidth(435.6);
    expect(useCopilotStore.getState().panelWidth).toBe(436);

    useCopilotStore.getState().resetPanelWidth();
    expect(useCopilotStore.getState().panelWidth).toBe(COPILOT_DEFAULT_WIDTH);
  });
});
