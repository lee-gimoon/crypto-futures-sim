# CryptoFutures Sim — 테스트 목록 & 파이프라인 가이드 (`TESTING.md`)

> 이 문서는 **CryptoFutures Sim** 프로젝트의 전체 테스트 구성(52개 파일 · 389개 실행 케이스, 별도로 Spring JUnit 13개 파일 · 146개 케이스)과 **로컬 PC**(`Stop` 훅 · `test:regression` · `pre-commit`) ↔ **GitHub Actions CI**(`ci.yml`)의 정확한 실행 순서 및 동작 방식을 정리한 기준 문서입니다.

---

## 1. 전체 검증 흐름 한눈에 보기 (4단계 방어선 · 실제 작업 순서)

```text
[1단계: 로컬 전체 회귀 (구현 직후 · 커밋 전 — .agents/hooks.json Stop 훅 자동 강제)]
 npm run test:regression (scripts/run-regression.mjs)
  1. Guardrail Audit (전체 스캔)
  2. Prisma Generate
  3. ESLint
  4. Typecheck (shared 빌드 → server → web → e2e)
  5. Production Build (shared → server → web)
  6. Vitest 362개 + V8 커버리지 임계치
  7. Playwright E2E 27개 (프로덕션 dist/ 대상, MARKET_MODE=mock)
  └─ ALL PASS 시 .git/antigravity-regression-receipt.json 영수증 자동 기록 (Stop 훅이 1초 대조)
           │
           ▼ (UI · 차트 · 주요 흐름 변경 시, 커밋 전)
[2단계: 실데이터 브라우저 시각 검수 (로컬 · 수동)]
 npm run dev (MARKET_MODE=auto, 실제 Binance 실시간 피드, 포트 4000/5173)
           │
           ▼ git commit
[3단계: 커밋 직전 최종 안전핀 (로컬 Git 훅)]
 .githooks/pre-commit
  ├─ Guardrail Audit (--staged --protect-harness)
  ├─ ESLint
  └─ Typecheck (shared + all)
           │
           ▼ git push origin master (또는 PR)
[4단계: 원격 클린 서버 검증 (GitHub Actions - ubuntu-latest)]
 .github/workflows/ci.yml
  ├─ Job 1: Audit, Static Checks, Build & Vitest (1~6단계 + PR diff 감사 + 커버리지 업로드)
  │    │  (Job 1 성공 시에만 진행: needs)
  │    ▼
  ├─ Job 2: Playwright E2E Regression (전체 빌드 → 프로덕션 dist/ 대상 E2E 27개, 실패 시 리포트 업로드)
  └─ Job 3: Spring Boot JUnit & Playwright E2E (Job 1과 동시에 시작)
```

> 모든 자동화 단계는 **Fail-Fast(앞 단계가 1개라도 실패하면 즉시 중단)** 방식으로 동작합니다.

---

## 2. 테스트 분야별 구성 요약 (총 52개 파일 · 389개 케이스)

