# AI 트레이딩 코파일럿 기술 설계서 & 구현 계획 (`docs/COPILOT_SPEC.md`)

> 본 문서는 **CryptoFutures Sim**의 확장 모듈인 **AI 트레이딩 코파일럿**(AI Trading Copilot)의 단일 진실 공급원(SSOT)이자, 다른 세션에서 바로 구현을 시작할 수 있도록 정리한 완결판 구현 계획서입니다.  
> 거래소 코어 아키텍처·선물 계산 공식·기존 API는 루트 [SPEC.md](../SPEC.md)를 따릅니다.

---

## 1. 목표 및 확정 설계 결정 (Design Decisions)

사용자가 거래 화면 우측 슬라이드 드로어에서 자연어로 시황 분석 및 선물 매매를 요청하면, **실시간 바이낸스 시세·파생지표**와 **Google Search Grounding 기반 웹 시황**을 종합해 롱/숏 판단, 리스크 계산, 주문·포지션 관리를 수행하는 대화형 트레이딩 코파일럿을 구축합니다.

| 항목 | 확정된 설계 |
|---|---|
| **레포/아키텍처** | **현재 모노레포 내부 단일 백엔드 모듈 통합** (`packages/shared` + `apps/server/src/copilot/` + `apps/web/src/components/copilot/`). SQLite `UserLock`/트랜잭션 공유 및 `MarketHub`/`TradingEngine` 인메모리 직결. 추후 분리 가능하도록 `CopilotProvider` 인터페이스로 경계 격리 |
| **LLM & 웹 검색** | **Google Gemini API (`@google/genai`) + Google Search Grounding** (2-스텝 파이프라인: ① 실시간 데이터+웹 검색 분석 → ② 구조화 JSON 산출 및 Zod 검증) |
| **API 키 & 테스트 모드** | 서버 `.env` 공용 `GEMINI_API_KEY` + 유저별 분당/일일 Rate Limit. `COPILOT_MODE=auto \| live \| mock` 지원 (`auto` 기본: `MARKET_MODE=mock` 또는 키 미설정 시 결정적 `MockCopilotProvider` 자동 폴백) |
| **신규 외부 의존성** | `apps/server`에 **`@google/genai` 단 1개만 추가**. Binance 파생 API는 Node v24 내장 `fetch`, 기술지표는 `packages/shared` 순수 함수, 프론트 SSE는 브라우저 `fetch` + `ReadableStream` 자체 구현 |
| **시장 데이터 컨텍스트** | 기존 `MarketHub`(캔들·호가·펀딩비·티커) + 서버 계산 기술지표(`EMA/RSI/ATR`/지지·저항/호가 불균형) + **Binance 공개 파생지표 API**(미결제약정 OI·롱/숏 비율·테이커 매수/매도 비율, 실패/mock 시 자동 생략) + Google Search Grounding |
| **매매 권한 범위** | `TradingEngine` 전체 매매 관리: 신규 시장가/지정가(+TP/SL), 포지션 전량/부분 청산, TP/SL 수정, 레버리지·마진 설정, 미체결 개별/전체 취소 *(계좌 리셋 제외)* |
| **실행 승인 정책** | 기본 **1클릭 승인 카드**(근거·출처 링크·예상 증거금/청산가 표시) + 유저 토글형 **자동 실행(Auto-Execute)** 모드 |
| **리스크 프리셋 & 하드 가드레일** | 유저 커스터마이즈 설정 DB 저장(기본: 미지정 시 가용 잔고 `10%`, `ISOLATED`, 자동 TP/SL `+6%/-3%`, 최대 `20x`, 1회 최대 `25%`). **반대 포지션 반전** 및 **시세 급변(>1.0%)** 시 자동 실행 ON이어도 강제 확인 전환 |
| **종목 미지정 UX** | 매매/분석 요청에 종목(`BTC/ETH/SOL`)이 명시되지 않고 세션 컨텍스트도 없을 경우, **LLM/웹 검색 호출 없이 0ms 즉시 `[BTCUSDT]` `[ETHUSDT]` `[SOLUSDT]` 선택 버튼 제시** → 클릭 시 원래 요청(`pendingPrompt`)을 이어받아 해당 종목만 집중 분석·진입 |
| **확신 낮음(LOW) UX** | 지표·뉴스 충돌로 `confidence === 'LOW'`이면 자동 실행 ON이어도 진입 보류 + **`[관망 유지]` / `[조건부 지정가 걸기]` / `[소액(절반 비중) 시장가 진입]`** 선택 버튼 제시 |
| **UI 배치 & 전송 방식** | **데스크톱 우측 Push 도킹 + 드래그 리사이즈(`320~560px`, `TopNav` 아래 정렬, 모바일 `< 1024px`만 오버레이)** + `TopNav` 단일 토글 버튼(`/trade`, `/portfolio` 전역 접근, 가용 너비 부족 시 `TradePage` 호가를 차트 탭으로 자동 압축해 주문창·코파일럿 비겹침 보장). **`POST /messages/stream` SSE**(`text/event-stream`)로 단계별 진행 상태 실시간 표시 및 마크다운 렌더링(`CopilotMarkdown`) |
| **DB 영속화 & 계좌 리셋** | SQLite Prisma에 설정(`UserCopilotPreference`), 세션(`CopilotSession`), 메시지(`CopilotMessage`: 출처·선택지·액션 카드 상태 포함) 영속 저장. 드로어 상단 **새 대화 + 최근 세션 드롭다운**. `TradingEngine.resetAccount()` 트랜잭션에서 기존 대화는 보존하되 `PENDING` 상태 제안 카드만 `EXPIRED`로 원자적 만료 |

