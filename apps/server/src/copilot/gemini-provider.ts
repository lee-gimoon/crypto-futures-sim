import { GoogleGenAI, type GenerateContentResponse } from '@google/genai';
import type { CopilotSourceDto } from '@crypto-futures-sim/shared';
import { AppError } from '../errors.js';
import {
  rawCopilotPlanSchema,
  type CopilotAnalysisContext,
  type CopilotProvider,
  type CopilotProviderHooks,
  type CopilotProviderResult,
  type RawCopilotPlan,
} from './provider-types.js';

export interface GeminiContentRequest {
  model: string;
  contents: string;
  config: {
    systemInstruction: string;
    tools?: Array<{ googleSearch: Record<string, never> }>;
    responseMimeType?: string;
    abortSignal?: AbortSignal;
  };
}

export type GeminiGenerateFn = (
  req: GeminiContentRequest,
) => Promise<GenerateContentResponse>;

export type GeminiGenerateStreamFn = (
  req: GeminiContentRequest,
) => Promise<AsyncIterable<GenerateContentResponse>>;

export interface GeminiCopilotProviderOptions {
  apiKey: string;
  model: string;
  generateContent?: GeminiGenerateFn;
  generateContentStream?: GeminiGenerateStreamFn;
}

const STEP1_WEB_SYSTEM_INSTRUCTION = [
  '당신은 암호화폐 USDT-M 선물 모의투자 학습용 AI 트레이딩 코파일럿입니다.',
  '제공된 실시간 Binance 시세·기술지표·파생지표와 Google Search 최신 시황을 종합해 한국어로 간결하고 객관적인 브리핑을 작성하세요.',
  '근거 없는 가격을 지어내지 말고, 제공된 현재 마크가·지표·검색 결과만 사용하세요.',
  '반드시 모의투자 학습 참고용임을 전제로 리스크(변동성, 청산 위험, 펀딩비)를 함께 언급하세요.',
].join('\n');

const STEP1_ACCOUNT_SYSTEM_INSTRUCTION = [
  '당신은 암호화폐 USDT-M 선물 모의투자 학습용 AI 트레이딩 코파일럿입니다.',
  '제공된 실시간 시세·계좌 잔고·오픈 포지션·미체결 주문·리스크 한도만 근거로 한국어로 간결하고 명확하게 안내하세요.',
  '근거 없는 수치나 외부 추측을 지어내지 말고, 모의투자 학습 참고용임을 전제로 핵심 리스크를 함께 짚어주세요.',
].join('\n');

const STEP2_SYSTEM_INSTRUCTION = [
  '당신은 암호화폐 모의 선물 거래 JSON 플래너입니다. 반드시 순수 JSON 객체 1개만 반환하세요.',
  '허용 actionType: "PLACE_ORDER" | "CLOSE_POSITION" | "UPDATE_TPSL" | "UPDATE_PREFERENCE" | "CANCEL_ORDER" | "CANCEL_ALL_ORDERS" | "NO_TRADE".',
  '허용 confidence: "HIGH" | "MEDIUM" | "LOW". 지표와 뉴스가 상충하거나 확신이 낮으면 반드시 "LOW"를 선택하세요.',
  'JSON 스키마:',
  '{',
  '  "confidence": "HIGH" | "MEDIUM" | "LOW",',
  '  "actionType": "PLACE_ORDER" | "CLOSE_POSITION" | "UPDATE_TPSL" | "UPDATE_PREFERENCE" | "CANCEL_ORDER" | "CANCEL_ALL_ORDERS" | "NO_TRADE",',
  '  "symbol": "BTCUSDT" | "ETHUSDT" | "SOLUSDT",',
  '  "summary": "한국어 1줄 요약",',
  '  "reason": "한국어 근거 요약",',
  '  "orderParams": { "side": "BUY"|"SELL", "type": "MARKET"|"LIMIT", "marginMode": "ISOLATED"|"CROSS", "leverage": 10, "marginPercent": 10, "price": 94000, "takeProfitPrice": 100000, "stopLossPrice": 92000 },',
  '  "closeParams": { "quantity": 0.05 },',
  '  "tpSlParams": { "takeProfitPrice": 100000, "stopLossPrice": 92000 },',
  '  "preferenceParams": { "leverage": 10, "marginMode": "ISOLATED" },',
  '  "cancelOrderId": "order-id"',
  '}',
  'UPDATE_TPSL의 tpSlParams에는 두 값을 모두 적으세요. 사용자가 바꾸라고 하지 않은 값은 해당 포지션의 현재 값을 그대로 넣고, null은 해제를 뜻합니다.',
  'copilotPreference.requireStopLoss가 true이면 stopLossPrice를 null로 두거나 STOP_MARKET 주문을 취소하지 마세요.',
  'actionType에 해당하지 않는 파라미터 필드는 생략하세요. 단순 시황 질문이면 actionType을 "NO_TRADE"로 반환하세요.',
].join('\n');

