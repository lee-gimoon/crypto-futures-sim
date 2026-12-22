# CryptoFutures Sim (`crypto-futures-sim`) — Technical Specification (SSOT)

> 본 문서는 **CryptoFutures Sim** 모의 선물 코인 거래소 프로젝트의 단일 진실 공급원(Single Source of Truth)입니다.  
> STEP 3(공통 뼈대), STEP 4(`/teamwork` 병렬 구현), STEP 5(`/browser` 검증)의 모든 구현과 테스트는 본 문서를 기준으로 수행합니다.

---

## 1. 프로젝트 개요 및 MVP 범위

### 1.1 핵심 목표
Binance USDT-M Futures의 공개 실시간 시세(`BTCUSDT`, `ETHUSDT`, `SOLUSDT`)를 연동해 실제 암호화폐 선물 거래소와 동일한 트레이딩 경험(시장가·지정가·TP/SL·격리/교차 마진·단방향 포지션·실시간 자동 강제청산·수수료·차트 포지션 라인·포트폴리오 통계·수익률 리더보드)을 제공하는 풀스택 웹 애플리케이션을 구축합니다.

### 1.2 MVP 포함 범위 (v1)
1. **회원가입 · 인증 · 계좌**
   - 이메일 · 비밀번호 · 닉네임 회원가입 / 로그인 / 로그아웃 / 세션 조회(`GET /api/auth/me`)
   - 비밀번호 해싱: Node 내장 `crypto.scryptSync` + 16-byte 랜덤 솔트
   - 세션 인증: `HttpOnly`, `SameSite=Lax` JWT 쿠키 (`Authorization: Bearer` 헤더 보조 지원)
   - 인증 남용 방지: 로그인 실패는 이메일당 15분 10회·IP당 15분 30회, 회원가입은 IP당 15분 60회를 넘으면 `429 RATE_LIMITED`(프로세스 메모리 고정 윈도). 로그인은 결과가 나오기 전부터 진행 중인 시도로 집계해 동시 요청으로 한도를 넘을 수 없고, 한도에 닿을 수 있으면 앞선 시도의 결과를 기다리므로 올바른 로그인은 거부하지 않음. 존재하지 않는 이메일도 더미 해시로 동일한 해싱 비용을 들여 응답 시간으로 가입 여부를 추정할 수 없게 함
   - 리버스 프록시 배포: `TRUST_PROXY`에 적은 프록시가 보낸 `X-Forwarded-For`·`X-Forwarded-Proto`만 신뢰해 실제 클라이언트 IP로 제한을 집계함. 인증 쿠키는 HTTPS 요청이거나 `CLIENT_ORIGIN`이 `https://`이면 `Secure`로 발급
   - 웹 세션 처리: `401`일 때만 로그아웃으로 보고, 네트워크·서버 오류로 첫 세션 확인에 실패하면 답을 받을 때까지 재시도함. 로그아웃은 서버가 쿠키를 지운 경우에만 완료하며, 실패하면 로그인 상태를 유지하고 알림을 표시함
   - `/ws` 핸드셰이크 Origin 검사: `CLIENT_ORIGIN`·같은 출처만 허용(`production` 외에는 `localhost`/`127.0.0.1` 추가 허용), `Origin` 헤더가 없는 비브라우저 클라이언트는 허용
   - 신규 가입 시 가상 시드 **`10,000.00 USDT`** 자동 지급 + `INITIAL_SEED` 원장 기록
   - 계좌 리셋(`POST /api/account/reset`): 오픈 포지션·미체결 주문 전부 정리 후 `10,000.00 USDT` 초기화, `resetCount` 증가, `lastResetAt` 갱신, `RESET` 원장 기록. 리셋 이후 `GET /api/orders`·`GET /api/trades`·포트폴리오 통계·리더보드 집계는 `createdAt > lastResetAt` 기준의 현재 라운드 내역만 조회하며, `GET /api/account/ledger`는 `INITIAL_SEED`·`RESET` 포함 전체 원장 감사 이력을 유지
2. **지원 심볼 & 실시간 시세 연동**
   - 고정 3종목: **`BTCUSDT`**, **`ETHUSDT`**, **`SOLUSDT`**
   - Binance USDT-M Futures REST(`fapi.binance.com`) + 분리 WebSocket(`fstream.binance.com` — `/market/stream` 및 `/public/stream`) 실시간 마크가(`markPrice`), 24h 미니 티커(`@miniTicker`), 20호가(`@depth20@100ms`), 실시간 체결(`@aggTrade`), 6개 타임프레임 캔들(`1m`, `5m`, `15m`, `1h`, `4h`, `1d`)
   - `MARKET_MODE=live | mock | auto` 지원 (`auto` 기본값: Binance 연결 불가 시 직전 마크가 기준 시뮬레이션 피드(`SIMULATED_FALLBACK`)로 자동 폴백 + UI 상태 배지 표기 및 `LiquidationMonitor`·강제청산 정산 일시 중지. 폴백 중에는 위험을 줄이는 주문(`reduceOnly`, 보유 수량 이하의 반대 방향 축소·청산)만 받고 신규·추가 진입·반전 주문과 격리 증거금 제거는 `503 MARKET_UNAVAILABLE`로 거부하며, 폴백 시세 기준 강제청산 조건을 넘은 포지션의 즉시 청산도 거부해 실시간 시세 복구 후 청산 엔진이 정산; `live` 모드 미연결(`CONNECTING`/`DISCONNECTED`) 시 주문·TP/SL 설정 `503 MARKET_UNAVAILABLE` 거부 및 청산 감시 중지)
3. **선물 거래 메커니즘**
   - 마진 모드: **격리(`ISOLATED`)** + **교차(`CROSS`)** 모두 지원
   - 포지션 모드: **단방향(`One-Way`)** — 심볼당 `LONG` 또는 `SHORT` 1개 포지션 보유
   - 주문 유형: **시장가(`MARKET`)**, **지정가(`LIMIT`)**, **익절(`TAKE_PROFIT_MARKET`)**, **손절(`STOP_MARKET`)**, **`reduceOnly`** 옵션
   - 레버리지: **`1x ~ 100x`** (심볼별 사용자 설정 DB 저장)
   - 수수료: **Maker `0.02%` (`0.0002`)**, **Taker `0.05%` (`0.0005`)**
   - 펀딩비(Funding Fee) 정산: 바이낸스 8시간 정시(UTC `00:00`/`08:00`/`16:00`) 실시간 정산, 바이낸스 표준 차감 규칙(수취는 지갑 적립, 지불은 가용 잔고 우선 차감 후 부족분만 격리 증거금 차감 + 즉시 강제청산 재평가), `(userId, symbol, fundingTime)` DB 유니크 제약으로 이중 정산 방지
   - 서버 상시 체결·청산·펀딩 엔진: 마크가/체결가 틱마다 지정가 체결, TP/SL 트리거(OCO 정리), 격리·교차 자동 강제청산 및 정시 펀딩비 정산 수행
4. **프론트엔드 화면 (다크 프로 트레이딩 UI · 한국어 기본 + 선물 용어 영문 병기)**
   - `/trade/:symbol` (기본 `/trade/BTCUSDT`): 바이낸스 스타일 3컬럼 프로 트레이딩 터미널
     - 상단 네비게이션 + 심볼 선택/24h 티커·마크가·펀딩비·피드상태 바
     - 메인 차트: **TradingView Lightweight Charts** (`1m/5m/15m/1h/4h/1d` 캔들 + 거래량 + 로컬 시간(KST) X축·크로스헤어 + 캔들 호버 OHLCV/등락률/진폭 `CandleLegendBar` + 내 진입가·청산가·TP/SL 증분(`applyOptions`) 수평선)
     - 실시간 호가창(클릭 시 지정가 자동 입력) & 최근 체결 내역 탭
     - 주문 패널(교차/격리 전환, 레버리지 모달 — 포지션 보유 중에도 실시간 레버리지 조정·추가 필요증거금/청산가 미리보기 지원, 마진 모드 변경만 `409 POSITION_EXISTS` 차단, 지정가/시장가 탭, 수량/USDT 입력, 25/50/75/100% 슬라이더, TP/SL 체크박스, 예상 필요증거금·예상 청산가 미리보기, 롱 매수/숏 매도 버튼)
     - 하단 탭: 보유 포지션(실시간 uPnL·ROE%·청산가·예상 펀딩비·격리 마진 추가/제거·레버리지 조정·TP/SL 편집·부분/지정가 청산 모달·1클릭 시장가 청산), 미체결 주문(개별/전체 취소), 주문 내역, 체결 내역, 펀딩 내역
   - `/portfolio`: 계좌 요약(총자산·지갑잔고·가용잔고·uPnL·실현손익·누적 수수료·누적 펀딩비·ROI%), 승률·Profit Factor·최고/최저 거래, 수익 곡선 차트, 체결/펀딩/원장 내역, 계좌 리셋 모달
   - `/leaderboard`: 전체 등록 유저 실시간 마크가 반영 수익률(`ROI%`) / 실현손익 / 승률 랭킹(DB SQL 집계), 내 순위 하이라이트
   - `/login`, `/register`: 인증 화면 (`ProtectedRoute` 미인증 리다이렉트 시 `state.from` 원래 경로 보존 후 안전 복귀)

### 1.3 MVP 제외 범위 (v2 이후)
- 서버 오프라인 기간 미정산 펀딩비 소급 정산(Backfill)
- 호가창 잔량 기반 부분 체결 · 슬리피지 시뮬레이션
- 양방향(Hedge) 포지션 모드
- 실거래 API 키 연동, 소셜 로그인, 이메일 SMTP 인증

---