---

## 2. 아키텍처 & 실행 파이프라인

```mermaid
flowchart TD
    UI["CopilotDrawer (React + Zustand)"] -->|"POST /messages/stream (SSE)"| Route["routes/copilot.ts (Auth + Rate Limit)"]
    Route --> Service["CopilotService"]
    Service --> SymCheck{"매매/분석 요청에 심볼 확정?"}
    SymCheck -->|"아니오 (미지정)"| SymChoice["0ms 즉시 응답: BTC / ETH / SOL 선택 버튼 + pendingPrompt 저장"]
    SymCheck -->|"예 (확정)"| Collect["Stage MARKET_DATA: MarketHub + 기술지표 + Binance 파생 API 병렬 수집"]
    Collect --> Research["Stage WEB_SEARCH: Gemini Step 1 (Google Search Grounding)"]
    Research --> Plan["Stage RISK_CALC: Gemini Step 2 (Structured JSON + Zod)"]
    Plan --> Guard["Guardrails: futures-math 재계산 + 하드 가드레일 검사"]
    Guard --> ConfCheck{"confidence === LOW?"}
    ConfCheck -->|"예"| HoldChoices["진입 보류 + 관망 / 조건부 지정가 / 소액 시장가 선택 버튼"]
    ConfCheck -->|"아니오"| ExecCheck{"Auto-Execute ON 및 가드레일 통과?"}
    ExecCheck -->|"예"| Exec["Stage EXECUTING: ActionExecutor -> TradingEngine + WsServer"]
    ExecCheck -->|"아니오"| Card["PENDING 승인 카드 DB 저장 -> 1클릭 실행 대기"]
```

### 환경 변수 (`apps/server/src/config.ts` & `.env.example`)
| 변수명 | 타입 / 기본값 | 설명 |
|---|---|---|
| `COPILOT_MODE` | `'auto' \| 'live' \| 'mock'` (기본 `'auto'`) | `auto`: `MARKET_MODE === 'mock'`이거나 `GEMINI_API_KEY` 미설정 시 `MockCopilotProvider`로 자동 폴백. `live`: `GEMINI_API_KEY` 필수(미설정 시 `503 COPILOT_UNAVAILABLE`). `mock`: 항상 결정적 Mock 사용 |
| `GEMINI_API_KEY` | `string` (선택, 기본 `''`) | Google AI Studio 발급 API 키 (절대 코드/클라이언트에 노출 금지) |
| `GEMINI_MODEL` | `string` (기본 `'gemini-2.5-flash'`) | Step 1/2에 사용할 Gemini 모델명 |
| `COPILOT_RATE_LIMIT_PER_MINUTE` | `number` (기본 `6`, `1..60`) | 유저별 분당 코파일럿 메시지 호출 상한 |
| `COPILOT_DAILY_LIMIT` | `number` (기본 `60`, `1..1000`) | 유저별 UTC 일일 코파일럿 메시지 호출 상한 |

> **하네스 무수정 보장:** `playwright.config.ts`(보호 파일)는 `MARKET_MODE=mock`만 주입하며 `COPILOT_MODE`를 넘기지 않습니다. `COPILOT_MODE` 기본값이 `'auto'`이고 `MARKET_MODE === 'mock'`일 때 자동 `MockCopilotProvider`로 동작하므로, 보호 하네스 파일을 1줄도 건드리지 않고 E2E/CI가 100% 결정적으로 통과합니다.

---

