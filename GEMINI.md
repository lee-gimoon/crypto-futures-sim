# Project Rules (GEMINI.md)

> 이 파일은 이 프로젝트에서 작업하는 모든 AI 에이전트(메인 에이전트 및 `/teamwork` 병렬 워커)가 자동으로 읽고 따르는 공통 규칙입니다.

## 1. 프로젝트 개요
- 프로젝트명: **CryptoFutures Sim** (`crypto-futures-sim`, Binance USDT-M Futures 기반 모의 선물 코인 거래소)
- 핵심 목표: `BTCUSDT` · `ETHUSDT` · `SOLUSDT` 실시간 시세 기반 모의 선물 거래(시장가 · 지정가 · TP/SL · 격리/교차 마진 · 단방향 포지션 · 실시간 강제청산 · Maker/Taker 수수료), 포트폴리오 통계 및 전체 수익률 리더보드 제공

## 2. 기술 스택
- Monorepo & Package Manager: TypeScript (`strict`) + **npm Workspaces** (Node.js v24 / npm 11)
- Shared Contract (`packages/shared`): REST/WebSocket DTO(`api.ts`), Zod 스키마(`schemas.ts`), 심볼 상수(`constants.ts`), 선물 계산 순수 함수(`futures-math.ts`)
- Frontend (`apps/web`): React 19 + Vite + TypeScript + Tailwind CSS v4 + Zustand + TradingView Lightweight Charts
- Backend / API / Engine (`apps/server`): Fastify + `@fastify/websocket` + `@fastify/jwt` + `@fastify/cookie` + Prisma 6 + SQLite
- Testing: Vitest (단위 · 백엔드 엔진/API 통합 · 프론트 스토어) + Playwright (Chromium E2E 전수·회귀)

## 3. 아키텍처 & 코딩 규칙
- 설계 문서 `SPEC.md`(거래소 코어)를 단일 진실 공급원(SSOT)으로 따른다. AI 트레이딩 코파일럿 확장 작업 시에는 `docs/COPILOT_SPEC.md`를 함께 참조한다.
- 프론트엔드와 백엔드가 공유하는 모든 API/WebSocket 타입과 선물 계산 공식은 `packages/shared`에 단일 정의한다 (`packages/shared/src/api.ts`, `schemas.ts`, `constants.ts`, `futures-math.ts`).
- 병렬 개발(`/teamwork`) 중 `packages/shared/**`와 `apps/server/prisma/schema.prisma`는 사전 합의 없이 임의로 수정하지 않는다.
- TypeScript `any` 사용을 금지하고, 모든 외부 입력(HTTP body/query/params, WebSocket 메시지, 환경 변수)은 Zod 스키마 검증을 거친다.
- 모든 에러 응답은 통일된 JSON 포맷 `{ error: { code: string, message: string, details?: unknown } }`을 반환한다.
- 유저 잔고·포지션·주문 상태 변경은 반드시 유저별 비동기 직렬화 락(`UserLock`) 및 Prisma `$transaction` 내부에서 처리해 동시성 레이스 컨디션을 차단한다.
- 컴포넌트와 모듈은 역할 단위로 분리하며, 한 파일이 과도하게 길어지지 않도록 유지한다(권장 300줄 이하).
- 비밀키(`JWT_SECRET` 등)는 절대 코드에 하드코딩하지 않고 환경 변수(`.env`)로만 관리한다.
- 비밀번호는 Node 내장 `crypto.scryptSync` + 랜덤 솔트로 해싱한다.
- UI 기본 언어는 한국어이며 핵심 선물 용어는 영문을 병기한다(예: `롱 매수 (Long)`, `격리 (Isolated)`, `미실현 손익 (uPnL)`).
- **Binance Futures WS 라우트 분리**: 공개 시세(`@markPrice@1s`, `@miniTicker`, `@aggTrade`, `@kline_*`)는 `wss://fstream.binance.com/market/stream?streams=`, 호가(`@depth20@100ms`)는 `wss://fstream.binance.com/public/stream?streams=`로 분리 연결하며 레거시 단일 `/stream?streams=` 경로로 합치지 않는다.
- **틱 라운딩 일관성**: 주문 생성(`placeOrder`)뿐 아니라 포지션 TP/SL 수정(`updatePositionTpSl`) 등 모든 TP/SL 기준가 검증에서 `roundPrice(symbol, markPrice)`를 동일하게 사용한다.
- **프론트엔드 UX 불변식**:
  - WebSocket 연결 중(`wsStatus === 'connected'`)에는 서버 `USER_EVENT`가 체결·청산 토스트를 전담하므로 클라이언트 중복 토스트를 발행하지 않는다.
  - TradingView Lightweight Charts(캔들 차트·수익 곡선)는 로컬 시간(KST) 포매터와 캔들 호버 OHLCV·등락률(%)·진폭 오버레이(`CandleLegendBar`)를 유지하고, `:root`에 `color-scheme: dark`를 유지한다.