## 2. 기술 스택 및 모노레포 구조

### 2.1 런타임 & 패키지
- **Node.js**: `v24.x` (`v24.14.1` 검증) / **Package Manager**: `npm` Workspaces (`11.x`, `11.11.0` 검증)
- **`packages/shared`**: `zod@^4.6.7` *(직접 선언; TypeScript `strict` (`^5.8.3`)는 `tsconfig.base.json` 상속, `typescript` (`^5.8.3`)·`vitest` (`^5.1.2`)·`fast-check` (`^4.11.0`)는 루트 `devDependencies` 호이스팅 사용)*
- **`apps/server`**: `@crypto-futures-sim/shared@*`, `fastify@^5.3.2`, `@fastify/cors@^11.0.1`, `@fastify/cookie@^11.0.2`, `@fastify/jwt@^10.2.10`, `@fastify/websocket@^11.1.0`, `ws@^8.18.1`, `@prisma/client@^6.6.0`, `dotenv@^16.5.0`, `zod@^4.6.7` / `devDependencies`: `@types/ws@^8.18.1`, `prisma@^6.6.0`, `tsx@^4.19.3` *(테스트는 루트 `devDependencies` 호이스팅 `vitest` (`^5.1.2`) 사용)*
- **`apps/web`**: `@crypto-futures-sim/shared@*`, `react@^19.1.0`, `react-dom@^19.1.0`, `react-router-dom@^7.5.1`, `lightweight-charts@^4.2.3`, `lucide-react@^0.487.0`, `zustand@^5.0.3` / `devDependencies`: `vite@^7.3.8`, `@vitejs/plugin-react@^4.4.1`, `tailwindcss@^4.1.4`, `@tailwindcss/vite@^4.1.4`, `@types/react@^19.1.2`, `@types/react-dom@^19.1.2`, `@testing-library/react@^16.3.3`, `@testing-library/jest-dom@^8.0.0`, `@testing-library/user-event@^14.6.13`, `jsdom@^29.1.1` *(테스트는 루트 `devDependencies` 호이스팅 `vitest` (`^5.1.2`)·`fast-check` (`^4.11.0`) 사용)*
- **Root Dev**: `eslint@^9.25.0`, `@eslint/js@^9.25.0`, `typescript-eslint@^8.31.0`, `eslint-plugin-react-hooks@^5.2.0`, `eslint-plugin-react-refresh@^0.4.20`, `globals@^16.0.0`, `typescript@^5.8.3`, `@types/node@^22.15.0`, `vitest@^3.1.2`, `@vitest/coverage-v8@^3.2.7`, `fast-check@^4.11.0`, `@playwright/test@^1.52.0`, `concurrently@^9.1.2`

### 2.2 모노레포 폴더 구조
```text
crypto-futures-sim/
├── .agents/
│   └── skills/
│       └── run-regression-e2e/
│           └── SKILL.md             # Windows 회귀·E2E 실행 런북
├── .githooks/
│   └── pre-commit                   # 커밋 전 guardrail + lint + typecheck 게이트
├── .github/
│   └── workflows/
│       └── ci.yml                   # GitHub Actions 3-Job 검증 파이프라인
├── .env.example                     # 환경변수 템플릿 (JWT_SECRET 플레이스홀더 포함)
├── .gitignore
├── GEMINI.md                        # 아키텍처·코딩·검증 규칙
├── README.md                        # 빠른 시작·환경변수·스크립트 가이드
├── SPEC.md                          # 상세 기술 설계서 (SSOT)
├── TESTING.md                       # 테스트 구성 및 로컬/CI 파이프라인 가이드
├── package.json                     # npm workspaces: ["packages/*", "apps/*"]
├── package-lock.json
├── tsconfig.base.json               # TypeScript strict 공통 베이스 설정
├── tsconfig.e2e.json                # Playwright E2E 타입체크 설정
├── eslint.config.mjs
├── playwright.config.ts             # E2E 설정 (server:4001 + web:5174, MARKET_MODE=mock)
├── scripts/
│   ├── audit-guardrails.mjs         # any·우회 주석·테스트 변조 정적 감사
│   ├── install-hooks.mjs            # prepare 시 .githooks 자동 등록
│   ├── prisma-db-push.mjs           # 실행 환경 > apps/server/.env > 루트 .env 우선 로드 후 db push
│   ├── run-regression.mjs           # 7단계 통합 회귀 게이트 (Fail-Fast)
│   └── start-e2e-server.mjs         # e2e.db 초기화 및 E2E 백엔드 기동
├── packages/
│   └── shared/
│       ├── package.json
│       ├── tsconfig.json
│       ├── vitest.config.ts
│       └── src/
│           ├── index.ts
│           ├── constants.ts         # 심볼 스펙, 수수료, 시드, 타임프레임 상수
│           ├── api.ts               # REST & WebSocket DTO 단일 계약
│           ├── schemas.ts           # Zod 검증 스키마
│           ├── futures-math.ts      # uPnL, ROE%, 청산가, 마진비율, 라운딩 순수 함수
│           └── __tests__/
│               ├── futures-math.test.ts
│               └── futures-math.property.test.ts
├── apps/
│   ├── server/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── vitest.config.ts
│   │   ├── prisma/
│   │   │   └── schema.prisma
│   │   └── src/
│   │       ├── index.ts
│   │       ├── app.ts               # Fastify 앱 팩토리 (NotFoundHandler·테스트 주입 지원)
│   │       ├── config.ts            # dotenv(server > root) 로드 + Zod 검증 (JWT_SECRET 필수)
│   │       ├── errors.ts            # AppError 및 ApiErrorCode 매핑
│   │       ├── db/prisma.ts
│   │       ├── auth/
│   │       │   ├── password.ts      # scrypt 해싱/검증
│   │       │   ├── jwt.ts           # JWT 쿠키/Bearer 인증 훅
│   │       │   └── routes.ts        # /api/auth/*
│   │       ├── market/
│   │       │   ├── types.ts
│   │       │   ├── binance-feed.ts  # Binance REST + Dual WS(/market/stream, /public/stream) + 안전 종료/재연결
│   │       │   ├── mock-feed.ts     # 결정적/시뮬레이션 마켓 피드
│   │       │   └── market-hub.ts    # 마켓 상태 캐시·피드 상태·틱 이벤트 버스
│   │       ├── engine/
│   │       │   ├── user-lock.ts     # 유저별 비동기 직렬화 락
│   │       │   ├── mappers.ts       # DB <-> DTO 매퍼 및 단조 타임스탬프 헬퍼
│   │       │   ├── account-queries.ts # 계좌 스냅샷·포트폴리오·SQL 집계 리더보드
│   │       │   ├── fill-executor.ts # 진입/추가/부분청산/전량청산/반전·TP/SL 동기화
│   │       │   ├── funding-settlement.ts # 펀딩비 정산·가용잔고 우선/격리증거금 폴백 차감·청산 연동
│   │       │   ├── funding-monitor.ts # 8시간 정시 펀딩 롤오버/스케줄 감시 및 수동 트리거
│   │       │   ├── liquidation-settlement.ts # 격리/교차 2패스 강제청산 정산 및 클램프 정렬
│   │       │   ├── trading-engine.ts# 주문 검증·체결·포지션·청산 트랜잭션 엔진
│   │       │   └── liquidation-monitor.ts # 틱 기반 지정가·TP/SL·강제청산 감시 루프
│   │       ├── routes/
│   │       │   ├── market.ts        # /api/market/*
│   │       │   ├── account.ts       # /api/account/*
│   │       │   ├── orders.ts        # /api/orders/*
│   │       │   ├── positions.ts     # /api/positions/*
│   │       │   ├── leaderboard.ts   # /api/leaderboard
│   │       │   └── test-controls.ts # /api/test/* (mock + non-prod + ENABLE_TEST_CONTROLS=true)
│   │       ├── ws/
│   │       │   └── ws-server.ts     # /ws 실시간 퍼블릭/프라이빗 브로드캐스터
│   │       └── __tests__/
│   │           ├── api-integration.test.ts
│   │           ├── config.test.ts
│   │           ├── health.test.ts
│   │           ├── market-feeds.test.ts
│   │           ├── prisma-db-push.test.ts
│   │           ├── test-controls.test.ts
│   │           └── trading-engine.test.ts
│   └── web/
│       ├── package.json
│       ├── tsconfig.json
│       ├── vite.config.ts           # /api, /ws -> VITE_API_TARGET (기본 http://localhost:4000) 프록시
│       ├── vitest.config.ts
│       ├── index.html
│       ├── public/
│       │   └── favicon.svg
│       └── src/
│           ├── main.tsx
│           ├── App.tsx
│           ├── index.css
│           ├── lib/
│           │   ├── api-client.ts
│           │   ├── auth-redirect.ts # state.from 내부 경로 안전 검증 및 리다이렉트 해석
│           │   ├── format.ts
│           │   ├── order-form-math.ts # 슬라이더 수량·주문 미리보기·TP/SL 클라이언트 검증
│           │   ├── ws-bridge.ts     # wsClient <-> marketStore/tradingStore 브리지
│           │   └── ws-client.ts
│           ├── stores/
│           │   ├── auth-store.ts
│           │   ├── market-store.ts
│           │   └── trading-store.ts
│           ├── components/
│           │   ├── layout/          # TopNav, MarketTickerBar, FeedStatusBadge
│           │   ├── chart/           # FuturesChart, CandleLegendBar, candle-legend.ts, price-lines.ts
│           │   ├── orderbook/       # OrderBook (필터/스프레드/잔량비율바), RecentTrades
│           │   ├── order/           # OrderForm, OrderQtySlider, OrderTpSlSection, OrderPreviewPanel, LeverageModal
│           │   ├── copilot/         # CopilotDrawer (Push 도킹/리사이즈), CopilotHeader, CopilotMarkdown, CopilotMessageItem, CopilotActionCard, CopilotSettingsPanel, useCopilotDocking
│           │   ├── positions/       # PositionsTable, OpenOrdersTable, OrderHistoryTable, TradeHistoryTable, FundingHistoryTable, TpSlModal, AdjustMarginModal, ClosePositionModal
│           │   └── common/          # ToastContainer, ConfirmModal, ProtectedRoute
│           ├── pages/
│           │   ├── TradePage.tsx
│           │   ├── PortfolioPage.tsx
│           │   ├── LeaderboardPage.tsx
│           │   ├── LoginPage.tsx
│           │   └── RegisterPage.tsx
│           └── __tests__/
│               ├── FeedStatusBadge.test.tsx
│               ├── OrderForm.test.tsx
│               ├── PositionsTable.test.tsx
│               ├── TpSlModal.test.tsx
│               ├── auth-redirect.test.tsx
│               ├── auth-store.test.ts
│               ├── candle-legend.test.ts
│               ├── format.test.ts
│               ├── order-form-math.property.test.ts
│               ├── order-form-math.test.ts
│               ├── price-lines.test.ts
│               ├── sanity.test.ts
│               ├── trading-store.test.ts
│               └── ws-client.test.ts
└── e2e/
    ├── .gitkeep
    ├── helpers.ts                   # attachDiagnostics, 회원가입/주문/테스트가격 주입 헬퍼
    ├── auth.spec.ts
    ├── deterministic-events.spec.ts
    ├── portfolio-leaderboard.spec.ts
    └── trading-flow.spec.ts
```

