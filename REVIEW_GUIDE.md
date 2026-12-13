# CryptoFutures Sim — 에이전틱 엔지니어링 코드 분석 & 리뷰 가이드 (`REVIEW_GUIDE.md`)

> 이 문서는 AI 코딩 에이전트로 구현된 풀스택 모노레포(**CryptoFutures Sim**)를 **글로벌 실무 시니어/스태프 엔지니어의 방식**으로 파악하고 감사하기 위한 실전 가이드입니다.  
> 모든 파일을 폴더 위에서부터 한 줄씩 읽지 않고, **아키텍처 우선(Architecture-First) · 리스크 기반 정독(Risk-First) · 수직 관통 추적(Vertical Slice) · 검증 하네스 감사(Verifying the Verifiers)** 순서로 접근해 **이해 부채(Comprehension Debt)**를 해소하는 데 목적이 있습니다.

---

## 1. 용어 정리와 실무의 현실

### 1.1 용어 구분
글로벌 실무에서는 비슷한 표현을 아래 세 가지로 구분합니다.

- **AI 엔지니어링 (AI Engineering)**: 서비스 **내부**에 LLM·RAG·에이전트·평가(Eval) 시스템을 탑재해 AI 제품을 개발하는 직무/분야.
- **에이전틱 엔지니어링 (Agentic / AI-Assisted Engineering)**: AI 코딩 에이전트를 **개발 도구**로 활용해 일반 소프트웨어를 설계·구현·검증하는 실무 방식. **스펙·아키텍처·보안·최종 책임은 사람이 쥐고**, 코드 타이핑과 반복 구현·테스트 루프는 에이전트에 위임합니다.
- **바이브코딩 (Vibe Coding)**: 코드와 아키텍처를 거의 보지 않고 프롬프트와 실행 결과 화면만으로 빠르게 만드는 프로토타이핑 방식.

### 1.2 현업의 현실과 이 가이드의 위치
- **평소 팀 실무와의 차이**: 현업 팀에서는 보통 프로젝트를 끝낸 뒤 한꺼번에 읽지 않고, **작은 PR(기능 1개 단위)**마다 짧게 쪼개서 리뷰합니다.
- **이 가이드가 필요한 상황**: 이미 AI 에이전트가 전체 레포지토리를 구현해 둔 뒤 사람이 전체를 파악·검수해야 하는 상황은, 실무에서 **신규 프로젝트에 합류해 기존 모노레포를 인수인계(Onboarding)받거나 기술 감사(Audit)를 수행하는 상황**과 동일합니다.
- **실무자의 최종 목표**: 모든 파일의 모든 줄을 암기하는 것이 아니라, **"아키텍처와 핵심 동작 원리를 설명할 수 있고, 장애나 버그가 터졌을 때 헤매지 않고 빠르게 원인이 있는 계층과 파일을 특정할 수 있는 멘탈 모델(Mental Model)"**을 만드는 것입니다.

### 1.3 영역별 리뷰 깊이 매트릭스 (Triage Matrix)

| 우선순위 | 리뷰 깊이 | 대상 영역 (이 프로젝트 기준) | 검증 방식 |
|---|---|---|---|
| **Tier 1 · 아키텍처 & 계약** | **최우선 파악** | 런타임 구조, 상태 소유권, DB 스키마, `packages/shared` 계약·선물 수식 | 사람 직접 독해 + 다이어그램 확인 |
| **Tier 2 · 고위험 코어** | **한 줄씩 정독** | 인증·보안 경계, 락·트랜잭션·체결·청산 엔진, 외부 피드·WS 생명주기 | 사람 직접 감사 + 통합/속성 테스트 |
| **Tier 3 · 연결 계층** | **흐름만 추적** | REST 라우트 핸들러, Zustand 스토어, WS 브리지, 에러 핸들러 | 대표 시나리오 2개 수직 관통 추적 |
| **Tier 4 · 표현 계층** | **실행·자동화 위임** | Tailwind 스타일, 레이아웃, 단순 테이블/모달 UI, 포매팅 유틸 | 브라우저 직접 사용 + Playwright E2E + 린트 |

---

## 2. 실전 5단계 코드 탐색 & 감사 프로세스

디렉토리 트리 위에서부터 알파벳 순으로 파일을 여는 것은 가장 비효율적입니다. 실무에서는 **아키텍처와 데이터 구조를 먼저 잡은 뒤, 고위험 코어와 핵심 실행 흐름으로 좁혀 들어갑니다.**

---

### 1단계 · [최우선] 아키텍처 · 시스템 경계 · 상태 소유권 파악

실무 시니어는 코드를 한 줄씩 보기 전에 **시스템이 어떤 프로세스들로 구성되고, 상태(State)가 어디에 있으며, 어디서 깨질 수 있는지**부터 확인합니다.

