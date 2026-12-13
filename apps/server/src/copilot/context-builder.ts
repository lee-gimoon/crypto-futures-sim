import {
  summarizeTechnicalSnapshot,
  type CopilotChoiceKind,
  type CopilotMessageRole,
  type CopilotPreferenceDto,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import type { TradingEngine } from '../engine/trading-engine.js';
import type { MarketHub } from '../market/market-hub.js';
import type { BinanceDerivativesClient } from './derivatives-client.js';
import type { CopilotAnalysisContext } from './provider-types.js';

export interface CopilotContextBuilderDeps {
  marketHub: MarketHub;
  tradingEngine: TradingEngine;
  derivativesClient: BinanceDerivativesClient;
}

export class CopilotContextBuilder {
  private readonly marketHub: MarketHub;
  private readonly tradingEngine: TradingEngine;
  private readonly derivativesClient: BinanceDerivativesClient;

  constructor(deps: CopilotContextBuilderDeps) {
    this.marketHub = deps.marketHub;
    this.tradingEngine = deps.tradingEngine;
    this.derivativesClient = deps.derivativesClient;
  }

  async build(params: {
    userId: string;
    sessionId: string;
    prompt: string;
    symbol: SymbolCode;
    choiceKind?: CopilotChoiceKind;
    copilotPreference: CopilotPreferenceDto;
    recentMessages: Array<{ role: CopilotMessageRole; content: string }>;
    signal?: AbortSignal;
  }): Promise<CopilotAnalysisContext> {
    const {
      userId,
      sessionId,
      prompt,
      symbol,
      choiceKind,
      copilotPreference,
      recentMessages,
      signal,
    } = params;

    const [candles15m, candles1h, candles4h, derivatives, accountSnapshot, symbolPreferences] =
      await Promise.all([
        this.marketHub.getKlines(symbol, '15m', 60),
        this.marketHub.getKlines(symbol, '1h', 60),
        this.marketHub.getKlines(symbol, '4h', 60),
        this.derivativesClient.fetchMetrics(symbol, signal),
        this.tradingEngine.getAccountSnapshot(userId),
        this.tradingEngine.getPreferences(userId),
      ]);

    const ticker = this.marketHub.getTicker(symbol);
    const orderbook = this.marketHub.getOrderBook(symbol, 20);

    return {
      userId,
      sessionId,
      prompt,
      symbol,
      ...(choiceKind ? { choiceKind } : {}),
      feedSource: this.marketHub.getFeedSource(),
      ticker,
      orderbook,
      technicals: {
        tf15m: summarizeTechnicalSnapshot(candles15m, orderbook),
        tf1h: summarizeTechnicalSnapshot(candles1h, orderbook),
        tf4h: summarizeTechnicalSnapshot(candles4h, orderbook),
      },
      derivatives,
      accountSnapshot,
      symbolPreferences,
      copilotPreference,
      recentMessages: recentMessages.slice(-8),
    };
  }
}
