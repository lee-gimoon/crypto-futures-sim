import {
  Bot,
  Loader2,
  Plus,
  Send,
  Settings,
  Sparkles,
  Square,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { Link } from 'react-router-dom';
import type { CopilotChoiceDto } from '@crypto-futures-sim/shared';
import { useAuthStore } from '../../stores/auth-store';
import { useCopilotStore } from '../../stores/copilot-store';
import { CopilotMessageItem } from './CopilotMessageItem';
import { CopilotSettingsPanel } from './CopilotSettingsPanel';

const QUICK_PROMPTS = [
  '지금 시황 분석하고 롱 진입 제안해 줘',
  'BTC 시황 분석해 줘',
  'ETH 지표 충돌 시 대응 전략 알려줘',
  'BTC 레버리지 15x로 변경해 줘',
];

export function CopilotDrawer() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isOpen = useCopilotStore((s) => s.isOpen);
  const showSettings = useCopilotStore((s) => s.showSettings);
  const bootstrapped = useCopilotStore((s) => s.bootstrapped);
  const preference = useCopilotStore((s) => s.preference);
  const runtimeSource = useCopilotStore((s) => s.runtimeSource);
  const rateLimit = useCopilotStore((s) => s.rateLimit);
  const sessions = useCopilotStore((s) => s.sessions);
  const activeSessionId = useCopilotStore((s) => s.activeSessionId);
  const messages = useCopilotStore((s) => s.messages);
  const isStreaming = useCopilotStore((s) => s.isStreaming);
  const stageTimeline = useCopilotStore((s) => s.stageTimeline);
  const executingMessageId = useCopilotStore((s) => s.executingMessageId);
  const priceDriftByMessageId = useCopilotStore((s) => s.priceDriftByMessageId);
  const error = useCopilotStore((s) => s.error);

  const closeDrawer = useCopilotStore((s) => s.closeDrawer);
  const toggleDrawer = useCopilotStore((s) => s.toggleDrawer);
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

  const [input, setInput] = useState('');
  const listEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (isOpen && isAuthenticated && !bootstrapped) {
      void loadBootstrap();
    }
  }, [isOpen, isAuthenticated, bootstrapped, loadBootstrap]);

  useEffect(() => {
    if (isOpen) {
      listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [isOpen, messages.length, stageTimeline.length]);

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isStreaming) return;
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

  const autoExecuteOn = preference?.autoExecute ?? false;
  const runtimeLabel =
    runtimeSource === 'GEMINI_LIVE' ? 'Gemini Live' : '모의 AI (Mock)';

  return (
    <>
      {!isOpen && (
        <button
          type="button"
          data-testid="copilot-floating-toggle"
          onClick={() => toggleDrawer(isAuthenticated)}
          className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 rounded-full bg-[#F0B90B] px-4 py-2.5 text-xs font-bold text-[#0B0E11] shadow-lg shadow-black/40 transition hover:bg-[#F0B90B]/90"
        >
          <Sparkles className="h-4 w-4" />
          <span>AI 코파일럿</span>
        </button>
      )}

      {isOpen && (
        <aside
          data-testid="copilot-drawer"
          aria-label="AI 트레이딩 코파일럿"
          className="fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-[#2B3139] bg-[#161A1E] text-[#EAECEF] shadow-2xl sm:w-[440px]"
        >
          {/* Header */}
          <div className="border-b border-[#2B3139] px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#F0B90B]/15 text-[#F0B90B]">
                  <Bot className="h-4 w-4" />
                </span>
                <div>
                  <div className="flex items-center gap-1.5">
                    <h2 className="text-sm font-bold text-[#EAECEF]">
                      AI 코파일럿
                    </h2>
                    {runtimeSource && (
                      <span
                        data-testid="copilot-runtime-badge"
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          runtimeSource === 'GEMINI_LIVE'
                            ? 'bg-[#0ECB81]/15 text-[#0ECB81]'
                            : 'bg-[#F0B90B]/15 text-[#F0B90B]'
                        }`}
                      >
                        {runtimeLabel}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                {isAuthenticated && (
                  <>
                    <button
                      type="button"
                      data-testid="copilot-auto-execute-toggle"
                      onClick={() => void toggleAutoExecute()}
                      title="자동 실행 모드 전환"
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition ${
                        autoExecuteOn
                          ? 'border-[#0ECB81] bg-[#0ECB81]/15 text-[#0ECB81]'
                          : 'border-[#2B3139] bg-[#0B0E11] text-[#848E9C] hover:text-[#EAECEF]'
                      }`}
                    >
                      <Zap className="h-3 w-3" />
                      <span>자동 실행 {autoExecuteOn ? 'ON' : 'OFF'}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="copilot-settings-toggle"
                      onClick={() => setShowSettings(!showSettings)}
                      title="리스크 설정"
                      className={`rounded-md border p-1.5 transition ${
                        showSettings
                          ? 'border-[#F0B90B] bg-[#F0B90B]/15 text-[#F0B90B]'
                          : 'border-[#2B3139] bg-[#0B0E11] text-[#848E9C] hover:text-[#EAECEF]'
                      }`}
                    >
                      <Settings className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  data-testid="copilot-close-btn"
                  onClick={closeDrawer}
                  aria-label="코파일럿 닫기"
                  className="rounded-md border border-[#2B3139] bg-[#0B0E11] p-1.5 text-[#848E9C] transition hover:text-[#EAECEF]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {isAuthenticated && (
              <div className="mt-2.5 flex items-center gap-1.5">
                <select
                  aria-label="최근 대화 세션"
                  data-testid="copilot-session-select"
                  value={activeSessionId ?? ''}
                  onChange={(e) => {
                    if (e.target.value) {
                      void selectSession(e.target.value);
                    }
                  }}
                  className="min-w-0 flex-1 rounded-md border border-[#2B3139] bg-[#0B0E11] px-2 py-1.5 text-xs text-[#EAECEF] focus:border-[#F0B90B] focus:outline-none"
                >
                  {sessions.length === 0 && (
                    <option value="">대화 내역 없음</option>
                  )}
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                      {s.activeSymbol ? ` (${s.activeSymbol})` : ''}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  data-testid="copilot-new-session-btn"
                  onClick={() => void createNewSession()}
                  className="inline-flex items-center gap-1 rounded-md border border-[#2B3139] bg-[#1E2329] px-2.5 py-1.5 text-xs font-medium text-[#EAECEF] transition hover:border-[#F0B90B]/60 hover:text-[#F0B90B]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>새 대화</span>
                </button>
                {activeSessionId && (
                  <button
                    type="button"
                    data-testid="copilot-delete-session-btn"
                    onClick={() => void deleteSession(activeSessionId)}
                    title="현재 대화 삭제"
                    className="rounded-md border border-[#2B3139] bg-[#1E2329] p-1.5 text-[#848E9C] transition hover:border-[#F6465D]/60 hover:text-[#F6465D]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Risk Settings Panel */}
          {isAuthenticated && showSettings && preference && (
            <CopilotSettingsPanel
              preference={preference}
              onSave={updatePreferences}
              onClose={() => setShowSettings(false)}
            />
          )}

          {/* Body */}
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
              <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
                {messages.length === 0 && !isStreaming && (
                  <div className="rounded-xl border border-[#2B3139] bg-[#0B0E11] p-4">
                    <p className="text-xs font-semibold text-[#EAECEF]">
                      무엇을 분석하고 실행할까요?
                    </p>
                    <p className="mt-1 text-[11px] text-[#848E9C]">
                      실시간 시세·기술지표·파생지표와 최신 웹 시황을 종합해 롱/숏
                      전략과 TP/SL을 산출합니다.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {QUICK_PROMPTS.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => void sendMessage(prompt)}
                          className="rounded-md border border-[#2B3139] bg-[#1E2329] px-2.5 py-1.5 text-left text-[11px] text-[#EAECEF] transition hover:border-[#F0B90B]/60 hover:text-[#F0B90B]"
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

                {isStreaming && (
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
                )}

                <div ref={listEndRef} />
              </div>

              {error && (
                <div
                  role="alert"
                  data-testid="copilot-error"
                  className="mx-4 mb-2 flex items-start justify-between gap-2 rounded-lg border border-[#F6465D]/40 bg-[#F6465D]/10 px-3 py-2 text-[11px] text-[#F6465D]"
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

              {/* Input Area */}
              <form
                onSubmit={(e) => void handleSubmit(e)}
                className="border-t border-[#2B3139] bg-[#0B0E11] p-3"
              >
                <div className="flex items-end gap-2">
                  <textarea
                    rows={2}
                    data-testid="copilot-input"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder="예: 지금 시황 분석하고 롱 진입 제안해 줘"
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
                      disabled={input.trim().length === 0}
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
      )}
    </>
  );
}
