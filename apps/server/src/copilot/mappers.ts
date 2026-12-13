import type {
  CopilotMessage,
  CopilotSession,
  UserCopilotPreference,
} from '@prisma/client';
import type {
  CopilotActionProposalDto,
  CopilotActionResultDto,
  CopilotActionStatus,
  CopilotChoiceDto,
  CopilotConfidence,
  CopilotMessageDto,
  CopilotMessageRole,
  CopilotPreferenceDto,
  CopilotSessionSummaryDto,
  CopilotSourceDto,
  FeedSource,
  MarginMode,
  SymbolCode,
} from '@crypto-futures-sim/shared';

export const DEFAULT_COPILOT_PREFERENCE_VALUES = {
  autoExecute: false,
  defaultMarginPercent: 10,
  maxMarginPercent: 25,
  maxLeverage: 20,
  defaultMarginMode: 'ISOLATED' as MarginMode,
  requireStopLoss: true,
  defaultStopLossPercent: 3,
  defaultTakeProfitPercent: 6,
};

function parseJsonSafe<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function toCopilotPreferenceDto(
  row: UserCopilotPreference | null,
): CopilotPreferenceDto {
  if (!row) {
    return {
      ...DEFAULT_COPILOT_PREFERENCE_VALUES,
      updatedAt: new Date(0).toISOString(),
    };
  }
  return {
    autoExecute: row.autoExecute,
    defaultMarginPercent: row.defaultMarginPercent,
    maxMarginPercent: row.maxMarginPercent,
    maxLeverage: row.maxLeverage,
    defaultMarginMode: row.defaultMarginMode as MarginMode,
    requireStopLoss: row.requireStopLoss,
    defaultStopLossPercent: row.defaultStopLossPercent,
    defaultTakeProfitPercent: row.defaultTakeProfitPercent,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toCopilotSessionSummaryDto(
  row: CopilotSession & { messages?: Array<{ content: string }> },
): CopilotSessionSummaryDto {
  const lastContent = row.messages?.[0]?.content;
  return {
    id: row.id,
    title: row.title,
    activeSymbol: (row.activeSymbol as SymbolCode | null) ?? null,
    pendingPrompt: row.pendingPrompt ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(lastContent !== undefined
      ? { lastMessagePreview: lastContent.slice(0, 80) }
      : {}),
  };
}

export function toCopilotMessageDto(row: CopilotMessage): CopilotMessageDto {
  const sources = parseJsonSafe<CopilotSourceDto[]>(row.sourcesJson) ?? [];
  const choices = parseJsonSafe<CopilotChoiceDto[]>(row.choicesJson) ?? [];
  const actionProposal = parseJsonSafe<CopilotActionProposalDto>(
    row.actionProposalJson,
  );
  const actionResult = parseJsonSafe<CopilotActionResultDto>(
    row.actionResultJson,
  );

  return {
    id: row.id,
    sessionId: row.sessionId,
    role: row.role as CopilotMessageRole,
    content: row.content,
    symbol: (row.symbol as SymbolCode | null) ?? null,
    confidence: (row.confidence as CopilotConfidence | null) ?? null,
    feedSource: (row.feedSource as FeedSource | null) ?? null,
    referenceMarkPrice: row.referenceMarkPrice ?? null,
    sources,
    choices,
    actionProposal,
    actionStatus: (row.actionStatus as CopilotActionStatus | null) ?? null,
    actionResult,
    createdAt: row.createdAt.toISOString(),
  };
}