### 2.3 루트 `package.json` 스크립트 규약
```json
{
  "scripts": {
    "postinstall": "npm run build -w @crypto-futures-sim/shared",
    "predev": "npm run build -w @crypto-futures-sim/shared",
    "dev": "concurrently -n server,web -c cyan,green \"npm run dev -w @crypto-futures-sim/server\" \"npm run dev -w @crypto-futures-sim/web\"",
    "prepare": "node scripts/install-hooks.mjs",
    "audit:guardrails": "node scripts/audit-guardrails.mjs",
    "audit:guardrails:strict": "node scripts/audit-guardrails.mjs --protect-harness",
    "lint": "eslint .",
    "typecheck:e2e": "tsc -p tsconfig.e2e.json --noEmit",
    "typecheck": "npm run build -w @crypto-futures-sim/shared && npm run typecheck -w @crypto-futures-sim/server && npm run typecheck -w @crypto-futures-sim/web && npm run typecheck:e2e",
    "build": "npm run build -w @crypto-futures-sim/shared && npm run build -w @crypto-futures-sim/server && npm run build -w @crypto-futures-sim/web",
    "test": "npm run build -w @crypto-futures-sim/shared && npm run test -w @crypto-futures-sim/shared && npm run test -w @crypto-futures-sim/server && npm run test -w @crypto-futures-sim/web",
    "test:coverage": "npm run build -w @crypto-futures-sim/shared && npm run test:coverage -w @crypto-futures-sim/shared && npm run test:coverage -w @crypto-futures-sim/server && npm run test:coverage -w @crypto-futures-sim/web",
    "pretest:e2e": "npm run build -w @crypto-futures-sim/shared",
    "test:e2e": "playwright test",
    "test:regression": "node scripts/run-regression.mjs",
    "hooks:install": "git config core.hooksPath .githooks",
    "db:generate": "npm run db:generate -w @crypto-futures-sim/server",
    "db:push": "node scripts/prisma-db-push.mjs"
  }
}
```
- `postinstall`·`predev`·`pretest:e2e`·`typecheck`·`test`·`test:coverage`가 `@crypto-futures-sim/shared`를 선행 빌드하므로 클린 체크아웃 후 수동 빌드 단계 없이 바로 실행 가능합니다.
- SQLite는 동시에 한 트랜잭션만 쓸 수 있어 서버는 연결 1개로 요청을 순서대로 처리합니다(`connection_limit=1`, 대기 한도 30초, `DATABASE_URL`에 직접 지정한 값이 우선). 따라서 `$transaction` 콜백 안에서는 `tx`만 사용해야 합니다.
- `db:push`는 `scripts/prisma-db-push.mjs`를 통해 실행 환경 변수 > `apps/server/.env` > 루트 `.env` 순으로 `DATABASE_URL`을 해석해 `prisma db push`를 실행합니다.
- `JWT_SECRET`은 기본값이 없으며 미설정, 16자 미만, 또는 `.env.example` 등의 플레이스홀더(`replace-with-...`)인 경우 모든 `NODE_ENV`에서 서버 기동이 실패합니다.
- `test:regression`은 `scripts/run-regression.mjs`로 7단계(`audit:guardrails` → `db:generate` → `lint` → `typecheck` → `build` → `test:coverage` → `E2E_USE_BUILD=true npm run test:e2e`)를 Fail-Fast 순차 실행합니다.

---

## 3. 심볼 규격 · 선물 계산 & 강제청산 공식 (`packages/shared`)

### 3.1 지원 심볼 & 상수 (`constants.ts`)
| 심볼 | Base / Quote | Tick Size (가격) | Step Size (수량) | 최소 수량 | 최소 명목가 | 레버리지 | 유지증거금률(MMR) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `BTCUSDT` | BTC / USDT | `0.1` | `0.001` | `0.001` | `5 USDT` | `1 ~ 100x` | `0.004` (`0.4%`) |
| `ETHUSDT` | ETH / USDT | `0.01` | `0.01` | `0.01` | `5 USDT` | `1 ~ 100x` | `0.005` (`0.5%`) |
| `SOLUSDT` | SOL / USDT | `0.01` | `0.1` | `0.1` | `5 USDT` | `1 ~ 100x` | `0.005` (`0.5%`) |

- **초기 시드**: `INITIAL_BALANCE_USDT = 10_000`
- **수수료율**: `MAKER_FEE_RATE = 0.0002` (`0.02%`), `TAKER_FEE_RATE = 0.0005` (`0.05%`)
- **주문 입력 상한**: `MAX_ORDER_QUANTITY = 1_000_000_000`, `MAX_ORDER_PRICE = 1_000_000_000` (`price * quantity`가 무한대로 넘쳐 증거금·수수료가 `0`으로 계산되는 것을 차단, 초과 시 `400`)
- **지원 캔들 타임프레임**: `'1m' | '5m' | '15m' | '1h' | '4h' | '1d'`

### 3.2 핵심 선물 수학 공식 (`futures-math.ts`)
프론트엔드 미리보기와 백엔드 정산 엔진은 **반드시 아래 동일 순수 함수**를 공유합니다.

1. **명목가 · 증거금 · 수수료**
   - `entryNotional = entryPrice * quantity`
   - `markNotional = markPrice * quantity`
   - `initialMargin = entryNotional / leverage`
   - `maintenanceMargin = markNotional * mmr`
   - `fee = fillPrice * quantity * feeRate` (수수료는 진입/청산 시 `walletBalance`에서 차감, 포지션 `isolatedMargin`은 유지)
2. **미실현 손익(`uPnL`) 및 수익률(`ROE%`)**
   - `LONG`: `uPnL = (markPrice - entryPrice) * quantity`
   - `SHORT`: `uPnL = (entryPrice - markPrice) * quantity`
   - `ROE% = initialMargin > 0 ? (uPnL / initialMargin) * 100 : 0`
3. **계좌 잔고 & 가용 증거금**
   - `isolatedUsed = sum(pos.isolatedMargin for pos where marginMode === 'ISOLATED')`
   - `crossInitialMargin = sum((pos.entryPrice * pos.quantity) / pos.leverage for pos where marginMode === 'CROSS')`
   - `orderLockedMargin = sum(order.lockedMargin for order where status === 'OPEN')`
   - `crossUPnL = sum(uPnL(pos) for pos where marginMode === 'CROSS')`
   - `totalUPnL = sum(uPnL(pos) for all open positions)`
   - `totalEquity = max(0, walletBalance + totalUPnL)`
   - `availableBalance = max(0, walletBalance - isolatedUsed - crossInitialMargin - orderLockedMargin + crossUPnL)`
   - 지정가 신규 주문 잠금 증거금: `reduceOnly ? 0 : (limitPrice * quantity / leverage) + (limitPrice * quantity * TAKER_FEE_RATE)`
   - 신규 진입 한도(`calculateEntryMarginCapacity`): `CROSS`는 `availableBalance`, `ISOLATED`는 `min(availableBalance, walletBalance - isolatedUsed)`. 격리 증거금은 지갑에서 분리되는 확정 자금이므로 교차 미실현 수익(`crossUPnL`)으로 충당할 수 없으며, 시장가·지정가 접수·지정가 체결·반전 진입(기존 포지션 청산 후 잔고 기준)에 동일하게 적용함. 단, 보유 포지션과 반대 방향인 지정가는 접수 시 `availableBalance`만 확인하고, 반전 잔여 수량에 대한 한도는 체결 시점에 검사함.
