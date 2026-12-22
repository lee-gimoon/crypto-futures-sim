import type { GenerateContentResponse } from '@google/genai';
import { describe, expect, it, vi } from 'vitest';
import type {
  AccountSummaryDto,
  CopilotPreferenceDto,
  EnrichedPositionDto,
  MarketTickerDto,
  OrderBookDto,
  TechnicalSnapshotDto,
} from '@crypto-futures-sim/shared';
import { BinanceDerivativesClient } from '../copilot/derivatives-client.js';
import {
  GeminiCopilotProvider,
  extractGroundingSources,
} from '../copilot/gemini-provider.js';
import { evaluateProposalGuardrails } from '../copilot/guardrails.js';
import { classifyCopilotQueryIntent } from '../copilot/intent-router.js';
import { createCopilotProvider } from '../copilot/provider.js';
import type {
  CopilotAnalysisContext,
  RawCopilotPlan,
} from '../copilot/provider-types.js';
import { CopilotRateLimiter } from '../copilot/rate-limiter.js';
import {
  buildSymbolChoiceList,
  detectMentionedSymbols,
  resolveSymbolIntent,
} from '../copilot/symbol-intent.js';
import { AppError } from '../errors.js';

function makeAccount(
  overrides: Partial<AccountSummaryDto> = {},
): AccountSummaryDto {
  return {
    walletBalance: 10_000,
    initialBalance: 10_000,
    availableBalance: 10_000,
    totalEquity: 10_000,
    unrealizedPnl: 0,
    realizedPnl: 0,
    roiPercent: 0,
    isolatedUsed: 0,
    crossInitialMargin: 0,
    orderLockedMargin: 0,
    crossEquity: 10_000,
    totalCrossMM: 0,
    marginRatio: 0,
    resetCount: 0,
    ...overrides,
  };
}