| 분야 (테스트 유형) | 도구 / 환경 | 파일 수 | 실행 케이스 수 | 역할 |
|---|---|---:|---:|---|
| **0. 정적 검증 & 가드레일** | `audit-guardrails.mjs`, `stop-regression-gate.mjs`, ESLint, `tsc`, Vite Build | - | - | `any`·우회 주석·테스트 변조·하네스 파일 임의 수정 차단, 에이전트 종료 시 회귀 통과 영수증 강제, 문법·타입·빌드 검증 |
| **1. 단위 테스트 (Unit)** | Vitest (`node` / `jsdom` 유틸) | 19개 | 157개 | 선물 수식, 기술지표(`EMA`/`RSI`/`ATR`/지지·저항/호가 불균형), 코파일럿 가드레일·심볼 인텐트·의도 라우터·파생 클라이언트·Rate Limiter·Gemini 2-스텝 스트리밍 파서·SSE 파서, 설정 검증, 가드레일·DB 푸시·`Stop` 훅 영수증 스크립트, 포매터, 캔들·초기 표시 여백·수평선 계산, 주문 폼 수학, 피드 파싱/복구, WS 클라이언트·재연결 후 데이터 재조회, API 오류 처리 |
| **2. 속성 기반 테스트 (Property-Based)** | Vitest + `fast-check` | 2개 | 13개 *(무작위 3,250회)* | 수학 불변식(청산가·uPnL·슬라이더·펀딩피 배분·격리 마진 제거/레버리지 조정 항등식) 전수 퍼징 |
| **3. 상태 스토어 테스트 (Store Unit)** | Vitest (`node`) | 4개 | 40개 | Zustand `auth-store`, `trading-store`, `market-store`, `copilot-store`(패널 너비 클램프·리셋·`text_delta` 누적·계좌 리셋 만료 연동) 동기화 |
| **4. React 컴포넌트·라우팅 테스트 (Component)** | Vitest (`jsdom`) + Testing Library | 15개 | 67개 | `MarketTickerBar`(심볼 상자·등락률 클릭 전환), `OrderForm`(연속 슬라이더·TP/SL 빠른 `%` 프리셋·롱/숏 분리 미리보기), `OrderBook`(보기 필터·스프레드·잔량 비율 바), `PositionsTable`, `TpSlModal`, `PositionManagementModals`, `FundingHistoryTable`, `FeedStatusBadge`, `CopilotDrawer`(내부 스크롤 격리·심볼별 정석 질문·실시간 스트리밍 버블), `CopilotMarkdown`, `CopilotActionCard`/`CopilotMessageItem`/`CopilotSettingsPanel`, `auth-redirect` 인터랙션·토스트 불변식, `FuturesChart` 재연결 후 다시 그리기, 주문·체결 표, 거래·포트폴리오·리더보드 페이지 |
| **5. 백엔드 엔진·API·WS 통합 테스트 (Integration)** | Vitest (`node`) + 임시 SQLite/Prisma + Fastify `inject`/`injectWS` | 7개 | 85개 | `TradingEngine`, `LiquidationMonitor`, `FundingMonitor`, 포지션 관리(격리 마진·라이브 레버리지·부분/지정가 청산), 폴백 중 축소·청산 전용 정책·미체결 주문 시 마진 모드 변경 차단·reduceOnly 자동 축소·평균 진입가 정밀도, `UserLock`, 전체 REST/WS 계약, 로그인 시도 제한·프록시 헤더(`TRUST_PROXY`)·`Secure` 쿠키·WS Origin 검사, AI 코파일럿 REST/SSE/가드레일/`PRICE_DRIFT`/Rate Limit 통합, 테스트 제어 보안 |
| **6. 브라우저 E2E 회귀 테스트 (End-to-End)** | Playwright Chromium (`MARKET_MODE=mock`, 격리 포트 `4001`/`5174`) | 5개 | 27개 | 실제 브라우저 UI·DB 영속성·WS 실시간 체결/TP·SL/펀딩피/강제청산·포지션 관리·AI 코파일럿 Push 도킹 비겹침/리사이즈/압축·와이드 전환/내부 스크롤 격리 및 전 시나리오·콘솔/네트워크 0에러 |
| **총합 (자동화 테스트)** | **Vitest 47개 + Playwright 5개** | **52개** | **389개** | `it.each(...)` 확장 케이스 포함 실제 실행 수 기준 |

> Spring Boot 코어 백엔드(`services/server-spring`)의 JUnit 5 테스트 **13개 파일 · 146개 케이스**(`npm run test:spring`)와 Spring 대상 Playwright E2E **4개 스펙 · 21개 케이스**(`npm run test:e2e:spring`)는 위 총합에 포함하지 않으며, 로컬 `test:regression`에는 들어 있지 않고 별도 명령과 CI의 `spring-backend` Job으로 실행합니다.

---

## 3. 파이프라인별 정확한 실행 순서

### ① [1단계] 로컬 통합 회귀 파이프라인 — `npm run test:regression` (+ `Stop` 훅 자동 강제)
- 실행 스크립트: [`scripts/run-regression.mjs`](./scripts/run-regression.mjs) (`--skip-e2e` 전달 시 7단계 생략 및 영수증 미발급)
- 자동 강제 훅: [`.agents/hooks.json`](./.agents/hooks.json) → [`scripts/stop-regression-gate.mjs`](./scripts/stop-regression-gate.mjs) + [`scripts/regression-fingerprint.mjs`](./scripts/regression-fingerprint.mjs)
  - 7단계 전체 통과 시 현재 워킹트리 코드 변경분의 SHA-256 지문을 `.git/antigravity-regression-receipt.json`에 저장합니다(`git status` 비노출).
  - Antigravity 에이전트가 런타임·실행 설정 파일(면제 대상인 `**/*.md` · `docs/**/*.{svg,png,jpg,jpeg,webp,gif,pdf}` · `.gitignore`/`.gitattributes`/`.editorconfig`/`.env.example`/`LICENSE`/`.vscode/**` 제외)을 수정한 뒤 영수증 없이 종료하려 하면 `Stop` 훅이 1초 만에 `{"decision":"continue"}`를 반환해 `npm run test:regression` 실행·통과를 강제합니다 *(매 새 턴 `continuationActive === false`에서 정상 작동, 동일 턴 내 1회 재실행 완료 시 `continuationActive === true` 또는 사용자 취소·에러 종료 시 무한루프 방지 통과)*.