4. **격리 마진(`ISOLATED`) 강제청산**
   - 청산 조건: `isolatedMargin + uPnL <= quantity * markPrice * mmr`
   - 청산가(`liquidationPrice`):
     - `LONG`: `max(0, (entryPrice * quantity - isolatedMargin) / (quantity * (1 - mmr)))`
     - `SHORT`: `max(0, (entryPrice * quantity + isolatedMargin) / (quantity * (1 + mmr)))`
   - 강제청산 정산 (**Pass 1 — `ISOLATED`**, `liquidation-settlement.ts`):
     - 청산 조건을 만족하는 격리 포지션만 청산가 `roundPrice(symbol, markPrice)`·수수료 `fee = 0` (`feeRole = 'LIQUIDATION'`)로 강제 청산하며, 해당 심볼의 미체결 `TAKE_PROFIT_MARKET`/`STOP_MARKET` 및 `reduceOnly` 주문은 `LIQUIDATED` 상태(`lockedMargin = 0`)로 정리됨.
     - 손실액 `loss = roundUsdt(isolatedMargin)`과 잔여 미청산 격리 포지션 증거금 합계 `otherIsolatedUsed`에 대해 교차 포지션 보유 여부에 따라 분기 정산함:
       - **교차 포지션이 없는 경우(`!hasCrossPositions`)**: `newBalance = roundUsdt(Math.max(otherIsolatedUsed, currentBalance - loss))`로 클램프해 타 격리 포지션 증거금과 0 하한을 보호하고, `realizedPnl = ledgerDelta = roundUsdt(newBalance - currentBalance)`를 `Trade.realizedPnl`, `LedgerEntry.amount`, `USER_EVENT.pnl`에 동일하게 기록함.
       - **교차 포지션이 함께 존재하는 경우(`hasCrossPositions`)**: Pass 1에서는 `newBalance = roundUsdt(currentBalance - loss)`를 그대로 차감해 Pass 2 교차 청산 판정이 실제 잔여 교차 자산을 반영하도록 하며, 잔여 격리 포지션 증거금(`isolatedUsed`) 하한 클램프는 Pass 2에서 최종 처리함.
5. **교차 마진(`CROSS`) 강제청산**
   - `crossWalletBalance = walletBalance - isolatedUsed`
   - `crossEquity = crossWalletBalance + crossUPnL`
   - `totalCrossMM = sum(pos.quantity * markPrice * mmr for pos where marginMode === 'CROSS')`
   - `crossMarginRatio = crossEquity > 0 ? (totalCrossMM / crossEquity) * 100 : 100`
   - 청산 조건: `crossEquity <= totalCrossMM` (또는 `crossEquity <= 0`)
   - 개별 교차 포지션 예상 청산가(타 포지션 고정 가정):
     - `extraBuffer = crossWalletBalance + otherCrossUPnL - otherCrossMM`
     - `LONG`: `max(0, (entryPrice * quantity - extraBuffer) / (quantity * (1 - mmr)))`
     - `SHORT`: `max(0, (entryPrice * quantity + extraBuffer) / (quantity * (1 + mmr)))`
   - 강제청산 정산 (**Pass 2 — `CROSS`**, Pass 1 격리 청산 이후 잔여 포지션 기준 동일 `$transaction` 내 재평가):
     - `CROSS` 청산 조건이 충족되면 미체결 비-`reduceOnly` 주문(`reduceOnly === false`) 및 교차 심볼의 미체결 주문(`symbol IN crossSymbols`)을 `CANCELED` (`lockedMargin = 0`) 처리함.
     - 모든 `CROSS` 포지션을 각 심볼의 라운딩 마크가(`cpMark = roundPrice(symbol, markPrice)`) 기준 미실현 손익(`cpPnl = calculateUnrealizedPnl(side, entryPrice, cpMark, quantity)`, `totalCrossPnl = roundUsdt(sum(cpPnl))`)으로 일괄 청산(`fee = 0`, `feeRole = 'LIQUIDATION'`)함.
     - 잔고 클램프: Pass 1 이후 남은 격리 포지션 증거금 합계 `isolatedUsed`를 하한으로 하여 `clampedBalance = roundUsdt(Math.max(isolatedUsed, currentBalance + totalCrossPnl))`로 정산하고, `ledgerDelta = roundUsdt(clampedBalance - currentBalance)`를 일괄 `LedgerEntry(type: 'LIQUIDATION', amount: ledgerDelta, balanceAfter: clampedBalance)`에 기록함.
     - 클램프 정합성: `ledgerDelta !== totalCrossPnl`인 경우(잔고가 `isolatedUsed`에 클램프된 경우) 차이 `clampOffset = roundUsdt(ledgerDelta - totalCrossPnl)`을 손실 교차 포지션(`cpPnl < 0`)의 손실 크기(`|cpPnl|`)에 비례 분배(마지막 손실 포지션이 반올림 잔차 흡수, 손실 포지션이 없으면 마지막 교차 포지션이 흡수)해 각 `Trade.realizedPnl` 및 `USER_EVENT.pnl`을 조정함으로써 **`sum(Trade.realizedPnl) === LedgerEntry.amount`**를 보장함.
6. **단방향(One-Way) 포지션 병합 · 부분청산 · 반전 규칙**
   - **동일 방향 추가**: `newQty = oldQty + fillQty`, `newEntry = (oldEntry * oldQty + fillPrice * fillQty) / newQty` (바이낸스처럼 틱 단위로 반올림하지 않고 소수 8자리 정밀도 유지), `newIsolatedMargin = oldIsolatedMargin + (fillPrice * fillQty / leverage)` (단, 기존 포지션이 `ISOLATED`인 경우 동일 마진모드 유지)
   - **반대 방향 부분 청산 (`fillQty < oldQty`)**: `closeRatio = fillQty / oldQty`, `realizedPnl = sideSign * (fillPrice - oldEntry) * fillQty`, `newQty = oldQty - fillQty`, `newIsolatedMargin = oldIsolatedMargin * (1 - closeRatio)`. 미체결 TP/SL 수량은 `newQty`로 맞추고, `newQty`보다 큰 미체결 `reduceOnly` `LIMIT` 주문은 `newQty`로 자동 축소(바이낸스 reduceOnly 자동 조정)
   - **반대 방향 전량 청산 (`fillQty === oldQty`)**: `realizedPnl` 정산, 포지션 삭제, 연결된 TP/SL 주문 자동 취소
   - **반대 방향 반전 (`fillQty > oldQty`, `reduceOnly === false`)**: 기존 `oldQty` 전량 청산(연결 TP/SL 취소) 후 잔여 `remQty = fillQty - oldQty`로 반대 방향 신규 포지션 개설
7. **TP / SL 트리거 조건 (`triggerBy = MARK_PRICE`)**
   - `LONG` 포지션: `TP`는 `markPrice >= takeProfitPrice`, `SL`은 `markPrice <= stopLossPrice`
   - `SHORT` 포지션: `TP`는 `markPrice <= takeProfitPrice`, `SL`은 `markPrice >= stopLossPrice`
   - 기준가 및 검증 규칙:
     - `LONG`의 `TP > 기준가`, `SL < 기준가`; `SHORT`의 `TP < 기준가`, `SL > 기준가` (위반 또는 틱 단위 불일치 시 `400 INVALID_TPSL`).
     - 시장가·즉시체결 지정가 주문(`isMarketable`), 포지션 TP/SL 수정(`PATCH /api/positions/:symbol/tpsl`), 클라이언트 폼·`TpSlModal` 검증 모두 **`roundPrice(symbol, markPrice)`**를 동일 기준가로 사용하며, 일반 대기 지정가 주문은 주문 `price`를 기준가로 사용함.
     - `reduceOnly` 주문 또는 기존 반대 방향 포지션을 축소·청산(`!reduceOnly && quantity <= existingPos.quantity + 1e-9`)하는 주문에 `takeProfitPrice`/`stopLossPrice`를 포함하면 **`400 INVALID_ORDER`**로 거부됨(포지션 반전 주문 `quantity > existingPos.quantity + 1e-9`만 신규 반대 방향 포지션용 TP/SL 설정 허용).
   - 트리거 실행 시 시장가 전량 청산(Taker 수수료) 및 형제 TP/SL 자동 취소.
8. **펀딩비(Funding Fee) 정산 규칙 (바이낸스 표준)**
   - 계산 공식: `fundingFee = roundUsdt(-sideSign * (roundPrice(symbol, markPrice) * quantity) * fundingRate)` (`LONG = +1`, `SHORT = -1`). `fundingRate > 0`이면 `LONG` 지불(`-`)·`SHORT` 수취(`+`), `fundingRate < 0`이면 `LONG` 수취(`+`)·`SHORT` 지불(`-`). `fundingFee === 0`이면 정산·원장 기록 생략.
   - 정산 주기 및 펀딩비율 스냅샷: 바이낸스 8시간 정시(UTC `00:00`/`08:00`/`16:00`)에 `isLiquidationMonitoringActive() === true`일 때만 실시간 자동 정산하며(`auto` 폴백 및 `live` 연결 끊김 시 일시 중지, 오프라인 미정산 주기 소급 생략), `nextFundingTime` 롤오버 직전 틱의 확정 직전 `fundingRate`를 사용함.
   - 대상 포지션 및 중복 방지: `openedAt <= fundingTime`인 오픈 포지션만 대상이며, `FundingPayment(userId, symbol, fundingTime)` 유니크 제약으로 이중 정산을 원천 차단함.
   - 사용자별 오류 격리: 한 사용자의 정산 실패는 로그로 남기고 나머지 사용자를 계속 처리하며, 실패한 사용자만 최대 4회(1s → 2s → 4s → 8s) 재시도함. `LiquidationMonitor`도 사용자 단위로 오류를 격리하고 실패한 사용자는 다음 틱에 다시 평가함.
   - 다중 포지션 처리 순서: 수취(`+`) 포지션 → 교차(`CROSS`) 지불 → 격리(`ISOLATED`) 지불 순으로 처리함.
   - 잔고·증거금 반영(`allocateFundingPayment`):
     - **수취(`+`)**: 격리·교차 구분 없이 `walletBalance`에 전액 적립(`isolatedMargin` 유지).
     - **교차(`CROSS`) 지불(`-`)**: `walletBalance`에서 차감하되 타 격리 포지션 증거금 합계(`otherIsolatedUsed`) 하한으로 클램프(`walletBalanceAfter = max(min(otherIsolatedUsed, walletBalance), walletBalance - cost)`, 지불이 잔고를 늘리지 않음).
     - **격리(`ISOLATED`) 지불(`-`)**: `usableAvailable = max(0, min(availableBalance, walletBalance - otherIsolatedUsed - isolatedMargin))`에서 우선 차감하고, 부족분만 해당 포지션의 `isolatedMargin`(0 하한)과 `walletBalance`에서 동시 차감해 타 포지션 증거금 침해를 차단함.
   - 청산 연동: 펀딩비 정산 직후 동일 `UserLock` 안에서 `settleUserLiquidations`를 즉시 실행해 격리 증거금 부족 또는 교차 자산 감소로 유지증거금 미달 시 즉시 강제청산함.
   - 회계 집계: `realizedPnl`은 기존 수수료(`totalFees`)와 동일하게 순수 매매 손익만 유지하고, `PortfolioStatsDto.totalFundingFee`로 현재 라운드(`createdAt > lastResetAt`) 누적 펀딩비를 별도 집계함(`walletBalance`·`totalEquity`·`ROI%`·`equityCurve`·리더보드 `ROI%`에는 자동 반영).
