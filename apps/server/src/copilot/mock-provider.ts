import {
  SYMBOL_SPECS,
  roundPrice,
  roundQuantity,
  type CopilotConfidence,
  type CopilotSourceDto,
  type MarginMode,
  type OrderSide,
  type PositionSide,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import type {
  CopilotAnalysisContext,
  CopilotProvider,
  CopilotProviderHooks,
  CopilotProviderResult,
  RawCopilotPlan,
} from './provider-types.js';

function parseLeverage(text: string): number | undefined {
  const match = /(\d{1,3})\s*(?:x|배)/i.exec(text);
  if (!match?.[1]) return undefined;
  const val = Number(match[1]);
  return Number.isInteger(val) && val >= 1 && val <= 100 ? val : undefined;
}

function parseMarginMode(text: string): MarginMode | undefined {
  if (/교차|\bcross\b/i.test(text)) return 'CROSS';
  if (/격리|\bisolated\b/i.test(text)) return 'ISOLATED';
  return undefined;
}

function parseMarginPercent(text: string): number | undefined {
  const tagged = /(?:비중|증거금|시드|잔고)[^\d]{0,8}(\d{1,2})\s*%/i.exec(text);
  if (tagged?.[1]) {
    const val = Number(tagged[1]);
    return val >= 1 && val <= 100 ? val : undefined;
  }
  const plain = /(\d{1,2})\s*%/.exec(text);
  if (plain?.[1]) {
    const val = Number(plain[1]);
    return val >= 1 && val <= 100 ? val : undefined;
  }
  return undefined;
}

function parseExplicitNumber(regex: RegExp, text: string): number | undefined {
  const match = regex.exec(text);
  if (!match?.[1]) return undefined;
  const cleaned = Number(match[1].replace(/,/g, ''));
  return Number.isFinite(cleaned) && cleaned > 0 ? cleaned : undefined;
}

function buildMockSources(symbol: SymbolCode): CopilotSourceDto[] {
  const base = SYMBOL_SPECS[symbol].baseAsset.toLowerCase();
  return [
    {
      title: `Binance Futures ${symbol} 실시간 마켓 & 펀딩비 대시보드`,
      url: `https://www.binance.com/en/futures/${symbol}`,
    },
    {
      title: `CoinDesk ${SYMBOL_SPECS[symbol].displayName} (${base.toUpperCase()}) 선물 시장 브리핑`,
      url: `https://www.coindesk.com/price/${base}`,
    },
  ];
}

function formatMarketSummary(context: CopilotAnalysisContext): string {
  const { symbol, ticker, technicals } = context;
  const tf = technicals.tf15m;
  const trendLabel =
    tf.emaTrend === 'BULLISH'
      ? '상승 정배열 (EMA9 > EMA21)'
      : tf.emaTrend === 'BEARISH'
        ? '하락 역배열 (EMA9 < EMA21)'
        : '중립 횡보';
  const rsiText = tf.rsi14 !== null ? `${tf.rsi14.toFixed(1)} (${tf.rsiState})` : '데이터 부족';
  const fundingPct = (ticker.fundingRate * 100).toFixed(4);
  return [
    `[${symbol} 시황 분석] 현재 마크가 ${ticker.markPrice} USDT (24h ${ticker.priceChangePercent24h >= 0 ? '+' : ''}${ticker.priceChangePercent24h.toFixed(2)}%)`,
    `• 15m 기술지표: ${trendLabel}, RSI(14) ${rsiText}, 호가 편향 ${tf.orderBookBias}`,
    `• 펀딩비: ${fundingPct}%` +
      (tf.support !== null && tf.resistance !== null
        ? `, 단기 지지 ${tf.support} / 저항 ${tf.resistance}`
        : ''),
  ].join('\n');
}

function detectDirectionInText(text: string): OrderSide | null {
  const hasShort = /숏|매도|\bshort\b|\bsell\b/i.test(text);
  const hasLong = /롱|매수|\blong\b|\bbuy\b/i.test(text);
  if (hasShort && !hasLong) return 'SELL';
  if (hasLong && !hasShort) return 'BUY';
  return null;
}

function inferDirection(context: CopilotAnalysisContext): OrderSide {
  const fromPrompt = detectDirectionInText(context.prompt);
  if (fromPrompt) return fromPrompt;

  for (let i = context.recentMessages.length - 1; i >= 0; i -= 1) {
    const msg = context.recentMessages[i];
    if (!msg) continue;
    const fromHistory = detectDirectionInText(msg.content);
    if (fromHistory) return fromHistory;
  }

  return context.technicals.tf15m.emaTrend === 'BEARISH' ? 'SELL' : 'BUY';
}

function emitMockTextStream(
  content: string,
  hooks?: CopilotProviderHooks,
): void {
  if (!hooks?.onTextDelta || content.length === 0) return;
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const chunk = i < lines.length - 1 ? `${lines[i]}\n` : (lines[i] ?? '');
    if (chunk.length > 0) {
      hooks.onTextDelta(chunk);
    }
  }
}