- 구현 직후 커밋 전에 아래 **7단계**를 엄격한 순차 실행으로 수행합니다:

| 순서 | 단계 | 실행 명령 | 세부 실행 순서 & 검증 내용 |
|---:|---|---|---|
| **1** | **Guardrail Audit** | `node scripts/audit-guardrails.mjs` | `packages/`, `apps/`, `e2e/` 전체 `.ts`/`.tsx` 스캔(우회 주석·`any`·테스트 변조 0건) |
| **2** | **Prisma Generate** | `npm run db:generate` | [`apps/server/prisma/schema.prisma`](./apps/server/prisma/schema.prisma) 기준 Prisma Client 동기화 |
| **3** | **ESLint** | `npm run lint` | [`eslint.config.mjs`](./eslint.config.mjs) 기준 JS/TS/React Hooks 규칙 0에러 |
| **4** | **Typecheck** | `npm run typecheck` | ① `shared` 빌드(`dist/index.d.ts` 생성 + 타입체크) → ② `server` `--noEmit` → ③ `web` `--noEmit` → ④ `e2e` ([`tsconfig.e2e.json`](./tsconfig.e2e.json)) `--noEmit` |
| **5** | **Production Build** | `npm run build` | ① `shared` (`tsc`) → ② `server` (`tsc` → `apps/server/dist/index.js`) → ③ `web` (`vite build` → `apps/web/dist/`) |
| **6** | **Vitest + Coverage** | `npm run test:coverage` | 워크스페이스 순차 실행 (**47개 파일 · 362개 케이스** + V8 커버리지 임계치 검증) |
| **7** | **Playwright E2E** | `E2E_USE_BUILD=true npm run test:e2e` | **프로덕션 빌드**(`dist/index.js` + `vite preview`) 대상 Chromium E2E (**5개 파일 · 27개 케이스**) |

#### 6단계(Vitest) 내부 실행 순서 · DB 격리 · 커버리지 임계치
1. **`@crypto-futures-sim/shared`** ([`packages/shared/vitest.config.ts`](./packages/shared/vitest.config.ts)) — **3개 파일 · 49개 케이스**
   - `futures-math.test.ts` (단위 24개), `futures-math.property.test.ts` (`fast-check` 속성 9개 · 2,200회), `technical-indicators.test.ts` (기술지표·코파일럿 스키마 단위 16개)
   - 커버리지 임계치: `lines >= 90%`, `statements >= 90%`, `branches >= 80%`, `functions >= 80%` *(type-only `api.ts` 제외)*
2. **`@crypto-futures-sim/server`** ([`apps/server/vitest.config.ts`](./apps/server/vitest.config.ts)) — **13개 파일 · 115개 케이스 (`fileParallelism: false` 직렬 실행)**
   - `audit-guardrails.test.ts` (5개), `stop-regression-gate.test.ts` (6개), `health.test.ts` (2개), `config.test.ts` (5개), `market-feeds.test.ts` (20개), `prisma-db-push.test.ts` (3개), `test-controls.test.ts` (3개), `trading-engine.test.ts` (28개), `funding-settlement.test.ts` (4개), `position-management.test.ts` (3개), `api-integration.test.ts` (16개), `copilot-guardrails.test.ts` (13개), `copilot-api.test.ts` (7개)
   - DB가 필요한 테스트는 전부 `os.tmpdir()` 임시 SQLite DB를 생성·정리하므로 **로컬 `dev.db`를 전혀 건드리지 않음**
   - 커버리지 임계치: `lines >= 80%`, `statements >= 80%`, `branches >= 75%`, `functions >= 80%` *(`src/index.ts` 제외)*