```mermaid
flowchart LR
    Browser["Browser (React + Zustand)"]
    Shared["packages/shared (DTO · Zod · Futures Math)"]
    Server["Fastify Server (REST + /ws)"]
    Hub["MarketHub (In-Memory Cache + Tick Bus)"]
    Engine["UserLock + TradingEngine + LiquidationMonitor + FundingMonitor"]
    DB[("SQLite (Prisma)")]
    Binance["Binance Futures (REST + Dual WS)"]

    Browser <-->|"HTTP /api/* + JWT Cookie"| Server
    Browser <-->|"WebSocket /ws"| Server
    Server --> Engine
    Server --> Hub
    Engine <-->|"$transaction"| DB
    Hub -->|"tick / funding event"| Engine
    Binance -->|"markPrice / depth / kline"| Hub
    Shared -.->|"SSOT Types & Math"| Browser
    Shared -.->|"SSOT Types & Math"| Server
```

- **먼저 열어볼 파일**
  - 설계·규칙·스크립트: [`SPEC.md`](./SPEC.md), [`GEMINI.md`](./GEMINI.md), [`package.json`](./package.json)
  - 조립 루트(Composition Root): [`apps/server/src/app.ts`](./apps/server/src/app.ts), [`apps/server/src/config.ts`](./apps/server/src/config.ts), [`apps/web/src/App.tsx`](./apps/web/src/App.tsx)
- **실무 아키텍처 5대 질문**
  1. **상태 소유권(Source of Truth)**: 잔고·포지션·주문·원장의 진실은 SQLite DB, 실시간 시세의 진실은 `MarketHub` 메모리, 프론트엔드 Zustand는 렌더링용 캐시라는 계층이 명확한가?
  2. **모듈 의존성 방향(DAG)**: `packages/shared` ← `apps/server` / `apps/web`의 단방향 구조가 지켜지고, 비즈니스 엔진(`engine/`)이 HTTP 라우트나 UI에 오염되어 있지 않은가?
  3. **신뢰 경계 & Fail-Fast**: [`config.ts`](./apps/server/src/config.ts)가 `JWT_SECRET` 누락이나 플레이스홀더(`replace-with-...`, 예시 비밀키)를 부팅 시점에 즉시 차단하는가?
  4. **테스트 백도어 격리(Kill Switch)**: [`app.ts`](./apps/server/src/app.ts)에서 시세 조작 라우트(`/api/test/*`)가 `ENABLE_TEST_CONTROLS && MARKET_MODE === 'mock' && NODE_ENV !== 'production'` **3중 조건**을 모두 만족할 때만 등록되는가?
  5. **종료 생명주기(Graceful Shutdown)와 확장 한계**: [`app.ts`](./apps/server/src/app.ts)의 `onClose`가 `fundingMonitor.stop()` → `liquidationMonitor.stop()` → `wsServer.stop()` → `marketHub.stop()` → `Promise.all([liquidationMonitor.waitForPending(), fundingMonitor.waitForPending()])` → `prisma.$disconnect()` 순으로 정리하는지 확인하고, 현재 구조(SQLite + 인메모리 `UserLock`)가 **단일 서버 인스턴스 전제**임을 인지합니다.

---

### 2단계 · [필수] 데이터 모델 · 단일 계약 · 도메인 불변식

> *"Bad programmers worry about the code. Good programmers worry about data structures and their relationships."* — Linus Torvalds

모노레포에서는 **DB 스키마**와 **공유 패키지(`packages/shared`)**만 정독해도 시스템의 절반 이상이 머리에 잡힙니다.

- **먼저 열어볼 파일**
  - DB 스키마: [`apps/server/prisma/schema.prisma`](./apps/server/prisma/schema.prisma)
  - 단일 계약 & 도메인 수식: [`packages/shared/src/constants.ts`](./packages/shared/src/constants.ts), [`packages/shared/src/api.ts`](./packages/shared/src/api.ts), [`packages/shared/src/schemas.ts`](./packages/shared/src/schemas.ts), [`packages/shared/src/futures-math.ts`](./packages/shared/src/futures-math.ts)
- **실무 체크포인트**
  1. **DB 레벨 불변식 강제**:
     - `Position`의 `@@unique([userId, symbol])`가 단방향(One-Way) 심볼당 1포지션 규칙을 앱 로직뿐 아니라 DB 제약으로도 강제하는가?
     - `FundingPayment`의 `@@unique([userId, symbol, fundingTime])`가 8시간 펀딩피 정산 슬롯의 중복 지급·차감을 DB 레벨에서 멱등하게 차단하는가?
     - `User`의 `email`/`nickname` `@unique`와 `Order`의 `@@index([userId, status])`, `@@index([symbol, status])` 인덱스가 틱 감시 루프의 풀 테이블 스캔을 막는가?
  2. **단일 진실 공급원(SSOT) 일관성**:
     - uPnL, ROE%, 청산가, 마진 비율, 수수료, 펀딩피(`calculateFundingFee`, `allocateFundingPayment`), 격리 마진·레버리지 조정(`calculateMaxAddableIsolatedMargin`, `calculateMaxRemovableIsolatedMargin`, `planLeverageAdjustment`), 틱 라운딩(`roundPrice`, `roundQuantity`, `roundUsdt`) 공식이 [`futures-math.ts`](./packages/shared/src/futures-math.ts) 한 곳에 정의되어 있고, 프론트([`order-form-math.ts`](./apps/web/src/lib/order-form-math.ts))와 백엔드가 중복 구현 없이 이를 공유하는가?
  3. **입력 경계 방어**:
     - [`schemas.ts`](./packages/shared/src/schemas.ts)가 `NaN`, `Infinity`, `0` 이하 수량·가격, 허용 범위 밖 레버리지(`1~100`), 미지원 심볼을 라우트 진입 단계에서 차단하는가?
  4. **타입 트레이드오프 인지**:
     - `schema.prisma`는 금액·수량에 IEEE-754 `Float`를 사용합니다. 모의 거래소에서는 라운딩 헬퍼로 제어되지만, 실거래(Real Money)로 확장할 경우 `Decimal` 또는 정수 최소 단위(Fixed-Point) 전환이 필수입니다.

