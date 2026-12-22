import type { PrismaClient } from '@prisma/client';
import {
  roundPrice,
  type CopilotAccountSnapshotDto,
  type CopilotActionResultDto,
  type CopilotActionStatus,
  type CopilotMessageDto,
  type CopilotPreferenceDto,
  type CopilotPreferencesResponse,
  type CopilotSessionSummaryDto,
  type CopilotStreamEvent,
  type CreateCopilotSessionRequest,
  type DeleteCopilotSessionResponse,
  type ExecuteCopilotActionRequest,
  type ExecuteCopilotActionResponse,
  type GetCopilotSessionResponse,
  type RejectCopilotActionResponse,
  type SendCopilotMessageRequest,
  type SymbolCode,
  type UpdateCopilotPreferenceRequest,
} from '@crypto-futures-sim/shared';
import { UserLock } from '../engine/user-lock.js';
import { AppError } from '../errors.js';
import type { MarketHub } from '../market/market-hub.js';
import type { CopilotActionExecutor } from './action-executor.js';
import type { CopilotContextBuilder } from './context-builder.js';
import { evaluateProposalGuardrails } from './guardrails.js';
import { classifyCopilotQueryIntent } from './intent-router.js';
import {
  DEFAULT_COPILOT_PREFERENCE_VALUES,
  toCopilotMessageDto,
  toCopilotPreferenceDto,
  toCopilotSessionSummaryDto,
} from './mappers.js';
import { GeminiCopilotProvider, type CopilotProvider } from './provider.js';
import type { CopilotRateLimiter } from './rate-limiter.js';
import { buildSymbolChoiceList, resolveSymbolIntent } from './symbol-intent.js';

export interface CopilotServiceDeps {
  prisma: PrismaClient;
  marketHub: MarketHub;
  provider: CopilotProvider;
  contextBuilder: CopilotContextBuilder;
  actionExecutor: CopilotActionExecutor;
  rateLimiter: CopilotRateLimiter;
}

const DEFAULT_SESSION_TITLE = '새 대화';

export class CopilotService {
  private readonly prisma: PrismaClient;
  private readonly marketHub: MarketHub;
  private readonly actionLock: UserLock;
  private readonly provider: CopilotProvider;
  private readonly contextBuilder: CopilotContextBuilder;
  private readonly actionExecutor: CopilotActionExecutor;
  private readonly rateLimiter: CopilotRateLimiter;

  constructor(deps: CopilotServiceDeps) {
    this.prisma = deps.prisma;
    this.marketHub = deps.marketHub;
    this.actionLock = new UserLock();
    this.provider = deps.provider;
    this.contextBuilder = deps.contextBuilder;
    this.actionExecutor = deps.actionExecutor;
    this.rateLimiter = deps.rateLimiter;
  }

  async getPreference(userId: string): Promise<CopilotPreferenceDto> {
    const row = await this.prisma.userCopilotPreference.findUnique({
      where: { userId },
    });
    return toCopilotPreferenceDto(row);
  }

  async getPreferencesWithStatus(
    userId: string,
  ): Promise<CopilotPreferencesResponse> {
    const preference = await this.getPreference(userId);
    return {
      preference,
      runtimeSource: this.provider.getRuntimeSource(),
      model: this.provider.getModelName(),
      rateLimit: this.rateLimiter.getStatus(userId),
    };
  }