3. **`@crypto-futures-sim/web`** ([`apps/web/vitest.config.ts`](./apps/web/vitest.config.ts)) — **23개 파일 · 121개 케이스 (병렬 실행)**
   - Node 환경 10개 파일(69개): `sanity.test.ts` (2), `format.test.ts` (2), `candle-legend.test.ts` (5), `order-form-math.test.ts` (23), `order-form-math.property.test.ts` (4 · 1,050회), `ws-client.test.ts` (5), `auth-store.test.ts` (5), `trading-store.test.ts` (15), `copilot-sse.test.ts` (4), `copilot-store.test.ts` (4)
   - `jsdom` (+ Testing Library) 13개 파일(52개): `price-lines.test.ts` (2), `FeedStatusBadge.test.tsx` (5), `MarketTickerBar.test.tsx` (1), `FundingHistoryTable.test.tsx` (3), `OrderBook.test.tsx` (1), `OrderForm.test.tsx` (10), `PositionsTable.test.tsx` (5), `TpSlModal.test.tsx` (6), `PositionManagementModals.test.tsx` (3), `auth-redirect.test.tsx` (8), `CopilotActionCard.test.tsx` (4), `CopilotDrawer.test.tsx` (2), `CopilotMarkdown.test.tsx` (2)
   - 커버리지 임계치: `lines >= 40%`, `statements >= 40%`, `branches >= 70%`, `functions >= 50%` *(`src/main.tsx` 제외)*

#### 7단계(Playwright E2E) 내부 실행 순서 · 격리 환경
- 설정: [`playwright.config.ts`](./playwright.config.ts) / 백엔드 기동: [`scripts/start-e2e-server.mjs`](./scripts/start-e2e-server.mjs) / 프록시: [`apps/web/vite.config.ts`](./apps/web/vite.config.ts)
- **사전 격리 서버 2대 자동 부팅** (`reuseExistingServer: false`, 개발 포트 `4000`/`5173`과 완전 분리):
  1. **백엔드 (`localhost:4001`)**: 기존 `apps/server/prisma/e2e.db*` 삭제 → `prisma db push --skip-generate`로 빈 DB 생성 → `MARKET_MODE=mock`, `MOCK_AUTO_TICK=false`, `ENABLE_TEST_CONTROLS=true`로 `node apps/server/dist/index.js` 기동 (`E2E_USE_BUILD=true` 시)
  2. **프론트엔드 (`localhost:5174`)**: `vite preview`로 빌드된 `apps/web/dist/` 서빙 (`/api`·`/ws` → `4001` 프록시)
- **브라우저 스펙 실행**: Chromium 단일 워커(`workers: 1`, `fullyParallel: false`)로 **알파벳 순 직렬 실행**:
  1. [`e2e/auth.spec.ts`](./e2e/auth.spec.ts) — `AUTH-01` ~ `AUTH-04` (가입·로그인·가드·경계값·409 충돌·favicon·로그인 후 원래 경로 리다이렉트)
  2. [`e2e/copilot.spec.ts`](./e2e/copilot.spec.ts) — `COP-01` ~ `COP-06` (종목 미지정 0ms 선택 칩·SSE 출처/제안 카드·1클릭 실행·자동 실행 ON·`LOW` 확신 3종 선택지·2% `PRICE_DRIFT` 재확인 가드·계좌 리셋 시 대화 보존 및 `PENDING`→`EXPIRED` 만료·데스크톱 Push 도킹 비겹침/압축·와이드 전환/드래그 리사이즈/마크다운 렌더링)
  3. [`e2e/deterministic-events.spec.ts`](./e2e/deterministic-events.spec.ts) — `DET-01` ~ `DET-06` (주입 틱 기반 지정가 체결·TP/SL·STOP_MARKET SL·격리 강제청산·펀딩피 WS 정산·펀딩 부족 연쇄 강제청산)
  4. [`e2e/portfolio-leaderboard.spec.ts`](./e2e/portfolio-leaderboard.spec.ts) — `PL-01` ~ `PL-03` (포트폴리오 통계/수익곡선/원장·리더보드 정렬·계좌 리셋·다중 유저 실시간 ROI 추월)
  5. [`e2e/trading-flow.spec.ts`](./e2e/trading-flow.spec.ts) — `TRD-01` ~ `TRD-08` (터미널 전체 흐름·부정/경계 400/409·다중 심볼 격리·실효 레버리지·TP/SL 라이브 기준가·KST 차트 범례·추가진입/부분청산·격리 마진 ±/라이브 레버리지/부분 시장가·지정가 청산)
- 모든 테스트는 [`e2e/helpers.ts`](./e2e/helpers.ts)의 `attachDiagnostics()`로 `pageerror`, `console.error`, `requestfailed`, 예상 외 `/api/*` 4xx/5xx가 **0건**임을 검증합니다.