---

### 3단계 · [정독 집중] 고위험 코어 감사 — 4대 축

AI는 겉보기에 깔끔한 코드를 잘 짜지만, **① 보안/인증, ② 동시성/트랜잭션, ③ 비동기 루프/백프레셔, ④ 외부 I/O·리소스 누수**에서 치명적인 결함을 숨기기 쉽습니다. 코드 독해 에너지의 대부분은 이 4대 축에 집중합니다.

#### 축 A · 보안 & 인증 경계 (Security & Auth)
- **대상 파일**: [`apps/server/src/auth/password.ts`](./apps/server/src/auth/password.ts), [`apps/server/src/auth/jwt.ts`](./apps/server/src/auth/jwt.ts), [`apps/server/src/auth/routes.ts`](./apps/server/src/auth/routes.ts), [`apps/server/src/ws/ws-server.ts`](./apps/server/src/ws/ws-server.ts), [`apps/server/src/routes/orders.ts`](./apps/server/src/routes/orders.ts), [`apps/server/src/routes/positions.ts`](./apps/server/src/routes/positions.ts), [`apps/server/src/routes/account.ts`](./apps/server/src/routes/account.ts)
- **점검 항목**:
  - 비밀번호 해싱이 랜덤 16-byte 솔트 + `scrypt` + 타이밍 공격 방지(`timingSafeEqual`)를 사용하는가?
  - 회원가입 동시 요청 유니크 충돌(`P2002`)을 500이 아닌 `409 CONFLICT`로 처리하는가?
  - 쿠키 옵션(`httpOnly: true`, `sameSite: 'lax'`, `secure`)이 의도대로 적용되는가?
  - 모든 보호 API가 `requireAuth`를 거치고, 주문 취소·TP/SL 수정·포지션 청산·격리 마진 조정(`PATCH /api/positions/:symbol/margin`)·펀딩피 이력 조회(`GET /api/account/funding`) 시 반드시 `req.userId` 소유권 검증으로 **타인 리소스 접근(IDOR)**을 차단하는가?
  - `/ws` 미인증 연결에는 공개 시세만 전송되고, `ACCOUNT_UPDATE`·`USER_EVENT`는 인증된 `userId` 소켓에만 격리 전송되는가?

#### 축 B · 동시성 & 트랜잭션 원자성 (Concurrency & Atomicity)
- **대상 파일**: [`apps/server/src/engine/user-lock.ts`](./apps/server/src/engine/user-lock.ts), [`apps/server/src/engine/trading-engine.ts`](./apps/server/src/engine/trading-engine.ts), [`apps/server/src/engine/fill-executor.ts`](./apps/server/src/engine/fill-executor.ts), [`apps/server/src/engine/liquidation-settlement.ts`](./apps/server/src/engine/liquidation-settlement.ts), [`apps/server/src/engine/funding-settlement.ts`](./apps/server/src/engine/funding-settlement.ts)
- **점검 항목**:
  - [`user-lock.ts`](./apps/server/src/engine/user-lock.ts): 내부 콜백이 예외를 던져도 `finally`에서 `release()`와 `tails.delete()`가 항상 실행되어 **영구 데드락이나 Map 누수**가 없는가?
  - **원자성**: 잔고 변경, 포지션 갱신, 주문 상태 변경, `Trade`·`FundingPayment` 생성, `LedgerEntry` 기록이 **단일 `prisma.$transaction`** 안에서 커밋되는가?
  - **연쇄 정산 & 라이브 레버리지 원자성**: [`funding-settlement.ts`](./apps/server/src/engine/funding-settlement.ts)가 펀딩피 차감 직후 동일 `UserLock` 안에서 `settleUserLiquidations`를 즉시 연쇄 실행해 파산 상태를 방치하지 않는가? 또 포지션 보유 중 레버리지 변경 시 포지션과 오픈 `LIMIT` 주문의 `lockedMargin`을 단일 트랜잭션으로 재계산하는가?
  - **부수효과(Side-Effect) 분리**: WebSocket 알림(`notifyAccountUpdate` / `notifyUserEvent`)이 DB 트랜잭션 **커밋 성공 이후**에만 발행되는가? *(트랜잭션 내부 발행 시 롤백되어도 가짜 체결 알림이 전송됨)*
  - **리셋 라운드 격리**: 계좌 리셋(`lastResetAt`) 이후 주문·체결·펀딩피 이력(`/api/account/funding`)·포트폴리오(`totalFundingFee` 포함)·리더보드 집계가 `createdAt > lastResetAt` 기준의 현재 라운드만 조회하고, `LedgerEntry`(`FUNDING_FEE` 포함)는 전체 감사 이력을 유지하는가?

