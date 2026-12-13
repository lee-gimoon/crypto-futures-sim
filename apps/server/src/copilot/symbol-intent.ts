import {
  SYMBOLS,
  SYMBOL_SPECS,
  type CopilotChoiceDto,
  type SymbolCode,
} from '@crypto-futures-sim/shared';

export interface SymbolIntentResult {
  resolvedSymbol: SymbolCode | null;
  needsSymbolChoice: boolean;
}

const SYMBOL_PATTERNS: ReadonlyArray<{ symbol: SymbolCode; regex: RegExp }> = [
  {
    symbol: 'BTCUSDT',
    regex: /\bbtcusdt\b|\bbtc\b|비트코인|비트(?![가-힣a-z])/i,
  },
  {
    symbol: 'ETHUSDT',
    regex: /\bethusdt\b|\beth\b|이더리움|이더(?![가-힣a-z])/i,
  },
  {
    symbol: 'SOLUSDT',
    regex: /\bsolusdt\b|\bsol\b|솔라나|솔(?=[ ,.?!은는이가을를로에]|$)/i,
  },
];

const COMPARISON_OR_PICK_REGEX =
  /뭐\s*살|뭘\s*살|무엇을\s*살|어떤\s*(코인|종목)|종목\s*(추천|골라|선택)|코인\s*(추천|골라)|골라\s*줘|추천해\s*줘|어디에\s*진입/i;

const TRADE_OR_ANALYSIS_REGEX =
  /롱|숏|매수|매도|진입|분석|시황|전망|차트|청산|익절|손절|지정가|시장가|레버리지|배율|취소|포지션|관망|매매|전략|추천|어때|들어가|걸어|long|short|buy|sell|close|tp|sl|limit|market|leverage|cancel|analysis|chart/i;

export function detectMentionedSymbols(text: string): SymbolCode[] {
  const matched: SymbolCode[] = [];
  for (const item of SYMBOL_PATTERNS) {
    if (item.regex.test(text)) {
      matched.push(item.symbol);
    }
  }
  return matched;
}

export function isExplicitSymbolSelectionRequest(text: string): boolean {
  return COMPARISON_OR_PICK_REGEX.test(text);
}

export function isTradeOrAnalysisIntent(text: string): boolean {
  return TRADE_OR_ANALYSIS_REGEX.test(text);
}

export function resolveSymbolIntent(params: {
  content: string;
  selectedSymbol?: SymbolCode;
  sessionActiveSymbol: SymbolCode | null;
}): SymbolIntentResult {
  const { content, selectedSymbol, sessionActiveSymbol } = params;

  if (selectedSymbol) {
    return {
      resolvedSymbol: selectedSymbol,
      needsSymbolChoice: false,
    };
  }

  const mentioned = detectMentionedSymbols(content);

  if (isExplicitSymbolSelectionRequest(content)) {
    if (mentioned.length === 1) {
      return {
        resolvedSymbol: mentioned[0]!,
        needsSymbolChoice: false,
      };
    }
    return {
      resolvedSymbol: null,
      needsSymbolChoice: true,
    };
  }

  if (mentioned.length === 1) {
    return {
      resolvedSymbol: mentioned[0]!,
      needsSymbolChoice: false,
    };
  }

  if (mentioned.length > 1) {
    return {
      resolvedSymbol: null,
      needsSymbolChoice: true,
    };
  }

  if (sessionActiveSymbol) {
    return {
      resolvedSymbol: sessionActiveSymbol,
      needsSymbolChoice: false,
    };
  }

  if (isTradeOrAnalysisIntent(content)) {
    return {
      resolvedSymbol: null,
      needsSymbolChoice: true,
    };
  }

  return {
    resolvedSymbol: 'BTCUSDT',
    needsSymbolChoice: false,
  };
}

export function buildSymbolChoiceList(): CopilotChoiceDto[] {
  return SYMBOLS.map((symbol) => ({
    id: `select-${symbol}`,
    label: `${symbol} (${SYMBOL_SPECS[symbol].displayName})`,
    kind: 'SELECT_SYMBOL',
    symbol,
    prompt: `${symbol} 기준으로 진행해 줘`,
  }));
}