---

### ② [2단계] 실데이터 브라우저 시각 검수 (로컬 · 커밋 전 수동)
- 자동화 파이프라인은 외부 네트워크 변동성을 제거하기 위해 결정적 Mock(`MARKET_MODE=mock`)을 사용합니다.
- 주요 UI·차트 변경이나 릴리즈 전에는 커밋 전에 `npm run dev`(`MARKET_MODE=auto`, 실제 Binance Futures 실시간 피드, `http://localhost:5173` / `4000`)에서 화면 레이아웃, 차트 진입가·청산가·TP/SL 수평선, Console/Network 0에러를 직접 검수합니다.

---

### ③ [3단계] 커밋 직전 자동 게이트 — 로컬 `pre-commit` 훅
- 설정 파일: [`.githooks/pre-commit`](./.githooks/pre-commit)
- 자동 설치: `npm install` / `npm ci` 시 `prepare`([`scripts/install-hooks.mjs`](./scripts/install-hooks.mjs))가 `git config core.hooksPath .githooks`를 자동 설정 (수동 실행: `npm run hooks:install`)
- 에이전트 외부 편집이나 급한 1줄 수정 후 바로 커밋하는 경우를 포함해 `git commit` 실행 시 아래 **3단계**가 자동 실행됩니다 *(단, `regression-fingerprint.mjs --staged-exempt` 기준의 면제 파일만 staged된 커밋은 자동 스킵)*:
  1. `node scripts/audit-guardrails.mjs --staged --protect-harness` — 코드베이스 전체 + staged diff 검사 (`@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `eslint-disable`, 명시적 `any`, `.skip`/`.only`/`.fixme`/`xit`/`fit`, 테스트 파일 삭제·비테스트 리네임, 테스트 내 `expect()` 순감소, **보호된 하네스·훅·CI·커버리지 설정 파일 변경 차단**; 사용자가 의도적으로 하네스를 수정할 때만 `ALLOW_HARNESS_EDIT=1` 명시 설정으로 하네스 잠금만 해제)
  2. `npm run lint` — ESLint 전체 검사
  3. `npm run typecheck` — `shared` 선행 빌드 후 `server` → `web` → `e2e` 타입체크

---

### ④ [4단계] 원격 서버 검증 — GitHub Actions CI ([`.github/workflows/ci.yml`](./.github/workflows/ci.yml))
- **트리거**: `main`·`master` 브랜치 `push` 및 모든 `pull_request` (면제 대상인 `**/*.md` · `docs/` 이미지 · `.gitignore`/`.gitattributes`/`.editorconfig`/`.env.example`/`LICENSE`/`.vscode/**` 전용 변경은 `paths-ignore`로 자동 스킵, 동일 ref 중복 실행 시 이전 실행 자동 취소)
- **실행 환경**: GitHub 클라우드 클린 Linux (`ubuntu-latest`, Node.js 24)
- **3개 Job (Job 2는 `needs: static-unit-integration`, Job 3은 독립 실행)**:
  1. **Job 1 — `Audit, Static Checks, Build & Vitest`**
     1. `Checkout (fetch-depth: 0)` → `Setup Node 24` → `npm ci`
     2. `npm run audit:guardrails`
     3. *(PR 한정)* `node scripts/audit-guardrails.mjs --diff <base.sha> --protect-harness` (PR diff 테스트 삭제·`expect()` 순감소 + 하네스·훅·CI·커버리지 설정 변경 차단; PR에 `harness-change` 라벨이 부여된 경우에만 하네스 잠금 해제, 라벨 추가/제거 시 `labeled`/`unlabeled` 이벤트로 자동 재실행)
     4. `npm run db:generate`
     5. `npm run lint`
     6. `npm run typecheck` (`shared` 선행 빌드 → `server` → `web` → `e2e`)
     7. `npm run build` (`shared` → `server` → `web`)
     8. `npm run test:coverage` (Vitest 362개 + V8 커버리지 임계치 검증)
     9. `vitest-coverage` 아티팩트 업로드 (`always`)
  2. **Job 2 — `Playwright E2E Regression (Deterministic Mock)`** *(Job 1 통과 시에만 실행)*
     1. `Checkout` → `Setup Node 24` → `npm ci`
     2. `npm run db:generate`
     3. `npm run build` (`shared` → `server` → `web` 프로덕션 빌드)
     4. Playwright Chromium 캐시 복원 / 설치 (`~/.cache/ms-playwright`)
     5. `E2E_USE_BUILD=true npm run test:e2e` (프로덕션 빌드 대상 27개 E2E 실행)
     6. *(실패 시)* `playwright-report` / `test-results` 아티팩트 업로드
  3. **Job 3 — `Spring Boot JUnit & Playwright E2E`** *(Job 1과 동시에 실행)*
     1. `Checkout` → `Setup Java 21` (Gradle 캐시)
     2. `./gradlew test` (JUnit 146개) → `./gradlew bootJar`
     3. `Setup Node 24` → `npm ci` → Playwright Chromium 복원 / 설치
     4. `npm run test:e2e:spring` (Spring 서버 대상 21개 E2E 실행)
     5. *(실패 시)* JUnit·Playwright 리포트 아티팩트 업로드

---

## 4. 로컬 실행 vs GitHub Actions 서버 비교

| 항목 | 로컬 (`npm run test:regression`) | GitHub Actions (`ci.yml`) |
|---|---|---|
| **실행 위치 / OS** | 개발자 PC (Windows/macOS/Linux) | GitHub 클린 리눅스 (`ubuntu-latest`) |
| **의존성 설치** | 기존 로컬 `node_modules` 재사용 | 매 실행마다 `npm ci`로 완전 클린 설치 |
| **실행 구조** | 7단계 단일 순차 실행 | 3개 Job 분리 (`Job 1` 성공 후 `Job 2` 실행, Spring `Job 3`은 동시 실행) |
| **Diff 변조 감사** | `pre-commit` 시 `--staged` 감사 | PR일 때 `base.sha...HEAD` `--diff` 감사 |
| **E2E 실행 대상** | 프로덕션 빌드 (`E2E_USE_BUILD=true`) | 프로덕션 빌드 (`E2E_USE_BUILD=true`) |
| **E2E 재시도 / 엄격도** | `retries: 0`, `forbidOnly: false` | `retries: 2`, `forbidOnly: true`, 첫 재시도 `trace` 저장 |
| **결과물 보관** | 터미널 출력 + 로컬 `coverage/`·`playwright-report/` | GitHub Artifacts로 커버리지(항상) · 실패 E2E 리포트(실패 시) 업로드 |

---

## 5. 자주 쓰는 명령어 치트시트

```bash
# 전체 7단계 회귀 (CI와 동일한 프로덕션 빌드 E2E 포함)
npm run test:regression

# E2E만 제외하고 빠른 6단계 회귀
node scripts/run-regression.mjs --skip-e2e

# 개별 게이트 실행
npm run audit:guardrails        # 억제 주석·any·테스트 변조 감사
npm run audit:guardrails:strict # 억제 주석·any·테스트 변조 + 워킹트리/diff 하네스 보호 파일 변경 엄격 감사
npm run lint                    # ESLint 전체 검사
npm run typecheck               # shared 빌드 + server / web / e2e 타입체크
npm run build                   # 전체 프로덕션 빌드
npm test                        # Vitest 362개 테스트 (커버리지 없이 빠르게)
npm run test:coverage           # Vitest 362개 + V8 커버리지 임계치 검증
npm run test:e2e                # Playwright E2E 단독 실행 (개발 서버 tsx + vite dev 기반)

# Spring Boot 3.4 (Java 21) 코어 백엔드 병행 검증 (Phase 1)
npm run build:spring            # Gradle Wrapper bootJar 빌드 (dist/libs/*.jar)
npm run test:spring             # JUnit 5 단위 · 통합 테스트 실행 (인메모리 H2)
npm run test:e2e:spring         # Spring Boot(4002) + Web preview(5175) 대상 코어 E2E 4종 교차 검증
```

> Spring Boot 백엔드와 TypeScript 백엔드의 상세 1:1 구조·테스트 비교는 [`docs/TS_VS_SPRING_COMPARISON.md`](./docs/TS_VS_SPRING_COMPARISON.md)를 참고하세요. Spring E2E(`playwright.spring.config.ts`)는 실행 시 `pretest:e2e:spring`으로 `@crypto-futures-sim/shared`·`@crypto-futures-sim/web`을 자동 빌드(또는 `E2E_USE_BUILD=false` 시 Vite dev)하고, `services/server-spring/data/e2e*`를 매 실행 전 초기화한 뒤 `copilot.spec.ts`를 제외한 코어 4개 스펙(`auth`, `trading-flow`, `deterministic-events`, `portfolio-leaderboard`)을 검증합니다.
