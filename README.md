# CryptoFutures Sim (`crypto-futures-sim`) `v1.1.0`

![Version](https://img.shields.io/badge/version-1.1.0-F0B90B?style=flat-square)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-22%20%2F%2024%2B-339933?style=flat-square&logo=node.js&logoColor=white)
![Tests](https://img.shields.io/badge/Tests-52%20files%20%C2%B7%20389%20cases-22C55E?style=flat-square)
![Spring Boot](https://img.shields.io/badge/Spring%20Boot-3.4%20%C2%B7%20Java%2021-6DB33F?style=flat-square&logo=springboot&logoColor=white)

**Binance USDT-M Futures** 실시간 공개 시세(`BTCUSDT` · `ETHUSDT` · `SOLUSDT`)를 연동한 풀스택 모의 암호화폐 선물 거래소입니다.

가상 시드 **10,000 USDT**로 실제 선물 거래소와 동일한 환경(시장가 · 지정가 · TP/SL · 격리/교차 마진 · 1x~100x 레버리지 · 8시간 펀딩비 정산 · 실시간 자동 강제청산 · 수수료 · AI 트레이딩 코파일럿 · 포트폴리오 통계 · 수익률 리더보드)을 안전하게 시뮬레이션할 수 있습니다.

---

## 화면 미리보기 (Screenshots)

### 1. 프로 트레이딩 터미널 (`/trade/BTCUSDT`)
실시간 Binance Futures 피드, TradingView 캔들 차트(KST · 진입가/청산가/TP·SL 수평선), 20호가창(보기 필터 · 스프레드 · 매수/매도 잔량 바), 연속 비중 슬라이더 주문창, 실시간 uPnL/펀딩비 포지션 관리 탭을 제공합니다.

![트레이딩 터미널](./docs/screenshots/trade-terminal.png)

### 2. AI 트레이딩 코파일럿 도킹 화면 (`/trade/BTCUSDT` + Split Drawer)
우측 Push 도킹 패널에서 실시간 시세 · 기술지표(`EMA`/`RSI`/`ATR`) · 파생지표 · 웹 시황을 종합 분석하고, 서버 가드레일로 재검증된 **1클릭 승인 주문 카드**(예상 증거금 · 청산가 · TP/SL)를 제공합니다.

![AI 트레이딩 코파일럿](./docs/screenshots/ai-copilot.png)

### 3. 포트폴리오 대시보드 (`/portfolio`)
총자산 · ROI% · 실현 손익 · 수수료/펀딩비 · 승률 · MDD와 KST 기반 자산 수익 곡선(Equity Curve), 체결/펀딩/원장 감사 이력 및 원클릭 계좌 리셋을 제공합니다.

![포트폴리오 대시보드](./docs/screenshots/portfolio.png)

---

## 주요 기능

- **인증 & 가상 계좌**
  - 이메일 · 비밀번호 · 닉네임 회원가입/로그인 (TS 서버 `scrypt` · Spring `BCrypt` 랜덤 솔트 해싱, `HttpOnly` JWT 쿠키)
  - 무차별 대입 방지: 로그인 실패 이메일당 10회 · IP당 30회 / 15분, 회원가입 IP당 60회 / 15분 초과 시 `429 RATE_LIMITED`
  - 신규 가입 시 가상 시드 **`10,000.00 USDT`** 지급 및 원장(`INITIAL_SEED`) 자동 기록
  - 원클릭 **계좌 리셋** (오픈 포지션 · 미체결 주문 정리 후 `10,000.00 USDT` 초기화)
- **실시간 시세 연동 (Binance USDT-M Futures)**
  - 지원 심볼: `BTCUSDT`, `ETHUSDT`, `SOLUSDT`
  - 마크가(`@markPrice@1s`), 24시간 티커(`@miniTicker`), 실시간 체결(`@aggTrade`), 6개 타임프레임 캔들(`1m`/`5m`/`15m`/`1h`/`4h`/`1d`), 20호가(`@depth20@100ms`) 실시간 스트리밍
  - `MARKET_MODE=auto` 기본 지원: Binance 연결 불가 시 시뮬레이션 피드(`mock`)로 자동 폴백
  - 폴백 중에는 실제 시세가 아니므로 강제청산 감시를 멈추고 **포지션 축소·청산만 허용**(신규 진입·반전·격리 마진 인출은 `503 MARKET_UNAVAILABLE`)
- **선물 트레이딩 엔진**
  - **격리(Isolated)** / **교차(Cross)** 마진, 단방향(One-Way) 포지션, **`1x ~ 100x`** 심볼별 레버리지
  - **시장가(Market)** · **지정가(Limit)** · **익절(TP)** · **손절(SL)** · **`reduceOnly`** 주문
  - 수수료: **Maker `0.02%`**, **Taker `0.05%`**
  - 추가 진입 시 평균 진입가는 틱 반올림 없이 소수 8자리까지 보존, 부분 청산 시 남은 수량을 넘는 TP/SL · `reduceOnly` 지정가 주문 수량 자동 축소, 미체결 주문이 있으면 마진 모드 변경 차단(`409`)
  - 실시간 마크가/체결가 기반 지정가 자동 체결, OCO TP/SL 트리거, 격리/교차 자동 강제청산
  - 유저별 비동기 직렬화 락(`UserLock`) + Prisma `$transaction` 기반 동시성 안전 처리
- **프로 트레이딩 UI & 분석**
  - `/trade/:symbol`: 가용 너비 기반 반응형 다크 트레이딩 터미널(와이드 3컬럼 · AI 코파일럿 병행 시 호가 탭 자동 압축), TradingView Lightweight Charts (KST 시간축, 호버 캔들 OHLCV · 등락률(%) · 진폭 표시, 진입가 · 청산가 · TP/SL 실시간 수평선), 보기 필터·스프레드·매수/매도 잔량 비율 바가 포함된 호가창, 0~100% 연속 슬라이더·빠른 TP/SL `%` 프리셋·롱/숏 분리 미리보기를 갖춘 주문창, 포지션/주문 관리 탭
  - `/portfolio`: 총자산 · uPnL · 실현손익 · ROI% · 승률 · Profit Factor · KST 수익 곡선(Equity Curve) · 원장 내역
  - `/leaderboard`: 전체 등록 유저 실시간 마크가 반영 수익률(`ROI%`) · 실현손익 · 승률 랭킹
- **AI 트레이딩 코파일럿 (AI Trading Copilot)**
  - 데스크톱 우측 Push 도킹 + 드래그 리사이즈(`TopNav` 단일 토글, 모바일 오버레이)에서 자연어 시황 분석 및 선물 매매 실행(SSE 실시간 진행 상태 · 마크다운 렌더링 표시)
  - 실시간 `MarketHub` 시세 · 서버 기술지표(`EMA`/`RSI`/`ATR`/지지·저항/호가 불균형) · Binance 공개 파생지표(OI · 롱/숏 비율 · 테이커 비율) · Google Gemini API(`@google/genai`) + Google Search Grounding 2-스텝 파이프라인 (`COPILOT_MODE=auto`에서 키 미설정/`MARKET_MODE=mock` 시 결정적 `MockCopilotProvider` 자동 폴백)
  - 종목 미지정 시 0ms `[BTCUSDT]/[ETHUSDT]/[SOLUSDT]` 선택지 칩, `LOW` 확신 시 `[관망 유지]/[조건부 지정가]/[소액 시장가]` 보류 선택지
  - 서버 `futures-math` 재계산 및 하드 가드레일(최대 레버리지·1회 최대 비중·반대 포지션 반전·시세 >1% 급변 `PRICE_DRIFT` 재확인), 1클릭 승인 카드 & 자동 실행 토글, 유저별 리스크 프리셋·대화 세션 SQLite 영속화 및 계좌 리셋 시 `PENDING` 카드 자동 만료(`EXPIRED`)

---

## 기술 스택

| 영역 | 스택 |
|---|---|
| Monorepo | TypeScript (`strict`), npm Workspaces (Node.js 22/24+) |
| Shared (`packages/shared`) | REST/WebSocket/Copilot DTO, Zod 스키마, 심볼 상수, 선물 계산 · 기술지표 순수 함수 |
| Backend (`apps/server`) | Fastify 5, `@fastify/websocket`, `@fastify/jwt`, `@fastify/cookie`, `@google/genai`, Prisma 6, SQLite |
| Backend (`services/server-spring`) | Spring Boot 3.4.5, Java 21, Spring Web · WebSocket · Data JPA, Gradle Wrapper, H2(테스트) — TS 서버와 동일 API 계약의 코어 백엔드 (AI 코파일럿 제외) |
| Frontend (`apps/web`) | React 19, Vite 7, Tailwind CSS v4, Zustand, TradingView Lightweight Charts |
| Testing | Vitest (단위 · 엔진/API 통합 · 스토어), Playwright Chromium (E2E), JUnit 5 (Spring) |

---

## 프로젝트 구조

```text
crypto-futures-sim/
├── packages/
│   └── shared/                 # 공유 계약(DTO), Zod 스키마, 선물 수식 · 기술지표, 단위 테스트
├── apps/
│   ├── server/                 # Fastify API/WS/SSE 서버, Binance 피드, 체결·청산 엔진, AI 코파일럿, Prisma SQLite
│   └── web/                    # React 트레이딩 터미널, 차트, AI 코파일럿 드로어, 포트폴리오, 리더보드
├── services/
│   └── server-spring/          # Spring Boot 3.4 (Java 21) 코어 백엔드 — TS 서버와 동일 REST/WS 계약, 포트 8080
├── e2e/                        # Playwright 브라우저 E2E 회귀 테스트
├── scripts/                    # 가드레일 감사 · 회귀 실행 · E2E 서버 기동 스크립트
├── docs/                       # 코파일럿 설계서 · 하네스 · TS vs Spring 비교 · 스크린샷
├── .agents/skills/             # AI 에이전트 작업 런북 스킬 (E2E 회귀 등)
├── SPEC.md                     # 상세 기술 설계서 (SSOT)
├── GEMINI.md                   # 프로젝트 아키텍처 및 개발 규칙
├── playwright.config.ts        # E2E 테스트 설정 (MARKET_MODE=mock, e2e.db)
└── playwright.spring.config.ts # Spring 백엔드 대상 E2E 설정 (격리 포트 4002/5175)
```

---

## 빠른 시작 (Quick Start)

### 1. 사전 준비
- **Node.js** `22.x` 이상 (`v24.x` 권장)
- **npm** `10.x` 이상
- **JDK** `21` *(선택: Spring 백엔드 명령 `dev:spring` · `build:spring` · `test:spring` · `test:e2e:spring`을 쓸 때만 필요, `JAVA_HOME` 설정)*

### 2. 의존성 설치 & 환경 변수 설정
```bash
npm install
```
> `npm install` 실행 시 `postinstall` 스크립트가 공유 패키지(`@crypto-futures-sim/shared`)를 자동으로 빌드하고, `prepare` 스크립트가 Git 훅을 등록합니다. 이후 `npm run dev`, `npm run typecheck`, `npm test`, `npm run test:regression`을 별도 수동 빌드 없이 바로 실행할 수 있습니다.

루트 디렉터리의 `.env.example`을 복사해 `.env` 파일을 생성합니다. 루트 `.env`는 `npm run db:push`와 서버 실행(`npm run dev`) 모두에서 자동으로 로드됩니다. (`apps/server/.env`가 별도로 존재하면 `apps/server/.env`가 루트 `.env`보다 우선 적용됩니다.)

```bash
# macOS / Linux
cp .env.example .env

# Windows (PowerShell)
Copy-Item .env.example .env
```

`.env`의 `JWT_SECRET`은 **반드시 안전한 랜덤 시크릿으로 교체**해야 합니다. `JWT_SECRET`이 비어 있거나 `.env.example`의 예시 플레이스홀더 그대로이면 개발/테스트/프로덕션 모든 환경에서 서버 시작이 실패합니다.

```bash
# macOS / Linux / Git Bash
openssl rand -hex 32

# Node.js (Windows PowerShell 포함 모든 OS)
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

### 3. 데이터베이스 초기화 (SQLite + Prisma)
```bash
npm run db:generate
npm run db:push
```
> `npm run db:push`는 실행 환경 변수 > `apps/server/.env` > 루트 `.env` 순으로 `DATABASE_URL`을 해석합니다. `DATABASE_URL="file:./dev.db"`는 `apps/server/prisma/schema.prisma` 위치(`apps/server/prisma/dev.db`) 기준으로 생성됩니다.

### 4. 개발 서버 실행

#### 기본 실행 (AI 코파일럿 Mock 모드 / `.env` 설정 사용)
```bash
npm run dev
```

#### Gemini Live 모드로 실행 (`.env`에 API 키를 저장하지 않고 실행)
`.env`의 `GEMINI_API_KEY`는 비워 두고, 실행 시 터미널 세션 환경 변수로만 API 키를 전달하면 파일에 비밀키를 남기지 않고 실제 **Gemini Live** 코파일럿을 실행할 수 있습니다. *(셸 환경 변수가 `.env`보다 우선 적용됩니다.)*

```powershell
# Windows (PowerShell)
$env:GEMINI_API_KEY="여기에_복사한_키"
npm run dev
```

```bash
# macOS / Linux
GEMINI_API_KEY="여기에_복사한_키" npm run dev
```

> 모델명을 바꾸고 싶다면 `.env`의 `GEMINI_MODEL`에 지정하거나, 실행 전 `$env:GEMINI_MODEL="gemini-2.5-pro"`(PowerShell)처럼 함께 설정하면 됩니다.

실행 후 아래 주소로 접속합니다:
- **프론트엔드:** `http://localhost:5173`
- **백엔드 API:** `http://localhost:4000` (헬스체크: `GET /api/health`)

---

## 환경 변수 (`.env`)

| 변수명 | 기본값 | 설명 |
|---|---|---|
| `PORT` | `4000` | 백엔드 Fastify 서버 포트 |
| `DATABASE_URL` | `file:./dev.db` | Prisma SQLite DB 경로 (`apps/server/prisma/schema.prisma` 기준, 루트 `.env` · `apps/server/.env` 지원) |
| `JWT_SECRET` | *(필수 설정, 기본값 없음)* | JWT 서명 비밀키 (최소 16자 이상, 32자 이상 랜덤 권장; 미설정·플레이스홀더 시 모든 환경에서 시작 거부) |
| `MARKET_MODE` | `auto` | 시세 모드: `auto`(실시간 우선 + 자동 폴백), `live`(Binance 강제), `mock`(시뮬레이션) |
| `CLIENT_ORIGIN` | `http://localhost:5173` | CORS 허용 프론트엔드 Origin. `/ws` WebSocket 연결도 이 Origin · 같은 호스트 · Origin 헤더 없는 요청만 허용 (비프로덕션에서는 `localhost` 루프백 추가 허용) — 배포 시 실제 서비스 도메인으로 설정 |
| `TRUST_PROXY` | *(비어 있음)* | 리버스 프록시 뒤에 배포할 때 신뢰할 프록시 주소(IP·CIDR 또는 `loopback`·`linklocal`·`uniquelocal`, 쉼표 구분). 이 주소에서 온 요청만 `X-Forwarded-For`·`X-Forwarded-Proto`를 믿음. 비워 두면 프록시 뒤의 모든 사용자가 같은 IP로 집계됨. `true`나 `/0`처럼 모두 신뢰하는 값은 거부 |
| `COPILOT_MODE` | `auto` | AI 코파일럿 모드: `auto`(`MARKET_MODE=mock` 또는 키 미설정 시 Mock 폴백), `live`(Gemini API 필수), `mock`(결정적 Mock) |
| `GEMINI_API_KEY` | `""` *(선택)* | Google AI Studio 발급 Gemini API 키 (서버 환경 변수 · `.env` 전용, 클라이언트 비노출) |
| `GEMINI_MODEL` | `gemini-2.5-flash` | Gemini 2-스텝 파이프라인 모델명 |
| `COPILOT_RATE_LIMIT_PER_MINUTE` | `6` | 유저별 분당 코파일럿 메시지 호출 상한 (`1..60`) |
| `COPILOT_DAILY_LIMIT` | `60` | 유저별 UTC 일일 코파일럿 메시지 호출 상한 (`1..1000`) |

---

## AI 에이전트 개발 하네스 아키텍처 (Harness Engineering)

이 프로젝트는 AI 코딩 에이전트의 구현 속도를 활용하되, **소프트 가드레일**(설계·규칙·런북)과 **하드 가드레일**(정적 치팅 감사·커밋 훅·자동 테스트·CI·코드 오너)로 구성된 프로젝트 하네스로 코드 품질과 회귀 안정성을 통제합니다. *(6대 영역별 상세 현황 · 자동화 경계 · 추후 로드맵: [docs/HARNESS.md](./docs/HARNESS.md))*

![AI 에이전트 개발 하네스 아키텍처](./docs/harness-architecture.svg)

---

## 검증 및 테스트 스크립트

```bash
npm run audit:guardrails        # 억제 주석·any·테스트 변조 감사
npm run audit:guardrails:strict # 억제 주석·any·테스트 변조 + 하네스 보호 파일 변경 엄격 감사
npm run lint                    # ESLint 전체 검사
npm run typecheck               # shared 선행 빌드 + server / web / e2e TypeScript 타입 체크
npm run build                   # 전체 프로덕션 빌드 (shared / server / web)
npm test                        # shared 선행 빌드 + Vitest 단위·속성·컴포넌트·통합 회귀 테스트
npm run test:coverage           # shared 선행 빌드 + Vitest 전체 테스트 + V8 커버리지 임계치 검증
npm run test:e2e                # shared 선행 빌드 + Playwright Chromium E2E 테스트 (격리 포트 4001/5174, MARKET_MODE=mock)
npm run test:regression         # 가드레일 + db:generate + lint + typecheck + build + test:coverage + 프로덕션 빌드 E2E 일괄 실행

# Spring Boot 3.4 (Java 21) 코어 백엔드 (Phase 1, 포트 8080 · TS와 병행 실행)
npm run dev:spring              # Spring Boot(8080, MARKET_MODE=auto) + Web(5173) 병행 개발 서버
npm run build:spring            # Gradle Wrapper bootJar 빌드 (services/server-spring/dist/libs/*.jar)
npm run test:spring             # JUnit 5 단위 · 통합 테스트 실행 (13개 파일 · 146개 케이스, 인메모리 H2)
npm run test:e2e:spring         # Playwright 코어 E2E 4종 교차 검증 (격리 포트 4002/5175, MARKET_MODE=mock)
```

### Playwright E2E 실행 참고
1. **격리 포트 & 자동 DB 초기화**: `playwright.config.ts`가 전용 포트(`4001` API/WS, `5174` Web)를 `reuseExistingServer: false`로 기동하고, `scripts/start-e2e-server.mjs`가 매 실행 전 `apps/server/prisma/e2e.db`를 자동으로 초기화(`prisma db push --skip-generate`)합니다. `npm run dev`(`4000`/`5173`)가 켜져 있어도 충돌하지 않습니다.
2. **프로덕션 빌드 검증**: `npm run test:regression` 및 GitHub Actions CI는 `E2E_USE_BUILD=true`로 빌드된 `apps/server/dist/index.js`와 `vite preview`(`apps/web/dist`)를 대상으로 E2E를 실행합니다.
3. Chromium 브라우저 바이너리가 없다면 최초 1회 설치합니다:
   ```bash
   npx playwright install chromium
   ```
4. Git `pre-commit` 훅은 `npm install` / `npm ci` 시 `prepare` 스크립트로 자동 등록됩니다(수동 등록: `npm run hooks:install`).

---

## 관련 문서

- [SPEC.md](./SPEC.md) — API · WebSocket · DB 스키마 · 선물 계산 공식 상세 설계서 (SSOT)
- [docs/COPILOT_SPEC.md](./docs/COPILOT_SPEC.md) — AI 트레이딩 코파일럿 확장 상세 기술 설계서 (SSOT, 구현 완료)
- [docs/TS_VS_SPRING_COMPARISON.md](./docs/TS_VS_SPRING_COMPARISON.md) — TypeScript(Fastify) vs Spring Boot(Java 21) 코어 백엔드 1:1 비교 및 전환 가이드
- [docs/PROMPT_GUIDE.md](./docs/PROMPT_GUIDE.md) — 상황별 실전 프롬프트 가이드 (`SPEC.md` vs `COPILOT_SPEC.md` 구분 · 기능 추가 · 실데이터 검수 · `ship-pr`)
- [docs/HARNESS.md](./docs/HARNESS.md) — 하네스 엔지니어링 6대 영역 현황 · 자동화 경계표 · 추후 자동화 백로그
- [TESTING.md](./TESTING.md) — 전체 테스트 목록(52개 파일 · 389개 케이스 + Spring JUnit 146개) 및 로컬/CI 파이프라인 실행 순서 가이드
- [REVIEW_GUIDE.md](./REVIEW_GUIDE.md) — 에이전틱 엔지니어링 코드 분석 · 고위험 코어 감사 · 검증 하네스 리뷰 가이드
- [GEMINI.md](./GEMINI.md) — 프로젝트 코딩 규칙 · 하네스 보호 규칙 및 검증 게이트
- [.agents/skills/run-regression-e2e/SKILL.md](./.agents/skills/run-regression-e2e/SKILL.md) — Windows 환경 회귀 · E2E 테스트 실행 런북
- [.agents/skills/ship-pr/SKILL.md](./.agents/skills/ship-pr/SKILL.md) — 안전한 별도 브랜치 분기 · 커밋 · PR 생성 런북 (`ship-pr`)