#### 축 C · 비동기 루프 & 백프레셔 (Tick · Funding Loop & Backpressure)
- **대상 파일**: [`apps/server/src/engine/liquidation-monitor.ts`](./apps/server/src/engine/liquidation-monitor.ts), [`apps/server/src/engine/funding-monitor.ts`](./apps/server/src/engine/funding-monitor.ts)
- **점검 항목**:
  - 고빈도 틱 유입 시 `inFlightSymbols` + `pendingRescan` **코얼레싱(Coalescing)**으로 심볼당 1개 평가 루프만 실행하고, 실행 중 새 틱이 오면 1회만 재스캔하도록 백프레셔를 제어하는가?
  - 피드 폴백(`SIMULATED_FALLBACK`) 또는 `live` 미연결 상태에서 `isLiquidationMonitoringActive()`가 `false`를 반환해 **허위 강제청산과 지연 펀딩 정산을 차단**하는가?
  - [`liquidation-settlement.ts`](./apps/server/src/engine/liquidation-settlement.ts)가 불필요한 쓰기 락을 피하기 위해 **사전 읽기 프리체크(Fast Pre-Check)** 후 청산 대상이 있을 때만 쓰기 트랜잭션을 여는가?
  - [`funding-monitor.ts`](./apps/server/src/engine/funding-monitor.ts)가 롤오버 이벤트 + 1초 타이머의 이중 트리거를 `settledSlots`와 DB 유니크 제약으로 중복 차단하고, 60초 초과 오프라인 갭에서는 과거 펀딩피를 소급 정산하지 않고 건너뛰는가?

#### 축 D · 외부 I/O & 리소스 누수 (External Feeds, AI Copilot SSE & Lifecycle)
- **대상 파일**: [`apps/server/src/market/binance-feed.ts`](./apps/server/src/market/binance-feed.ts), [`apps/server/src/market/market-hub.ts`](./apps/server/src/market/market-hub.ts), [`apps/server/src/ws/ws-server.ts`](./apps/server/src/ws/ws-server.ts), [`apps/server/src/routes/copilot.ts`](./apps/server/src/routes/copilot.ts), [`apps/server/src/copilot/gemini-provider.ts`](./apps/server/src/copilot/gemini-provider.ts), [`apps/server/src/copilot/guardrails.ts`](./apps/server/src/copilot/guardrails.ts), [`apps/server/src/copilot/action-executor.ts`](./apps/server/src/copilot/action-executor.ts), [`apps/server/src/copilot/rate-limiter.ts`](./apps/server/src/copilot/rate-limiter.ts)
- **점검 항목**:
  - Binance Futures WS가 공개 시세(`/market/stream`)와 호가(`/public/stream`)로 분리 연결되어 있고, 비정상 외부 페이로드(`NaN`, 빈 문자열, 누락 필드)를 `parseStrictFiniteNumber` 등으로 방어하는가?
  - 연결 끊김 시 백오프 재연결을 수행하고, `stop()` 호출 시 타이머·소켓·이벤트 리스너가 모두 정리되는가?
  - [`ws-server.ts`](./apps/server/src/ws/ws-server.ts)에서 소켓 `close`/`error` 시 `clients` Set과 `userClients` Map(빈 Set 포함)에서 누수 없이 제거되는가?
  - **AI 코파일럿 비밀키 격리 & Rate Limit**: `GEMINI_API_KEY`가 서버 [`config.ts`](./apps/server/src/config.ts)·[`gemini-provider.ts`](./apps/server/src/copilot/gemini-provider.ts) 내부에만 격리되어 클라이언트 응답·에러 로그에 노출되지 않으며, [`rate-limiter.ts`](./apps/server/src/copilot/rate-limiter.ts)가 SSE `reply.hijack()` 이전에 분당/UTC 일일 호출 한도 초과를 `429 RATE_LIMITED`로 차단하는가?
  - **AI 코파일럿 서버 하드 가드레일**: AI 모델이 산출한 수량·증거금·청산가·TP/SL을 신뢰하지 않고 [`guardrails.ts`](./apps/server/src/copilot/guardrails.ts)가 `futures-math`로 직접 재계산·검증하며, 최대 레버리지/1회 최대 비중 초과·반대 포지션 반전·`LOW` 확신 시 `autoExecute`를 강제 보류하고, [`action-executor.ts`](./apps/server/src/copilot/action-executor.ts)가 실행 직전 `>1.0%` 시세 급변을 `409 PRICE_DRIFT`로 차단하는가?
  - **SSE 리소스 정리 & Grounding URL 정제**: [`routes/copilot.ts`](./apps/server/src/routes/copilot.ts)가 `request.raw` `'aborted'` 및 `reply.raw` `'close'` 시 `AbortController.abort()`로 업스트림 Gemini/Binance 호출을 즉시 중단하고 `finally`에서 리스너와 응답 스트림을 정리하며, [`gemini-provider.ts`](./apps/server/src/copilot/gemini-provider.ts)가 Grounding 출처 URL을 `http:`/`https:` 프로토콜로만 허용하는가?