export function extractGroundingSources(
  response: GenerateContentResponse,
): CopilotSourceDto[] {
  const chunks =
    response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const seen = new Set<string>();
  const sources: CopilotSourceDto[] = [];

  for (const chunk of chunks) {
    const uri = chunk.web?.uri?.trim();
    if (!uri || seen.has(uri)) continue;
    try {
      const parsed = new URL(uri);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        continue;
      }
    } catch {
      continue;
    }
    seen.add(uri);
    sources.push({
      title: chunk.web?.title?.trim() || uri,
      url: uri,
    });
  }

  return sources.slice(0, 6);
}

function stripJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match?.[1]?.trim() ?? trimmed;
}

function buildContextSummaryText(context: CopilotAnalysisContext): string {
  const posList = context.accountSnapshot.positions.map((p) => ({
    symbol: p.symbol,
    side: p.side,
    marginMode: p.marginMode,
    leverage: p.leverage,
    quantity: p.quantity,
    entryPrice: p.entryPrice,
    markPrice: p.markPrice,
    unrealizedPnl: p.unrealizedPnl,
    takeProfitPrice: p.takeProfitPrice,
    stopLossPrice: p.stopLossPrice,
  }));
  const openOrders = context.accountSnapshot.openOrders.map((o) => ({
    id: o.id,
    symbol: o.symbol,
    side: o.side,
    type: o.type,
    price: o.price,
    quantity: o.quantity,
  }));

  return JSON.stringify(
    {
      symbol: context.symbol,
      feedSource: context.feedSource,
      ticker: context.ticker,
      technicals: context.technicals,
      derivatives: context.derivatives,
      account: {
        availableBalance: context.accountSnapshot.account.availableBalance,
        totalEquity: context.accountSnapshot.account.totalEquity,
        marginRatio: context.accountSnapshot.account.marginRatio,
      },
      positions: posList,
      openOrders,
      copilotPreference: context.copilotPreference,
      choiceKind: context.choiceKind ?? null,
      recentConversation: context.recentMessages,
    },
    null,
    2,
  );
}

export class GeminiCopilotProvider implements CopilotProvider {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly generateContentFn: GeminiGenerateFn | null;
  private readonly generateContentStreamFn: GeminiGenerateStreamFn | null;

  constructor(options: GeminiCopilotProviderOptions) {
    this.apiKey = options.apiKey.trim();
    this.model = options.model;
    if (options.generateContent || options.generateContentStream) {
      this.generateContentFn = options.generateContent ?? null;
      this.generateContentStreamFn = options.generateContentStream ?? null;
    } else if (this.apiKey.length > 0) {
      const ai = new GoogleGenAI({ apiKey: this.apiKey });
      this.generateContentFn = (req) => ai.models.generateContent(req);
      this.generateContentStreamFn = (req) => ai.models.generateContentStream(req);
    } else {
      this.generateContentFn = null;
      this.generateContentStreamFn = null;
    }
  }

  getRuntimeSource(): 'GEMINI_LIVE' {
    return 'GEMINI_LIVE';
  }

  getModelName(): string {
    return this.model;
  }

  isConfigured(): boolean {
    return this.generateContentFn !== null || this.generateContentStreamFn !== null;
  }

  private async runStep1Analysis(
    req: GeminiContentRequest,
    symbol: string,
    hooks?: CopilotProviderHooks,
  ): Promise<{ analysisText: string; sources: CopilotSourceDto[] }> {
    if (this.generateContentStreamFn) {
      const stream = await this.generateContentStreamFn(req);
      const chunks: string[] = [];
      const sources: CopilotSourceDto[] = [];
      const seenUrls = new Set<string>();

      for await (const chunk of stream) {
        if (hooks?.signal?.aborted) {
          throw new Error('Request aborted');
        }
        const delta = chunk.text ?? '';
        if (delta.length > 0) {
          chunks.push(delta);
          hooks?.onTextDelta?.(delta);
        }
        for (const src of extractGroundingSources(chunk)) {
          if (!seenUrls.has(src.url) && sources.length < 6) {
            seenUrls.add(src.url);
            sources.push(src);
          }
        }
      }

      const combined = chunks.join('').trim();
      return {
        analysisText:
          combined || `${symbol} 실시간 데이터를 기준으로 분석을 완료했습니다.`,
        sources,
      };
    }

    if (!this.generateContentFn) {
      throw new AppError(
        503,
        'COPILOT_UNAVAILABLE',
        'GEMINI_API_KEY가 설정되지 않아 Gemini Live 모드를 사용할 수 없습니다.',
      );
    }

    const resp = await this.generateContentFn(req);
    const analysisText =
      resp.text?.trim() || `${symbol} 실시간 데이터를 기준으로 분석을 완료했습니다.`;
    hooks?.onTextDelta?.(analysisText);
    return {
      analysisText,
      sources: extractGroundingSources(resp),
    };
  }