9. **격리 마진 추가/제거 및 보유 중 레버리지 조정 규칙 (바이낸스 표준)**
   - **격리 마진 추가 (`ADD`)**: `maxAddable = max(0, min(availableBalance, walletBalance - isolatedUsed))` 한도 내에서 `position.isolatedMargin`을 증가시킴(`walletBalance` 불변, 원장/수익곡선 미기록).
   - **격리 마진 제거 (`REMOVE`)**: `floorMargin = max(requiredInitialMargin, maintenanceMargin)` 기준으로 `maxRemovable = max(0, min(isolatedMargin - floorMargin, isolatedMargin + uPnL - floorMargin))` 한도 내에서만 회수 허용(개시증거금 이하 인출 및 미실현 수익 인출 차단).
   - **포지션 보유 중 레버리지 조정**:
     - `marginMode` 변경은 포지션 보유 중 계속 `409 POSITION_EXISTS`로 차단하며, 포지션이 없어도 해당 심볼에 미체결 주문이 있으면 `409 CONFLICT`로 차단함(대기 주문이 이전 마진 모드로 체결되는 불일치 방지).
     - `CROSS` 레버리지 변경: 개시증거금 증감분을 `availableBalance`에 반영(하향 시 부족하면 `400 INSUFFICIENT_MARGIN`).
     - `ISOLATED` 레버리지 변경: 하향 시 새 `requiredInitialMargin` 대비 부족분을 `availableBalance`에서 자동 투입하며, 상향 시 기존 `isolatedMargin`은 유지해 청산가 급변을 방지함(초과분은 격리 마진 제거로 수동 회수 가능).
     - 같은 심볼의 `OPEN` `LIMIT` 주문은 새 레버리지 기준으로 `leverage`와 `lockedMargin`을 함께 재계산하며(`TAKE_PROFIT_MARKET`/`STOP_MARKET`/`reduceOnly`는 `leverage`만 동기화), 포지션+주문 총 추가 필요 증거금 부족 시 `400 INSUFFICIENT_MARGIN`으로 거부함.

---

## 4. 데이터베이스 스키마 (`apps/server/prisma/schema.prisma`)

```prisma
datasource db {
  provider = "sqlite"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

model User {
  id             String                 @id @default(cuid())
  email          String                 @unique
  nickname       String                 @unique
  passwordHash   String
  walletBalance  Float                  @default(10000)
  initialBalance Float                  @default(10000)
  resetCount     Int                    @default(0)
  lastResetAt    DateTime?
  createdAt      DateTime               @default(now())
  updatedAt      DateTime               @updatedAt

  preferences    UserSymbolPreference[]
  positions      Position[]
  orders         Order[]
  trades         Trade[]
  ledgerEntries  LedgerEntry[]
  fundingPayments FundingPayment[]
}

model UserSymbolPreference {
  id         String   @id @default(cuid())
  userId     String
  symbol     String
  leverage   Int      @default(10)
  marginMode String   @default("ISOLATED") // ISOLATED | CROSS
  updatedAt  DateTime @updatedAt

  user       User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([userId, symbol])
}

model Position {
  id              String   @id @default(cuid())
  userId          String
  symbol          String
  side            String   // LONG | SHORT
  marginMode      String   // ISOLATED | CROSS
  leverage        Int
  quantity        Float
  entryPrice      Float
  isolatedMargin  Float    @default(0)
  takeProfitPrice Float?
  stopLossPrice   Float?
  openedAt        DateTime @default(now())
  updatedAt       DateTime @updatedAt

  user            User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([userId, symbol])
  @@index([symbol])
}

model Order {
  id              String    @id @default(cuid())
  userId          String
  symbol          String
  side            String    // BUY | SELL
  type            String    // MARKET | LIMIT | TAKE_PROFIT_MARKET | STOP_MARKET
  marginMode      String    // ISOLATED | CROSS
  leverage        Int
  price           Float?
  triggerPrice    Float?
  quantity        Float
  filledQuantity  Float     @default(0)
  avgFillPrice    Float?
  reduceOnly      Boolean   @default(false)
  lockedMargin    Float     @default(0)
  takeProfitPrice Float?
  stopLossPrice   Float?
  status          String    // OPEN | FILLED | CANCELED | TRIGGERED | LIQUIDATED | REJECTED
  rejectReason    String?
  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt
  filledAt        DateTime?

  user            User      @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, status])
  @@index([symbol, status])
}

model Trade {
  id           String   @id @default(cuid())
  userId       String
  orderId      String?
  symbol       String
  side         String   // BUY | SELL
  positionSide String   // LONG | SHORT
  action       String   // OPEN | ADD | PARTIAL_CLOSE | CLOSE | LIQUIDATION
  price        Float
  quantity     Float
  notional     Float
  fee          Float
  feeRole      String   // MAKER | TAKER | LIQUIDATION
  realizedPnl  Float    @default(0)
  createdAt    DateTime @default(now())

  user         User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, createdAt])
}

model LedgerEntry {
  id           String   @id @default(cuid())
  userId       String
  type         String   // INITIAL_SEED | REALIZED_PNL | FEE | FUNDING_FEE | LIQUIDATION | RESET
  amount       Float
  balanceAfter Float
  symbol       String?
  note         String?
  createdAt    DateTime @default(now())

  user         User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, createdAt])
}

model FundingPayment {
  id                  String   @id @default(cuid())
  userId              String
  symbol              String
  positionSide        String   // LONG | SHORT
  marginMode          String   // ISOLATED | CROSS
  quantity            Float
  markPrice           Float
  fundingRate         Float
  amount              Float
  isolatedMarginDelta Float    @default(0)
  fundingTime         DateTime
  createdAt           DateTime @default(now())

  user                User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([userId, symbol, fundingTime])
  @@index([userId, createdAt])
  @@index([fundingTime])
}
```

---

## 5. REST & WebSocket API 계약 (`packages/shared/src/api.ts`)

### 5.1 공통 에러 포맷 & 피드 상태 타입
모든 4xx/5xx 응답은 아래 형식을 따릅니다(존재하지 않는 경로는 `app.setNotFoundHandler`가 `404 { error: { code: 'NOT_FOUND', message: '요청한 경로를 찾을 수 없습니다.' } }` 반환):
```ts
export type FeedSource =
  | 'BINANCE_LIVE'
  | 'SIMULATED_FALLBACK'
  | 'CONNECTING'
  | 'DISCONNECTED';

export interface ApiErrorResponse {
  error: {
    code:
      | 'VALIDATION_ERROR'
      | 'UNAUTHORIZED'
      | 'CONFLICT'
      | 'NOT_FOUND'
      | 'MARKET_UNAVAILABLE'
      | 'INSUFFICIENT_MARGIN'
      | 'INVALID_ORDER'
      | 'INVALID_TPSL'
      | 'POSITION_EXISTS'
      | 'INTERNAL_ERROR';
    message: string;
    details?: unknown;
  };
}
```

### 5.2 REST 엔드포인트 목록

