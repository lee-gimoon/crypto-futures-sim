import { Bot, Loader2, Send, Square, X } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { Link } from 'react-router-dom';
import {
  SYMBOL_SPECS,
  type CopilotChoiceDto,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import { useAuthStore } from '../../stores/auth-store';
import { useCopilotStore } from '../../stores/copilot-store';
import { useMarketStore } from '../../stores/market-store';
import { CopilotHeader } from './CopilotHeader';
import { CopilotMarkdown } from './CopilotMarkdown';
import { CopilotMessageItem } from './CopilotMessageItem';
import { CopilotSettingsPanel } from './CopilotSettingsPanel';
import { useCopilotDocking } from './useCopilotDocking';

function buildQuickPrompts(symbol: SymbolCode): string[] {
  const base = SYMBOL_SPECS[symbol].baseAsset;
  return [
    `${base} 현재 추세와 주요 지지·저항선 분석해 줘`,
    `${base} 단기 롱·숏 진입 타점과 TP/SL 전략 제안해 줘`,
    `${base} 펀딩비·미결제약정·호가 수급 분석해 줘`,
    `${base} 내 포지션 리스크 점검하고 익절·손절가 제안해 줘`,
  ];
}

export function CopilotDrawer() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const activeSymbol = useMarketStore((s) => s.activeSymbol);
  const isOpen = useCopilotStore((s) => s.isOpen);
  const showSettings = useCopilotStore((s) => s.showSettings);
  const bootstrapped = useCopilotStore((s) => s.bootstrapped);
  const preference = useCopilotStore((s) => s.preference);
  const runtimeSource = useCopilotStore((s) => s.runtimeSource);
  const rateLimit = useCopilotStore((s) => s.rateLimit);
  const sessions = useCopilotStore((s) => s.sessions);
  const activeSessionId = useCopilotStore((s) => s.activeSessionId);
  const messages = useCopilotStore((s) => s.messages);
  const isLoadingSessions = useCopilotStore((s) => s.isLoadingSessions);
  const isStreaming = useCopilotStore((s) => s.isStreaming);
  const isStreamingHere = useCopilotStore(
    (s) => s.isStreaming && s.streamingSessionId === s.activeSessionId,
  );
  const streamingContent = useCopilotStore((s) => s.streamingContent);
  const stageTimeline = useCopilotStore((s) => s.stageTimeline);
  const executingMessageId = useCopilotStore((s) => s.executingMessageId);
  const priceDriftByMessageId = useCopilotStore((s) => s.priceDriftByMessageId);
  const error = useCopilotStore((s) => s.error);

  const closeDrawer = useCopilotStore((s) => s.closeDrawer);
  const setShowSettings = useCopilotStore((s) => s.setShowSettings);
  const loadBootstrap = useCopilotStore((s) => s.loadBootstrap);
  const selectSession = useCopilotStore((s) => s.selectSession);
  const createNewSession = useCopilotStore((s) => s.createNewSession);
  const deleteSession = useCopilotStore((s) => s.deleteSession);
  const updatePreferences = useCopilotStore((s) => s.updatePreferences);
  const toggleAutoExecute = useCopilotStore((s) => s.toggleAutoExecute);
  const sendMessage = useCopilotStore((s) => s.sendMessage);
  const cancelStream = useCopilotStore((s) => s.cancelStream);
  const executeAction = useCopilotStore((s) => s.executeAction);
  const rejectAction = useCopilotStore((s) => s.rejectAction);
  const clearError = useCopilotStore((s) => s.clearError);

  const docking = useCopilotDocking();
  const [input, setInput] = useState('');
  const listContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (isOpen && isAuthenticated && !bootstrapped) {
      void loadBootstrap();
    }
  }, [isOpen, isAuthenticated, bootstrapped, loadBootstrap]);

  useEffect(() => {
    if (!isOpen) return;
    const container = listContainerRef.current;
    if (!container) return;
    const behavior: ScrollBehavior =
      streamingContent.length > 0 ? 'auto' : 'smooth';
    if (typeof container.scrollTo === 'function') {
      container.scrollTo({
        top: container.scrollHeight,
        behavior,
      });
    } else {
      container.scrollTop = container.scrollHeight;
    }
  }, [isOpen, messages.length, stageTimeline.length, streamingContent]);

  if (!isOpen) {
    return null;
  }

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isStreaming || isLoadingSessions) return;
    setInput('');
    await sendMessage(trimmed);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const handleChoiceClick = (choice: CopilotChoiceDto) => {
    void sendMessage(choice.prompt, {
      selectedSymbol: choice.symbol,
      choiceKind: choice.kind,
    });
  };

  const quickPrompts = buildQuickPrompts(activeSymbol);
  const activeBase = SYMBOL_SPECS[activeSymbol].baseAsset;
  const autoExecuteOn = preference?.autoExecute ?? false;
  const containerClassName = docking.isDesktop
    ? 'sticky top-14 z-30 flex h-[calc(100vh-3.5rem)] shrink-0 flex-col border-l border-[#2B3139] bg-[#161A1E] text-[#EAECEF]'
    : 'fixed inset-x-0 bottom-0 top-14 z-50 flex w-full flex-col border-l border-[#2B3139] bg-[#161A1E] text-[#EAECEF] shadow-2xl sm:left-auto sm:w-[400px]';

  return (
    <>
      {!docking.isDesktop && (
        <div
          data-testid="copilot-mobile-backdrop"
          aria-hidden="true"
          onClick={closeDrawer}
          className="fixed inset-x-0 bottom-0 top-14 z-40 bg-black/60 backdrop-blur-[1px]"
        />
      )}

      <aside
        data-testid="copilot-drawer"
        data-dock-mode={docking.isDesktop ? 'docked' : 'overlay'}
        aria-label="AI 트레이딩 코파일럿"
        style={docking.isDesktop ? { width: `${docking.panelWidth}px` } : undefined}
        className={containerClassName}
      >
        {docking.isDesktop && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="AI 코파일럿 너비 조절"
            aria-valuemin={docking.minWidth}
            aria-valuemax={docking.maxWidth}
            aria-valuenow={docking.panelWidth}
            tabIndex={0}
            data-testid="copilot-resize-handle"
            title="드래그해 너비 조절 (더블클릭으로 기본 너비 복원)"
            onPointerDown={docking.handleResizePointerDown}
            onKeyDown={docking.handleResizeKeyDown}
            onDoubleClick={docking.handleResizeDoubleClick}
            className={`group absolute inset-y-0 -left-1 z-20 flex w-2.5 cursor-col-resize items-center justify-center focus:outline-none ${
              docking.isResizing ? 'bg-[#F0B90B]/25' : 'hover:bg-[#F0B90B]/15'
            }`}
          >
            <span
              className={`h-10 w-0.5 rounded-full transition ${
                docking.isResizing
                  ? 'bg-[#F0B90B]'
                  : 'bg-[#2B3139] group-hover:bg-[#F0B90B]/80 group-focus-visible:bg-[#F0B90B]'
              }`}
            />
          </div>
        )}

        <CopilotHeader
          isAuthenticated={isAuthenticated}
          runtimeSource={runtimeSource}
          autoExecuteOn={autoExecuteOn}
          showSettings={showSettings}
          sessions={sessions}
          activeSessionId={activeSessionId}
          onToggleAutoExecute={() => void toggleAutoExecute()}
          onToggleSettings={() => setShowSettings(!showSettings)}
          onClose={closeDrawer}
          onSelectSession={(id) => void selectSession(id)}
          onCreateSession={() => void createNewSession()}
          onDeleteSession={(id) => void deleteSession(id)}
        />

        {isAuthenticated && showSettings && preference && (
          <CopilotSettingsPanel
            preference={preference}
            onSave={updatePreferences}
            onClose={() => setShowSettings(false)}
          />
        )}

        {!isAuthenticated ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <Bot className="h-10 w-10 text-[#F0B90B]" />
            <h3 className="text-sm font-semibold text-[#EAECEF]">
              로그인 후 AI 코파일럿을 이용할 수 있습니다
            </h3>
            <p className="text-xs text-[#848E9C]">
              실시간 시황 분석, 기술지표 진단, 리스크 기반 모의 선물 주문 제안을
              대화형으로 받아보세요.
            </p>
            <Link
              to="/login"
              onClick={closeDrawer}
              className="rounded-md bg-[#F0B90B] px-4 py-2 text-xs font-semibold text-[#0B0E11] transition hover:bg-[#F0B90B]/90"
            >
              로그인 하러 가기
            </Link>
          </div>
        ) : (
          <>
            <div
              ref={listContainerRef}
              data-testid="copilot-message-list"
              className="flex-1 space-y-3 overflow-y-auto overscroll-contain px-3.5 py-3"
            >
              {messages.length === 0 && !isStreamingHere && (
                <div className="rounded-xl border border-[#2B3139] bg-[#0B0E11] p-4">
                  <p className="text-xs font-semibold text-[#EAECEF]">
                    무엇을 분석하고 실행할까요?
                  </p>
                  <p className="mt-1 text-[11px] text-[#848E9C]">
                    실시간 시세·기술지표·파생지표와 최신 웹 시황을 종합해 롱/숏
                    전략과 TP/SL을 산출합니다.
                  </p>
                  <div className="mt-3 flex flex-col gap-1.5">
                    {quickPrompts.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        data-testid="copilot-quick-prompt"
                        disabled={isStreaming || isLoadingSessions}
                        onClick={() => void sendMessage(prompt)}
                        className="w-full rounded-md border border-[#2B3139] bg-[#1E2329] px-2.5 py-2 text-left text-[11px] text-[#EAECEF] transition hover:border-[#F0B90B]/60 hover:text-[#F0B90B] disabled:opacity-40"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((msg) => (
                <CopilotMessageItem
                  key={msg.id}
                  message={msg}
                  isStreaming={isStreaming}
                  executingMessageId={executingMessageId}
                  priceDrift={priceDriftByMessageId[msg.id]}
                  onSelectChoice={handleChoiceClick}
                  onExecuteAction={executeAction}
                  onRejectAction={rejectAction}
                />
              ))}

              {isStreamingHere && (
                <>
                  <div
                    data-testid="copilot-stage-timeline"
                    className="rounded-xl border border-[#2B3139] bg-[#0B0E11] p-3 text-xs"
                  >
                    <div className="flex items-center gap-2 font-medium text-[#F0B90B]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>
                        {stageTimeline[stageTimeline.length - 1]?.label ??
                          '코파일럿 분석 준비 중...'}
                      </span>
                    </div>
                    {stageTimeline.length > 0 && (
                      <ul className="mt-2 space-y-1 text-[11px] text-[#848E9C]">
                        {stageTimeline.map((item) => (
                          <li key={item.stage} className="flex items-center gap-1.5">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#0ECB81]" />
                            <span>{item.label}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {streamingContent.length > 0 && (
                    <div
                      data-testid="copilot-streaming-message"
                      className="flex justify-start"
                    >
                      <div className="w-full rounded-2xl rounded-tl-sm border border-[#F0B90B]/40 bg-[#1E2329] p-3 text-xs text-[#EAECEF]">
                        <div className="mb-1.5 flex items-center gap-1.5">
                          <span className="text-[11px] font-semibold text-[#F0B90B]">
                            AI 코파일럿
                          </span>
                          <span className="inline-flex items-center gap-1 rounded bg-[#F0B90B]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#F0B90B]">
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#F0B90B]" />
                            응답 작성 중
                          </span>
                        </div>
                        <CopilotMarkdown content={streamingContent} />
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {error && (
              <div
                role="alert"
                data-testid="copilot-error"
                className="mx-3.5 mb-2 flex items-start justify-between gap-2 rounded-lg border border-[#F6465D]/40 bg-[#F6465D]/10 px-3 py-2 text-[11px] text-[#F6465D]"
              >
                <span>{error}</span>
                <button
                  type="button"
                  onClick={clearError}
                  className="shrink-0 text-[#F6465D] hover:opacity-80"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <form
              onSubmit={(e) => void handleSubmit(e)}
              className="shrink-0 border-t border-[#2B3139] bg-[#0B0E11] p-3"
            >
              <div className="flex items-end gap-2">
                <textarea
                  rows={2}
                  data-testid="copilot-input"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder={
                    isStreaming && !isStreamingHere
                      ? '다른 대화의 응답을 기다리는 중입니다'
                      : `예: ${activeBase} 현재 추세와 롱·숏 진입 타점 분석해 줘`
                  }
                  disabled={isStreaming}
                  className="flex-1 resize-none rounded-lg border border-[#2B3139] bg-[#161A1E] px-3 py-2 text-xs text-[#EAECEF] placeholder-[#848E9C] focus:border-[#F0B90B] focus:outline-none disabled:opacity-60"
                />
                {isStreaming ? (
                  <button
                    type="button"
                    data-testid="copilot-stop-btn"
                    onClick={cancelStream}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#F6465D] text-white transition hover:bg-[#F6465D]/90"
                    title="응답 중지"
                  >
                    <Square className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    data-testid="copilot-send-btn"
                    disabled={input.trim().length === 0 || isLoadingSessions}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#F0B90B] text-[#0B0E11] transition hover:bg-[#F0B90B]/90 disabled:opacity-40"
                    title="전송"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-[#848E9C]">
                <span>
                  모의투자 학습/실험용 AI이며 실제 투자 조언이 아닙니다.
                </span>
                {rateLimit && (
                  <span className="shrink-0 tabular-nums">
                    분당 {rateLimit.minuteRemaining}/{rateLimit.minuteLimit} ·
                    일일 {rateLimit.dailyRemaining}/{rateLimit.dailyLimit}
                  </span>
                )}
              </div>
            </form>
          </>
        )}
      </aside>
    </>
  );
}