  async analyzeAndPlan(
    context: CopilotAnalysisContext,
    hooks?: CopilotProviderHooks,
  ): Promise<CopilotProviderResult> {
    if (!this.isConfigured()) {
      throw new AppError(
        503,
        'COPILOT_UNAVAILABLE',
        'GEMINI_API_KEY가 설정되지 않아 Gemini Live 모드를 사용할 수 없습니다.',
      );
    }

    const contextJson = buildContextSummaryText(context);
    const useWebSearch = context.useWebSearch ?? true;
    const focusInstruction =
      context.step1FocusInstruction ??
      '위 데이터와 최신 웹 시황 검색 결과를 결합해 한국어로 핵심 분석 브리핑(5~8줄)을 작성하세요.';

    const step1Prompt = [
      `사용자 요청: ${context.prompt}`,
      `대상 심볼: ${context.symbol}`,
      '실시간 시장·계좌 컨텍스트:',
      contextJson,
      focusInstruction,
    ].join('\n\n');

    let analysisText: string;
    let sources: CopilotSourceDto[];
    try {
      const step1Result = await this.runStep1Analysis(
        {
          model: this.model,
          contents: step1Prompt,
          config: {
            systemInstruction: useWebSearch
              ? STEP1_WEB_SYSTEM_INSTRUCTION
              : STEP1_ACCOUNT_SYSTEM_INSTRUCTION,
            ...(useWebSearch ? { tools: [{ googleSearch: {} }] } : {}),
            ...(hooks?.signal ? { abortSignal: hooks.signal } : {}),
          },
        },
        context.symbol,
        hooks,
      );
      analysisText = step1Result.analysisText;
      sources = step1Result.sources;
    } catch (err) {
      if (hooks?.signal?.aborted) {
        throw err;
      }
      if (err instanceof AppError) {
        throw err;
      }
      throw new AppError(
        503,
        'COPILOT_UNAVAILABLE',
        'Gemini 시황 분석 요청에 실패했습니다. 잠시 후 다시 시도해 주세요.',
      );
    }

    hooks?.onStage?.('RISK_CALC', '구조화 매매 플랜 및 리스크 검증 중...');

    if (!this.generateContentFn) {
      return {
        content: analysisText,
        confidence: 'MEDIUM',
        sources,
        plan: {
          actionType: 'NO_TRADE',
          symbol: context.symbol,
          summary: `${context.symbol} 분석 브리핑`,
          reason: '구조화 플래너가 비활성화되어 분석 브리핑만 제공합니다.',
        },
      };
    }

    const step2Prompt = [
      `사용자 요청: ${context.prompt}`,
      `1단계 분석 브리핑:\n${analysisText}`,
      `실시간 시장·계좌·리스크 프리셋:\n${contextJson}`,
      '위 내용을 바탕으로 실행 가능한 JSON 매매 플랜을 반환하세요.',
    ].join('\n\n');

    let step2Response: GenerateContentResponse;
    try {
      step2Response = await this.generateContentFn({
        model: this.model,
        contents: step2Prompt,
        config: {
          systemInstruction: STEP2_SYSTEM_INSTRUCTION,
          responseMimeType: 'application/json',
          ...(hooks?.signal ? { abortSignal: hooks.signal } : {}),
        },
      });
    } catch (err) {
      if (hooks?.signal?.aborted) {
        throw err;
      }
      throw new AppError(
        503,
        'COPILOT_UNAVAILABLE',
        'Gemini 매매 플랜 생성에 실패했습니다. 잠시 후 다시 시도해 주세요.',
      );
    }

    const rawText = stripJsonFence(step2Response.text ?? '');
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      return {
        content: analysisText,
        confidence: 'LOW',
        sources,
        plan: {
          actionType: 'NO_TRADE',
          symbol: context.symbol,
          summary: '안전 폴백: 시황 브리핑만 제공',
          reason: '구조화 플랜 파싱에 실패해 주문 제안을 생략했습니다.',
        },
      };
    }

    const validated = rawCopilotPlanSchema.safeParse(parsedJson);
    if (!validated.success) {
      return {
        content: analysisText,
        confidence: 'LOW',
        sources,
        plan: {
          actionType: 'NO_TRADE',
          symbol: context.symbol,
          summary: '안전 폴백: 시황 브리핑만 제공',
          reason: '구조화 플랜 검증에 실패해 주문 제안을 생략했습니다.',
        },
      };
    }

    const data = validated.data;
    const plan: RawCopilotPlan = {
      actionType: data.actionType,
      symbol: data.symbol ?? context.symbol,
      summary: data.summary,
      reason: data.reason,
      ...(data.orderParams ? { orderParams: data.orderParams } : {}),
      ...(data.closeParams ? { closeParams: data.closeParams } : {}),
      ...(data.tpSlParams ? { tpSlParams: data.tpSlParams } : {}),
      ...(data.preferenceParams ? { preferenceParams: data.preferenceParams } : {}),
      ...(data.cancelOrderId ? { cancelOrderId: data.cancelOrderId } : {}),
    };

    return {
      content: analysisText,
      confidence: data.confidence,
      sources,
      plan,
    };
  }
}