| 영역 | Method & Path | 인증 | Request / Query | Response (2xx) | 주요 에러 코드 |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **Health** | `GET /api/health` | X | - | `200 { ok: boolean, feedSource, uptimeSec, symbols }` *(`live` 미준비 시 `ok: false`)* | - |
| **Auth** | `POST /api/auth/register` | X | `{ email, password, nickname }` | `201 { user, account }` (+ JWT 쿠키) | `400`, `409 CONFLICT` |
| **Auth** | `POST /api/auth/login` | X | `{ email, password }` | `200 { user, account }` (+ JWT 쿠키) | `400`, `401 UNAUTHORIZED` |
| **Auth** | `POST /api/auth/logout` | O | - | `200 { ok: true }` (쿠키 삭제) | `401` |
| **Auth** | `GET /api/auth/me` | O | - | `200 { user, account }` | `401` |
| **Market** | `GET /api/market/symbols` | X | - | `200 { feedSource, symbols: MarketTickerDto[] }` | - |
| **Market** | `GET /api/market/klines` | X | `?symbol=&interval=&limit=300` | `200 { symbol, interval, candles: CandleDto[] }` | `400` |
| **Market** | `GET /api/market/orderbook` | X | `?symbol=&limit=20` | `200 { symbol, bids, asks, ts }` | `400` |
| **Market** | `GET /api/market/trades` | X | `?symbol=&limit=50` | `200 { symbol, trades: MarketTradeDto[] }` | `400` |
| **Account** | `GET /api/account/summary` | O | - | `200 { account: AccountSummaryDto }` | `401` |
| **Account** | `GET /api/account/preferences` | O | - | `200 { preferences: SymbolPreferenceDto[] }` | `401` |
| **Account** | `PATCH /api/account/preferences` | O | `{ symbol, leverage?, marginMode? }` | `200 { preference, account?, position?, openOrders? }` | `400 INSUFFICIENT_MARGIN`, `409 POSITION_EXISTS` *(`marginMode` 변경만 포지션 보유 중 차단; `leverage`는 보유 중 조정 및 미체결 지정가 재계산 지원)*, `503 MARKET_UNAVAILABLE` |
| **Account** | `POST /api/account/reset` | O | - | `200 { account, resetCount }` | `401` |
| **Account** | `GET /api/account/portfolio` | O | - | `200 { portfolio: PortfolioStatsDto }` | `401` |
| **Account** | `GET /api/account/ledger` | O | `?limit=100` | `200 { entries: LedgerEntryDto[] }` *(`lastResetAt` 필터 미적용 — 전체 원장 유지)* | `401` |
| **Account** | `GET /api/account/funding` | O | `?symbol?&limit=100` | `200 { payments: FundingPaymentDto[] }` *(`lastResetAt` 이후 펀딩비 정산 내역만 반환)* | `400`, `401` |
| **Orders** | `POST /api/orders` | O | `CreateOrderRequest` | `201 { order, position, trade?, account }` | `400 INSUFFICIENT_MARGIN / INVALID_ORDER / INVALID_TPSL`, `503 MARKET_UNAVAILABLE` |
| **Orders** | `GET /api/orders` | O | `?status=OPEN\|HISTORY&symbol?&limit=50` | `200 { orders: OrderDto[] }` *(`lastResetAt` 이후 주문만 반환)* | `400`, `401` |
| **Orders** | `DELETE /api/orders/:id` | O | - | `200 { order, account }` | `404`, `400` |
| **Orders** | `DELETE /api/orders` | O | `?symbol?` | `200 { canceledCount, account }` | `401` |
| **Positions** | `GET /api/positions` | O | - | `200 { positions: EnrichedPositionDto[] }` | `401` |
| **Positions** | `POST /api/positions/:symbol/close` | O | `{ quantity? }` | `200 { position, trade, account }` | `400`, `404`, `503 MARKET_UNAVAILABLE` |
| **Positions** | `PATCH /api/positions/:symbol/tpsl` | O | `{ takeProfitPrice: number \| null, stopLossPrice: number \| null }` | `200 { position: EnrichedPositionDto }` | `400 INVALID_TPSL`, `404`, `503 MARKET_UNAVAILABLE` *(TP/SL 설정 시)* |
| **Positions** | `PATCH /api/positions/:symbol/margin` | O | `{ action: 'ADD' \| 'REMOVE', amount: number }` | `200 { position: EnrichedPositionDto, account: AccountSummaryDto }` | `400 INVALID_ORDER / INSUFFICIENT_MARGIN`, `404`, `503 MARKET_UNAVAILABLE` |
| **Trades** | `GET /api/trades` | O | `?symbol?&limit=100` | `200 { trades: TradeDto[] }` *(`lastResetAt` 이후 체결만 반환)* | `401` |
| **Ranking** | `GET /api/leaderboard` | 선택 | `?sortBy=roi\|realizedPnl\|winRate&limit=50` | `200 { updatedAt, entries: LeaderboardEntryDto[], myRank: LeaderboardEntryDto \| null }` | `400` |

- **리더보드 집계 최적화 (`queryLeaderboard`)**: 전체 유저의 체결 이력을 JS 메모리에 적재하지 않고 `prisma.$queryRaw` SQL 집계(`u."lastResetAt" IS NULL OR t."createdAt" > u."lastResetAt"`)로 유저별 실현손익(`realizedPnl`)·총 거래수·종료 거래수·승률을 DB에서 산출한 뒤, 오픈 포지션과 현재 마크가만으로 `uPnL`·`totalEquity`·`roiPercent`를 계산합니다.
- **Dev/E2E 테스트 제어 라우트 (`routes/test-controls.ts`)**: `ENABLE_TEST_CONTROLS=true && MARKET_MODE=mock && NODE_ENV !== 'production'` 조건을 모두 만족할 때만 `POST /api/test/price`, `POST /api/test/reset-prices`, `POST /api/test/funding-rate`, `POST /api/test/funding`이 등록됩니다.

### 5.3 WebSocket (`/ws`) 메시지 계약
* 연결 시 `HttpOnly` JWT 쿠키를 자동 검증합니다. 미인증 연결도 퍼블릭 시세 스트림은 정상 수신하며, 인증된 연결은 개인 계좌·체결·청산 이벤트를 추가 수신합니다.
* **Client → Server (`WsClientMessage`)**:
  ```ts
  | { type: 'SUBSCRIBE_MARKET'; symbol: SymbolCode; interval: KlineInterval }
  | { type: 'PING' }
  ```
* **Server → Client (`WsServerMessage`)**:
  ```ts
  | { type: 'MARKET_SNAPSHOT'; feedSource: FeedSource; tickers: MarketTickerDto[]; orderbook: OrderBookDto; recentTrades: MarketTradeDto[] }
  | { type: 'TICKERS_UPDATE'; feedSource: FeedSource; tickers: MarketTickerDto[] }
  | { type: 'ORDERBOOK_UPDATE'; orderbook: OrderBookDto }
  | { type: 'AGG_TRADE'; trade: MarketTradeDto }
  | { type: 'KLINE_UPDATE'; symbol: SymbolCode; interval: KlineInterval; candle: CandleDto }
  | { type: 'ACCOUNT_UPDATE'; account: AccountSummaryDto; positions: EnrichedPositionDto[]; openOrders: OrderDto[] }
  | { type: 'USER_EVENT'; eventType: 'ORDER_FILLED' | 'TPSL_TRIGGERED' | 'LIQUIDATION' | 'FUNDING_SETTLED'; title: string; message: string; symbol: SymbolCode; pnl?: number; ts: number }
  | { type: 'PONG'; ts: number }
  ```

---

## 6. Binance 실시간 데이터 연동 & 자동 폴백

### 6.1 Binance Public Endpoints (API 키 불필요)
- **REST (`https://fapi.binance.com`)**:
  - `GET /fapi/v1/ticker/24hr`
  - `GET /fapi/v1/premiumIndex`
  - `GET /fapi/v1/depth?symbol={SYMBOL}&limit=20`
  - `GET /fapi/v1/trades?symbol={SYMBOL}&limit=50`
  - `GET /fapi/v1/klines?symbol={SYMBOL}&interval={INTERVAL}&limit=300`
- **Market Combined WebSocket (`wss://fstream.binance.com/market/stream?streams=...`)**:
  - 3종목(`BTCUSDT`, `ETHUSDT`, `SOLUSDT`) × (`@markPrice@1s`, `@miniTicker`, `@aggTrade`, `@kline_1m`, `@kline_5m`, `@kline_15m`, `@kline_1h`, `@kline_4h`, `@kline_1d`) = **총 27개 스트림** 구독
- **Public Depth WebSocket (`wss://fstream.binance.com/public/stream?streams=...`)**:
  - 3종목 × `@depth20@100ms` = **총 3개 스트림** 분리 구독 (메인 마켓 WS `open` 이후 연결하며 독립 지수 백오프 재연결 수행)
- **안전 소켓 종료 & 지수 백오프 재연결**:
  - 타임아웃(`wsConnectTimeoutMs`)·연결 끊김·`stop()` 시 `safeTerminateSocket()`으로 리스너를 정리하고 no-op `'error'` 리스너를 부착해 `CONNECTING` 소켓 종료 시 미처리 `'error'` 크래시를 방지하며, 지수 백오프(`1s → 2s → 4s → ... → 30s`)로 자동 재연결(백오프는 소켓 `open`이 아니라 첫 마크가 수신 시 초기화)
- **시세 멈춤 감지 & 재동기화**:
  - 소켓이 열려 있어도 한 종목이라도 마크가가 `staleTimeoutMs`(기본 10초) 동안 오지 않으면 연결 끊김으로 처리합니다(`auto` 폴백 / `live` `DISCONNECTED`). 호가 소켓만 조용하면 호가 소켓만 재연결합니다.
  - 재연결할 때마다 REST 스냅샷을 다시 받아 마크가·호가·체결·캔들을 교체하고, 다시 받지 못한 타임프레임의 캔들은 비워 요청 시 재조회합니다.
  - 끊긴 사이 펀딩 시각이 지났고 60초 이내에 복구되면 직전 `nextFundingTime`·`fundingRate`를 유지해 해당 주기를 정상 정산합니다.

### 6.2 `MARKET_MODE` 동작 정책
- **`MARKET_MODE=auto` (기본값)**:
  - 초기 상태는 `feedSource: 'CONNECTING'`으로 시작하며 Binance REST 초기 스냅샷 + Dual WS 연결을 시도합니다.
  - 초기 연결 실패 또는 연결 끊김 시 `MockMarketFeed`(`feedSource: 'SIMULATED_FALLBACK'`)로 자동 전환하고, 직전 Binance 마크가 기준으로 `anchorPrices`, `open24h`, 24h 고가/저가, 20호가, 초기 체결 50건, 타임프레임별 캔들 300개를 재시드합니다(`stepSimulation` 드리프트가 `anchorPrices`를 추종).
  - `auto` 모드의 `SIMULATED_FALLBACK` 활성 중에는 주문 체결(`isReadyForTrading() === true`)은 유지하되, **`isLiquidationMonitoringActive()`를 `false`로 전환해 `LiquidationMonitor`와 `settleUserLiquidations`의 지정가·TP/SL 트리거 및 강제청산 정산을 일시 중지**하고 백그라운드에서 Binance 복구 시 `BINANCE_LIVE`로 자동 복귀합니다.
