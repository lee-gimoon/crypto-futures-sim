// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CopilotMessageDto } from '@crypto-futures-sim/shared';
import { CopilotDrawer } from '../components/copilot/CopilotDrawer';
import { useAuthStore } from '../stores/auth-store';
import { useCopilotStore } from '../stores/copilot-store';
import { useMarketStore } from '../stores/market-store';

function makeMessage(id: string, content: string): CopilotMessageDto {
  return {
    id,
    sessionId: 'sess-1',
    role: 'ASSISTANT',
    content,
    symbol: 'BTCUSDT',
    confidence: 'MEDIUM',
    feedSource: 'BINANCE_LIVE',
    referenceMarkPrice: 48_000,
    sources: [],
    choices: [],
    actionProposal: null,
    actionStatus: null,
    actionResult: null,
    createdAt: '2026-12-13T12:00:00.000Z',
  };
}

describe('CopilotDrawer auto-scroll & quick prompts', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useMarketStore.getState().resetStore();
    useMarketStore.setState({ activeSymbol: 'ETHUSDT' });
    useAuthStore.setState({
      user: {
        id: 'u1',
        email: 'trader@example.com',
        nickname: '테스터',
        resetCount: 0,
        lastResetAt: null,
        createdAt: '2026-12-13T00:00:00.000Z',
      },
      isAuthenticated: true,
      initialized: true,
      isLoading: false,
      error: null,
    });
    useCopilotStore.getState().resetState();
    useCopilotStore.setState({
      isOpen: true,
      bootstrapped: true,
      activeSessionId: 'sess-1',
      messages: [],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('scrolls only the internal copilot message container without calling scrollIntoView on ancestor page', () => {
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    render(
      <MemoryRouter>
        <CopilotDrawer />
      </MemoryRouter>,
    );

    // Quick prompts adapt to activeSymbol (ETH)
    const quickPromptBtns = screen.getAllByTestId('copilot-quick-prompt');
    expect(quickPromptBtns).toHaveLength(4);
    expect(quickPromptBtns[0]).toHaveTextContent(/^ETH\b/);

    const listContainer = screen.getByTestId('copilot-message-list');
    Object.defineProperty(listContainer, 'scrollHeight', {
      configurable: true,
      value: 1200,
    });
    const scrollToSpy = vi.fn();
    listContainer.scrollTo = scrollToSpy;

    act(() => {
      useCopilotStore.setState({
        messages: [makeMessage('m-1', 'ETH 시황 분석 결과입니다.')],
      });
    });

    // Must never call scrollIntoView (which scrolls the outer TradePage window when docked sticky)
    expect(scrollIntoViewMock).not.toHaveBeenCalled();
    expect(scrollToSpy).toHaveBeenCalledWith({
      top: 1200,
      behavior: 'smooth',
    });
  });

  it('renders live streaming markdown bubble while text_delta chunks arrive', () => {
    useCopilotStore.setState({
      isOpen: true,
      bootstrapped: true,
      isStreaming: true,
      streamingSessionId: 'sess-1',
      streamingContent: '1. **[실시간 분석]** 현재 **ETH** 추세 점검 중',
      stageTimeline: [
        { stage: 'MARKET_DATA', label: 'ETHUSDT 실시간 시세·기술지표 수집 중...' },
      ],
    });

    render(
      <MemoryRouter>
        <CopilotDrawer />
      </MemoryRouter>,
    );

    const streamingBubble = screen.getByTestId('copilot-streaming-message');
    expect(streamingBubble).toBeInTheDocument();
    expect(streamingBubble).toHaveTextContent('응답 작성 중');
    expect(streamingBubble.querySelector('strong')).toHaveTextContent('[실시간 분석]');
    expect(streamingBubble.textContent).not.toContain('**');

    // The same reply must not show up after switching to another conversation.
    act(() => {
      useCopilotStore.setState({ activeSessionId: 'sess-2', messages: [] });
    });
    expect(screen.queryByTestId('copilot-streaming-message')).not.toBeInTheDocument();
    expect(screen.queryByTestId('copilot-stage-timeline')).not.toBeInTheDocument();
    expect(screen.getByTestId('copilot-input')).toHaveAttribute(
      'placeholder',
      '다른 대화의 응답을 기다리는 중입니다',
    );
  });
});