  async updatePreference(
    userId: string,
    input: UpdateCopilotPreferenceRequest,
  ): Promise<CopilotPreferenceDto> {
    const existing = await this.prisma.userCopilotPreference.findUnique({
      where: { userId },
    });
    const base = existing ?? DEFAULT_COPILOT_PREFERENCE_VALUES;
    const nextDefaultMargin =
      input.defaultMarginPercent ?? base.defaultMarginPercent;
    const nextMaxMargin = input.maxMarginPercent ?? base.maxMarginPercent;

    if (nextDefaultMargin > nextMaxMargin) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        '기본 증거금 비율은 1회 최대 증거금 비율을 초과할 수 없습니다.',
      );
    }

    const saved = await this.prisma.userCopilotPreference.upsert({
      where: { userId },
      create: {
        userId,
        autoExecute: input.autoExecute ?? base.autoExecute,
        defaultMarginPercent: nextDefaultMargin,
        maxMarginPercent: nextMaxMargin,
        maxLeverage: input.maxLeverage ?? base.maxLeverage,
        defaultMarginMode: input.defaultMarginMode ?? base.defaultMarginMode,
        requireStopLoss: input.requireStopLoss ?? base.requireStopLoss,
        defaultStopLossPercent:
          input.defaultStopLossPercent ?? base.defaultStopLossPercent,
        defaultTakeProfitPercent:
          input.defaultTakeProfitPercent ?? base.defaultTakeProfitPercent,
      },
      update: {
        ...(input.autoExecute !== undefined ? { autoExecute: input.autoExecute } : {}),
        ...(input.defaultMarginPercent !== undefined
          ? { defaultMarginPercent: input.defaultMarginPercent }
          : {}),
        ...(input.maxMarginPercent !== undefined
          ? { maxMarginPercent: input.maxMarginPercent }
          : {}),
        ...(input.maxLeverage !== undefined ? { maxLeverage: input.maxLeverage } : {}),
        ...(input.defaultMarginMode !== undefined
          ? { defaultMarginMode: input.defaultMarginMode }
          : {}),
        ...(input.requireStopLoss !== undefined
          ? { requireStopLoss: input.requireStopLoss }
          : {}),
        ...(input.defaultStopLossPercent !== undefined
          ? { defaultStopLossPercent: input.defaultStopLossPercent }
          : {}),
        ...(input.defaultTakeProfitPercent !== undefined
          ? { defaultTakeProfitPercent: input.defaultTakeProfitPercent }
          : {}),
      },
    });
    return toCopilotPreferenceDto(saved);
  }

  async listSessions(userId: string): Promise<CopilotSessionSummaryDto[]> {
    const rows = await this.prisma.copilotSession.findMany({
      where: { userId },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: 20,
      include: {
        messages: {
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: { content: true },
        },
      },
    });
    return rows.map(toCopilotSessionSummaryDto);
  }

  async createSession(
    userId: string,
    input: CreateCopilotSessionRequest = {},
  ): Promise<CopilotSessionSummaryDto> {
    const row = await this.prisma.copilotSession.create({
      data: {
        userId,
        title: input.title ?? DEFAULT_SESSION_TITLE,
        activeSymbol: input.activeSymbol ?? null,
      },
    });
    return toCopilotSessionSummaryDto(row);
  }

  async getSession(
    userId: string,
    sessionId: string,
  ): Promise<GetCopilotSessionResponse> {
    const row = await this.prisma.copilotSession.findFirst({
      where: { id: sessionId, userId },
      include: {
        messages: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!row) {
      throw new AppError(404, 'NOT_FOUND', '코파일럿 대화 세션을 찾을 수 없습니다.');
    }
    return {
      session: toCopilotSessionSummaryDto(row),
      messages: row.messages.map(toCopilotMessageDto),
    };
  }

  async deleteSession(
    userId: string,
    sessionId: string,
  ): Promise<DeleteCopilotSessionResponse> {
    const existing = await this.prisma.copilotSession.findFirst({
      where: { id: sessionId, userId },
      select: { id: true },
    });
    if (!existing) {
      throw new AppError(404, 'NOT_FOUND', '삭제할 코파일럿 대화 세션을 찾을 수 없습니다.');
    }
    await this.prisma.copilotSession.delete({ where: { id: existing.id } });
    return { deletedId: existing.id };
  }

  async prepareStream(userId: string, sessionId: string): Promise<void> {
    const session = await this.prisma.copilotSession.findFirst({
      where: { id: sessionId, userId },
      select: { id: true },
    });
    if (!session) {
      throw new AppError(404, 'NOT_FOUND', '코파일럿 대화 세션을 찾을 수 없습니다.');
    }
    if (
      this.provider instanceof GeminiCopilotProvider &&
      !this.provider.isConfigured()
    ) {
      throw new AppError(
        503,
        'COPILOT_UNAVAILABLE',
        'GEMINI_API_KEY가 설정되지 않아 Gemini Live 모드를 사용할 수 없습니다.',
      );
    }
    this.rateLimiter.consume(userId);
  }

  async processMessageStream(
    userId: string,
    sessionId: string,
    input: SendCopilotMessageRequest,
    emit: (event: CopilotStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const session = await this.prisma.copilotSession.findFirst({
      where: { id: sessionId, userId },
    });
    if (!session) {
      emit({
        type: 'error',
        code: 'NOT_FOUND',
        message: '코파일럿 대화 세션을 찾을 수 없습니다.',
      });
      emit({ type: 'done' });
      return;
    }

    const nextTitle =
      session.title === DEFAULT_SESSION_TITLE
        ? input.content.slice(0, 40)
        : session.title;

    await this.prisma.copilotMessage.create({
      data: {
        sessionId: session.id,
        role: 'USER',
        content: input.content,
        symbol: input.selectedSymbol ?? null,
      },
    });

    // Fast path 1: user chose "관망 유지" on a LOW-confidence message
    if (input.choiceKind === 'LOW_CONFIDENCE_HOLD') {
      await this.prisma.copilotMessage.updateMany({
        where: { sessionId: session.id, actionStatus: 'PENDING' },
        data: { actionStatus: 'REJECTED' },
      });
      const holdSymbol =
        input.selectedSymbol ??
        (session.activeSymbol as SymbolCode | null) ??
        null;
      const savedHold = await this.prisma.copilotMessage.create({
        data: {
          sessionId: session.id,
          role: 'ASSISTANT',
          content:
            '관망 유지를 선택하셨습니다. 무리한 진입을 보류하고, 추세나 시황이 명확해지면 다시 요청해 주세요.',
          symbol: holdSymbol,
          confidence: 'LOW',
          feedSource: this.marketHub.getFeedSource(),
        },
      });
      await this.prisma.copilotSession.update({
        where: { id: session.id },
        data: { title: nextTitle, pendingPrompt: null, updatedAt: new Date() },
      });
      emit({
        type: 'message',
        sessionId: session.id,
        sessionTitle: nextTitle,
        message: toCopilotMessageDto(savedHold),
      });
      emit({ type: 'done' });
      return;
    }

    // Fast path 2: symbol not specified -> 0ms instant BTC/ETH/SOL choice chips
    const intent = resolveSymbolIntent({
      content: input.content,
      selectedSymbol: input.selectedSymbol,
      sessionActiveSymbol: (session.activeSymbol as SymbolCode | null) ?? null,
    });

    if (intent.needsSymbolChoice || !intent.resolvedSymbol) {
      const choices = buildSymbolChoiceList();
      await this.prisma.copilotSession.update({
        where: { id: session.id },
        data: {
          title: nextTitle,
          pendingPrompt: input.content,
          updatedAt: new Date(),
        },
      });
      const promptMsg = await this.prisma.copilotMessage.create({
        data: {
          sessionId: session.id,
          role: 'ASSISTANT',
          content:
            '어떤 종목을 기준으로 분석·매매할까요? 아래 종목 중 하나를 선택하시면 바로 실시간 지표와 시황을 분석해 드리겠습니다.',
          choicesJson: JSON.stringify(choices),
        },
      });
      emit({
        type: 'message',
        sessionId: session.id,
        sessionTitle: nextTitle,
        message: toCopilotMessageDto(promptMsg),
      });
      emit({ type: 'done' });
      return;
    }

    const symbol = intent.resolvedSymbol;
    const effectivePrompt =
      input.selectedSymbol && session.pendingPrompt
        ? `${session.pendingPrompt} (${symbol})`
        : input.content;

    if (
      input.choiceKind === 'LOW_CONFIDENCE_LIMIT' ||
      input.choiceKind === 'LOW_CONFIDENCE_SMALL_MARKET'
    ) {
      await this.prisma.copilotMessage.updateMany({
        where: { sessionId: session.id, actionStatus: 'PENDING' },
        data: { actionStatus: 'EXPIRED' },
      });
    }

    await this.prisma.copilotSession.update({
      where: { id: session.id },
      data: {
        title: nextTitle,
        activeSymbol: symbol,
        pendingPrompt: null,
        updatedAt: new Date(),
      },
    });

    const recentRows = await this.prisma.copilotMessage.findMany({
      where: { sessionId: session.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 8,
      select: { role: true, content: true },
    });
    const recentMessages = recentRows
      .reverse()
      .map((r) => ({
        role: r.role as 'USER' | 'ASSISTANT',
        content: r.content,
      }));

    const intentPlan = classifyCopilotQueryIntent(effectivePrompt, input.choiceKind);

    emit({
      type: 'stage',
      stage: 'MARKET_DATA',
      label: intentPlan.dataStageLabel(symbol),
    });

    const copilotPreference = await this.getPreference(userId);
    const context = await this.contextBuilder.build({
      userId,
      sessionId: session.id,
      prompt: effectivePrompt,
      symbol,
      choiceKind: input.choiceKind,
      queryIntent: intentPlan.intent,
      useWebSearch: intentPlan.useWebSearch,
      includeDerivatives: intentPlan.useDerivatives,
      step1FocusInstruction: intentPlan.step1FocusInstruction,
      copilotPreference,
      recentMessages,
      signal,
    });

    if (signal?.aborted) return;

    emit({
      type: 'stage',
      stage: 'WEB_SEARCH',
      label: intentPlan.analysisStageLabel(symbol),
    });

    const providerResult = await this.provider.analyzeAndPlan(context, {
      onStage: (stage, label) => emit({ type: 'stage', stage, label }),
      onTextDelta: (delta) => emit({ type: 'text_delta', delta }),
      signal,
    });

    if (signal?.aborted) return;

    emit({
      type: 'stage',
      stage: 'RISK_CALC',
      label: intentPlan.planStageLabel,
    });

    const { proposal, choices } = evaluateProposalGuardrails(
      providerResult.plan,
      context,
      providerResult.confidence,
    );

    const canAutoExecute =
      proposal.actionType !== 'NO_TRADE' &&
      copilotPreference.autoExecute &&
      !proposal.requiresConfirmation;

    let actionStatus: CopilotActionStatus | null =
      proposal.actionType === 'NO_TRADE' ? null : 'PENDING';
    let actionResult: CopilotActionResultDto | null = null;
    let accountSnapshot: CopilotAccountSnapshotDto | undefined;

    if (canAutoExecute) {
      emit({
        type: 'stage',
        stage: 'EXECUTING',
        label: `자동 실행 정책에 따라 ${proposal.summary} 실행 중...`,
      });
      try {
        const execOut = await this.actionExecutor.execute(
          userId,
          proposal,
          await this.getPreference(userId),
        );
        actionStatus = 'EXECUTED';
        actionResult = execOut.result;
        accountSnapshot = execOut.snapshot;
      } catch (err) {
        if (err instanceof AppError && err.code === 'PRICE_DRIFT') {
          proposal.requiresConfirmation = true;
          proposal.guardrailWarnings.push(err.message);
          proposal.confirmationReason = err.message;
          actionStatus = 'PENDING';
        } else if (err instanceof AppError) {
          actionStatus = 'FAILED';
          actionResult = {
            ok: false,
            errorCode: err.code,
            summary: err.message,
          };
        } else {
          actionStatus = 'FAILED';
          actionResult = {
            ok: false,
            errorCode: 'INTERNAL_ERROR',
            summary: '주문 자동 실행 중 오류가 발생했습니다.',
          };
        }
      }
    }

    const refMarkPrice = roundPrice(symbol, context.ticker.markPrice);
    const savedAssistant = await this.prisma.copilotMessage.create({
      data: {
        sessionId: session.id,
        role: 'ASSISTANT',
        content: providerResult.content,
        symbol,
        confidence: providerResult.confidence,
        feedSource: context.feedSource,
        referenceMarkPrice: refMarkPrice,
        sourcesJson: JSON.stringify(providerResult.sources),
        choicesJson: choices.length > 0 ? JSON.stringify(choices) : null,
        actionProposalJson: JSON.stringify(proposal),
        actionStatus,
        actionResultJson: actionResult ? JSON.stringify(actionResult) : null,
      },
    });

    await this.prisma.copilotSession.update({
      where: { id: session.id },
      data: { updatedAt: new Date() },
    });

    emit({
      type: 'message',
      sessionId: session.id,
      sessionTitle: nextTitle,
      message: toCopilotMessageDto(savedAssistant),
      ...(accountSnapshot ? { accountSnapshot } : {}),
    });
    emit({ type: 'done' });
  }

  async executeMessageAction(
    userId: string,
    messageId: string,
    input: ExecuteCopilotActionRequest = {},
  ): Promise<ExecuteCopilotActionResponse> {
    return this.actionLock.withLock(userId, async () => {
      const row = await this.prisma.copilotMessage.findUnique({
        where: { id: messageId },
        include: { session: { select: { userId: true } } },
      });

      if (!row || row.session.userId !== userId) {
        throw new AppError(404, 'NOT_FOUND', '실행할 코파일럿 제안을 찾을 수 없습니다.');
      }

      const dto = toCopilotMessageDto(row);
      if (!dto.actionProposal || dto.actionProposal.actionType === 'NO_TRADE') {
        throw new AppError(400, 'INVALID_ORDER', '실행 가능한 매매 제안이 없습니다.');
      }

      if (dto.actionStatus !== 'PENDING') {
        throw new AppError(
          409,
          'CONFLICT',
          '이미 처리되었거나 만료된 제안입니다.',
        );
      }

      try {
        const execOut = await this.actionExecutor.execute(
          userId,
          dto.actionProposal,
          await this.getPreference(userId),
          input,
        );

        const updated = await this.prisma.copilotMessage.update({
          where: { id: row.id },
          data: {
            actionStatus: 'EXECUTED',
            actionResultJson: JSON.stringify(execOut.result),
          },
        });

        return {
          message: toCopilotMessageDto(updated),
          account: execOut.snapshot.account,
          positions: execOut.snapshot.positions,
          openOrders: execOut.snapshot.openOrders,
        };
      } catch (err) {
        if (err instanceof AppError && err.code === 'PRICE_DRIFT') {
          throw err;
        }
        if (err instanceof AppError) {
          const failResult: CopilotActionResultDto = {
            ok: false,
            errorCode: err.code,
            summary: err.message,
          };
          await this.prisma.copilotMessage.update({
            where: { id: row.id },
            data: {
              actionStatus: 'FAILED',
              actionResultJson: JSON.stringify(failResult),
            },
          });
          throw err;
        }
        throw err;
      }
    });
  }

  async rejectMessageAction(
    userId: string,
    messageId: string,
  ): Promise<RejectCopilotActionResponse> {
    return this.actionLock.withLock(userId, async () => {
      const row = await this.prisma.copilotMessage.findUnique({
        where: { id: messageId },
        include: { session: { select: { userId: true } } },
      });

      if (!row || row.session.userId !== userId) {
        throw new AppError(404, 'NOT_FOUND', '거절할 코파일럿 제안을 찾을 수 없습니다.');
      }

      if (row.actionStatus !== 'PENDING') {
        throw new AppError(
          409,
          'CONFLICT',
          '이미 처리되었거나 만료된 제안입니다.',
        );
      }

      const updated = await this.prisma.copilotMessage.update({
        where: { id: row.id },
        data: { actionStatus: 'REJECTED' },
      });

      return { message: toCopilotMessageDto(updated) };
    });
  }
}

export type { CopilotMessageDto };
