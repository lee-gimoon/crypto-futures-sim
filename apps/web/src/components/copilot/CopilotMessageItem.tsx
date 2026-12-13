import { ExternalLink, Radio } from 'lucide-react';
import type {
  CopilotChoiceDto,
  CopilotConfidence,
  CopilotMessageDto,
  ExecuteCopilotActionRequest,
  PriceDriftDetailsDto,
} from '@crypto-futures-sim/shared';
import { formatTime } from '../../lib/format';
import { CopilotActionCard } from './CopilotActionCard';

export interface CopilotMessageItemProps {
  message: CopilotMessageDto;
  isStreaming: boolean;
  executingMessageId: string | null;
  priceDrift?: PriceDriftDetailsDto;
  onSelectChoice: (choice: CopilotChoiceDto) => void;
  onExecuteAction: (
    messageId: string,
    opts?: ExecuteCopilotActionRequest,
  ) => Promise<boolean>;
  onRejectAction: (messageId: string) => Promise<void>;
}

function getConfidenceBadge(confidence: CopilotConfidence): {
  label: string;
  className: string;
} {
  switch (confidence) {
    case 'HIGH':
      return {
        label: '확신 높음',
        className: 'bg-[#0ECB81]/15 text-[#0ECB81] border-[#0ECB81]/30',
      };
    case 'MEDIUM':
      return {
        label: '확신 보통',
        className: 'bg-[#F0B90B]/15 text-[#F0B90B] border-[#F0B90B]/30',
      };
    case 'LOW':
      return {
        label: '확신 낮음',
        className: 'bg-[#F6465D]/15 text-[#F6465D] border-[#F6465D]/30',
      };
  }
}

export function CopilotMessageItem({
  message,
  isStreaming,
  executingMessageId,
  priceDrift,
  onSelectChoice,
  onExecuteAction,
  onRejectAction,
}: CopilotMessageItemProps) {
  if (message.role === 'USER') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-[#F0B90B]/15 px-3.5 py-2.5 text-xs text-[#EAECEF] ring-1 ring-[#F0B90B]/30">
          <p className="whitespace-pre-wrap leading-relaxed">{message.content}</p>
          <div className="mt-1 text-right text-[10px] text-[#848E9C]">
            {formatTime(message.createdAt)}
          </div>
        </div>
      </div>
    );
  }

  const confidenceBadge = message.confidence
    ? getConfidenceBadge(message.confidence)
    : null;
  const hasExecutableProposal =
    message.actionProposal !== null &&
    message.actionProposal.actionType !== 'NO_TRADE';

  return (
    <div
      data-testid={`copilot-msg-${message.id}`}
      className="flex justify-start"
    >
      <div className="w-full rounded-2xl rounded-tl-sm border border-[#2B3139] bg-[#1E2329] p-3 text-xs text-[#EAECEF]">
        <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold text-[#F0B90B]">
            AI 코파일럿
          </span>
          {message.symbol && (
            <span className="rounded bg-[#0B0E11] px-1.5 py-0.5 text-[10px] font-semibold text-[#EAECEF]">
              {message.symbol}
            </span>
          )}
          {confidenceBadge && (
            <span
              data-testid={`copilot-confidence-${message.id}`}
              className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${confidenceBadge.className}`}
            >
              {confidenceBadge.label}
            </span>
          )}
          {message.feedSource === 'SIMULATED_FALLBACK' && (
            <span
              data-testid="copilot-simulated-feed-badge"
              className="inline-flex items-center gap-1 rounded border border-[#F0B90B]/40 bg-[#F0B90B]/10 px-1.5 py-0.5 text-[10px] text-[#F0B90B]"
            >
              <Radio className="h-2.5 w-2.5" />
              모의 시세
            </span>
          )}
          <span className="ml-auto text-[10px] text-[#848E9C]">
            {formatTime(message.createdAt)}
          </span>
        </div>

        <p className="whitespace-pre-wrap leading-relaxed text-[#EAECEF]/95">
          {message.content}
        </p>

        {message.sources.length > 0 && (
          <div className="mt-2.5 border-t border-[#2B3139]/80 pt-2">
            <p className="mb-1 text-[10px] font-semibold text-[#848E9C]">
              참고 출처 ({message.sources.length})
            </p>
            <ul className="space-y-1">
              {message.sources.map((src, idx) => (
                <li key={`${src.url}-${idx}`}>
                  <a
                    href={src.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="copilot-source-link"
                    className="inline-flex items-center gap-1 text-[11px] text-[#F0B90B] hover:underline"
                  >
                    <ExternalLink className="h-3 w-3 shrink-0" />
                    <span className="truncate">{src.title}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}

        {message.choices.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {message.choices.map((choice) => (
              <button
                key={choice.id}
                type="button"
                disabled={isStreaming}
                data-testid={`copilot-choice-${choice.kind}${choice.symbol ? `-${choice.symbol}` : ''}`}
                onClick={() => onSelectChoice(choice)}
                className="rounded-md border border-[#F0B90B]/50 bg-[#0B0E11] px-2.5 py-1.5 text-[11px] font-medium text-[#F0B90B] transition hover:bg-[#F0B90B] hover:text-[#0B0E11] disabled:opacity-50"
              >
                {choice.label}
              </button>
            ))}
          </div>
        )}

        {hasExecutableProposal && message.actionProposal && (
          <CopilotActionCard
            messageId={message.id}
            proposal={message.actionProposal}
            status={message.actionStatus}
            result={message.actionResult}
            priceDrift={priceDrift}
            isExecuting={executingMessageId === message.id}
            onExecute={onExecuteAction}
            onReject={onRejectAction}
          />
        )}
      </div>
    </div>
  );
}
