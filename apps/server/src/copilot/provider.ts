import type { CopilotMode } from '@crypto-futures-sim/shared';
import type { MarketMode } from '../market/market-hub.js';
import { GeminiCopilotProvider } from './gemini-provider.js';
import { MockCopilotProvider } from './mock-provider.js';
import type { CopilotProvider } from './provider-types.js';

export interface CreateCopilotProviderOptions {
  copilotMode: CopilotMode;
  marketMode: MarketMode;
  geminiApiKey: string;
  geminiModel: string;
}

export function createCopilotProvider(
  options: CreateCopilotProviderOptions,
): CopilotProvider {
  const apiKey = options.geminiApiKey.trim();

  if (options.copilotMode === 'mock') {
    return new MockCopilotProvider('mock-copilot-v1');
  }

  if (options.copilotMode === 'live') {
    return new GeminiCopilotProvider({
      apiKey,
      model: options.geminiModel,
    });
  }

  // auto mode: fall back to deterministic mock when MARKET_MODE=mock or API key missing
  if (options.marketMode === 'mock' || apiKey.length === 0) {
    return new MockCopilotProvider('mock-copilot-v1');
  }

  return new GeminiCopilotProvider({
    apiKey,
    model: options.geminiModel,
  });
}

export type {
  CopilotAnalysisContext,
  CopilotProvider,
  CopilotProviderHooks,
  CopilotProviderResult,
  RawCopilotPlan,
} from './provider-types.js';
export { GeminiCopilotProvider } from './gemini-provider.js';
export { MockCopilotProvider } from './mock-provider.js';