---

### 4단계 · [흐름 추적] 수직 관통 트레이싱 — 대표 시나리오 2개

프론트엔드 컴포넌트를 파일별로 훑지 말고, **시스템을 가로지르는 대표 시나리오 2개(사용자 주도 쓰기 1개 + 서버 주도 비동기 1개)**만 끝에서 끝까지 따라갑니다.

#### Slice A · 사용자 주도 쓰기 흐름 (시장가 주문 → 체결 → 화면 반영)
```mermaid
sequenceDiagram
    participant UI as OrderForm / trading-store
    participant API as POST /api/orders
    participant Lock as UserLock + TradingEngine
    participant DB as SQLite (Prisma $transaction)
    participant WS as WsServer -> ws-bridge
    participant View as PositionsTable + Toast

    UI->>API: 주문 요청 (JWT Cookie + Zod body)
    API->>Lock: requireAuth -> userLock.withLock(userId)
    Lock->>DB: 잔고·마진 검증 + executeFillTx + Trade/Ledger 커밋
    DB-->>Lock: 커밋 완료
    Lock-->>API: CreateOrderResponse (201)
    Lock->>WS: notifyAccountUpdate + notifyUserEvent (커밋 후)
    WS->>View: ACCOUNT_UPDATE(상태 동기화) + USER_EVENT(토스트 전담)
```
- **따라갈 파일**: [`OrderForm.tsx`](./apps/web/src/components/order/OrderForm.tsx) → [`trading-store.ts`](./apps/web/src/stores/trading-store.ts) → [`orders.ts`](./apps/server/src/routes/orders.ts) → [`trading-engine.ts`](./apps/server/src/engine/trading-engine.ts) → [`fill-executor.ts`](./apps/server/src/engine/fill-executor.ts) → [`ws-server.ts`](./apps/server/src/ws/ws-server.ts) → [`ws-bridge.ts`](./apps/web/src/lib/ws-bridge.ts) → [`PositionsTable.tsx`](./apps/web/src/components/positions/PositionsTable.tsx)
- **핵심 UX 불변식**: WebSocket 연결 중(`wsStatus === 'connected'`)에는 서버 `USER_EVENT`가 체결·청산 토스트를 전담하고, 클라이언트가 중복 토스트를 발행하지 않는지 확인합니다.

#### Slice B · 서버 주도 비동기 흐름 (마크가 급변 → 자동 TP/SL 또는 강제청산)
```mermaid
sequenceDiagram
    participant Feed as BinanceFeed / MockFeed
    participant Hub as MarketHub ('tick')
    participant Mon as LiquidationMonitor
    participant Lock as UserLock + settleUserLiquidations
    participant DB as SQLite (Prisma $transaction)
    participant WS as WsServer -> Client

    Feed->>Hub: markPrice 업데이트
    Hub->>Mon: emit('tick', symbol)
    Mon->>Mon: inFlightSymbols / pendingRescan 코얼레싱
    Mon->>Lock: 유저별 userLock.withLock(userId)
    Lock->>DB: 프리체크 -> 지정가/TP·SL/2-Pass 격리·교차 청산 커밋
    Lock->>WS: ACCOUNT_UPDATE + USER_EVENT 브로드캐스트
```
- **따라갈 파일**: [`binance-feed.ts`](./apps/server/src/market/binance-feed.ts) → [`market-hub.ts`](./apps/server/src/market/market-hub.ts) → [`liquidation-monitor.ts`](./apps/server/src/engine/liquidation-monitor.ts) → [`liquidation-settlement.ts`](./apps/server/src/engine/liquidation-settlement.ts) → [`ws-server.ts`](./apps/server/src/ws/ws-server.ts)

---

### 5단계 · [신뢰도 검증] 검증 하네스 감사 (Verifying the Verifiers)

에이전틱 엔지니어링에서 가장 중요한 습관은 **"테스트가 초록불이다"를 그대로 믿지 않고, 테스트와 가드레일 자체의 신뢰도를 의심하고 검증하는 것**입니다.

- **먼저 열어볼 파일**
  - 전체 파이프라인 명세: [`TESTING.md`](./TESTING.md), [`scripts/run-regression.mjs`](./scripts/run-regression.mjs), [`.github/workflows/ci.yml`](./.github/workflows/ci.yml)
  - 정적 가드레일: [`scripts/audit-guardrails.mjs`](./scripts/audit-guardrails.mjs)
  - 핵심 테스트 샘플: [`futures-math.property.test.ts`](./packages/shared/src/__tests__/futures-math.property.test.ts), [`trading-engine.test.ts`](./apps/server/src/__tests__/trading-engine.test.ts), [`funding-settlement.test.ts`](./apps/server/src/__tests__/funding-settlement.test.ts), [`position-management.test.ts`](./apps/server/src/__tests__/position-management.test.ts), [`api-integration.test.ts`](./apps/server/src/__tests__/api-integration.test.ts), [`trading-flow.spec.ts`](./e2e/trading-flow.spec.ts)