- **`MARKET_MODE=live`**:
  - Binance 실서버 전용으로 동작하며 초기 상태는 `CONNECTING`, 연결 끊김 시 `DISCONNECTED`를 보고하고 백그라운드에서 지수 백오프 재연결을 수행합니다.
  - `isReadyForTrading()` 및 `isLiquidationMonitoringActive()`는 `feedSource === 'BINANCE_LIVE' && binanceFeed.isConnected() && binanceFeed.isBootstrapped()`일 때만 `true`입니다. 미준비/연결 끊김 중에는 `POST /api/orders`, `POST /api/positions/:symbol/close`, `PATCH /api/positions/:symbol/tpsl`(TP/SL 설정 시)이 `503 MARKET_UNAVAILABLE`로 거부되고, 청산 감시가 중지되며, `GET /api/health`는 `ok: false`를 반환합니다.
- **`MARKET_MODE=mock`**:
  - 로컬 시뮬레이터 전용(`feedSource: 'SIMULATED_FALLBACK'`, `isReadyForTrading() === true`, `isLiquidationMonitoringActive() === true`). Playwright E2E 및 Vitest 통합 테스트에서 외부 네트워크 없이 100% 결정적으로 동작하며, 테스트에서는 `setPrice(symbol, price)`(또는 `/api/test/price`)로 가격을 직접 주입해 지정가 체결·TP/SL·강제청산을 정밀 검증합니다.

---

## 7. UI/UX & 디자인 사양 (`apps/web`)

- **컬러 시스템 (다크 프로 트레이딩 테마)**:
  - 배경: `#0B0E11` / 카드·패널: `#161A1E` / 보더: `#2B3139` (`:root`에 `color-scheme: dark` 유지)
  - 텍스트: `#EAECEF` (기본) / `#848E9C` (보조)
  - 롱·상승: `#0ECB81` / 숏·하락: `#F6465D` / 강조·액센트: `#F0B90B`
  - 숫자 폰트: `tabular-nums` 강제 적용 (가격 떨림 방지)
- **언어 표기**: 한국어 기본 + 핵심 용어 영문 병기 (`롱 매수 (Long)`, `숏 매도 (Short)`, `격리 (Isolated)`, `교차 (Cross)`, `지정가 (Limit)`, `시장가 (Market)`, `미실현 손익 (uPnL)`, `청산가 (Liq. Price)`).
- **차트 수평선 및 시간축 (`FuturesChart`, `price-lines.ts`, `CandleLegendBar`)**:
  - 현재 선택 심볼에 오픈 포지션이 있을 때 TradingView Lightweight Charts에서 **진입가**(노랑/골드 실선 `#F0B90B`), **청산가**(빨강 점선 `#F6465D`), **TP**(초록 점선 `#0ECB81`), **SL**(주황 점선 `#F97316`)를 표시하며, 매 틱마다 라인을 재생성하지 않고 `reconcilePositionPriceLines`로 변경된 라인만 `applyOptions`로 증분 갱신합니다.
  - X축(`timeScale.tickMarkFormatter`)·크로스헤어(`localization.timeFormatter`)·캔들 호버 오버레이(`CandleLegendBar`: OHLCV·등락률(%)·진폭)는 모두 로컬 시간(KST)으로 통일합니다.
- **피드 상태 배지 (`FeedStatusBadge`)**:
  - `BINANCE_LIVE`(`실시간 (Binance)`), `SIMULATED_FALLBACK`(`시뮬레이션 (Simulated)`), `CONNECTING`(`연결 중 (Connecting)`), `DISCONNECTED`(`연결 끊김 (Disconnected)`) 4종 상태를 구분 표기합니다.
- **반응형 거래 터미널 · 호가 · 주문 UX (`TradePage`, `OrderBook`, `OrderForm`, `LeverageModal`, `TpSlModal`)**:
  - `TradePage`는 상단 워크스페이스의 실제 가용 너비(`ResizeObserver`)에 따라 자동 전환합니다: `>= 1140px`에서는 `[차트 | 호가·최근체결(260px) | 주문창(300px)]` 3컬럼, `760~1139px`(예: 노트북에서 AI 코파일럿 도킹 시)에서는 `[차트·호가·최근체결 통합 탭 | 주문창(300px)]` 2컬럼 압축(차트 언마운트 없이 유지), `< 760px`에서는 세로 스택으로 동작해 주문창과 AI 코파일럿이 겹치지 않습니다.
  - `OrderBook`은 전체/매도만/매수만 보기 필터, 최우선 호가 스프레드, 하단 매수/매도 잔량 비율 바, 클릭 플래시 피드백을 제공합니다.
  - `OrderForm`은 `OrderQtySlider`(0~100% 연속 슬라이더 + 25/50/75/100% 스냅), `OrderTpSlSection`(롱/숏 기준 방향별 빠른 `%` 프리셋), `OrderPreviewPanel`(최대 진입/청산 수량·예상 수수료·롱/숏 2열 분리 증거금/청산가 카드), 지정가 `현재가` 1클릭 채우기를 제공하며, `effectiveLeverage = currentPosition?.leverage ?? preference.leverage` 기준 계산 및 `409 POSITION_EXISTS` 안내를 유지합니다.
  - `TpSlModal`은 열려 있는 동안에도 `useMarketStore`의 실시간 `markPrice`를 구독해 `roundPrice(symbol, markPrice)` 기준으로 TP/SL 검증을 수행하되 사용자의 입력 필드는 리셋하지 않습니다.
- **인증 라우팅 & 정적 에셋 (`ProtectedRoute`, `LoginPage`, `public/favicon.svg`)**:
  - `ProtectedRoute`는 미인증 시 `state={{ from: location }}`을 전달해 `/login`으로 이동하며, `auth-redirect.ts`가 내부 안전 경로를 검증해 로그인/회원가입 완료 후 원래 경로로 복귀합니다.
  - `apps/web/index.html`은 `apps/web/public/favicon.svg`를 참조해 콘솔 `/favicon.ico` 404 에러를 방지합니다.

---

## 8. 단계별 실행 및 `/teamwork` 병렬 분배 계획

### 8.1 STEP 3 — 공통 뼈대 선행 커밋 (단일 에이전트)
1. 루트 설정 파일(`package.json`, `tsconfig.base.json`, `tsconfig.e2e.json`, `eslint.config.mjs`, `playwright.config.ts`, `.env.example`, `.gitignore`, `scripts/*`) 생성
2. `packages/shared` 전체 구현 + `futures-math.test.ts`·`futures-math.property.test.ts` 작성 및 통과
3. `apps/server` Prisma 스키마·환경 설정(`config.ts`: `apps/server/.env` > 루트 `.env` 로드, `JWT_SECRET` 필수·플레이스홀더 거부) 작성 · `npm run db:generate` · `npm run db:push` · 최소 `health` Fastify 부트스트랩
4. `apps/web` Vite 7 + React 19 + Tailwind v4 + Zustand 5 + Lightweight Charts v4 보일러플레이트 및 프록시 구성
5. `npm run lint`, `npm run typecheck`, `npm run build`, `npm test` 통과 후 Git 커밋

### 8.2 STEP 4 — `/teamwork` 병렬 워커 소유권 매트릭스

| 워커 | 워크스페이스 | 배타적 소유 경로 | 완료 산출물 | 절대 수정 금지 |
| :--- | :---: | :--- | :--- | :--- |
| **`backend`** | `share` | `apps/server/src/**` | Binance Dual WS + Mock Feed, Auth, UserLock + TradingEngine + LiquidationMonitor/Settlement, REST/WS 라우트, 백엔드 Vitest 스위트(7개 파일) | `packages/shared/**`, `apps/server/prisma/**`, `apps/web/**`, `e2e/**` |
| **`frontend`** | `share` | `apps/web/src/**` | `TradePage`(차트·호가·주문폼·하단탭), `PortfolioPage`, `LeaderboardPage`, `Login/Register`, WS/API 클라이언트·스토어, 프론트 Vitest 스위트(14개 파일) | `packages/shared/**`, `apps/server/**`, `e2e/**` |
| **`qa`** | `inherit` | `e2e/**` | Playwright E2E 전수·회귀 테스트 4종(`auth`, `deterministic-events`, `portfolio-leaderboard`, `trading-flow`) + `helpers.ts` 작성, `backend`+`frontend` 병합 후 `npm run test:regression` 전수 실행 및 결함 리포트 | `packages/shared/**`, 프로덕션 임의 스펙 변경 금지 |

---

## 9. 3층 테스트 & 전수·회귀 테스트 매트릭스

### 9.1 시점별 테스트 실행 타이밍
| 시점 | 실행 명령어 | 통과 기준 |
| :--- | :--- | :--- |
| STEP 3 뼈대 커밋 전 | `npm run lint` · `npm run typecheck` · `npm run build` · `npm test` | `packages/shared` 단위 테스트 포함 0에러 |
| STEP 4 워커 완료 시 | 워크스페이스별 `lint` · `typecheck` · `test` | 소관 테스트 100% PASS |
| STEP 4 통합 완료 / 커밋 전 | `npm run test:regression` | `audit:guardrails` + `db:generate` + `lint` + `typecheck` + `build` + `test:coverage` + Playwright `e2e/` 전체 0실패 |
| STEP 5 최종 화면 검수 | `/browser` (`MARKET_MODE=auto`) | 시각·차트 라인·실데이터 연동·Console/Network 0에러 |
| 버그 수정·기능 추가 시 | 재현 테스트 선추가 → 수정 → `npm run test:regression` | 신규 테스트 + 기존 회귀 스위트 100% PASS |