export class MockCopilotProvider implements CopilotProvider {
  private readonly modelName: string;

  constructor(modelName = 'mock-copilot-v1') {
    this.modelName = modelName;
  }

  getRuntimeSource(): 'MOCK_COPILOT' {
    return 'MOCK_COPILOT';
  }

  getModelName(): string {
    return this.modelName;
  }

  async analyzeAndPlan(
    context: CopilotAnalysisContext,
    hooks?: CopilotProviderHooks,
  ): Promise<CopilotProviderResult> {
    const result = this.computePlan(context, hooks);
    emitMockTextStream(result.content, hooks);
    return result;
  }

  private computePlan(
    context: CopilotAnalysisContext,
    hooks?: CopilotProviderHooks,
  ): CopilotProviderResult {
    if (hooks?.signal?.aborted) {
      throw new Error('Request aborted');
    }

    const { symbol, prompt, ticker, technicals, accountSnapshot, copilotPreference } =
      context;
    const markPrice = roundPrice(symbol, ticker.markPrice);
    const existingPos =
      accountSnapshot.positions.find((p) => p.symbol === symbol) ?? null;
    const sources = context.useWebSearch === false ? [] : buildMockSources(symbol);
    const baseSummary = formatMarketSummary(context);

    // 1. Follow-up from LOW confidence choices
    if (context.choiceKind === 'LOW_CONFIDENCE_LIMIT') {
      const side = inferDirection(context);
      const tf = technicals.tf15m;
      const limitCandidate =
        side === 'BUY'
          ? tf.support !== null && tf.support < markPrice
            ? tf.support
            : markPrice * 0.99
          : tf.resistance !== null && tf.resistance > markPrice
            ? tf.resistance
            : markPrice * 1.01;
      const limitPrice = roundPrice(symbol, limitCandidate);
      const sideKo = side === 'BUY' ? '롱(매수)' : '숏(매도)';
      return {
        content: `${baseSummary}\n\n요청하신 조건부 지정가(${limitPrice} USDT)로 ${symbol} ${sideKo} 진입 플랜을 준비했습니다.`,
        confidence: 'MEDIUM',
        sources,
        plan: {
          actionType: 'PLACE_ORDER',
          symbol,
          summary: `${symbol} ${sideKo} 조건부 지정가(${limitPrice}) 진입`,
          reason: '확신도 낮음 구간에서 지지·저항 부근 조건부 지정가로 보수적 진입을 제안합니다.',
          orderParams: {
            side,
            type: 'LIMIT',
            price: limitPrice,
          },
        },
      };
    }

    if (context.choiceKind === 'LOW_CONFIDENCE_SMALL_MARKET') {
      const side = inferDirection(context);
      const halfPct = Math.max(1, copilotPreference.defaultMarginPercent / 2);
      const sideKo = side === 'BUY' ? '롱(매수)' : '숏(매도)';
      return {
        content: `${baseSummary}\n\n리스크를 줄이기 위해 기본 비중의 절반(${halfPct}%)으로 ${symbol} ${sideKo} 소액 시장가 진입 플랜을 준비했습니다.`,
        confidence: 'MEDIUM',
        sources,
        plan: {
          actionType: 'PLACE_ORDER',
          symbol,
          summary: `${symbol} ${sideKo} 소액(${halfPct}%) 시장가 진입`,
          reason: '변동성·신호 충돌 구간에서 절반 비중 소액으로 분할 진입합니다.',
          orderParams: {
            side,
            type: 'MARKET',
            marginPercent: halfPct,
          },
        },
      };
    }

    // 2. Cancel orders
    if (/전체\s*취소|모든\s*주문\s*취소|미체결\s*전체|주문\s*모두\s*취소|cancel\s*all/i.test(prompt)) {
      return {
        content: `${baseSummary}\n\n${symbol} 미체결 주문을 일괄 취소하도록 플랜을 준비했습니다.`,
        confidence: 'HIGH',
        sources,
        plan: {
          actionType: 'CANCEL_ALL_ORDERS',
          symbol,
          summary: `${symbol} 미체결 주문 전체 취소`,
          reason: '사용자 요청에 따라 해당 심볼의 미체결 주문을 모두 취소합니다.',
        },
      };
    }

    if (/주문\s*취소|미체결\s*취소|지정가\s*취소|cancel\s*order/i.test(prompt)) {
      const symbolOrders = accountSnapshot.openOrders.filter((o) => o.symbol === symbol);
      const targetOrder =
        symbolOrders.find((o) => o.type === 'LIMIT') ??
        symbolOrders[0] ??
        accountSnapshot.openOrders[0];
      if (!targetOrder) {
        return {
          content: `${baseSummary}\n\n현재 취소할 미체결 주문이 없습니다.`,
          confidence: 'HIGH',
          sources,
          plan: {
            actionType: 'NO_TRADE',
            symbol,
            summary: '취소할 미체결 주문 없음',
            reason: '보유 중인 미체결 주문이 없어 별도 작업을 수행하지 않습니다.',
          },
        };
      }
      return {
        content: `${baseSummary}\n\n${targetOrder.symbol} 미체결 주문(${targetOrder.id.slice(0, 8)}) 취소를 준비했습니다.`,
        confidence: 'HIGH',
        sources,
        plan: {
          actionType: 'CANCEL_ORDER',
          symbol: targetOrder.symbol,
          summary: `${targetOrder.symbol} 미체결 주문 취소`,
          reason: '선택된 미체결 지정가 주문을 취소합니다.',
          cancelOrderId: targetOrder.id,
        },
      };
    }

    // 3. Close position
    if (/청산|포지션\s*(정리|종료)|close\s*position|반절\s*청산|부분\s*청산/i.test(prompt)) {
      if (!existingPos) {
        return {
          content: `${baseSummary}\n\n현재 보유 중인 ${symbol} 포지션이 없어 청산을 진행할 수 없습니다.`,
          confidence: 'HIGH',
          sources,
          plan: {
            actionType: 'NO_TRADE',
            symbol,
            summary: `${symbol} 보유 포지션 없음`,
            reason: '청산 대상 포지션이 존재하지 않습니다.',
          },
        };
      }
      const isHalf = /반절|절반|50\s*%/i.test(prompt);
      const pctMatch = /(\d{1,2})\s*%/.exec(prompt);
      const partialRatio = isHalf
        ? 0.5
        : pctMatch?.[1]
          ? Math.min(0.99, Math.max(0.1, Number(pctMatch[1]) / 100))
          : undefined;
      const closeQty =
        partialRatio !== undefined
          ? Math.max(
              SYMBOL_SPECS[symbol].minQty,
              roundQuantity(symbol, existingPos.quantity * partialRatio),
            )
          : undefined;

      return {
        content: `${baseSummary}\n\n보유 중인 ${symbol} ${existingPos.side} 포지션(${existingPos.quantity})에 대해 ${closeQty !== undefined ? `부분 청산(${closeQty})` : '전량 청산'} 플랜을 준비했습니다.`,
        confidence: 'HIGH',
        sources,
        plan: {
          actionType: 'CLOSE_POSITION',
          symbol,
          summary: `${symbol} ${existingPos.side} 포지션 ${closeQty !== undefined ? `${closeQty} 부분 청산` : '전량 청산'}`,
          reason: '사용자 청산 요청에 따라 시장가 청산을 실행합니다.',
          closeParams: closeQty !== undefined ? { quantity: closeQty } : {},
        },
      };
    }

    const hasEntryKeyword = /롱|숏|매수|매도|진입|들어가|\blong\b|\bshort\b|\bbuy\b|\bsell\b/i.test(
      prompt,
    );

    // 4. Update TP/SL (without new entry)
    if (!hasEntryKeyword && /tp\/?sl|익절|손절|스탑로스|테이크프로핏/i.test(prompt)) {
      if (!existingPos) {
        return {
          content: `${baseSummary}\n\nTP/SL을 수정할 ${symbol} 보유 포지션이 없습니다.`,
          confidence: 'HIGH',
          sources,
          plan: {
            actionType: 'NO_TRADE',
            symbol,
            summary: `${symbol} 보유 포지션 없음`,
            reason: 'TP/SL 설정을 적용할 포지션이 존재하지 않습니다.',
          },
        };
      }
      const side: PositionSide = existingPos.side;
      const explicitTp = parseExplicitNumber(/(?:익절|tp)\s*[:=]?\s*([\d,]+(?:\.\d+)?)/i, prompt);
      const explicitSl = parseExplicitNumber(/(?:손절|sl)\s*[:=]?\s*([\d,]+(?:\.\d+)?)/i, prompt);
      const defaultTp = roundPrice(
        symbol,
        markPrice * (side === 'LONG' ? 1 + copilotPreference.defaultTakeProfitPercent / 100 : 1 - copilotPreference.defaultTakeProfitPercent / 100),
      );
      const defaultSl = roundPrice(
        symbol,
        markPrice * (side === 'LONG' ? 1 - copilotPreference.defaultStopLossPercent / 100 : 1 + copilotPreference.defaultStopLossPercent / 100),
      );
      const tp = explicitTp ? roundPrice(symbol, explicitTp) : defaultTp;
      const sl = explicitSl ? roundPrice(symbol, explicitSl) : defaultSl;
      return {
        content: `${baseSummary}\n\n보유 중인 ${symbol} ${side} 포지션의 익절가(TP ${tp}) 및 손절가(SL ${sl}) 변경을 제안합니다.`,
        confidence: 'HIGH',
        sources,
        plan: {
          actionType: 'UPDATE_TPSL',
          symbol,
          summary: `${symbol} TP ${tp} / SL ${sl} 설정`,
          reason: '현재 마크가 기준으로 리스크 관리 TP/SL 라인을 재설정합니다.',
          tpSlParams: { takeProfitPrice: tp, stopLossPrice: sl },
        },
      };
    }

    // 5. Update leverage / margin mode preference (without new entry)
    if (!hasEntryKeyword && /레버리지|배율|격리|교차|\bleverage\b|\bisolated\b|\bcross\b/i.test(prompt)) {
      const leverage = parseLeverage(prompt);
      const marginMode = parseMarginMode(prompt);
      if (leverage !== undefined || marginMode !== undefined) {
        return {
          content: `${baseSummary}\n\n${symbol} 선물 설정을 ${marginMode ?? '기존 모드'} ${leverage ? `${leverage}x` : ''}로 변경할 수 있습니다.`,
          confidence: 'HIGH',
          sources,
          plan: {
            actionType: 'UPDATE_PREFERENCE',
            symbol,
            summary: `${symbol} 설정 변경 (${[marginMode, leverage ? `${leverage}x` : null].filter(Boolean).join(' ')})`,
            reason: '사용자 요청에 따라 종목별 레버리지·마진 모드를 변경합니다.',
            preferenceParams: {
              ...(leverage !== undefined ? { leverage } : {}),
              ...(marginMode !== undefined ? { marginMode } : {}),
            },
          },
        };
      }
    }

    // 6. Low confidence / conflicting signals
    const isLowConfidencePrompt =
      /애매|관망|충돌|확신\s*낮|불확실|혼조|low\s*confidence|conflict/i.test(prompt);
    if (isLowConfidencePrompt) {
      const side = inferDirection(context);
      const sideKo = side === 'BUY' ? '롱(매수)' : '숏(매도)';
      return {
        content: `${baseSummary}\n\n단기 지표와 시황 뉴스 신호가 서로 충돌해 방향성 확신도가 낮습니다(LOW). 성급한 추격 진입 대신 아래 옵션(관망 유지 / 조건부 지정가 / 소액 시장가) 중 선택해 주세요.`,
        confidence: 'LOW',
        sources,
        plan: {
          actionType: 'PLACE_ORDER',
          symbol,
          summary: `${symbol} ${sideKo} 진입 보류 (신호 충돌 · LOW)`,
          reason: '기술지표와 시황 모멘텀이 상충해 자동 진입을 보류하고 선택지를 제공합니다.',
          orderParams: {
            side,
            type: 'MARKET',
          },
        },
      };
    }

    // 7. Order entry or trade plan
    const wantsPlan =
      hasEntryKeyword || /지정가|시장가|\blimit\b|\bmarket\b|전략|제안|플랜|추천/i.test(prompt);
    if (wantsPlan) {
      const side = inferDirection(context);
      const isLimit = /지정가|리밋|\blimit\b/i.test(prompt);
      const explicitPrice = isLimit
        ? parseExplicitNumber(/(?:지정가|가격|@)\s*([\d,]+(?:\.\d+)?)/i, prompt)
        : undefined;
      const leverage = parseLeverage(prompt);
      const marginMode = parseMarginMode(prompt);
      const marginPercent = parseMarginPercent(prompt);
      const aligned =
        (side === 'BUY' && technicals.tf15m.emaTrend !== 'BEARISH') ||
        (side === 'SELL' && technicals.tf15m.emaTrend !== 'BULLISH');
      const confidence: CopilotConfidence = aligned ? 'HIGH' : 'MEDIUM';
      const sideKo = side === 'BUY' ? '롱(매수)' : '숏(매도)';
      const orderTypeLabel = isLimit ? '지정가' : '시장가';

      const plan: RawCopilotPlan = {
        actionType: 'PLACE_ORDER',
        symbol,
        summary: `${symbol} ${sideKo} ${orderTypeLabel} 진입 제안`,
        reason: `15m 추세(${technicals.tf15m.emaTrend})와 현재 호가·펀딩비를 종합한 ${sideKo} 리스크 관리 플랜입니다.`,
        orderParams: {
          side,
          type: isLimit ? 'LIMIT' : 'MARKET',
          ...(marginMode ? { marginMode } : {}),
          ...(leverage !== undefined ? { leverage } : {}),
          ...(marginPercent !== undefined ? { marginPercent } : {}),
          ...(explicitPrice !== undefined ? { price: explicitPrice } : {}),
        },
      };

      return {
        content: `${baseSummary}\n\n종합 판단: ${symbol} ${sideKo} ${orderTypeLabel} 진입 플랜을 산출했습니다. 아래 카드의 예상 증거금·청산가·TP/SL을 확인해 주세요.`,
        confidence,
        sources,
        plan,
      };
    }

    // 8. Pure briefing
    return {
      content: `${baseSummary}\n\n현재는 별도 주문 실행 없이 시황 브리핑만 제공합니다. 진입이나 청산이 필요하시면 구체적인 방향(롱/숏/지정가 등)을 말씀해 주세요.`,
      confidence: 'MEDIUM',
      sources,
      plan: {
        actionType: 'NO_TRADE',
        symbol,
        summary: `${symbol} 시황 브리핑 (주문 없음)`,
        reason: '시황 조회 요청으로 주문 제안 없이 분석 결과만 제공합니다.',
      },
    };
  }
}