## 3. 데이터베이스 스키마 (`apps/server/prisma/schema.prisma`)

기존 `User` 모델에 아래 2개 관계를 추가합니다:
```prisma
  copilotPreference UserCopilotPreference?
  copilotSessions   CopilotSession[]
```

신규 3개 모델:
```prisma
model UserCopilotPreference {
  id                       String   @id @default(cuid())
  userId                   String   @unique
  autoExecute              Boolean  @default(false)
  defaultMarginPercent     Float    @default(10)
  maxMarginPercent         Float    @default(25)
  maxLeverage              Int      @default(20)
  defaultMarginMode        String   @default("ISOLATED") // ISOLATED | CROSS
  requireStopLoss          Boolean  @default(true)
  defaultStopLossPercent   Float    @default(3)
  defaultTakeProfitPercent Float    @default(6)
  updatedAt                DateTime @updatedAt

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)
}

model CopilotSession {
  id            String   @id @default(cuid())
  userId        String
  title         String
  activeSymbol  String?
  pendingPrompt String?
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  user     User             @relation(fields: [userId], references: [id], onDelete: Cascade)
  messages CopilotMessage[]

  @@index([userId, updatedAt])
}

model CopilotMessage {
  id                 String   @id @default(cuid())
  sessionId          String
  role               String   // USER | ASSISTANT
  content            String
  symbol             String?
  confidence         String?  // HIGH | MEDIUM | LOW
  feedSource         String?
  referenceMarkPrice Float?
  sourcesJson        String?  // JSON: CopilotSourceDto[]
  choicesJson        String?  // JSON: CopilotChoiceDto[]
  actionProposalJson String?  // JSON: CopilotActionProposalDto
  actionStatus       String?  // PENDING | EXECUTED | REJECTED | EXPIRED | FAILED
  actionResultJson   String?  // JSON: CopilotActionResultDto
  createdAt          DateTime @default(now())

  session CopilotSession @relation(fields: [sessionId], references: [id], onDelete: Cascade)

  @@index([sessionId, createdAt])
}
```

### 계좌 리셋 연동 (`apps/server/src/engine/trading-engine.ts`)
- `resetAccount(userId)`의 Prisma `$transaction` 내부에서 아래를 함께 실행합니다:
  ```ts
  await tx.copilotMessage.updateMany({
    where: {
      actionStatus: 'PENDING',
      session: { userId },
    },
    data: { actionStatus: 'EXPIRED' },
  });
  ```
- 기존 대화 내역·출처·실행 완료 기록은 그대로 보존되며, 계좌 리셋 이전에 생성된 미승인 제안 카드만 `EXPIRED`로 안전하게 만료됩니다.

---

## 4. 공유 계약 (`packages/shared`)

### 4.1 에러 코드 확장 (`packages/shared/src/api.ts`)
`ApiErrorCode`에 3종 추가:
- `'RATE_LIMITED'` (HTTP `429`) — 분당/일일 코파일럿 호출 한도 초과
- `'COPILOT_UNAVAILABLE'` (HTTP `503`) — `COPILOT_MODE=live`에서 API 키 미설정 또는 업스트림 AI 오류
- `'PRICE_DRIFT'` (HTTP `409`) — 분석 시점 `referenceMarkPrice` 대비 실행 시점 마크가 변동률 > 1.0%

### 4.2 주요 DTO 계약 (`packages/shared/src/api.ts`)
- `CopilotMode = 'auto' | 'live' | 'mock'`
- `CopilotRuntimeSource = 'GEMINI_LIVE' | 'MOCK_COPILOT'`
- `CopilotConfidence = 'HIGH' | 'MEDIUM' | 'LOW'`
- `CopilotStage = 'MARKET_DATA' | 'WEB_SEARCH' | 'RISK_CALC' | 'EXECUTING'`
- `CopilotActionType = 'PLACE_ORDER' | 'CLOSE_POSITION' | 'UPDATE_TPSL' | 'UPDATE_PREFERENCE' | 'CANCEL_ORDER' | 'CANCEL_ALL_ORDERS' | 'NO_TRADE'`
- `CopilotActionStatus = 'PENDING' | 'EXECUTED' | 'REJECTED' | 'EXPIRED' | 'FAILED'`
- `CopilotSourceDto = { title: string; url: string }`
- `CopilotChoiceKind = 'SELECT_SYMBOL' | 'LOW_CONFIDENCE_HOLD' | 'LOW_CONFIDENCE_LIMIT' | 'LOW_CONFIDENCE_SMALL_MARKET'`
- `CopilotChoiceDto = { id: string; label: string; kind: CopilotChoiceKind; symbol?: SymbolCode; prompt: string }`
- `CopilotActionProposalDto`:
  - `actionType`: `CopilotActionType`
  - `symbol`: `SymbolCode`
  - `summary`: `string` (한국어 1줄 요약)
  - `reason`: `string`
  - `referenceMarkPrice`: `number`
  - `orderParams?`: `{ side: OrderSide; type: 'MARKET' | 'LIMIT'; marginMode: MarginMode; leverage: number; quantity: number; price?: number; takeProfitPrice?: number; stopLossPrice?: number; reduceOnly?: boolean }`
  - `closeParams?`: `{ quantity?: number }`
  - `tpSlParams?`: `{ takeProfitPrice: number | null; stopLossPrice: number | null }`
  - `preferenceParams?`: `{ leverage?: number; marginMode?: MarginMode }`
  - `cancelOrderId?`: `string`
  - `estimatedMargin?`: `number`
  - `estimatedLiquidationPrice?`: `number`
  - `guardrailWarnings`: `string[]`
  - `requiresConfirmation`: `boolean`
  - `confirmationReason?`: `string`