function makePreference(
  overrides: Partial<CopilotPreferenceDto> = {},
): CopilotPreferenceDto {
  return {
    autoExecute: false,
    defaultMarginPercent: 10,
    maxMarginPercent: 25,
    maxLeverage: 20,
    defaultMarginMode: 'ISOLATED',
    requireStopLoss: true,
    defaultStopLossPercent: 3,
    defaultTakeProfitPercent: 6,
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeContext(
  overrides: {
    prompt?: string;
    markPrice?: number;
    preference?: Partial<CopilotPreferenceDto>;
    account?: Partial<AccountSummaryDto>;
    positions?: EnrichedPositionDto[];
  } = {},
): CopilotAnalysisContext {
  const markPrice = overrides.markPrice ?? 95_000;
  const ticker: MarketTickerDto = {
    symbol: 'BTCUSDT',
    lastPrice: markPrice,
    markPrice,
    indexPrice: markPrice,
    priceChange24h: 400,
    priceChangePercent24h: 0.42,
    high24h: markPrice * 1.02,
    low24h: markPrice * 0.98,
    volume24h: 20_000,
    quoteVolume24h: 20_000 * markPrice,
    fundingRate: 0.0001,
    nextFundingTime: Date.now() + 3_600_000,
    ts: Date.now(),
  };
  const orderbook: OrderBookDto = {
    symbol: 'BTCUSDT',
    bids: [[markPrice - 10, 10]],
    asks: [[markPrice + 10, 10]],
    ts: Date.now(),
  };
  const tech: TechnicalSnapshotDto = {
    lastClose: markPrice,
    ema9: markPrice + 50,
    ema21: markPrice - 50,
    emaTrend: 'BULLISH',
    rsi14: 58,
    rsiState: 'NEUTRAL',
    atr14: 450,
    atrPercent: 0.47,
    support: markPrice - 1_500,
    resistance: markPrice + 1_500,
    orderBookImbalance: 0.1,
    orderBookBias: 'BALANCED',
    candleCount: 60,
  };

  return {
    userId: 'u1',
    sessionId: 's1',
    prompt: overrides.prompt ?? 'BTC 롱 진입 분석해 줘',
    symbol: 'BTCUSDT',
    feedSource: 'SIMULATED_FALLBACK',
    ticker,
    orderbook,
    technicals: { tf15m: tech, tf1h: tech, tf4h: tech },
    derivatives: {
      symbol: 'BTCUSDT',
      openInterest: null,
      longShortAccountRatio: null,
      takerBuySellRatio: null,
      fetchedAt: Date.now(),
    },
    accountSnapshot: {
      account: makeAccount(overrides.account),
      positions: overrides.positions ?? [],
      openOrders: [],
    },
    symbolPreferences: [
      { symbol: 'BTCUSDT', leverage: 10, marginMode: 'ISOLATED' },
    ],
    copilotPreference: makePreference(overrides.preference),
    recentMessages: [],
  };
}

const existingLong: EnrichedPositionDto = {
  id: 'pos-1',
  symbol: 'BTCUSDT',
  side: 'LONG',
  marginMode: 'CROSS',
  leverage: 10,
  quantity: 0.1,
  entryPrice: 95_000,
  markPrice: 95_000,
  notional: 9_500,
  initialMargin: 950,
  isolatedMargin: 0,
  maintenanceMargin: 38,
  unrealizedPnl: 0,
  roePercent: 0,
  liquidationPrice: 0,
  marginRatio: 0.4,
  takeProfitPrice: null,
  stopLossPrice: null,
  openedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('copilot guardrails & helpers', () => {
  describe('evaluateProposalGuardrails', () => {
    it('auto-sizes quantity from defaultMarginPercent, applies default TP/SL, and computes margin/liquidation', () => {
      const ctx = makeContext({ preference: { autoExecute: true } });
      const raw: RawCopilotPlan = {
        actionType: 'PLACE_ORDER',
        symbol: 'BTCUSDT',
        summary: 'BTCUSDT 롱 시장가 진입',
        reason: '추세 상승',
        orderParams: { side: 'BUY', type: 'MARKET' },
      };

      const { proposal, choices } = evaluateProposalGuardrails(raw, ctx, 'HIGH');

      expect(choices).toEqual([]);
      expect(proposal.requiresConfirmation).toBe(false);
      expect(proposal.guardrailWarnings).toEqual([]);
      expect(proposal.orderParams).toBeDefined();
      expect(proposal.orderParams!.leverage).toBe(10);
      expect(proposal.orderParams!.marginMode).toBe('ISOLATED');
      // 10% of 10,000 = 1,000 margin * 10x / 95,000 = 0.10526 -> 0.105 BTC
      expect(proposal.orderParams!.quantity).toBe(0.105);
      // +6% TP = 100,700, -3% SL = 92,150
      expect(proposal.orderParams!.takeProfitPrice).toBe(100_700);
      expect(proposal.orderParams!.stopLossPrice).toBe(92_150);
      expect(proposal.estimatedMargin).toBeGreaterThan(990);
      expect(proposal.estimatedLiquidationPrice).toBeGreaterThan(80_000);
      expect(proposal.estimatedLiquidationPrice).toBeLessThan(95_000);
    });

    it('blocks auto-execute when leverage exceeds maxLeverage or margin exceeds maxMarginPercent', () => {
      const ctx = makeContext({
        preference: { autoExecute: true, maxLeverage: 20, maxMarginPercent: 25 },
      });
      const raw: RawCopilotPlan = {
        actionType: 'PLACE_ORDER',
        symbol: 'BTCUSDT',
        summary: '고배율 롱',
        reason: '공격적 진입',
        orderParams: {
          side: 'BUY',
          type: 'MARKET',
          leverage: 50,
          marginPercent: 40,
        },
      };

      const { proposal } = evaluateProposalGuardrails(raw, ctx, 'HIGH');
      expect(proposal.requiresConfirmation).toBe(true);
      expect(proposal.guardrailWarnings.length).toBeGreaterThanOrEqual(2);
      expect(proposal.guardrailWarnings.some((w) => w.includes('최대 한도(20x)'))).toBe(true);
      expect(proposal.guardrailWarnings.some((w) => w.includes('1회 최대 한도(25%'))).toBe(true);
    });

    it('blocks auto-execute on opposite-side position flip and corrects invalid AI TP/SL', () => {
      const ctx = makeContext({
        preference: { autoExecute: true, defaultMarginMode: 'CROSS' },
        positions: [existingLong],
      });
      const raw: RawCopilotPlan = {
        actionType: 'PLACE_ORDER',
        symbol: 'BTCUSDT',
        summary: '숏 반전 진입',
        reason: '추세 전환',
        orderParams: {
          side: 'SELL',
          type: 'MARKET',
          quantity: 0.2,
          // Deliberately inverted TP/SL for SHORT (TP above ref, SL below ref)
          takeProfitPrice: 99_000,
          stopLossPrice: 90_000,
        },
      };

      const { proposal } = evaluateProposalGuardrails(raw, ctx, 'HIGH');
      expect(proposal.requiresConfirmation).toBe(true);
      expect(proposal.guardrailWarnings.some((w) => w.includes('반전 진입'))).toBe(true);
      expect(proposal.guardrailWarnings.some((w) => w.includes('익절가(TP)'))).toBe(true);
      expect(proposal.guardrailWarnings.some((w) => w.includes('손절가(SL)'))).toBe(true);
      expect(proposal.orderParams!.takeProfitPrice).toBeLessThan(95_000);
      expect(proposal.orderParams!.stopLossPrice).toBeGreaterThan(95_000);
    });

    it('holds auto-execute and attaches 3 choices when confidence is LOW', () => {
      const ctx = makeContext({ preference: { autoExecute: true } });
      const raw: RawCopilotPlan = {
        actionType: 'PLACE_ORDER',
        symbol: 'BTCUSDT',
        summary: '혼조 장세 진입 보류',
        reason: '지표 충돌',
        orderParams: { side: 'BUY', type: 'MARKET' },
      };

      const { proposal, choices } = evaluateProposalGuardrails(raw, ctx, 'LOW');
      expect(proposal.requiresConfirmation).toBe(true);
      expect(choices).toHaveLength(3);
      expect(choices.map((c) => c.kind)).toEqual([
        'LOW_CONFIDENCE_HOLD',
        'LOW_CONFIDENCE_LIMIT',
        'LOW_CONFIDENCE_SMALL_MARKET',
      ]);
    });

    it('keeps or restores the stop loss on UPDATE_TPSL only while it is required', () => {
      const clearSl: RawCopilotPlan = {
        actionType: 'UPDATE_TPSL',
        symbol: 'BTCUSDT',
        summary: '익절만 유지',
        reason: '요청',
        tpSlParams: { takeProfitPrice: 101_000, stopLossPrice: null },
      };
      const evaluate = (requireStopLoss: boolean, stopLossPrice: number | null) =>
        evaluateProposalGuardrails(
          clearSl,
          makeContext({
            preference: { requireStopLoss },
            positions: [{ ...existingLong, stopLossPrice }],
          }),
          'HIGH',
        ).proposal;

      expect(evaluate(true, 92_000).tpSlParams).toEqual({
        takeProfitPrice: 101_000,
        stopLossPrice: 92_000,
      });
      // No usable stop loss on the position: fall back to the default 3%
      expect(evaluate(true, null).tpSlParams?.stopLossPrice).toBe(92_150);
      expect(evaluate(true, 96_000).tpSlParams?.stopLossPrice).toBe(92_150);
      expect(evaluate(true, 92_000).guardrailWarnings).toHaveLength(1);

      expect(evaluate(false, 92_000).tpSlParams?.stopLossPrice).toBeNull();
      expect(evaluate(false, 92_000).guardrailWarnings).toEqual([]);
    });

    it('handles NO_TRADE, UPDATE_PREFERENCE leverage guard, UPDATE_TPSL validation, and CLOSE_POSITION clamping', () => {
      const ctx = makeContext({
        preference: { autoExecute: true, maxLeverage: 20 },
      });

      const noTrade = evaluateProposalGuardrails(
        {
          actionType: 'NO_TRADE',
          symbol: 'BTCUSDT',
          summary: '브리핑',
          reason: '관망',
        },
        ctx,
        'MEDIUM',
      );
      expect(noTrade.proposal.requiresConfirmation).toBe(false);

      const prefWarn = evaluateProposalGuardrails(
        {
          actionType: 'UPDATE_PREFERENCE',
          symbol: 'BTCUSDT',
          summary: '레버리지 50x',
          reason: '요청',
          preferenceParams: { leverage: 50 },
        },
        ctx,
        'HIGH',
      );
      expect(prefWarn.proposal.requiresConfirmation).toBe(true);
      expect(prefWarn.proposal.guardrailWarnings).toHaveLength(1);

      const closeClamped = evaluateProposalGuardrails(
        {
          actionType: 'CLOSE_POSITION',
          symbol: 'BTCUSDT',
          summary: '부분 청산',
          reason: '요청',
          closeParams: { quantity: 0.05 },
        },
        ctx,
        'LOW',
      );
      expect(closeClamped.proposal.requiresConfirmation).toBe(true);
      expect(closeClamped.proposal.closeParams?.quantity).toBe(0.05);
    });
  });

  describe('symbol-intent', () => {
    it('detects Korean and English symbol keywords and prompts choice when ambiguous or missing', () => {
      expect(detectMentionedSymbols('비트코인 롱 분석해 줘')).toEqual(['BTCUSDT']);
      expect(detectMentionedSymbols('이더리움 숏 어때?')).toEqual(['ETHUSDT']);
      expect(detectMentionedSymbols('솔라나 지정가 매수')).toEqual(['SOLUSDT']);
      expect(detectMentionedSymbols('BTC랑 ETH 비교해 줘')).toEqual([
        'BTCUSDT',
        'ETHUSDT',
      ]);

      expect(
        resolveSymbolIntent({
          content: '지금 롱 들어가도 될까?',
          sessionActiveSymbol: null,
        }),
      ).toEqual({ resolvedSymbol: null, needsSymbolChoice: true });

      expect(
        resolveSymbolIntent({
          content: '뭐 살지 골라줘',
          sessionActiveSymbol: 'BTCUSDT',
        }),
      ).toEqual({ resolvedSymbol: null, needsSymbolChoice: true });

      expect(
        resolveSymbolIntent({
          content: '익절가 올려줘',
          sessionActiveSymbol: 'ETHUSDT',
        }),
      ).toEqual({ resolvedSymbol: 'ETHUSDT', needsSymbolChoice: false });

      expect(
        resolveSymbolIntent({
          content: '진행해 줘',
          selectedSymbol: 'SOLUSDT',
          sessionActiveSymbol: null,
        }),
      ).toEqual({ resolvedSymbol: 'SOLUSDT', needsSymbolChoice: false });

      expect(buildSymbolChoiceList().map((c) => c.symbol)).toEqual([
        'BTCUSDT',
        'ETHUSDT',
        'SOLUSDT',
      ]);
    });
  });

  describe('BinanceDerivativesClient', () => {
    it('skips network in mock mode and caches / handles failures in auto mode', async () => {
      const fetchMock = vi.fn<typeof fetch>();
      const mockClient = new BinanceDerivativesClient({
        mode: 'mock',
        fetchImpl: fetchMock,
      });
      const mockMetrics = await mockClient.fetchMetrics('BTCUSDT');
      expect(mockMetrics.openInterest).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();

      fetchMock
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ openInterest: '12345.6' }), {
            status: 200,
          }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify([{ longShortRatio: '1.42' }]), {
            status: 200,
          }),
        )
        .mockResolvedValueOnce(new Response('error', { status: 500 }));

      const liveClient = new BinanceDerivativesClient({
        mode: 'auto',
        fetchImpl: fetchMock,
        ttlMs: 30_000,
      });
      const first = await liveClient.fetchMetrics('BTCUSDT');
      expect(first.openInterest).toBe(12345.6);
      expect(first.longShortAccountRatio).toBe(1.42);
      expect(first.takerBuySellRatio).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(3);

      // Cached second call does not invoke fetch again
      const second = await liveClient.fetchMetrics('BTCUSDT');
      expect(second).toEqual(first);
      expect(fetchMock).toHaveBeenCalledTimes(3);

      liveClient.clearCache();
    });
  });

  describe('CopilotRateLimiter', () => {
    it('enforces per-minute and UTC daily limits and resets after windows expire', () => {
      const limiter = new CopilotRateLimiter({ minuteLimit: 2, dailyLimit: 3 });
      const t0 = Date.UTC(2026, 0, 1, 10, 0, 0);

      expect(limiter.consume('u1', t0).minuteRemaining).toBe(1);
      expect(limiter.consume('u1', t0 + 1000).minuteRemaining).toBe(0);

      expect(() => limiter.consume('u1', t0 + 2000)).toThrow(AppError);

      // After 61s minute window resets, 3rd call hits daily quota
      expect(limiter.consume('u1', t0 + 61_000).dailyRemaining).toBe(0);
      expect(() => limiter.consume('u1', t0 + 122_000)).toThrow(AppError);

      // Next UTC day resets daily counter
      const nextDay = Date.UTC(2026, 0, 2, 0, 0, 1);
      expect(limiter.getStatus('u1', nextDay).dailyRemaining).toBe(3);

      limiter.reset('u1');
      limiter.reset();
    });
  });

  describe('GeminiCopilotProvider & factory', () => {
    it('throws 503 COPILOT_UNAVAILABLE when unconfigured in live mode', async () => {
      const provider = createCopilotProvider({
        copilotMode: 'live',
        marketMode: 'auto',
        geminiApiKey: '',
        geminiModel: 'gemini-2.5-flash',
      });
      expect(provider.getRuntimeSource()).toBe('GEMINI_LIVE');
      await expect(provider.analyzeAndPlan(makeContext())).rejects.toMatchObject({
        statusCode: 503,
        code: 'COPILOT_UNAVAILABLE',
      });
    });

    it('falls back to mock provider in auto mode when marketMode=mock or key missing', () => {
      const p1 = createCopilotProvider({
        copilotMode: 'auto',
        marketMode: 'mock',
        geminiApiKey: 'valid-key',
        geminiModel: 'gemini-2.5-flash',
      });
      expect(p1.getRuntimeSource()).toBe('MOCK_COPILOT');

      const p2 = createCopilotProvider({
        copilotMode: 'auto',
        marketMode: 'auto',
        geminiApiKey: '',
        geminiModel: 'gemini-2.5-flash',
      });
      expect(p2.getRuntimeSource()).toBe('MOCK_COPILOT');

      const p3 = createCopilotProvider({
        copilotMode: 'mock',
        marketMode: 'live',
        geminiApiKey: 'valid-key',
        geminiModel: 'gemini-2.5-flash',
      });
      expect(p3.getRuntimeSource()).toBe('MOCK_COPILOT');
    });

    it('runs 2-step Gemini pipeline, filters grounding URLs, and safely falls back on bad JSON', async () => {
      const step1Resp = {
        text: 'BTC 상승 모멘텀이 우세합니다.',
        candidates: [
          {
            groundingMetadata: {
              groundingChunks: [
                { web: { uri: 'https://example.com/btc', title: 'BTC News' } },
                { web: { uri: 'https://example.com/btc', title: 'Duplicate' } },
                { web: { uri: 'javascript:alert(1)', title: 'Unsafe' } },
                { web: { uri: 'not-a-url', title: 'Bad' } },
              ],
            },
          },
        ],
      } as unknown as GenerateContentResponse;

      expect(extractGroundingSources(step1Resp)).toEqual([
        { title: 'BTC News', url: 'https://example.com/btc' },
      ]);

      const generateMock = vi
        .fn()
        .mockResolvedValueOnce(step1Resp)
        .mockResolvedValueOnce({
          text: JSON.stringify({
            confidence: 'HIGH',
            actionType: 'PLACE_ORDER',
            symbol: 'BTCUSDT',
            summary: 'BTC 롱 진입',
            reason: '정배열 및 긍정 시황',
            orderParams: { side: 'BUY', type: 'MARKET', leverage: 10 },
          }),
        } as unknown as GenerateContentResponse);

      const provider = new GeminiCopilotProvider({
        apiKey: 'fake-key',
        model: 'gemini-2.5-flash',
        generateContent: generateMock,
      });

      const res = await provider.analyzeAndPlan(makeContext());
      expect(res.confidence).toBe('HIGH');
      expect(res.sources).toHaveLength(1);
      expect(res.plan.actionType).toBe('PLACE_ORDER');
      expect(generateMock).toHaveBeenCalledTimes(2);

      // Invalid JSON in Step 2 falls back safely to NO_TRADE + LOW
      const badJsonProvider = new GeminiCopilotProvider({
        apiKey: 'fake-key',
        model: 'gemini-2.5-flash',
        generateContent: vi
          .fn()
          .mockResolvedValueOnce(step1Resp)
          .mockResolvedValueOnce({ text: 'not json at all' } as unknown as GenerateContentResponse),
      });
      const fallbackRes = await badJsonProvider.analyzeAndPlan(makeContext());
      expect(fallbackRes.confidence).toBe('LOW');
      expect(fallbackRes.plan.actionType).toBe('NO_TRADE');
    });

    it('classifies query intents to skip web search on account/position requests and customize stage labels', () => {
      const settingPlan = classifyCopilotQueryIntent('BTC 레버리지 15x로 변경해 줘');
      expect(settingPlan.intent).toBe('ACCOUNT_SETTING');
      expect(settingPlan.useWebSearch).toBe(false);
      expect(settingPlan.useDerivatives).toBe(false);
      expect(settingPlan.analysisStageLabel('BTCUSDT')).toContain('레버리지');

      const positionPlan = classifyCopilotQueryIntent(
        'BTC 내 포지션 리스크 점검하고 익절·손절가 제안해 줘',
      );
      expect(positionPlan.intent).toBe('POSITION_MANAGE');
      expect(positionPlan.useWebSearch).toBe(false);
      expect(positionPlan.analysisStageLabel('BTCUSDT')).toContain('포지션 리스크');

      const strategyPlan = classifyCopilotQueryIntent(
        'BTC 단기 롱·숏 진입 타점과 TP/SL 전략 제안해 줘',
      );
      expect(strategyPlan.intent).toBe('TRADE_STRATEGY');
      expect(strategyPlan.useWebSearch).toBe(true);
      expect(strategyPlan.analysisStageLabel('BTCUSDT')).toContain('진입 타점');

      const derivPlan = classifyCopilotQueryIntent(
        'BTC 펀딩비·미결제약정·호가 수급 분석해 줘',
      );
      expect(derivPlan.intent).toBe('MARKET_BRIEFING');
      expect(derivPlan.useWebSearch).toBe(true);
      expect(derivPlan.analysisStageLabel('BTCUSDT')).toContain('펀딩비');
    });

    it('streams Step 1 text deltas via generateContentStream and omits Google Search tools when useWebSearch is false', async () => {
      async function* mockStream(): AsyncIterable<GenerateContentResponse> {
        yield { text: '첫 번째 청크. ' } as unknown as GenerateContentResponse;
        yield {
          text: '두 번째 청크.',
          candidates: [
            {
              groundingMetadata: {
                groundingChunks: [
                  { web: { uri: 'https://example.com/live', title: 'Live Brief' } },
                ],
              },
            },
          ],
        } as unknown as GenerateContentResponse;
      }

      const streamMock = vi.fn().mockImplementation(async () => mockStream());
      const step2Mock = vi.fn().mockResolvedValue({
        text: JSON.stringify({
          confidence: 'HIGH',
          actionType: 'UPDATE_PREFERENCE',
          symbol: 'BTCUSDT',
          summary: 'BTCUSDT 15x 변경',
          reason: '계좌 한도 내 변경 가능',
          preferenceParams: { leverage: 15 },
        }),
      } as unknown as GenerateContentResponse);

      const provider = new GeminiCopilotProvider({
        apiKey: 'fake-key',
        model: 'gemini-2.5-flash',
        generateContent: step2Mock,
        generateContentStream: streamMock,
      });

      const deltas: string[] = [];
      const ctx = {
        ...makeContext({ prompt: 'BTC 레버리지 15x로 변경해 줘' }),
        queryIntent: 'ACCOUNT_SETTING' as const,
        useWebSearch: false,
      };

      const res = await provider.analyzeAndPlan(ctx, {
        onTextDelta: (d) => deltas.push(d),
      });

      expect(deltas).toEqual(['첫 번째 청크. ', '두 번째 청크.']);
      expect(res.content).toBe('첫 번째 청크. 두 번째 청크.');
      expect(res.sources).toEqual([
        { title: 'Live Brief', url: 'https://example.com/live' },
      ]);
      // Ensure googleSearch tool was NOT passed when useWebSearch is false
      const firstCallReq = streamMock.mock.calls[0]?.[0] as {
        config?: { tools?: unknown };
      };
      expect(firstCallReq.config?.tools).toBeUndefined();
    });
  });
});