- **모노레포 의존성 일관성**: `apps/web`의 `vite` 메이저 버전은 루트 `vitest`가 해석하는 `vite` 버전과 일치시켜 중복 설치로 인한 `TS2769` 플러그인 타입 충돌을 방지한다.
- **문서 동기화 규칙**: 기능·API/DB 스키마·환경 변수·테스트 스위트·아키텍처 변경 완료 시, 영향받는 문서(`SPEC.md`, `docs/COPILOT_SPEC.md`, `README.md`, `TESTING.md`, `REVIEW_GUIDE.md`, `docs/HARNESS.md`)를 실제 코드 상태에 맞춰 함께 동기화한다. 미구현 설계는 '구현 예정'으로 구분해 코드와 문서 간 괴리를 방지한다.

## 4. 시점별 테스트 & 회귀 검증 규칙 (Verification Gate)
코드 변경 후 완료 보고·커밋·푸시는 아래 **실제 작업 순서(4단계)**를 따라 **에러 0건**으로 검증한다:
1. **1단계 · 로컬 회귀 검증 (구현 직후 · 완료 보고 및 커밋 전 필수 — `.agents/hooks.json` `Stop` 훅 자동 강제)**:
   - 작업 중 빠른 확인은 `npm run lint`, `npm run typecheck`, `npm run build`, `npm test`로 수행할 수 있으나, 런타임·실행 설정 변경(면제 대상인 `**/*.md` · `docs/` 이미지 · `.gitignore`/`.gitattributes`/`.editorconfig`/`.env.example`/`LICENSE`/`.vscode/**` 제외) 완료 보고 전에는 `npm run test:regression`(Guardrail Audit → Prisma Generate → ESLint → Typecheck → Build → Vitest+V8 커버리지 → 프로덕션 빌드 Playwright E2E 7단계 일괄 게이트)을 0에러로 통과시켜 최신 통과 영수증을 발급해야 한다.
   - **기계적 강제**: `.agents/hooks.json`의 `Stop` 훅(`scripts/stop-regression-gate.mjs`)이 변경분 지문과 통과 영수증을 1초 만에 대조해, 미통과 시 매 새 턴(`continuationActive === false`)마다 에이전트 종료를 차단(`{"decision":"continue"}`)한다.
   - **버그 수정 시 (회귀 방지 원칙 — 필수)**: 프로덕션 코드를 수정하기 전에 **해당 버그를 재현하는 실패 테스트(Vitest 또는 Playwright)**를 먼저 추가하고, 수정 후 신규 재현 테스트와 기존 전체 회귀 스위트가 0실패로 통과해야만 완료로 보고한다.
2. **2단계 · 실데이터 브라우저 시각 검수 (주요 UI·차트 변경 / 릴리즈 전, 커밋 전)**:
   - `MARKET_MODE=auto`(실제 Binance Futures 실시간 피드, 포트 `4000`/`5173`) 상태에서 화면 레이아웃, 차트 수평선(진입가·청산가·TP/SL), Console/Network 0에러를 직접 검증한다.
3. **3단계 · 커밋 직전 게이트 (`git commit` 시 자동 발동)**:
   - `.githooks/pre-commit`이 staged diff 변조·테스트 약화·하네스 보호 파일 변경(`--staged --protect-harness`) + `lint` + `typecheck`를 최종 차단한다.
4. **4단계 · 원격 클린 서버 검증 (`git push` / PR 시 자동 발동)**:
   - `.github/workflows/ci.yml`이 클린 Linux(`ubuntu-latest`)에서 전체 정적 감사·PR diff 감사·빌드·Vitest 커버리지·프로덕션 빌드 Playwright E2E를 최종 재검증한다.
5. **검증 결과 보고 원칙**:
   - 완료 보고 시 단위·통합 회귀(`npm test` / `test:coverage`)와 브라우저 E2E(`npm run test:e2e` / `test:regression`) 실행 여부를 명확히 구분해 보고한다. E2E를 실행하지 않았다면 미실행 사유를 명시한다.

## 5. Git 운영 규칙
- 마일스톤(초기 세팅, 설계 확정, 공통 뼈대, 기능 구현, 검증 완료) 단위로 의미 있는 커밋을 남긴다.
- 동작하지 않거나 빌드·회귀 테스트가 깨진 상태의 코드는 메인 브랜치에 커밋하지 않는다.
- **하네스 파일 보호 규칙**: 검증·훅·CI·린트·타입·커버리지 설정(`.agents/hooks.json`, `.githooks/`, `.github/workflows/`, `.github/CODEOWNERS`, `eslint.config.mjs`, `tsconfig.base.json`, `tsconfig.e2e.json`, `playwright.config.ts`, `vitest.config.ts`, `scripts/audit-guardrails.mjs`, `scripts/run-regression.mjs`, `scripts/install-hooks.mjs`, `scripts/start-e2e-server.mjs`, `scripts/stop-regression-gate.mjs`, `scripts/regression-fingerprint.mjs`)은 사용자의 명시적 요청 없이 임의로 수정하지 않으며, 에이전트가 임의로 `git commit --no-verify`나 `ALLOW_HARNESS_EDIT=1`을 사용해 게이트를 우회하지 않는다.
- 병렬 개발(`/teamwork`) 시 워커별 배타적 소유 경로(`SPEC.md` 섹션 8)를 준수한다.