- `CopilotActionResultDto = { ok: boolean; summary: string; errorCode?: ApiErrorCode; orderId?: string; executedPrice?: number; executedQuantity?: number }`
- `CopilotQueryIntent = 'ACCOUNT_SETTING' | 'POSITION_MANAGE' | 'MARKET_BRIEFING' | 'TRADE_STRATEGY'`
- `CopilotStreamEvent`:
  - `{ type: 'stage'; stage: CopilotStage; label: string }`
  - `{ type: 'text_delta'; delta: string }` (1단계 응답 본문 실시간 토큰 스트리밍)
  - `{ type: 'message'; sessionId: string; sessionTitle: string; message: CopilotMessageDto; accountSnapshot?: { account: AccountSummaryDto; positions: EnrichedPositionDto[]; openOrders: OrderDto[] } }`
  - `{ type: 'error'; code: ApiErrorCode; message: string }`
  - `{ type: 'done' }`

### 4.3 Zod 검증 스키마 (`packages/shared/src/schemas.ts`)
- `updateCopilotPreferenceSchema`: `autoExecute`, `defaultMarginPercent (1..50)`, `maxMarginPercent (5..50)`, `maxLeverage (1..100)`, `defaultMarginMode`, `requireStopLoss`, `defaultStopLossPercent (0.5..50)`, `defaultTakeProfitPercent (0.5..200)` (`defaultMarginPercent <= maxMarginPercent` refine 검증)
- `createCopilotSessionSchema`: `{ title?: string (1..80), activeSymbol?: SymbolCode }`
- `sendCopilotMessageSchema`: `{ content: string (trim 1..2000), activeSymbol?: SymbolCode, selectedSymbol?: SymbolCode, choiceKind?: CopilotChoiceKind }`
- `executeCopilotActionSchema`: `{ forcePriceDrift?: boolean, overrideOrderType?: 'MARKET' | 'LIMIT', sizeMultiplier?: number (0.1..1) }`

### 4.4 기술지표 순수 함수 (`packages/shared/src/technical-indicators.ts`)
`CandleDto[]`와 `OrderBookDto`로부터 0ms 계산:
- `calculateEma(closes, period)` — `EMA(9)`, `EMA(21)` 및 정배열/역배열 추세 판정
- `calculateRsi(closes, period = 14)` — `RSI(14)` (`0..100`, 과매수 >= 70 / 과매도 <= 30)
- `calculateAtr(candles, period = 14)` — `ATR(14)` 및 현재가 대비 변동성 `%`
- `findSupportResistance(candles, lookback = 24)` — 최근 24봉 기준 지지선/저항선
- `calculateOrderBookImbalance(orderbook)` — 상위 20호가 매수/매도 물량 비율(`-1..+1`)
- `summarizeTechnicalSnapshot(candles, orderbook)` — LLM 컨텍스트 주입용 정형 요약 객체

---

## 5. REST & SSE API 계약 (`apps/server/src/routes/copilot.ts`)

모든 엔드포인트는 `requireAuth` 인증이 필수이며, 에러 응답은 프로젝트 공통 `{ error: { code, message, details? } }` 포맷을 따릅니다.