- **AI 테스트 스멜 5대 진단**
  1. **우회·변조 차단**: [`audit-guardrails.mjs`](./scripts/audit-guardrails.mjs)가 `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, 명시적 `any`, `.skip/.only`, PR diff 내 테스트 삭제 및 `expect()` 순감소를 실제로 차단하는가?
  2. **자기 모킹(Testing the Mock)**: 백엔드 통합 테스트가 DB나 엔진을 가짜로 모킹하지 않고 실제 임시 SQLite + Prisma + Fastify `inject`/`injectWS`를 통과하는가?
  3. **실패·경계 경로(Negative Path)**: 성공 경로(Happy Path) 외에 잔고 부족, TP/SL 역전, 마진 모드 전환 `409 POSITION_EXISTS`, 격리 마진·라이브 레버리지 조정 경계(`400 INSUFFICIENT_MARGIN`/`400 INVALID_ORDER`), 동시 주문 레이스, `503 MARKET_UNAVAILABLE`, 계좌 리셋 후 집계 격리까지 검증하는가?
  4. **속성 기반 퍼징(Property-Based)**: `fast-check`로 무작위 입력 수천 회에 대해 수학 불변식(청산가·uPnL·슬라이더·펀딩피 배분·격리 마진 제거/레버리지 조정 항등식)을 검증하는가?
  5. **커버리지 숫자 너머의 사각지대**: `npm run test:coverage` 실행 후 퍼센트 숫자만 보지 말고, 미커버(Uncovered) 라인이 단순 UI 렌더링인지 치명적 에러·청산 분기인지 구분합니다.

---

## 3. 목적별 실전 리딩 루트 (어디까지 볼 것인가?)

실무에서는 매번 모든 단계를 똑같은 깊이로 보지 않고, **현재 목적에 맞게 범위를 선택**합니다.

| 현재 목적 | 권장 리딩 범위 | 도달 기준 |
|---|---|---|
| **트랙 A · 전체 이해 & 설명/면접 대비** | **1단계(아키텍처) + 2단계(스키마·수식) + 4단계(시퀀스 2개)** | 시스템 구조, DB 관계, 주문 체결·강제청산 흐름을 막힘없이 설명 가능 |
| **트랙 B · 기능 추가 & 버그 디버깅** | **트랙 A + 3단계 중 수정 대상 축 + 5단계 관련 테스트** | 변경이 영향을 주는 경계와 회귀 방지 테스트 위치를 정확히 파악 |
| **트랙 C · 실제 배포 & 운영 감사** | **1~5단계 전체 + 섹션 4 Watchlist 6개 + 외부 정적/보안 툴** | 보안·동시성·장애 복구·확장 한계에 대한 명시적 대응 완료 |

---

## 4. 이 프로젝트 실전 리뷰 요약 (강점 & Watchlist)

실제 코드를 직접 확인한 기준의 **객관적 강점**과 **운영·확장 전 짚고 갈 Watchlist**입니다.

### 잘 갖춰진 강점 (Keep)
- **단일 계약 + 속성 기반 검증**: `packages/shared`에 DTO·Zod·선물 수식을 단일화하고 `fast-check`(3,250회 무작위 퍼징)로 수학 불변식을 검증합니다.
- **동시성·백프레셔 설계**: `UserLock` 직렬화 락 + `LiquidationMonitor`의 `inFlightSymbols`/`pendingRescan` 코얼레싱 + 사전 읽기 프리체크 + `FundingMonitor` 멱등 정산·연쇄 청산 패턴이 명확합니다.
- **테스트 백도어 3중 잠금**: `/api/test/*`가 `ENABLE_TEST_CONTROLS` · `MARKET_MODE=mock` · `NODE_ENV !== 'production'` 3중 가드 뒤에 격리되어 있습니다.
- **프로덕션 빌드 기반 E2E + 무에러 진단**: `npm run test:regression`이 실제 `dist/` 산출물을 띄우고, `e2e/helpers.ts`의 `attachDiagnostics()`로 콘솔·네트워크·페이지 에러 0건을 강제합니다.
- **우회 방지 가드레일**: `audit-guardrails.mjs` + `.githooks/pre-commit` + CI diff 감사가 타입 우회와 테스트 축소를 자동 차단합니다.

### 운영·확장 시 점검할 Watchlist
> 모의 거래소 MVP 범위에서는 의도된 트레이드오프이지만, **공개 배포·트래픽 증가·실거래 확장 시 우선 점검해야 할 항목**입니다.

1. **복잡도 핫스팟 (Hotspot Files)**: [`apps/server/src/engine/trading-engine.ts`](./apps/server/src/engine/trading-engine.ts) (~1,386줄)와 [`apps/server/src/market/binance-feed.ts`](./apps/server/src/market/binance-feed.ts) (~954줄)는 레포 내 최대 파일입니다([`GEMINI.md`](./GEMINI.md) 권장 기준 300줄 초과). 기능 변경 시 버그가 가장 유입되기 쉬우므로 우선 리뷰 및 분리 후보로 관리합니다.
2. **리버스 프록시 뒤 HTTPS `Secure` 쿠키**: [`apps/server/src/auth/routes.ts`](./apps/server/src/auth/routes.ts)가 `setAuthCookie(reply, token, request.protocol === 'https')`를 사용하지만, [`apps/server/src/app.ts`](./apps/server/src/app.ts) Fastify 생성자에 `trustProxy`가 설정되어 있지 않습니다. Nginx·ALB·Cloudflare 등 TLS 종단 프록시 뒤 배포 시 `trustProxy` 활성화가 필요합니다.
3. **WebSocket `Origin` 검증 (CSWSH 심층 방어)**: HTTP API는 `@fastify/cors`로 `CLIENT_ORIGIN`을 제한하지만, [`apps/server/src/ws/ws-server.ts`](./apps/server/src/ws/ws-server.ts)의 `/ws` 업그레이드 핸들러는 쿠키 인증 시 `req.headers.origin` 허용 목록을 별도로 검사하지 않습니다. `SameSite=Lax`가 1차 방어를 하지만 공개 배포 시 명시적 Origin 검증 추가가 권장됩니다.
4. **인증·주문 Rate Limiting 및 이벤트 루프 부하**: [`apps/server/src/auth/password.ts`](./apps/server/src/auth/password.ts)는 동기 `scryptSync`를 사용하며 로그인/회원가입/주문 API에 별도 Rate Limit이 없습니다. 공개 배포 시 `@fastify/rate-limit` 및 비동기 `crypto.scrypt` 전환을 검토합니다.
5. **단일 인스턴스 전제 아키텍처**: SQLite 단일 파일 DB와 프로세스 내 메모리 `Map` 기반 [`UserLock`](./apps/server/src/engine/user-lock.ts)은 단일 서버 인스턴스에서만 직렬화를 보장합니다. 수평 확장 시 PostgreSQL + 분산 락(또는 DB 행 잠금 `SELECT ... FOR UPDATE`) 전환이 필요합니다.
6. **금융 수치 정밀도 (`Float`)**: [`schema.prisma`](./apps/server/prisma/schema.prisma)의 금액·수량 컬럼이 IEEE-754 `Float`입니다. 모의 거래소에서는 라운딩으로 충분하지만, 실거래·회계 원장 시스템에서는 `Decimal` 또는 정수 최소 단위(Fixed-Point) 저장이 필수입니다.

---

## 5. 실무자 코드 분석 툴킷 & 자가 점검 체크리스트

### 5.1 이 프로젝트 내장 검증 명령어
```bash
# 1. 우회 주석·any·테스트 변조 정적 감사
npm run audit:guardrails

# 2. 단위·통합 테스트 + V8 커버리지 리포트 (미커버 사각지대 확인)
npm run test:coverage

# 3. 전체 7단계 회귀 게이트 (Guardrail -> Prisma -> Lint -> Typecheck -> Build -> Vitest -> Playwright E2E)
npm run test:regression
```

### 5.2 외부 실무 표준 분석 도구 (필요 시 선택 활용)

| 목적 | 실무 표준 도구 | 활용 용도 |
|---|---|---|
| **데드코드·미사용 export 탐지** | **Knip** (`npx knip`) | AI 리팩토링 후 남은 안 쓰는 파일, export, npm 의존성 자동 적발 |
| **의존성 그래프·순환 참조** | **dependency-cruiser**, **Madge** | 워크스페이스 간 계층 위반 및 순환 import 시각화·차단 |
| **보안 정적 감사 (SAST)** | **Semgrep**, **CodeQL**, **SonarQube** | 인증 누락, 인젝션, 시크릿 노출, 위험 패턴 자동 스캔 |
| **E2E 실행 타임라인 분석** | **Playwright Trace Viewer** (`npx playwright show-trace`) | 코드를 읽지 않고 실제 요청·WS·DOM 변화를 프레임 단위로 역추적 |
| **실시간 네트워크·WS 분석** | **Chrome DevTools (Network → WS)** | `MARKET_MODE=auto` 실행 중 송수신 프레임과 페이로드 빈도 점검 |
| **코드베이스 문서화·요약** | **DeepWiki**, **Repomix** | 레포 전체를 모듈별 위키 및 아키텍처 개요로 구조화 |

### 5.3 적대적 AI 교차 리뷰 (Fresh Session Red-Teaming)
Anthropic 등 실무 가이드에서 권장하듯, **코드를 작성한 대화 맥락이 전혀 없는 새 세션(또는 다른 모델)**에게 감사관 역할을 맡겨 맹점을 교차 검증합니다.

```text
[교차 리뷰 프롬프트 예시]
너는 금융 거래소 백엔드 시니어 보안·동시성 감사관이다.
apps/server/src/engine/ 와 apps/server/src/auth/ 만 읽고,
칭찬이나 스타일 제안은 생략한 채 다음 4가지 결함만 근거 라인과 함께 보고하라:
1. 동시 요청(레이스 컨디션)으로 잔고가 복제되거나 음수가 될 수 있는 경로
2. 인증/인가 우회 또는 타인 리소스(IDOR) 접근 가능성
3. 트랜잭션 롤백 시 외부 상태(WS 알림·메모리 캐시)가 불일치하는 경로
4. 외부 입력(Binance WS / HTTP body)으로 서버 크래시·메모리 누수를 유발할 수 있는 경로
```

### 5.4 자가 점검 체크리스트 (Review Sign-Off)
- [ ] **1단계 · 아키텍처**: [`SPEC.md`](./SPEC.md), [`apps/server/src/app.ts`](./apps/server/src/app.ts), [`apps/server/src/config.ts`](./apps/server/src/config.ts)에서 프로세스 구조, 상태 소유권, 테스트 라우트 3중 격리, `onClose` 종료 순서를 확인했다.
- [ ] **2단계 · 계약/스키마**: [`apps/server/prisma/schema.prisma`](./apps/server/prisma/schema.prisma)의 제약·인덱스와 [`packages/shared/src/futures-math.ts`](./packages/shared/src/futures-math.ts), [`schemas.ts`](./packages/shared/src/schemas.ts)를 확인했다.
- [ ] **3단계 · 고위험 코어**:
  - [ ] 보안/인증: [`password.ts`](./apps/server/src/auth/password.ts), [`jwt.ts`](./apps/server/src/auth/jwt.ts), [`auth/routes.ts`](./apps/server/src/auth/routes.ts) 및 주요 라우트의 `requireAuth`/소유권 검증을 확인했다.
  - [ ] 동시성/엔진: [`user-lock.ts`](./apps/server/src/engine/user-lock.ts), [`trading-engine.ts`](./apps/server/src/engine/trading-engine.ts), [`fill-executor.ts`](./apps/server/src/engine/fill-executor.ts), [`liquidation-settlement.ts`](./apps/server/src/engine/liquidation-settlement.ts), [`funding-settlement.ts`](./apps/server/src/engine/funding-settlement.ts)의 락·트랜잭션·연쇄 정산·커밋 후 알림 순서를 확인했다.
  - [ ] 틱·펀딩 루프/외부 피드: [`liquidation-monitor.ts`](./apps/server/src/engine/liquidation-monitor.ts), [`funding-monitor.ts`](./apps/server/src/engine/funding-monitor.ts), [`binance-feed.ts`](./apps/server/src/market/binance-feed.ts), [`ws-server.ts`](./apps/server/src/ws/ws-server.ts)의 백프레셔·폴백 중지·멱등 정산·소켓 정리 로직을 확인했다.
- [ ] **4단계 · 수직 관통**: 시장가 주문(Slice A)과 마크가 급변 청산(Slice B) 흐름을 프론트↔백엔드 끝까지 1회 따라가 보았다.
- [ ] **5단계 · 검증 하네스**: `npm run test:coverage`와 `npm run test:regression` 결과를 직접 확인하고, [`scripts/audit-guardrails.mjs`](./scripts/audit-guardrails.mjs) 및 핵심 테스트의 assertion 품질을 점검했다.
- [ ] **Watchlist 판단**: 섹션 4의 6가지 Watchlist 중 현재 목표(학습·포트폴리오·실서비스 배포)에 따라 보완할 항목을 선별했다.

---

## 6. 참고 출처 (References)

> 본 문서의 5단계 프레임워크는 공식 국제 표준이 아니라, 아래 글로벌 1차 엔지니어링 자료들의 핵심 원칙을 **CryptoFutures Sim** 코드베이스 감사 목적에 맞게 통합 재구성한 가이드입니다.

- **Andrej Karpathy** — *Vibe Coding* 개념 정립 (2025)
- **Simon Willison** (`simonwillison.net`) — *Vibe Coding* vs. *Agentic Engineering* 및 프로덕션 책임 원칙
- **Birgitta Böckeler** (`martinfowler.com`, *Exploring Generative AI* 시리즈) — *"I Still Care About the Code"*, 마이크로 리스크 평가, 다이어그램 및 결정적 테스트 하네스 중심 검증
- **Addy Osmani** (`addyosmani.com`) — *Comprehension Debt*, 스펙 우선 워크플로우(`/spec` → `/plan` → `/build` → `/test`), 다축 코드 리뷰 게이트
- **Google Engineering Practices** (`eng-practices`) — 아키텍처·설계·테스트 우선 코드 리뷰 기준
- **Anthropic** (`claude.com`, *Claude Code Best Practices*) — 작성 세션과 분리된 새 에이전트 교차 리뷰, 로컬 검증 루프 강제, 고위험 경로 위협 모델링
- **Mitchell Hashimoto** (`mitchellh.com`) — 데이터 흐름·아키텍처 인간 통제 및 가드레일 기반 에이전트 협업
- **Google DORA** (`dora.dev`), **Stack Overflow Developer Survey** (`stackoverflow.blog`), **Gergely Orosz** (*The Pragmatic Engineer*) — AI 도입 이후 리뷰 병목(Verification Tax · PR Inflation) 실증 분석
