import { z } from 'zod';
import {
  copilotActionTypeSchema,
  copilotConfidenceSchema,
  marginModeSchema,
  orderSideSchema,
  orderTypeSchema,
  symbolSchema,
  type CopilotActionType,
  type CopilotChoiceKind,
  type CopilotConfidence,
  type CopilotMessageRole,
  type CopilotPreferenceDto,
  type CopilotQueryIntent,
  type CopilotRuntimeSource,
  type CopilotSourceDto,
  type CopilotStage,
  type FeedSource,
  type MarginMode,
  type MarketTickerDto,
  type OrderBookDto,
  type OrderSide,
  type SymbolCode,
  type SymbolPreferenceDto,
  type TechnicalSnapshotDto,
} from '@crypto-futures-sim/shared';
import type { AccountSnapshotPayload } from '../engine/mappers.js';
import type { DerivativesMetricsDto } from './derivatives-client.js';

export interface CopilotAnalysisContext {
  userId: string;
  sessionId: string;
  prompt: string;
  symbol: SymbolCode;
  choiceKind?: CopilotChoiceKind;
  queryIntent?: CopilotQueryIntent;
  useWebSearch?: boolean;
  step1FocusInstruction?: string;
  feedSource: FeedSource;
  ticker: MarketTickerDto;
  orderbook: OrderBookDto;
  technicals: {
    tf15m: TechnicalSnapshotDto;
    tf1h: TechnicalSnapshotDto;
    tf4h: TechnicalSnapshotDto;
  };
  derivatives: DerivativesMetricsDto;
  accountSnapshot: AccountSnapshotPayload;
  symbolPreferences: SymbolPreferenceDto[];
  copilotPreference: CopilotPreferenceDto;
  recentMessages: Array<{ role: CopilotMessageRole; content: string }>;
}

export interface RawOrderPlan {
  side: OrderSide;
  type: 'MARKET' | 'LIMIT';
  marginMode?: MarginMode;
  leverage?: number;
  quantity?: number;
  marginPercent?: number;
  price?: number;
  takeProfitPrice?: number | null;
  stopLossPrice?: number | null;
  reduceOnly?: boolean;
}

export interface RawCopilotPlan {
  actionType: CopilotActionType;
  symbol: SymbolCode;
  summary: string;
  reason: string;
  orderParams?: RawOrderPlan;
  closeParams?: { quantity?: number };
  tpSlParams?: { takeProfitPrice: number | null; stopLossPrice: number | null };
  preferenceParams?: { leverage?: number; marginMode?: MarginMode };
  cancelOrderId?: string;
}

export interface CopilotProviderResult {
  content: string;
  confidence: CopilotConfidence;
  sources: CopilotSourceDto[];
  plan: RawCopilotPlan;
}

export interface CopilotProviderHooks {
  onStage?: (stage: CopilotStage, label: string) => void;
  onTextDelta?: (delta: string) => void;
  signal?: AbortSignal;
}

export interface CopilotProvider {
  getRuntimeSource(): CopilotRuntimeSource;
  getModelName(): string;
  analyzeAndPlan(
    context: CopilotAnalysisContext,
    hooks?: CopilotProviderHooks,
  ): Promise<CopilotProviderResult>;
}

export const rawCopilotPlanSchema = z.object({
  confidence: copilotConfidenceSchema.default('MEDIUM'),
  actionType: copilotActionTypeSchema.default('NO_TRADE'),
  symbol: symbolSchema.optional(),
  summary: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(600),
  orderParams: z
    .object({
      side: orderSideSchema,
      type: orderTypeSchema.default('MARKET'),
      marginMode: marginModeSchema.optional(),
      leverage: z.number().int().min(1).max(100).optional(),
      quantity: z.number().positive().optional(),
      marginPercent: z.number().positive().max(100).optional(),
      price: z.number().positive().optional(),
      takeProfitPrice: z.number().positive().nullable().optional(),
      stopLossPrice: z.number().positive().nullable().optional(),
      reduceOnly: z.boolean().optional(),
    })
    .optional(),
  closeParams: z
    .object({
      quantity: z.number().positive().optional(),
    })
    .optional(),
  tpSlParams: z
    .object({
      takeProfitPrice: z.number().positive().nullable(),
      stopLossPrice: z.number().positive().nullable(),
    })
    .optional(),
  preferenceParams: z
    .object({
      leverage: z.number().int().min(1).max(100).optional(),
      marginMode: marginModeSchema.optional(),
    })
    .optional(),
  cancelOrderId: z.string().min(1).optional(),
});