| Method & Path | 역할 | 요청 / 응답 |
|---|---|---|
| `GET /api/copilot/preferences` | 리스크 설정 + 런타임 상태 조회 | `{ preference, runtimeSource, model, rateLimit: { minuteRemaining, dailyRemaining, minuteLimit, dailyLimit } }` |
| `PATCH /api/copilot/preferences` | 리스크 프리셋 / `autoExecute` 수정 | Body: `updateCopilotPreferenceSchema` → `{ preference }` |
| `GET /api/copilot/sessions` | 최근 세션 목록(최대 20개, `updatedAt desc`) | `{ sessions: CopilotSessionSummaryDto[] }` |
| `POST /api/copilot/sessions` | 새 대화 세션 생성 | Body: `createCopilotSessionSchema` → `201 { session }` |
| `GET /api/copilot/sessions/:id` | 세션 상세 + 메시지 목록(시간순) | `{ session, messages: CopilotMessageDto[] }` |
| `DELETE /api/copilot/sessions/:id` | 세션 및 메시지 삭제 | `{ deletedId }` |
| `POST /api/copilot/sessions/:id/messages/stream` | 메시지 전송 + **SSE 스트리밍** | Body: `sendCopilotMessageSchema` → `Content-Type: text/event-stream; charset=utf-8` (`data: <CopilotStreamEvent>\n\n`) |
| `POST /api/copilot/messages/:messageId/execute` | `PENDING` 제안 카드 1클릭 실행 | Body: `executeCopilotActionSchema` → `{ message, account, positions, openOrders }` (시세 >1% 급변 시 `409 PRICE_DRIFT` + `{ currentMarkPrice, referenceMarkPrice, driftPercent }`) |
| `POST /api/copilot/messages/:messageId/reject` | `PENDING` 제안 카드 거절 | `{ message }` (`actionStatus: 'REJECTED'`) |

### Fastify SSE 구현 주의사항
- SSE 핸들러는 인증·세션 소유권·Zod 검증·Rate Limit 검사 완료 후 `reply.hijack()`을 호출하고, `reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', ...corsHeaders })`로 헤더를 전송합니다.
- `request.raw.on('close', () => abortController.abort())`로 클라이언트 연결 종료 시 업스트림 호출을 즉시 중단합니다.
- 검증 실패(400), 미인증(401), 타인 세션(404), Rate Limit(429)은 `reply.hijack()` 이전에 일반 JSON 에러로 반환합니다.

---

## 6. 백엔드 코파일럿 모듈 상세 (`apps/server/src/copilot/`)

각 파일은 300줄 이하 원칙을 유지하며 역할별로 분리합니다:

1. **`derivatives-client.ts`**
   - `GET https://fapi.binance.com/fapi/v1/openInterest?symbol=...`
   - `GET https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=...&period=15m&limit=1`
   - `GET https://fapi.binance.com/futures/data/takerlongshortRatio?symbol=...&period=15m&limit=1`
   - `Promise.allSettled` + 2.5초 `AbortSignal.timeout` + 심볼별 30초 TTL 캐시. `MARKET_MODE === 'mock'`이거나 실패 시 해당 항목 `null` 반환(분석 전체가 실패하지 않음).
2. **`context-builder.ts`**
   - 대상 심볼의 `15m`/`1h`/`4h` 캔들(각 60봉) + 20호가 + 티커 + 펀딩비 + `summarizeTechnicalSnapshot` + `BinanceDerivativesClient` 결과 + `TradingEngine.getAccountSnapshot(userId)` + `getPreferences(userId)` + 최근 대화 8턴을 수집.
3. **`symbol-intent.ts`**
   - 자연어에서 심볼 키워드(`BTC`/`비트`/`ETH`/`이더`/`SOL`/`솔라나`) 탐지.
   - 종목 미지정 & 세션 `activeSymbol` 없음(또는 "뭐 살지 골라줘/종목 추천" 등 명시적 비교 요청)인 매매·분석 요청이면 **0ms 즉시 `[BTCUSDT]` `[ETHUSDT]` `[SOLUSDT]` 선택지 칩**을 반환하고 세션에 `pendingPrompt` 저장.
   - 유저가 선택지 칩(`selectedSymbol`)을 누르면 저장된 `pendingPrompt`와 결합해 해당 심볼로 즉시 Step 1~2 실행.
4. **`intent-router.ts`**
   - 사용자 프롬프트를 4가지 의도(`ACCOUNT_SETTING` · `POSITION_MANAGE` · `MARKET_BRIEFING` · `TRADE_STRATEGY`)로 분류.
   - `ACCOUNT_SETTING`(레버리지·마진 설정, 주문 취소)과 `POSITION_MANAGE`(포지션 리스크·청산가·TP/SL 점검/청산)에서는 불필요한 Google Search 및 외부 파생지표 호출을 생략해 응답 속도를 높이고, 의도별 맞춤 SSE 진행 문구와 집중 분석 지시를 적용.
