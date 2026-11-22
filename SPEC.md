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
   - 신규 가입 시 가상 시드 **`10,000.00 USDT`** 자동 지급 + `INITIAL_SEED` 원장 기록
   - 계좌 리셋(`POST /api/account/reset`): 오픈 포지션·미체결 주문 전부 정리 후 `10,000.00 USDT` 초기화, `resetCount` 증가, `RESET` 원장 기록
2. **지원 심볼 & 실시간 시세 연동**
   - 고정 3종목: **`BTCUSDT`**, **`ETHUSDT`**, **`SOLUSDT`**
   - Binance USDT-M Futures REST(`fapi.binance.com`) + Combined WebSocket(`fstream.binance.com`) 실시간 마크가(`markPrice`), 24h 티커, 20호가(`depth20@250ms`), 실시간 체결(`aggTrade`), 6개 타임프레임 캔들(`1m`, `5m`, `15m`, `1h`, `4h`, `1d`)
   - `MARKET_MODE=live | mock | auto` 지원 (`auto` 기본값: Binance 연결 불가 시 시뮬레이션 피드로 자동 폴백 + UI 상태 배지 표기)
3. **선물 거래 메커니즘**
   - 마진 모드: **격리(`ISOLATED`)** + **교차(`CROSS`)** 모두 지원
   - 포지션 모드: **단방향(`One-Way`)** — 심볼당 `LONG` 또는 `SHORT` 1개 포지션 보유
   - 주문 유형: **시장가(`MARKET`)**, **지정가(`LIMIT`)**, **익절(`TAKE_PROFIT_MARKET`)**, **손절(`STOP_MARKET`)**, **`reduceOnly`** 옵션
   - 레버리지: **`1x ~ 100x`** (심볼별 사용자 설정 DB 저장)
   - 수수료: **Maker `0.02%` (`0.0002`)**, **Taker `0.05%` (`0.0005`)**
   - 서버 상시 체결·청산 엔진: 마크가/체결가 틱마다 지정가 체결, TP/SL 트리거(OCO 정리), 격리·교차 자동 강제청산 수행
4. **프론트엔드 화면 (다크 프로 트레이딩 UI · 한국어 기본 + 선물 용어 영문 병기)**
   - `/trade/:symbol` (기본 `/trade/BTCUSDT`): 바이낸스 스타일 3컬럼 프로 트레이딩 터미널
     - 상단 네비게이션 + 심볼 선택/24h 티커·마크가·펀딩비·피드상태 바
     - 메인 차트: **TradingView Lightweight Charts** (`1m/5m/15m/1h/4h/1d` 캔들 + 거래량 + 내 진입가·청산가·TP/SL 실시간 수평선)
     - 실시간 호가창(클릭 시 지정가 자동 입력) & 최근 체결 내역 탭
     - 주문 패널(교차/격리 전환, 레버리지 모달, 지정가/시장가 탭, 수량/USDT 입력, 25/50/75/100% 슬라이더, TP/SL 체크박스, 예상 필요증거금·예상 청산가 미리보기, 롱 매수/숏 매도 버튼)
     - 하단 탭: 보유 포지션(실시간 uPnL·ROE%·청산가·TP/SL 편집·시장가 청산), 미체결 주문(개별/전체 취소), 주문 내역, 체결 내역
   - `/portfolio`: 계좌 요약(총자산·지갑잔고·가용잔고·uPnL·실현손익·ROI%), 승률·Profit Factor·최고/최저 거래, 수익 곡선 차트, 체결/원장 내역, 계좌 리셋 모달
   - `/leaderboard`: 전체 등록 유저 실시간 마크가 반영 수익률(`ROI%`) / 실현손익 / 승률 랭킹, 내 순위 하이라이트
   - `/login`, `/register`: 인증 화면

