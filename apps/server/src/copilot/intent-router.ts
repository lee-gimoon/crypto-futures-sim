import type {
  CopilotChoiceKind,
  CopilotQueryIntent,
  SymbolCode,
} from '@crypto-futures-sim/shared';

export interface CopilotIntentPlan {
  intent: CopilotQueryIntent;
  useWebSearch: boolean;
  useDerivatives: boolean;
  dataStageLabel: (symbol: SymbolCode) => string;
  analysisStageLabel: (symbol: SymbolCode) => string;
  planStageLabel: string;
  step1FocusInstruction: string;
}

const ENTRY_OR_STRATEGY_REGEX =
  /롱|숏|매수|매도|진입|타점|지정가|시장가|전략|들어가|걸어|\blong\b|\bshort\b|\bbuy\b|\bsell\b|\blimit\b|\bmarket\b/i;

const ACCOUNT_SETTING_REGEX =
  /레버리지|배율|격리|교차|주문\s*취소|미체결\s*취소|전체\s*취소|지정가\s*취소|모든\s*주문\s*취소|주문\s*모두\s*취소|cancel\s*(?:all|order)|\bleverage\b|\bisolated\b|\bcross\b/i;

const POSITION_MANAGE_REGEX =
  /포지션|리스크\s*점검|계좌\s*(?:리스크|점검|상태)|청산|익절|손절|tp\/?sl|스탑로스|테이크프로핏|close\s*position/i;

const DERIVATIVES_FLOW_REGEX = /펀딩비|미결제약정|\boi\b|호가|수급|롱\/?숏\s*비율|테이커/i;

export function classifyCopilotQueryIntent(
  prompt: string,
  choiceKind?: CopilotChoiceKind,
): CopilotIntentPlan {
  if (
    choiceKind === 'LOW_CONFIDENCE_LIMIT' ||
    choiceKind === 'LOW_CONFIDENCE_SMALL_MARKET'
  ) {
    return {
      intent: 'TRADE_STRATEGY',
      useWebSearch: true,
      useDerivatives: true,
      dataStageLabel: (symbol) => `${symbol} 실시간 시세·호가·계좌 잔고 확인 중...`,
      analysisStageLabel: (symbol) =>
        `${symbol} 보수적 진입 조건 및 최신 시황 재점검 중...`,
      planStageLabel: '증거금·청산가·리스크 가드레일 검증 중...',
      step1FocusInstruction:
        '선택된 보수적 진입 옵션(조건부 지정가 또는 소액 시장가)에 맞춰 현재 가격·지지/저항·리스크를 4~6줄로 간결히 설명하세요.',
    };
  }

  const hasEntryOrStrategy = ENTRY_OR_STRATEGY_REGEX.test(prompt);

  if (!hasEntryOrStrategy && ACCOUNT_SETTING_REGEX.test(prompt)) {
    return {
      intent: 'ACCOUNT_SETTING',
      useWebSearch: false,
      useDerivatives: false,
      dataStageLabel: (symbol) =>
        `${symbol} 계좌 설정·오픈 포지션·미체결 주문 조회 중...`,
      analysisStageLabel: (symbol) =>
        `${symbol} 레버리지·마진 설정 및 주문 취소 조건 검토 중...`,
      planStageLabel: '계좌 한도 및 안전 가드레일 검증 중...',
      step1FocusInstruction:
        '웹 검색 없이 제공된 계좌 잔고·오픈 포지션·미체결 주문·리스크 한도만 근거로 요청하신 설정 변경 또는 주문 취소 가능 여부와 주의사항을 3~5줄로 간결히 안내하세요.',
    };
  }

  if (!hasEntryOrStrategy && POSITION_MANAGE_REGEX.test(prompt)) {
    return {
      intent: 'POSITION_MANAGE',
      useWebSearch: false,
      useDerivatives: false,
      dataStageLabel: (symbol) =>
        `${symbol} 보유 포지션·증거금·실시간 마크가 조회 중...`,
      analysisStageLabel: (symbol) =>
        `${symbol} 포지션 리스크·청산가 및 TP/SL 수준 진단 중...`,
      planStageLabel: '포지션 안전 한도 및 TP/SL·청산 플랜 검증 중...',
      step1FocusInstruction:
        '웹 검색 없이 현재 보유 포지션(진입가·마크가·미실현손익·청산가·TP/SL)과 가용 잔고, 15m/1h 지지·저항선을 중심으로 리스크 진단과 관리 방안을 4~6줄로 작성하세요.',
    };
  }

  if (hasEntryOrStrategy) {
    return {
      intent: 'TRADE_STRATEGY',
      useWebSearch: true,
      useDerivatives: true,
      dataStageLabel: (symbol) =>
        `${symbol} 실시간 시세·기술지표·파생지표 수집 중...`,
      analysisStageLabel: (symbol) =>
        `${symbol} 최신 시황 검색 및 진입 타점·TP/SL 전략 수립 중...`,
      planStageLabel: '증거금·청산가·리스크 가드레일 검증 중...',
      step1FocusInstruction:
        '실시간 시세·기술지표·파생지표와 최신 웹 시황을 종합해 롱/숏 방향성, 주요 진입·익절·손절 근거와 리스크를 5~8줄로 작성하세요.',
    };
  }

  const isDerivativesQuery = DERIVATIVES_FLOW_REGEX.test(prompt);
  return {
    intent: 'MARKET_BRIEFING',
    useWebSearch: true,
    useDerivatives: true,
    dataStageLabel: (symbol) =>
      `${symbol} 실시간 시세·기술지표·파생지표 수집 중...`,
    analysisStageLabel: (symbol) =>
      isDerivativesQuery
        ? `${symbol} 펀딩비·미결제약정·호가 수급 및 최신 시황 분석 중...`
        : `${symbol} 추세·지지/저항 및 최신 웹 시황 종합 분석 중...`,
    planStageLabel: '분석 결과 정리 및 안전 점검 마무리 중...',
    step1FocusInstruction:
      '실시간 시세·EMA/RSI/ATR·지지/저항선·펀딩비·미결제약정·호가 수급과 최신 웹 시황을 객관적으로 요약 브리핑(5~8줄)하세요.',
  };
}