5. **`provider.ts` / `gemini-provider.ts` / `mock-provider.ts`**
   - `CopilotProvider` 인터페이스: `getRuntimeSource()`, `analyzeAndPlan(context, hooks)` (`onStage` + `onTextDelta` 스트리밍 콜백 지원).
   - **`GeminiCopilotProvider`** (`@google/genai`):
     - **Step 1 (실시간 스트리밍 분석):** `ai.models.generateContentStream(...)`으로 답변 텍스트 청크를 `text_delta` SSE 이벤트로 즉시 스트리밍하며, `useWebSearch === true`일 때만 `{ tools: [{ googleSearch: {} }] }`을 활성화하고 `groundingMetadata.groundingChunks`에서 `{ title, url }`을 중복 제거해 수집.
     - **Step 2 (구조화 플랜):** Step 1 브리핑 + 현재 마크가·계좌·리스크 프리셋을 입력해 `responseMimeType: 'application/json'`으로 구조화된 액션 플랜 산출 → Zod 파싱(파싱 실패 시 안전한 `NO_TRADE` 폴백).
   - **`MockCopilotProvider`**:
     - `COPILOT_MODE=mock` 또는 `auto`에서 키 미설정/`MARKET_MODE=mock` 시 사용.
     - 실제 `MarketHub` 마크가·기술지표(EMA/RSI/펀딩비)와 사용자 프롬프트 키워드(`롱`/`매수`, `숏`/`매도`, `청산`, `익절`/`손절`, `레버리지`, `취소`, `애매`/`관망`/`충돌`)를 결정적으로 해석해 줄 단위 `onTextDelta` 스트리밍·모의 출처 링크·`HIGH`/`MEDIUM`/`LOW` 신뢰도 및 정확한 액션 플랜 생성.
5. **`guardrails.ts`**
   - AI가 산출한 플랜을 서버가 `futures-math.ts`로 **직접 재검증·재계산** (AI의 수량/청산가 산술을 맹신하지 않음):
     - 미지정 수량 → `availableBalance * (defaultMarginPercent / 100) * leverage / price` 후 `roundQuantity(symbol, qty)`
     - 미지정 마진모드 → `preference.defaultMarginMode`, 미지정 레버리지 → 유저 심볼 설정 또는 `min(10, preference.maxLeverage)`
     - `requireStopLoss === true`이고 신규 진입인데 SL 미지정 시 `defaultStopLossPercent` / `defaultTakeProfitPercent` 기준으로 `roundPrice` 자동 산출 및 `validateTpSlPrices` 검증
     - `requireStopLoss === true`이면 코파일럿은 손절을 없앨 수 없음 (사용자가 화면에서 직접 바꾸는 것은 제한하지 않음):
       - `UPDATE_TPSL`의 `stopLossPrice: null` → 기존 SL 유지, 없거나 현재 마크가 기준으로 무효이면 기본 비율로 설정 + 경고
       - `CANCEL_ORDER` 대상이 `STOP_MARKET` → 경고 + 자동 실행 차단 (승인해도 서버가 거부)
       - `CANCEL_ALL_ORDERS` → `STOP_MARKET`만 남기고 취소 + 경고
       - 기존 포지션을 줄이는 반대 방향 주문(SL 없음) → `reduceOnly: true`로 고정해 포지션이 먼저 사라져도 새 진입이 되지 않게 함
     - **예상 증거금·예상 청산가 계산** (`calculateInitialMargin`, `calculateIsolatedLiquidationPrice` / `calculateCrossLiquidationPrice`)
     - **하드 가드레일 위반 시 `requiresConfirmation = true` 강제(자동 실행 차단):**
       1. `leverage > preference.maxLeverage`
       2. `estimatedMargin > availableBalance * (preference.maxMarginPercent / 100)`
       3. **기존 반대 포지션 반전 진입** (`existingPos && existingPos.side !== targetPositionSide`)
       4. `confidence === 'LOW'` (자동 실행 보류 + `[관망 유지]`, `[조건부 지정가 걸기]`, `[소액(절반 비중) 시장가 진입]` 선택지 생성)