### 1.3 MVP 제외 범위 (v2 이후)
- 8시간 주기 펀딩비 실제 잔고 정산 *(티커바 표시만 v1 포함)*
- 호가창 잔량 기반 부분 체결 · 슬리피지 시뮬레이션
- 양방향(Hedge) 포지션 모드
- 실거래 API 키 연동, 소셜 로그인, 이메일 SMTP 인증

---

## 2. 기술 스택 및 모노레포 구조

### 2.1 런타임 & 패키지
- **Node.js**: `v24.x` / **Package Manager**: `npm` Workspaces (`11.x`)
- **`packages/shared`**: TypeScript strict, `zod`, Vitest
- **`apps/server`**: `fastify`, `@fastify/cors`, `@fastify/cookie`, `@fastify/jwt`, `@fastify/websocket`, `ws` (Binance client), `prisma@^6`, `@prisma/client@^6`, `zod`, `tsx`, `vitest`
- **`apps/web`**: `react@^19`, `react-dom`, `react-router-dom`, `vite`, `tailwindcss@^4`, `@tailwindcss/vite`, `zustand`, `lightweight-charts`, `lucide-react`, `vitest`
- **Root Dev**: `eslint@^9`, `typescript-eslint`, `typescript`, `@playwright/test`, `concurrently`

### 2.2 모노레포 폴더 구조
```text
crypto-futures-sim/
├── GEMINI.md
├── SPEC.md
├── package.json                     # npm workspaces: ["packages/*", "apps/*"]
├── tsconfig.base.json
├── eslint.config.mjs
├── playwright.config.ts             # E2E 설정 (server + web 자동 기동, MARKET_MODE=mock)
├── .env.example
├── .gitignore
├── packages/
│   └── shared/
│       ├── package.json
│       ├── tsconfig.json
│       └── src/
│           ├── index.ts
│           ├── constants.ts         # 심볼 스펙, 수수료, 시드, 타임프레임 상수
│           ├── api.ts               # REST & WebSocket DTO 단일 계약
│           ├── schemas.ts           # Zod 검증 스키마
│           ├── futures-math.ts      # uPnL, ROE%, 청산가, 마진비율, 라운딩 순수 함수
│           └── __tests__/
│               └── futures-math.test.ts
├── apps/
│   ├── server/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── prisma/
│   │   │   └── schema.prisma
│   │   └── src/
│   │       ├── index.ts
│   │       ├── app.ts               # Fastify 앱 팩토리 (테스트 주입 지원)
│   │       ├── config.ts            # Zod 환경변수 검증
│   │       ├── db/prisma.ts
│   │       ├── auth/
│   │       │   ├── password.ts      # scrypt 해싱/검증
│   │       │   ├── jwt.ts           # JWT 쿠키/Bearer 인증 훅
│   │       │   └── routes.ts        # /api/auth/*
│   │       ├── market/
│   │       │   ├── types.ts
│   │       │   ├── binance-feed.ts  # Binance REST + Combined WS + 자동 재연결
│   │       │   ├── mock-feed.ts     # 결정적/시뮬레이션 마켓 피드
│   │       │   └── market-hub.ts    # 마켓 상태 캐시 + 틱 이벤트 버스
│   │       ├── engine/
│   │       │   ├── user-lock.ts     # 유저별 비동기 직렬화 락
│   │       │   ├── trading-engine.ts# 주문 검증·체결·포지션·청산 트랜잭션 엔진
│   │       │   └── liquidation-monitor.ts # 틱 기반 지정가·TP/SL·강제청산 감시 루프
│   │       ├── routes/
│   │       │   ├── market.ts        # /api/market/*
│   │       │   ├── account.ts       # /api/account/*
│   │       │   ├── orders.ts        # /api/orders/*
│   │       │   ├── positions.ts     # /api/positions/*
│   │       │   └── leaderboard.ts   # /api/leaderboard
│   │       ├── ws/
│   │       │   └── ws-server.ts     # /ws 실시간 퍼블릭/프라이빗 브로드캐스터
│   │       └── __tests__/
│   │           ├── trading-engine.test.ts
│   │           └── api-integration.test.ts
│   └── web/
│       ├── package.json
│       ├── tsconfig.json
│       ├── vite.config.ts           # /api, /ws -> http://localhost:4000 프록시
│       ├── index.html
│       └── src/
│           ├── main.tsx
│           ├── App.tsx
│           ├── index.css
│           ├── lib/
│           │   ├── api-client.ts
│           │   ├── ws-client.ts
│           │   └── format.ts
│           ├── stores/
│           │   ├── auth-store.ts
│           │   ├── market-store.ts
│           │   └── trading-store.ts
│           ├── components/
│           │   ├── layout/          # TopNav, MarketTickerBar, FeedStatusBadge
│           │   ├── chart/           # FuturesChart (Lightweight Charts + 가격선)
│           │   ├── orderbook/       # OrderBook, RecentTrades
│           │   ├── order/           # OrderForm, LeverageModal
│           │   ├── positions/       # PositionsTable, OpenOrdersTable, OrderHistoryTable, TradeHistoryTable, TpSlModal
│           │   └── common/          # ToastContainer, ConfirmModal, ProtectedRoute
│           ├── pages/
│           │   ├── TradePage.tsx
│           │   ├── PortfolioPage.tsx
│           │   ├── LeaderboardPage.tsx
│           │   ├── LoginPage.tsx
│           │   └── RegisterPage.tsx
│           └── __tests__/
│               ├── trading-store.test.ts
│               └── order-form-math.test.ts
└── e2e/
    ├── auth.spec.ts
    ├── trading-flow.spec.ts
    └── portfolio-leaderboard.spec.ts
```

