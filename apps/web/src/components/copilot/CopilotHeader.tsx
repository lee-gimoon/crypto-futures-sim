import { Bot, Plus, Settings, Trash2, X, Zap } from 'lucide-react';
import type {
  CopilotRuntimeSource,
  CopilotSessionSummaryDto,
} from '@crypto-futures-sim/shared';

export interface CopilotHeaderProps {
  isAuthenticated: boolean;
  runtimeSource: CopilotRuntimeSource | null;
  autoExecuteOn: boolean;
  showSettings: boolean;
  sessions: CopilotSessionSummaryDto[];
  activeSessionId: string | null;
  onToggleAutoExecute: () => void;
  onToggleSettings: () => void;
  onClose: () => void;
  onSelectSession: (sessionId: string) => void;
  onCreateSession: () => void;
  onDeleteSession: (sessionId: string) => void;
}

export function CopilotHeader({
  isAuthenticated,
  runtimeSource,
  autoExecuteOn,
  showSettings,
  sessions,
  activeSessionId,
  onToggleAutoExecute,
  onToggleSettings,
  onClose,
  onSelectSession,
  onCreateSession,
  onDeleteSession,
}: CopilotHeaderProps) {
  const runtimeLabel =
    runtimeSource === 'GEMINI_LIVE' ? 'Gemini Live' : '모의 AI (Mock)';

  return (
    <div className="shrink-0 border-b border-[#2B3139] px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#F0B90B]/15 text-[#F0B90B]">
            <Bot className="h-4 w-4" />
          </span>
          <div className="flex min-w-0 items-center gap-1.5">
            <h2 className="truncate text-sm font-bold text-[#EAECEF]">
              AI 코파일럿
            </h2>
            {runtimeSource && (
              <span
                data-testid="copilot-runtime-badge"
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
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

        <div className="flex shrink-0 items-center gap-1">
          {isAuthenticated && (
            <>
              <button
                type="button"
                data-testid="copilot-auto-execute-toggle"
                onClick={onToggleAutoExecute}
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
                onClick={onToggleSettings}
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
            onClick={onClose}
            aria-label="코파일럿 닫기"
            className="rounded-md border border-[#2B3139] bg-[#0B0E11] p-1.5 text-[#848E9C] transition hover:text-[#EAECEF]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {isAuthenticated && (
        <div className="mt-2 flex items-center gap-1.5">
          <select
            aria-label="최근 대화 세션"
            data-testid="copilot-session-select"
            value={activeSessionId ?? ''}
            onChange={(e) => {
              if (e.target.value) {
                onSelectSession(e.target.value);
              }
            }}
            className="min-w-0 flex-1 rounded-md border border-[#2B3139] bg-[#0B0E11] px-2 py-1.5 text-xs text-[#EAECEF] focus:border-[#F0B90B] focus:outline-none"
          >
            {sessions.length === 0 && <option value="">대화 내역 없음</option>}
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
            onClick={onCreateSession}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#2B3139] bg-[#1E2329] px-2 py-1.5 text-xs font-medium text-[#EAECEF] transition hover:border-[#F0B90B]/60 hover:text-[#F0B90B]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>새 대화</span>
          </button>
          {activeSessionId && (
            <button
              type="button"
              data-testid="copilot-delete-session-btn"
              onClick={() => onDeleteSession(activeSessionId)}
              title="현재 대화 삭제"
              className="shrink-0 rounded-md border border-[#2B3139] bg-[#1E2329] p-1.5 text-[#848E9C] transition hover:border-[#F6465D]/60 hover:text-[#F6465D]"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