6. **`action-executor.ts`**
   - 실행 직전 `currentMarkPrice = marketHub.getMarkPrice(symbol)`와 `proposal.referenceMarkPrice` 비교:
     - `Math.abs(currentMarkPrice - refMark) / refMark > 0.01`이고 `forcePriceDrift !== true`이면 `409 PRICE_DRIFT` throw (`details: { referenceMarkPrice, currentMarkPrice, driftPercent }`).
   - 실행 시점의 `requireStopLoss`를 다시 읽어 적용: 켜져 있으면 SL 없는 진입(`INVALID_ORDER`)·SL 해제(`INVALID_TPSL`)를 `400`으로 거부하고, 취소는 `keepStopLoss`로 호출해 같은 트랜잭션 안에서 손절 주문을 보호. 설정이 꺼졌을 때 만든 카드에도 적용됨.
   - 액션 유형별 `TradingEngine` 호출:
     - `PLACE_ORDER` → `tradingEngine.placeOrder(userId, orderParams)`
     - `CLOSE_POSITION` → `tradingEngine.closePosition(userId, symbol, closeParams?.quantity)`
     - `UPDATE_TPSL` → `tradingEngine.updatePositionTpSl(userId, symbol, tpSlParams)`
     - `UPDATE_PREFERENCE` → `tradingEngine.updatePreferenceWithSnapshot(userId, { symbol, ...preferenceParams })`
     - `CANCEL_ORDER` → `tradingEngine.cancelOrder(userId, cancelOrderId, { keepStopLoss })`
     - `CANCEL_ALL_ORDERS` → `tradingEngine.cancelAllOrders(userId, symbol, { keepStopLoss })`
7. **`rate-limiter.ts`** & **`copilot-service.ts`**
   - 유저별 분당/일일 카운터 관리, 세션 CRUD, SSE 스트림 오케스트레이션, DB 낙관적 상태 전이(`PENDING` 상태일 때만 `EXECUTED`/`REJECTED` 허용해 더블클릭 중복 체결 방지).

---

## 7. 프론트엔드 UI/UX 명세 (`apps/web`)

`App.tsx`의 `TopNav` 하단 워크스페이스에서 데스크톱(`>= 1024px`)은 **우측 Push 도킹 + 드래그 리사이즈** 패널로, 모바일(`< 1024px`)은 백드롭 포함 오버레이 드로어로 동작합니다.

### 파일 구성
- `apps/web/src/lib/copilot-sse.ts` — `fetch` + `ReadableStream` SSE 파서
- `apps/web/src/lib/api-client.ts` — 코파일럿 REST 메서드 추가
- `apps/web/src/stores/copilot-store.ts` — 드로어·리사이즈 너비(`320~560px`, 기본 `380px`, `localStorage` 영속)·세션·메시지·SSE 진행 단계·리스크 설정·승인 실행 상태 관리 (실행 완료 시 `useTradingStore` 계좌/포지션 즉시 반영)
- `apps/web/src/components/copilot/useCopilotDocking.ts` — 데스크톱/모바일 뷰포트 판별 및 좌측 경계선 포인터·키보드·더블클릭 리사이즈 훅
- `apps/web/src/components/copilot/CopilotHeader.tsx` — 모드 배지(`Gemini Live` / `모의 AI (Mock)`), 세션 드롭다운, `새 대화`, 삭제, `리스크 설정`, `자동 실행` 토글, 닫기 버튼
- `apps/web/src/components/copilot/CopilotDrawer.tsx` — 데스크톱 Push 도킹(`sticky top-14 h-[calc(100vh-3.5rem)]`) + 좌측 리사이즈 핸들 / 모바일 오버레이, SSE 단계 타임라인, 빠른 예시 프롬프트 칩, 면책 문구(*"모의투자 학습/실험용 AI이며 실제 투자 조언이 아닙니다"*)
- `apps/web/src/components/copilot/CopilotMarkdown.tsx` — 외부 의존성 없는 안전한 React 마크다운 렌더러(`**굵게**`, `*기울임*`, `` `코드` ``, 제목, 번호/불릿 목록, `http`/`https` 안전 링크)
- `apps/web/src/components/copilot/CopilotMessageItem.tsx` — `CopilotMarkdown` 본문, `SIMULATED_FALLBACK` 경고 배지, 신뢰도 배지(`높음/보통/낮음`), 출처 링크 리스트, 클릭형 선택지 버튼(`choices`)
- `apps/web/src/components/copilot/CopilotActionCard.tsx` — 제안/실행 카드(심볼·방향·주문유형·수량·레버리지·마진모드·TP/SL·예상 증거금·예상 청산가·가드레일 경고·`[실행]`/`[거절]` 버튼·`PRICE_DRIFT` 시 `[최신가로 재확인 실행]` 버튼·완료/만료/거절 배지)
- `apps/web/src/components/copilot/CopilotSettingsPanel.tsx` — 리스크 프리셋 설정 폼
- `apps/web/src/components/layout/TopNav.tsx` — 단일 `AI 코파일럿` 토글 버튼 (`data-testid="copilot-nav-toggle"`)
- `apps/web/src/App.tsx` — `TopNav` 하단 flex 컨테이너에 `<main>`과 `<CopilotDrawer />`를 나란히 배치
- `apps/web/src/stores/auth-store.ts` & `trading-store.ts` — 로그아웃 시 코파일럿 상태 초기화, 계좌 리셋 시 열려 있는 세션 재조회(만료 카드 즉시 반영)