### 2.3 루트 `package.json` 스크립트 규약
```json
{
  "scripts": {
    "dev": "concurrently \"npm run dev -w @crypto-futures-sim/server\" \"npm run dev -w @crypto-futures-sim/web\"",
    "lint": "eslint .",
    "typecheck": "npm run typecheck -w @crypto-futures-sim/shared && npm run typecheck -w @crypto-futures-sim/server && npm run typecheck -w @crypto-futures-sim/web",
    "build": "npm run build -w @crypto-futures-sim/shared && npm run build -w @crypto-futures-sim/server && npm run build -w @crypto-futures-sim/web",
    "test": "npm run test -w @crypto-futures-sim/shared && npm run test -w @crypto-futures-sim/server && npm run test -w @crypto-futures-sim/web",
    "test:e2e": "playwright test",
    "test:regression": "npm run lint && npm run typecheck && npm run build && npm test && npm run test:e2e"
  }
}
```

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
4. **격리 마진(`ISOLATED`) 강제청산**
   - 청산 조건: `isolatedMargin + uPnL <= quantity * markPrice * mmr`
   - 청산가(`liquidationPrice`):
     - `LONG`: `max(0, (entryPrice * quantity - isolatedMargin) / (quantity * (1 - mmr)))`
     - `SHORT`: `max(0, (entryPrice * quantity + isolatedMargin) / (quantity * (1 + mmr)))`
   - 강제청산 정산: 해당 포지션만 강제 청산. `walletBalance`에서 `isolatedMargin`만큼 손실 확정(`realizedPnl = -isolatedMargin`), `walletBalance = max(0, walletBalance - isolatedMargin)`. 타 심볼 포지션과 잔여 가용 잔고는 보호됨.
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
   - 강제청산 정산: 모든 `CROSS` 포지션 일괄 강제청산, 미체결 비-`reduceOnly` 주문 취소, `walletBalance`는 `isolatedUsed` 미만으로 내려가지 않도록 클램프.