### 9.2 전수 테스트 매트릭스 (Vitest 23개 파일 + Playwright E2E 4개 스펙)

#### Layer 1 — `packages/shared` 단위 · 속성 테스트 (2개 파일, Vitest)
- `futures-math.test.ts`: `LONG`/`SHORT` × `ISOLATED`/`CROSS` × `1x / 10x / 50x / 100x`의 `uPnL`, `ROE%`, `initialMargin`, `maintenanceMargin`, `liquidationPrice`, `100x` 진입 시 `liqPrice` 역전 방지, 청산가 `0` 하한 클램프, 심볼별 `tickSize`/`stepSize` 라운딩, 가중평균 진입가 정확도
- `futures-math.property.test.ts`: `fast-check` 기반 청산가·손익·슬라이더·라운딩 불변식 속성 테스트

#### Layer 2 — `apps/server` 설정 · 피드 · 엔진 · API 통합 테스트 (7개 파일, Vitest)
- **Config / Setup / Health / Test Controls (`config.test.ts`, `prisma-db-push.test.ts`, `health.test.ts`, `test-controls.test.ts`)**:
  - `JWT_SECRET` 미설정·16자 미만·플레이스홀더 거부(모든 `NODE_ENV`), 루트 `.env` 기반 `prisma-db-push.mjs` 환경 해석, `/api/health` 모드별 `ok`/`feedSource`, `/api/test/*` 비활성 가드, 미정의 경로 `404 NOT_FOUND`
- **Market Feeds (`market-feeds.test.ts`)**:
  - Binance Dual WS(`/market/stream` 27개 + `/public/stream` 3개 `@depth20@100ms`), `CONNECTING` 소켓 타임아웃/종료 시 `safeTerminateSocket()` 크래시 방지 및 지수 백오프 재연결, `auto` 폴백 시 `anchorPrices`/24h/호가/50체결/300캔들 시드 및 `LiquidationMonitor` 중지, `live` 미연결 시 `isReadyForTrading() === false` 및 `isLiquidationMonitoringActive() === false`
- **Auth & 엔진·API 통합 (`trading-engine.test.ts`, `api-integration.test.ts`)**:
  - Auth: 회원가입(`10,000 USDT` + `INITIAL_SEED`), 중복 이메일/닉네임(`409`), 비밀번호 불일치(`401`), 미인증 보호 API(`401`), 로그아웃 쿠키 무효화
  - 주문·포지션: 시장가 롱/숏(Taker `0.05%`), 동일 방향 추가(평단가), 반대 방향 부분 청산 · 전량 청산 · 반전(Flip), 지정가 등록(`lockedMargin` 차감) → 취소(`lockedMargin` 복구) → 마크가 교차 시 Maker(`0.02%`) 자동 체결 → 즉시체결 지정가
  - 주문·환경설정 가드: `reduceOnly` 위반(`400`), 비-반전 축소/청산 주문의 TP/SL 동시 지정 거부(`400 INVALID_ORDER`), 증거금 부족(`400`), 잘못된 심볼/수량/레버리지(`400`), 포지션 보유 중 마진모드·레버리지 변경 거부(`409 POSITION_EXISTS`), `live` 피드 미준비 시 `503 MARKET_UNAVAILABLE`
  - TP/SL & 강제청산: 롱/숏 TP·SL 트리거(형제 OCO 자동 취소) / `roundPrice` 기준 TP·SL 검증(`400 INVALID_TPSL`), 2패스 강제청산(`ISOLATED` 분기·타 격리 잔고 보호 및 `LIQUIDATED` 주문 정리; `CROSS` 마크가 정산·`isolatedUsed` 하한 클램프·손실 포지션 비례 분배를 통한 `sum(Trade.realizedPnl) === LedgerEntry.amount` 정합성), `auto` 폴백 및 `live` 미연결 시 청산·TP/SL 감시 중지
  - 동시성(Race Condition): 동일 유저 `Promise.all` 동시 주문/취소 실행 시 `UserLock` 직렬화 정합성 검증
  - 포트폴리오·리더보드·리셋: `queryLeaderboard()` SQL 집계 기반 승률·실현손익·ROI% 정렬, 계좌 리셋(`10,000 USDT` 복구 + 포지션/미체결 정리 + `resetCount` 증가 + `lastResetAt` 이후 `/api/orders`·`/api/trades` 필터링 및 `/api/account/ledger` 전체 감사 이력 유지)

#### Layer 3 — `apps/web` 단위/컴포넌트 + `e2e/` Playwright E2E 전수·회귀 테스트 (14 + 4개 파일)
- **프론트 단위 · 속성 · 컴포넌트 (`apps/web/src/__tests__/`, 14개 파일)**:
  - `order-form-math.test.ts`, `order-form-math.property.test.ts`: 25/50/75/100% 슬라이더 수량 산출, 예상 청산가·필요증거금 미리보기, `roundPrice(symbol, markPrice)` 기반 TP/SL 및 비-반전 축소 주문 TP/SL 거부 검증
  - `trading-store.test.ts`, `auth-store.test.ts`, `ws-client.test.ts`: `ACCOUNT_UPDATE`, `TICKERS_UPDATE`, `USER_EVENT` 상태 동기화, 인증/WS 재연결 동작
  - `candle-legend.test.ts`, `price-lines.test.ts`, `format.test.ts`, `sanity.test.ts`: KST 캔들 축/호버 OHLCV·등락률·진폭 계산, `applyOptions` 가격선 증분 갱신, 숫자 포매터
  - `OrderForm.test.tsx`, `PositionsTable.test.tsx`, `TpSlModal.test.tsx`, `FeedStatusBadge.test.tsx`, `auth-redirect.test.tsx`: `effectiveLeverage`·`409 POSITION_EXISTS`, `TpSlModal` 실시간 라운딩 마크가 검증, `FeedStatusBadge` 4종 배지, `state.from` 안전 리다이렉트
- **Playwright E2E (`e2e/`, 4개 스펙 + `e2e/helpers.ts`, Chromium + `MARKET_MODE=mock`)**:
  - `e2e/auth.spec.ts`: 회원가입(`10,000 USDT`) → 로그아웃 → 잘못된 로그인 에러 → 정상 로그인 → 새로고침 세션 유지 → 보호 라우트 `state.from` 로그인 복귀
  - `e2e/deterministic-events.spec.ts`: `/api/test/price` 틱 주입 기반 지정가 Maker 체결 · TP/SL 트리거 · 격리 강제청산 및 WS `USER_EVENT` 토스트 검증
  - `e2e/trading-flow.spec.ts`: `BTCUSDT`/`ETHUSDT`/`SOLUSDT` 전환 → 레버리지·마진모드 변경(`409 POSITION_EXISTS` 포함) → 시장가 진입 → 지정가 등록/취소 → 포지션 TP/SL 설정 → 시장가 청산 → KST 차트 축·`/favicon.svg` 0에러·새로고침 후 DB 영속성 + Console/Network 4xx·5xx 0건
  - `e2e/portfolio-leaderboard.spec.ts`: `/portfolio` 통계·거래내역·원장 확인 → `/leaderboard` 내 닉네임·순위 표시 → 계좌 리셋 모달 실행 후 `10,000 USDT` 복구 및 리셋 이후 주문/체결 내역 필터링 확인

---

## 10. 확장 모듈 인덱스

### 10.1 AI 트레이딩 코파일럿 (구현 완료)
- **상세 단일 진실 공급원(SSOT):** [`docs/COPILOT_SPEC.md`](docs/COPILOT_SPEC.md)
- **구현된 코어 접점:**
  - `packages/shared/src/api.ts`, `schemas.ts`, `technical-indicators.ts`: `ApiErrorCode`(`RATE_LIMITED` · `COPILOT_UNAVAILABLE` · `PRICE_DRIFT`), 코파일럿 REST/SSE DTO·Zod 스키마 및 순수 기술지표(`EMA`/`RSI`/`ATR`/지지·저항/호가 불균형)
  - `apps/server/prisma/schema.prisma`: `UserCopilotPreference`, `CopilotSession`, `CopilotMessage` 모델
  - `apps/server/src/engine/trading-engine.ts`: `resetAccount()` 트랜잭션에서 해당 유저의 `PENDING` 코파일럿 액션 카드를 `EXPIRED`로 원자적 만료 처리
  - `apps/server/src/copilot/` & `routes/copilot.ts`: `CopilotMode = auto | live | mock` (`MARKET_MODE=mock` 또는 `GEMINI_API_KEY` 미설정 시 `MockCopilotProvider` 자동 폴백), Binance 공개 파생지표 API 클라이언트, 0ms 종목 미지정 선택지, 서버 하드 가드레일(`futures-math` 재계산 · 최대 레버리지/비중 · 반대 포지션 반전 · `LOW` 확신 보류 · `>1%` `PRICE_DRIFT` 재확인), SSE 스트리밍 및 유저별 분당/일일 Rate Limit
  - `apps/web/src/components/copilot/`, `stores/copilot-store.ts`, `lib/copilot-sse.ts`: 데스크톱 우측 Push 도킹 + 드래그 리사이즈(`320~560px`, 모바일 오버레이, `TopNav` 단일 토글), 마크다운 렌더링(`CopilotMarkdown`), 1클릭 승인/자동 실행 토글, 리스크 프리셋 패널, 출처 링크 및 선택지 칩 UI