---

## 8. 다른 세션용 단계별 구현 로드맵

새 세션에서 이 문서대로 구현할 때 아래 순서대로 진행하면 컴파일·타입·커버리지 충돌 없이 깔끔하게 완성됩니다:

1. **Phase 1 — 공유 계약 & 기술지표 (`packages/shared`)**
   - `api.ts`, `schemas.ts`, `technical-indicators.ts`, `index.ts` 작성
   - `technical-indicators.test.ts` 작성 후 `npm run build -w @crypto-futures-sim/shared && npm run test:coverage -w @crypto-futures-sim/shared` 통과 (lines ≥ 90%, branches ≥ 80%)
2. **Phase 2 — Prisma 스키마 & 백엔드 코파일럿 (`apps/server`)**
   - `apps/server/package.json`에 `@google/genai` 설치 (`npm install`)
   - `schema.prisma` 업데이트 + `npm run db:generate && npm run db:push`
   - `config.ts`, `.env.example`, `trading-engine.ts`(`resetAccount` 만료 훅) 수정
   - `apps/server/src/copilot/*` + `routes/copilot.ts` + `app.ts` 구현
   - `copilot-guardrails.test.ts`, `copilot-api.test.ts` 작성 후 `npm run test:coverage -w @crypto-futures-sim/server` 통과 (lines ≥ 80%, branches ≥ 75%)
3. **Phase 3 — 프론트엔드 드로어 UI (`apps/web`)**
   - `api-client.ts`, `copilot-sse.ts`, `copilot-store.ts`, `components/copilot/*`, `TopNav.tsx`, `App.tsx`, `auth-store.ts`, `trading-store.ts` 구현
   - `copilot-sse.test.ts`, `copilot-store.test.ts`, `CopilotActionCard.test.tsx` 작성 후 `npm run test:coverage -w @crypto-futures-sim/web` 통과 (lines ≥ 40%, branches ≥ 70%)
4. **Phase 4 — E2E & 최종 회귀 게이트**
   - `e2e/copilot.spec.ts` 작성:
     - 드로어 열기 → 종목 미지정 요청 → `[BTCUSDT]/[ETHUSDT]/[SOLUSDT]` 칩 클릭 → SSE 진행 후 출처·제안 카드 렌더링 → `[실행]` 클릭 → 포지션 테이블 반영
     - `Auto-Execute` 토글 ON → 즉시 포지션 진입 확인
     - `LOW` 확신 시 관망/조건부 지정가/소액 진입 칩 동작 확인
     - `/api/test/price`로 2% 가격 급변 주입 → 승인 카드 실행 시 `PRICE_DRIFT` 재확인 가드 동작 확인
     - 계좌 리셋 시 기존 대화 유지 + `PENDING` 카드 `EXPIRED` 전환 확인
   - `npm run test:regression` 7단계 일괄 통과 확인
   - `MARKET_MODE=auto` 로컬 브라우저 시각 검수 (기존 3컬럼 레이아웃·드로어·Console/Network 0에러)
   - **문서 전면 동기화 (구현 완료 직후):**
     - `SPEC.md` 섹션 10.1의 `(v1.1 예정)` 표기를 구현 완료 상태로 갱신
     - `README.md`의 주요 기능 · 프로젝트 구조 · 환경 변수(`COPILOT_MODE`, `GEMINI_API_KEY`, `GEMINI_MODEL`, Rate Limit) · 관련 문서 설명 동기화
     - `TESTING.md`의 전체 테스트 파일 수 · 실행 케이스 수 · 신규 코파일럿 Vitest/Playwright 스펙 목록 동기화
     - `REVIEW_GUIDE.md`에 코파일럿 고위험 감사 포인트(`GEMINI_API_KEY` 격리 · 서버 하드 가드레일 · SSE 리소스 정리 · Rate Limit) 추가
     - `docs/HARNESS.md`의 자동화 테스트 파일/케이스 수 동기화