6. **단방향(One-Way) 포지션 병합 · 부분청산 · 반전 규칙**
   - **동일 방향 추가**: `newQty = oldQty + fillQty`, `newEntry = (oldEntry * oldQty + fillPrice * fillQty) / newQty`, `newIsolatedMargin = oldIsolatedMargin + (fillPrice * fillQty / leverage)` (단, 기존 포지션이 `ISOLATED`인 경우 동일 마진모드 유지)
   - **반대 방향 부분 청산 (`fillQty < oldQty`)**: `closeRatio = fillQty / oldQty`, `realizedPnl = sideSign * (fillPrice - oldEntry) * fillQty`, `newQty = oldQty - fillQty`, `newIsolatedMargin = oldIsolatedMargin * (1 - closeRatio)`
   - **반대 방향 전량 청산 (`fillQty === oldQty`)**: `realizedPnl` 정산, 포지션 삭제, 연결된 TP/SL 주문 자동 취소
   - **반대 방향 반전 (`fillQty > oldQty`, `reduceOnly === false`)**: 기존 `oldQty` 전량 청산(연결 TP/SL 취소) 후 잔여 `remQty = fillQty - oldQty`로 반대 방향 신규 포지션 개설
7. **TP / SL 트리거 조건 (`triggerBy = MARK_PRICE`)**
   - `LONG` 포지션: `TP`는 `markPrice >= takeProfitPrice`, `SL`은 `markPrice <= stopLossPrice`
   - `SHORT` 포지션: `TP`는 `markPrice <= takeProfitPrice`, `SL`은 `markPrice >= stopLossPrice`
   - 주문 검증: `LONG`의 `TP > 기준가`, `SL < 기준가`; `SHORT`의 `TP < 기준가`, `SL > 기준가` (위반 시 `400 INVALID_TPSL`)
   - 트리거 실행 시 시장가 전량 청산(Taker 수수료) 및 형제 TP/SL 자동 취소.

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
  type         String   // INITIAL_SEED | REALIZED_PNL | FEE | LIQUIDATION | RESET
  amount       Float
  balanceAfter Float
  symbol       String?
  note         String?
  createdAt    DateTime @default(now())

  user         User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, createdAt])
}
```

---

## 5. REST & WebSocket API 계약 (`packages/shared/src/api.ts`)

### 5.1 공통 에러 포맷
모든 4xx/5xx 응답은 아래 형식을 따릅니다:
```ts
export interface ApiErrorResponse {
  error: {
    code:
      | 'VALIDATION_ERROR'
      | 'UNAUTHORIZED'
      | 'CONFLICT'
      | 'NOT_FOUND'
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
| **Health** | `GET /api/health` | X | - | `200 { ok: true, feedSource, uptimeSec, symbols }` | - |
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
| **Account** | `PATCH /api/account/preferences` | O | `{ symbol, leverage?, marginMode? }` | `200 { preference: SymbolPreferenceDto }` | `400`, `409 POSITION_EXISTS` |
| **Account** | `POST /api/account/reset` | O | - | `200 { account, resetCount }` | `401` |
| **Account** | `GET /api/account/portfolio` | O | - | `200 { portfolio: PortfolioStatsDto }` | `401` |
| **Account** | `GET /api/account/ledger` | O | `?limit=100` | `200 { entries: LedgerEntryDto[] }` | `401` |
| **Orders** | `POST /api/orders` | O | `CreateOrderRequest` | `201 { order, position, trade?, account }` | `400 INSUFFICIENT_MARGIN / INVALID_ORDER / INVALID_TPSL` |
| **Orders** | `GET /api/orders` | O | `?status=OPEN\|HISTORY&symbol?&limit=50` | `200 { orders: OrderDto[] }` | `400`, `401` |
| **Orders** | `DELETE /api/orders/:id` | O | - | `200 { order, account }` | `404`, `400` |
| **Orders** | `DELETE /api/orders` | O | `?symbol?` | `200 { canceledCount, account }` | `401` |
| **Positions** | `GET /api/positions` | O | - | `200 { positions: EnrichedPositionDto[] }` | `401` |
| **Positions** | `POST /api/positions/:symbol/close` | O | `{ quantity? }` | `200 { position, trade, account }` | `400`, `404` |
| **Positions** | `PATCH /api/positions/:symbol/tpsl` | O | `{ takeProfitPrice: number \| null, stopLossPrice: number \| null }` | `200 { position: EnrichedPositionDto }` | `400 INVALID_TPSL`, `404` |
| **Trades** | `GET /api/trades` | O | `?symbol?&limit=100` | `200 { trades: TradeDto[] }` | `401` |
| **Ranking** | `GET /api/leaderboard` | 선택 | `?sortBy=roi\|realizedPnl\|winRate&limit=50` | `200 { updatedAt, entries: LeaderboardEntryDto[], myRank: LeaderboardEntryDto \| null }` | `400` |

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
  | { type: 'USER_EVENT'; eventType: 'ORDER_FILLED' | 'TPSL_TRIGGERED' | 'LIQUIDATION'; title: string; message: string; symbol: SymbolCode; pnl?: number; ts: number }
  | { type: 'PONG'; ts: number }
  ```

---

## 6. Binance 실시간 데이터 연동 & 자동 폴백

### 6.1 Binance Public Endpoints (API 키 불필요)
- **REST (`https://fapi.binance.com`)**:
  - `GET /fapi/v1/klines?symbol={SYMBOL}&interval={INTERVAL}&limit=300`
  - `GET /fapi/v1/depth?symbol={SYMBOL}&limit=20`
  - `GET /fapi/v1/ticker/24hr`
  - `GET /fapi/v1/premiumIndex`
- **Combined WebSocket (`wss://fstream.binance.com/stream?streams=...`)**:
  - 3종목 × (`@markPrice@1s`, `@depth20@250ms`, `@aggTrade`, `@ticker`, `@kline_1m`, `@kline_5m`, `@kline_15m`, `@kline_1h`, `@kline_4h`, `@kline_1d`) = 총 30개 스트림 단일 연결 구독
  - 끊김 시 지수 백오프(`1s → 2s → 4s → ... → 30s`) 자동 재연결

### 6.2 `MARKET_MODE` 동작 정책
- `MARKET_MODE=auto` (기본값): 서버 기동 시 Binance REST 초기 스냅샷 + WS 연결 시도. 초기 연결 실패 또는 연속 재연결 실패 시 `MockMarketFeed`로 자동 전환(`feedSource: 'SIMULATED_FALLBACK'`), 백그라운드에서 Binance 복구 시 자동 복귀.
- `MARKET_MODE=live`: Binance 실서버 전용.
- `MARKET_MODE=mock`: 로컬 시뮬레이터 전용 (Playwright E2E 및 Vitest 통합 테스트에서 외부 네트워크 없이 100% 결정적으로 동작). 테스트 코드에서는 `setPrice(symbol, price)` 메서드로 가격을 직접 주입해 지정가 체결·TP/SL·강제청산을 정밀 검증.

---

## 7. UI/UX & 디자인 사양 (`apps/web`)

- **컬러 시스템 (다크 프로 트레이딩 테마)**:
  - 배경: `#0B0E11` / 카드·패널: `#161A1E` / 보더: `#2B3139`
  - 텍스트: `#EAECEF` (기본) / `#848E9C` (보조)
  - 롱·상승: `#0ECB81` / 숏·하락: `#F6465D` / 강조·액센트: `#F0B90B`
  - 숫자 폰트: `tabular-nums` 강제 적용 (가격 떨림 방지)
- **언어 표기**: 한국어 기본 + 핵심 용어 영문 병기 (`롱 매수 (Long)`, `숏 매도 (Short)`, `격리 (Isolated)`, `교차 (Cross)`, `지정가 (Limit)`, `시장가 (Market)`, `미실현 손익 (uPnL)`, `청산가 (Liq. Price)`).
- **차트 수평선 (`FuturesChart`)**:
  - 현재 선택 심볼에 오픈 포지션이 있을 때 TradingView Lightweight Charts의 `createPriceLine`으로 **진입가(파랑/노랑)**, **청산가(빨강 점선)**, **TP(초록 점선)**, **SL(주황 점선)**를 실시간 표시하고 포지션 변경·청산 시 즉시 업데이트/제거.

---

## 8. 단계별 실행 및 `/teamwork` 병렬 분배 계획

### 8.1 STEP 3 — 공통 뼈대 선행 커밋 (단일 에이전트)
1. 루트 설정 파일(`package.json`, `tsconfig.base.json`, `eslint.config.mjs`, `playwright.config.ts`, `.env.example`, `.gitignore`) 생성
2. `packages/shared` 전체 구현 + `futures-math.test.ts` 단위 테스트 작성 및 통과
3. `apps/server` Prisma 스키마 작성 · `prisma generate` · `prisma db push` · 최소 `health` Fastify 부트스트랩
4. `apps/web` Vite + React + Tailwind v4 + Zustand + Lightweight Charts 보일러플레이트 및 프록시 구성
5. `npm run lint`, `npm run typecheck`, `npm run build`, `npm test` 통과 후 Git 커밋

### 8.2 STEP 4 — `/teamwork` 병렬 워커 소유권 매트릭스

| 워커 | 워크스페이스 | 배타적 소유 경로 | 완료 산출물 | 절대 수정 금지 |
| :--- | :---: | :--- | :--- | :--- |
| **`backend`** | `share` | `apps/server/src/**` | Binance Feed + Mock Feed, Auth, UserLock + TradingEngine + LiquidationMonitor, REST/WS 라우트, 백엔드 전수 통합 테스트 2종 | `packages/shared/**`, `apps/server/prisma/**`, `apps/web/**`, `e2e/**` |
| **`frontend`** | `share` | `apps/web/src/**` | `TradePage`(차트·호가·주문폼·하단탭), `PortfolioPage`, `LeaderboardPage`, `Login/Register`, WS/API 클라이언트·스토어, 프론트 단위 테스트 2종 | `packages/shared/**`, `apps/server/**`, `e2e/**` |
| **`qa`** | `inherit` | `e2e/**` | Playwright E2E 전수·회귀 테스트 3종 작성, `backend`+`frontend` 병합 후 `npm run test:regression` 전수 실행 및 결함 리포트 | `packages/shared/**`, 프로덕션 임의 스펙 변경 금지 |

---

## 9. 3층 테스트 & 전수·회귀 테스트 매트릭스

### 9.1 시점별 테스트 실행 타이밍
| 시점 | 실행 명령어 | 통과 기준 |
| :--- | :--- | :--- |
| STEP 3 뼈대 커밋 전 | `npm run lint` · `npm run typecheck` · `npm run build` · `npm test` | `packages/shared` 단위 테스트 포함 0에러 |
| STEP 4 워커 완료 시 | 워크스페이스별 `lint` · `typecheck` · `test` | 소관 테스트 100% PASS |
| STEP 4 통합 완료 / 커밋 전 | `npm run test:regression` | `lint` + `typecheck` + `build` + Vitest 전체 + Playwright `e2e/` 전체 0실패 |
| STEP 5 최종 화면 검수 | `/browser` (`MARKET_MODE=auto`) | 시각·차트 라인·실데이터 연동·Console/Network 0에러 |
| 버그 수정·기능 추가 시 | 재현 테스트 선추가 → 수정 → `npm run test:regression` | 신규 테스트 + 기존 회귀 스위트 100% PASS |

### 9.2 전수 테스트 매트릭스

#### Layer 1 — `packages/shared` 단위 테스트 (`futures-math.test.ts`, Vitest)
- `LONG`/`SHORT` × `ISOLATED`/`CROSS` × `1x / 10x / 50x / 100x`의 `uPnL`, `ROE%`, `initialMargin`, `maintenanceMargin`, `liquidationPrice`
- `100x` 진입 시 `liqPrice`가 진입가를 역전하지 않는 경계값 검증
- 청산가 `0` 하한 클램프, 심볼별 `tickSize`/`stepSize` 라운딩, 가중평균 진입가 정확도

#### Layer 2 — `apps/server` 엔진 & API 전수 통합 테스트 (`trading-engine.test.ts`, `api-integration.test.ts`, Vitest)
- **Auth**: 회원가입(`10,000 USDT` + `INITIAL_SEED`), 중복 이메일/닉네임(`409`), 비밀번호 불일치(`401`), 미인증 보호 API(`401`), 로그아웃 쿠키 무효화
- **주문·포지션**:
  - 시장가 롱/숏(Taker `0.05%`), 동일 방향 추가(평단가), 반대 방향 부분 청산 · 전량 청산 · 반전(Flip)
  - 지정가 등록(`lockedMargin` 차감) → 개별/전체 취소(`lockedMargin` 복구) → 마크가 교차 시 Maker(`0.02%`) 자동 체결 → 즉시체결 지정가(Marketable Limit)
  - `reduceOnly` 위반(`400`), 증거금 부족(`400`), 잘못된 심볼/수량/레버리지(`400`), 포지션 보유 중 마진모드 변경(`409`)
- **TP/SL & 강제청산**:
  - 롱/숏 TP 트리거(+SL 자동 취소) / SL 트리거(+TP 자동 취소) / 잘못된 TP·SL 가격 거부(`400`)
  - `ISOLATED` 강제청산(해당 포지션만 청산, 타 심볼·잔여 잔고 보호)
  - `CROSS` 강제청산(`crossEquity <= totalCrossMM` 도달 시 교차 포지션 청산 및 잔고 0 하한 클램프)
- **동시성(Race Condition)**: 동일 유저에 `Promise.all` 동시 주문/취소 실행 시 `UserLock` 직렬화 정합성 검증
- **포트폴리오 & 리더보드**: 승률 · ROI% · 실현손익 계산, 다중 유저 실시간 마크가 기반 리더보드 정렬, 계좌 리셋(`10,000 USDT` 복구 + 포지션/미체결 정리 + `resetCount` 증가)

#### Layer 3 — `apps/web` 단위 + `e2e/` Playwright E2E 전수·회귀 테스트
- **프론트 단위 (`apps/web/src/__tests__/`)**:
  - `order-form-math.test.ts`: 25/50/75/100% 슬라이더 수량 산출, 예상 청산가·필요증거금 미리보기
  - `trading-store.test.ts`: `ACCOUNT_UPDATE`, `TICKERS_UPDATE`, `USER_EVENT` 수신 시 Zustand 상태 동기화
- **Playwright E2E (`e2e/`, Chromium + `MARKET_MODE=mock`)**:
  - `e2e/auth.spec.ts`: 회원가입(`10,000 USDT` 노출) → 로그아웃 → 잘못된 로그인 에러 → 정상 로그인 → 새로고침 세션 유지
  - `e2e/trading-flow.spec.ts`: `BTCUSDT`/`ETHUSDT`/`SOLUSDT` 전환 → 레버리지·마진모드 변경 → 시장가 진입(포지션 탭 노출) → 지정가 등록(미체결 탭 + 가용잔고 감소) → 지정가 취소(잔고 복구) → 포지션 TP/SL 설정 → 시장가 청산 → 새로고침 후 DB 영속성 확인 + Console/Network 4xx·5xx 0건
  - `e2e/portfolio-leaderboard.spec.ts`: `/portfolio` 통계·거래내역·원장 확인 → `/leaderboard` 내 닉네임·순위 표시 → 계좌 리셋 모달 실행 후 `10,000 USDT` 복구 확인
