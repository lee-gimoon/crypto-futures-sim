# CryptoFutures Sim — Spring Boot (Java 21) 코어 백엔드 설계서 (Phase 1)

> **문서 상태**: 승인 완료 (2026-12-20)  
> **작성일**: 2026-12-20  
> **대상 범위**: Phase 1 — 거래소 코어 백엔드 전체 (인증 · 시세 · 주문/체결 · 강제청산 · 펀딩비 · 포트폴리오/리더보드 · WebSocket · E2E 테스트 제어)  
> **후속 범위 (Phase 2 별도 프로젝트)**: AI 트레이딩 코파일럿 (`/api/copilot/**`, Gemini 연동, SSE 스트리밍, 가드레일)

---

## 1. 목적 및 배경 (Intent & Why)

기존 **TypeScript (Fastify + Prisma + SQLite)** 백엔드(`apps/server`)는 그대로 유지한 채, **완전히 동일한 기능과 외부 계약(REST · WebSocket · 쿠키/JWT · 에러 포맷)을 구현한 Spring Boot (Java 21) 백엔드**를 저장소 안에 나란히 추가합니다.

- **핵심 동기**: 동일한 선물 거래소 도메인이 TypeScript(Fastify + Prisma)와 Java(Spring Boot + Spring MVC + Spring Data JPA + Spring Security)에서 어떻게 구조화되고 동작하는지 코드를 나란히 비교하고, 같은 React 프론트엔드(`apps/web`)에 설정만 갈아끼워 실제 동작까지 1:1로 확인하는 것이 목적입니다.
- **2단계 로드맵**:
  1. **Phase 1 (본 설계서)**: 거래소 코어 백엔드 100% 구현 및 기존 코어 Playwright E2E 4종 통과 검증
  2. **Phase 2 (후속 별도 설계)**: AI 트레이딩 코파일럿까지 확장해 백엔드 100% 전체 미러링 완성

---

## 2. 목표 · 비목표 · 안티목표

### 2.1 목표 (Goals)
1. **계약 100% 호환**: `apps/web` 프론트엔드 코드를 한 줄도 수정하지 않고 프록시 타깃(`VITE_API_TARGET` / `VITE_WS_TARGET`)만 `8080`으로 전환해 모든 거래소 코어 화면(`/trade/:symbol`, `/portfolio`, `/leaderboard`, `/login`, `/register`)이 정상 동작해야 합니다.
2. **수학 · 정산 동등성**: `packages/shared/src/futures-math.ts`의 모든 선물 계산 공식, 2패스 강제청산(격리→교차, 클램프 비례 분배), 8시간 펀딩비 정산, 격리 마진 추가/제거, 보유 중 레버리지 조정 규칙을 1:1 동일하게 재현합니다.
3. **1:1 비교 가능한 코드 구조**: TS 백엔드(`apps/server/src`)와 Spring 백엔드(`services/server-spring/src/main/java/com/cryptofuturessim`)의 계층·클래스·역할을 투명하게 대응시키고, 비교 가이드 문서(`docs/TS_VS_SPRING_COMPARISON.md`)를 제공합니다.
4. **기존 E2E 스위트로 동작 동등성 증명**: 기존 코어 Playwright E2E 4종(`e2e/auth.spec.ts`, `e2e/trading-flow.spec.ts`, `e2e/deterministic-events.spec.ts`, `e2e/portfolio-leaderboard.spec.ts`)이 Spring Boot 백엔드 대상으로 0실패 통과해야 합니다.
5. **완전한 격리 및 무영향**: 기존 TS 서버(`apps/server`), 공유 패키지(`packages/shared`), 프론트(`apps/web`), 보호 하네스 파일, 기존 7단계 회귀 게이트(`npm run test:regression`)에 어떤 깨짐도 없어야 합니다.

### 2.2 비목표 (Non-Goals — Phase 1)
- AI 트레이딩 코파일럿 전체 구현(Phase 2에서 수행; Phase 1에서는 `/api/copilot/**`에 깔끔한 `503 COPILOT_UNAVAILABLE` 스텁만 제공)
- TS 백엔드와 Spring 백엔드 간 실시간 SQLite DB 파일 공유(각자 독립 DB 운영)
- 기존 TS 백엔드 코드 수정, 삭제, 또는 Spring으로의 마이그레이션
- Docker/Kubernetes 배포 설정

### 2.3 안티목표 (Anti-Goals)
- Spring 편의를 위해 프론트엔드 API 호출 방식, JSON 필드명, 에러 포맷, 쿠키 이름을 변경하는 것
- Lombok 등 코드 생성 어노테이션 마법에 의존해 코드를 나란히 읽을 때 내부 동작이 숨겨지는 것 (**Java 21 `record` + 명시적 코드 사용**)
- 보호된 하네스 파일(`playwright.config.ts`, `eslint.config.mjs`, `scripts/audit-guardrails.mjs`, `.githooks/*` 등)을 수정하는 것

---

## 3. 제약 조건 및 로컬 환경

- **로컬 JDK**: `jdk-21.0.10` (`C:\Program Files\Java\jdk-21.0.10`) 설치 확인됨. 전역 `gradle`/`mvn`은 PATH에 없으므로 **Gradle Wrapper(`gradlew`, `gradlew.bat`, `gradle/wrapper/*`)**를 `services/server-spring/`에 포함해 별도 빌드 도구 설치 없이 실행 가능하게 구성합니다.
- **모노레포 배치 및 Gradle 빌드 출력 경로**: 루트 `package.json`의 `"workspaces": ["packages/*", "apps/*"]` 및 가드레일(`SCAN_ROOTS = ['packages', 'apps', 'e2e']`)과 충돌하지 않도록 **`services/server-spring/`** 경로에 배치합니다. 또한 루트 `eslint.config.mjs`는 보호 하네스 파일이며 `**/build/**`가 아닌 `**/dist/**`만 무시하므로(Gradle 기본 HTML 리포트가 `build/reports/tests/test/js/report.js`를 생성해 `npm run lint`가 실패하는 문제 방지), **`build.gradle`에서 `layout.buildDirectory = layout.projectDirectory.dir("dist")`로 지정**해 보호 파일 수정 없이 기존 `**/dist/**` 무시 규칙(`.gitignore` 및 `eslint.config.mjs`)을 그대로 활용합니다.
- **독립 DB & `.gitignore`**: TS의 `apps/server/prisma/dev.db`(SQLite)와 완전히 분리된 **H2 내장 파일 DB**를 사용합니다(개발: `services/server-spring/data/dev`, E2E: `services/server-spring/data/e2e`, 단위/통합 테스트: 인메모리 `jdbc:h2:mem:`). `.gitignore`에 `services/server-spring/.gradle/`, `services/server-spring/.env`, `services/server-spring/data/`를 추가합니다.
- **하네스 무결성**: 기존 `playwright.config.ts` 등은 건드리지 않고, Spring E2E용 별도 설정(`playwright.spring.config.ts`)과 비보호 스크립트(`scripts/run-spring-server.mjs`, `scripts/start-spring-e2e-server.mjs`)만 추가합니다. 새로 추가되는 `.ts`/`.mjs` 파일은 기존 ESLint/TypeScript 엄격 규칙(`any` 금지 등)을 준수합니다.
- **기존 회귀 게이트 유지**: 작업 완료 후 기존 `npm run test:regression`이 0에러로 통과해야 합니다.

---

## 4. 검토한 구현 방식 (Approaches) 및 선택 근거

### 안 A: 정석 Spring Boot (`Spring MVC + Spring Data JPA + Spring Security + H2 파일 DB`) — **선택됨**
- **구성**: Spring Boot 3.4.x + Java 21 + Gradle + Spring Web MVC(`@RestController`) + Spring Data JPA(Hibernate 6 + H2 내장 파일 DB) + Spring Security(JWT 쿠키/Bearer 필터) + Spring WebSocket(`TextWebSocketHandler`) + Java 21 `HttpClient` WebSocket(Binance Dual WS) + `ConcurrentHashMap<String, ReentrantLock>`.
- **트레이드오프**:
  - *장점*: 실무 Java 백엔드의 가장 표준적인 패러다임(MVC + JPA + Security + `@Transactional`)으로, TS(`Fastify + Prisma + Zod + UserLock`)와의 구조·철학 비교 학습 효과가 가장 선명함. Hibernate 6 + H2 조합은 설정 마찰이 없고 인메모리 테스트 속도와 트랜잭션 안정성이 높음.
  - *단점*: DB 엔진 자체는 SQLite가 아니라 H2로 달라짐(독립 DB 운영이므로 실행·동작 비교에 영향 없음).

### 안 B: SQL 중심 경량 Spring Boot (`Spring MVC + JdbcClient + SQLite`) — 미선택
- **구성**: JPA 대신 `schema.sql` + Spring `JdbcClient` + `sqlite-jdbc`로 모든 SQL과 RowMapper를 직접 작성.
- **트레이드오프**: DB 엔진까지 SQLite로 통일되고 SQL이 100% 투명하지만, 실무에서 가장 많이 비교하는 "Prisma vs Spring Data JPA" 대비를 볼 수 없고 테이블 7개 CRUD 매핑 보일러플레이트가 과도하게 길어짐.

### 제외된 대안: `Spring WebFlux + R2DBC`
- Node.js 이벤트 루프 모델과 개념은 비슷하지만, 주문 체결·2패스 강제청산·펀딩 정산처럼 복잡한 다단계 DB 트랜잭션과 유저별 직렬화 락 로직을 Reactor 체인(`flatMap`/`Mono`)으로 작성하면 코드 비교 가독성이 크게 떨어지고 SQLite도 지원하지 않아 후보에서 제외함.

> **사용자 선택**: **안 A** 채택 (1단계 거래소 코어 전체 → 2단계 AI 코파일럿 순서)

---

## 5. 아키텍처 및 TS ↔ Spring 1:1 매핑

### 5.1 디렉토리 구조 및 프록시 연결

```text
crypto-futures-sim/
├── apps/
│   ├── server/                          ← 기존 TS 백엔드 (Fastify, 포트 4000, 수정 없음)
│   └── web/                             ← 기존 React 프론트 (포트 5173, 수정 없음)
├── services/
│   └── server-spring/                   ← 신규 Java 백엔드 (Spring Boot 3.4, 포트 8080)
│       ├── build.gradle
│       ├── settings.gradle
│       ├── gradlew / gradlew.bat / gradle/wrapper/
│       ├── src/main/resources/
│       │   └── application.yml
│       ├── src/main/java/com/cryptofuturessim/
│       │   ├── CryptoFuturesSpringApplication.java
│       │   ├── config/                  ← 환경변수·.env 로더·CORS·Jackson·Security·WS 설정
│       │   ├── error/                   ← AppException, ApiErrorCode, GlobalExceptionHandler
│       │   ├── math/                    ← SymbolSpec, TradingConstants, FuturesMath
│       │   ├── domain/
│       │   │   ├── enums/               ← MarginMode, PositionSide, OrderSide, OrderType, OrderStatus, TradeAction, FeeRole, LedgerType, FeedSource, UserEventType
│       │   │   ├── entity/              ← JPA @Entity 7종 (User, UserSymbolPreference, Position, Order, Trade, LedgerEntry, FundingPayment)
│       │   │   └── repository/          ← JpaRepository 7종 (+ 리더보드 SQL 집계 쿼리)
│       │   ├── dto/                     ← Java 21 record Request/Response/WS DTO (packages/shared/src/api.ts 1:1 대응)
│       │   ├── auth/                    ← PasswordService (BCrypt), JwtService (jjwt HS256), JwtAuthFilter, AuthController
│       │   ├── market/                  ← MarketFeed, BinanceFeed (Dual WS + REST), MockMarketFeed, MarketHub
│       │   ├── engine/                  ← UserLock, EngineMapper, AccountQueryService, FillExecutor, LiquidationSettlementService, FundingSettlementService, TradingEngineService, LiquidationMonitor, FundingMonitor
│       │   ├── controller/              ← HealthController, MarketController, AccountController, OrderController, PositionController, LeaderboardController, TestControlController, CopilotStubController
│       │   └── ws/                      ← WsAuthHandshakeInterceptor, TradingWebSocketHandler
│       └── src/test/java/com/cryptofuturessim/
│           ├── math/FuturesMathTest.java
│           ├── config/ConfigValidationTest.java
│           ├── market/MarketFeedTest.java
│           └── integration/             ← Auth, TradingEngine, Liquidation, Funding, Concurrency, Portfolio/Leaderboard, WebSocket, TestControls 통합 테스트
├── scripts/
│   ├── run-spring-server.mjs            ← Spring 개발 서버 실행 헬퍼 (root .env 연동, 포트 8080)
│   └── start-spring-e2e-server.mjs      ← Spring E2E 서버 실행 헬퍼 (e2e H2 DB 초기화, 포트 4002)
├── playwright.spring.config.ts          ← 기존 코어 E2E 4종을 Spring 백엔드(4002) + web(5175)로 실행
└── docs/
    └── TS_VS_SPRING_COMPARISON.md       ← TS vs Spring 파일·패턴·코드 1:1 비교 가이드
```

### 5.2 TS ↔ Spring 핵심 모듈 1:1 대응표

| 관심사 | TypeScript (`apps/server` + `packages/shared`) | Spring Boot (`services/server-spring`) |
| :--- | :--- | :--- |
| **앱 부트스트랩** | `src/app.ts`, `src/index.ts` | `CryptoFuturesSpringApplication.java`, `config/*Config.java` |
| **환경설정 · 검증** | `src/config.ts` (dotenv + Zod) | `DotenvEnvironmentPostProcessor` + `AppProperties` (`@ConfigurationProperties` + `InitializingBean` 검증) |
| **공통 에러 처리** | `src/errors.ts` + `app.setErrorHandler` / `setNotFoundHandler` | `AppException` + `@RestControllerAdvice GlobalExceptionHandler` |
| **상수 · 선물 수학** | `packages/shared/src/constants.ts`, `futures-math.ts` | `math/TradingConstants.java`, `math/SymbolSpec.java`, `math/FuturesMath.java` |
| **DB 스키마 · 접근** | `prisma/schema.prisma` + `PrismaClient` | `domain/entity/*.java` (JPA `@Entity`) + `domain/repository/*Repository.java` |
| **비밀번호 해싱** | `src/auth/password.ts` (Node `scryptSync`) | `auth/PasswordService.java` (Spring Security `BCryptPasswordEncoder`) |
| **JWT · 쿠키 인증** | `src/auth/jwt.ts` (`@fastify/jwt` + `cfs_token` 쿠키) | `auth/JwtService.java` (`auth0 java-jwt` HS256) + `auth/JwtAuthFilter.java` (`OncePerRequestFilter`) |
| **유저 직렬화 락** | `src/engine/user-lock.ts` (`Map<userId, Promise>`) | `engine/UserLock.java` (`ConcurrentHashMap<String, ReentrantLock>` + 참조 카운팅 정리) |
| **트랜잭션 경계** | `prisma.$transaction(async tx => ...)` | `TransactionTemplate` (반드시 `UserLock` **내부**에서 트랜잭션 시작·커밋) |
| **시세 허브 · 피드** | `src/market/market-hub.ts`, `binance-feed.ts`, `mock-feed.ts` | `market/MarketHub.java`, `BinanceFeed.java`, `MockMarketFeed.java` |
| **체결 · 정산 엔진** | `src/engine/trading-engine.ts`, `fill-executor.ts`, `liquidation-settlement.ts`, `funding-settlement.ts` | `engine/TradingEngineService.java`, `FillExecutor.java`, `LiquidationSettlementService.java`, `FundingSettlementService.java` |
| **상시 감시 루프** | `src/engine/liquidation-monitor.ts`, `funding-monitor.ts` | `engine/LiquidationMonitor.java`, `FundingMonitor.java` (`ExecutorService` / `ScheduledExecutorService`) |
| **계좌 · 리더보드 집계** | `src/engine/account-queries.ts` (`prisma.$queryRaw`) | `engine/AccountQueryService.java` (`TradeRepository` Native SQL 집계 쿼리) |
| **REST 라우트 · 검증** | `src/routes/*.ts` + Zod 스키마 | `controller/*Controller.java` + Bean Validation (`@Valid`) + 도메인 검증 |
| **WebSocket `/ws`** | `src/ws/ws-server.ts` (`@fastify/websocket`) | `ws/WsAuthHandshakeInterceptor.java` + `ws/TradingWebSocketHandler.java` (`ConcurrentWebSocketSessionDecorator`) |

---

## 6. 기술 스택 및 의존성 결정

| 항목 | 선택 | 비고 |
| :--- | :--- | :--- |
| **언어 / 런타임** | Java 21 (LTS) | 로컬 `jdk-21.0.10` 검증 완료. DTO는 `record`, 분기는 패턴 매칭 `switch` 활용 |
| **프레임워크** | Spring Boot `3.4.x` (최신 3.4 패치) | Java 21 1급 지원, 안정적 Spring Security 6 / Hibernate 6 / Jackson 2 스택 |
| **빌드 도구** | Gradle 8.x (Groovy DSL `build.gradle` + Gradle Wrapper) | 전역 Gradle 미설치 PC에서도 `./gradlew` / `gradlew.bat` 즉시 실행 |
| **주요 Starter** | `spring-boot-starter-web`, `spring-boot-starter-data-jpa`, `spring-boot-starter-security`, `spring-boot-starter-validation`, `spring-boot-starter-websocket` | 정석 MVC + JPA + Security + Servlet WS 구성 |
| **DB 드라이버** | `com.h2database:h2` | 파일 모드(`jdbc:h2:file:./data/dev;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE`), 테스트는 `jdbc:h2:mem:` |
| **JWT 라이브러리** | `com.auth0:java-jwt` (`4.5.0` 등 최신 4.x) | 표준 HS256 서명·검증, TS `@fastify/jwt`와 동일 클레임(`userId`, `iat`, `exp`). `jjwt 0.12.x`는 32바이트 미만 시크릿에서 `WeakKeyException`을 던져 TS의 16자 최소 규칙 및 기존 16~31바이트 `.env` 시크릿과 충돌하므로, 16자 이상 모든 시크릿에서 바이트 단위 100% 호환되는 `auth0 java-jwt` 채택(설계자 결정) |
| **HTTP / WS 클라이언트** | Java 21 내장 `java.net.http.HttpClient` | 외부 의존성 추가 없이 Binance REST + Dual WebSocket(`/market/stream`, `/public/stream`) 연결 |
| **테스트** | `spring-boot-starter-test` (JUnit 5, AssertJ, MockMvc) + Spring WebSocket client | TS Vitest 단위/통합 테스트에 1:1 대응 |
| **Lombok 미사용** | 미도입 (설계자 결정) | 비교 학습용 프로젝트이므로 숨겨진 바이트코드 생성 대신 Java 21 `record`와 명시적 getter/setter 사용 |

---

## 7. 환경 변수 · 설정 로드 · 포트 정책

### 7.1 `.env` 로드 우선순위 및 충돌 방지
루트 `.env` 파일은 기존 TS 서버용 `PORT=4000`과 Prisma SQLite용 `DATABASE_URL="file:./dev.db"`를 담고 있습니다. Spring 서버가 루트 `.env`의 `JWT_SECRET` 등을 그대로 재사용하면서도 TS와 포트·DB가 충돌하지 않도록 아래 규칙을 적용합니다.

- **로드 우선순위**: `OS 환경 변수` > `services/server-spring/.env` > `저장소 루트 .env` > `application.yml` 기본값
- **루트 `.env` 키 매핑 규칙 (`DotenvEnvironmentPostProcessor`)**:
  - 루트 `.env`에서는 `JWT_SECRET`, `MARKET_MODE`, `MOCK_AUTO_TICK`, `ENABLE_TEST_CONTROLS`, `CLIENT_ORIGIN`, `TRUST_PROXY`, `NODE_ENV`만 기본 후보로 읽고, **루트 `.env`의 `PORT`와 `DATABASE_URL`은 의도적으로 무시**합니다(TS 서버와의 포트 4000 / SQLite 경로 충돌 방지).
  - `services/server-spring/.env` 또는 OS 환경 변수에서 명시된 `SERVER_PORT` / `SPRING_PORT`, `SPRING_DATASOURCE_URL`은 최우선 적용됩니다.

### 7.2 환경 변수 명세

| 변수명 | 기본값 | 설명 및 검증 규칙 |
| :--- | :--- | :--- |
| `SERVER_PORT` / `SPRING_PORT` | `8080` | HTTP + `/ws` 리스닝 포트 (E2E 실행 시 `4002` 사용) |
| `JWT_SECRET` | *(필수, 기본값 없음)* | trim 후 16자 이상 필수. TS `config.ts`와 동일한 금지 플레이스홀더(`replace-with-...`, `crypto-futures-sim-local-dev-jwt-secret-key-32bytes`, `your-secret-key`, `change-me-in-production`, `changeme-changeme-changeme`) 사용 시 **모든 환경에서 기동 실패** |
| `MARKET_MODE` | `auto` | `auto` \| `live` \| `mock` |
| `MOCK_AUTO_TICK` | `true` | `mock` 또는 `auto` 폴백 시 자동 시뮬레이션 틱 활성화 여부 |
| `ENABLE_TEST_CONTROLS` | `false` | `true` AND `MARKET_MODE=mock` AND `APP_ENV != production`일 때만 `/api/test/**` 활성화 |
| `CLIENT_ORIGIN` | `http://localhost:5173` | CORS `Access-Control-Allow-Origin` (`allowCredentials = true`) |
| `TRUST_PROXY` | *(비어 있음)* | `X-Forwarded-For`·`X-Forwarded-Proto`를 믿을 프록시 주소 (IP·CIDR 또는 `loopback`·`linklocal`·`uniquelocal`, TS 서버와 동일) |
| `APP_ENV` (fallback `NODE_ENV`) | `development` | `development` \| `test` \| `production` |
| `SPRING_DATASOURCE_URL` | `jdbc:h2:file:./data/dev;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;AUTO_SERVER=FALSE` | H2 DB URL (E2E는 `./data/e2e`, JUnit은 `jdbc:h2:mem:testdb;DB_CLOSE_DELAY=-1`) |

---

## 8. 데이터 모델 (JPA 엔티티 7종)

`apps/server/prisma/schema.prisma`의 거래소 코어 7개 모델을 JPA `@Entity`로 1:1 매핑합니다. H2 예약어 충돌을 피하기 위해 테이블명은 `users`, `user_symbol_preferences`, `positions`, `orders`, `trades`, `ledger_entries`, `funding_payments`로 명시합니다.

| JPA 엔티티 | 테이블명 | 주요 제약 조건 · 인덱스 | 비고 |
| :--- | :--- | :--- | :--- |
| `UserEntity` | `users` | `email` UNIQUE, `nickname` UNIQUE | `id` (UUID/CUID 호환 String PK), `walletBalance=10000.0`, `initialBalance=10000.0`, `resetCount=0`, `lastResetAt` (nullable `Instant`) |
| `UserSymbolPreferenceEntity` | `user_symbol_preferences` | UNIQUE `(user_id, symbol)` | `leverage=10`, `marginMode="ISOLATED"`, FK `user_id` (`ON DELETE CASCADE`) |
| `PositionEntity` | `positions` | UNIQUE `(user_id, symbol)`, INDEX `(symbol)` | 단방향 포지션 (`side`: `LONG`/`SHORT`, `isolatedMargin`, `takeProfitPrice`, `stopLossPrice`, `openedAt`, `updatedAt`) |
| `OrderEntity` | `orders` | INDEX `(user_id, status)`, INDEX `(symbol, status)` | `type`: `MARKET`/`LIMIT`/`TAKE_PROFIT_MARKET`/`STOP_MARKET`, `status`: `OPEN`/`FILLED`/`CANCELED`/`TRIGGERED`/`LIQUIDATED`/`REJECTED`, `lockedMargin`, `filledAt` |
| `TradeEntity` | `trades` | INDEX `(user_id, created_at)` | `action`: `OPEN`/`ADD`/`PARTIAL_CLOSE`/`CLOSE`/`LIQUIDATION`, `feeRole`: `MAKER`/`TAKER`/`LIQUIDATION`, `realizedPnl` |
| `LedgerEntryEntity` | `ledger_entries` | INDEX `(user_id, created_at)` | `type`: `INITIAL_SEED`/`REALIZED_PNL`/`FEE`/`FUNDING_FEE`/`LIQUIDATION`/`RESET`, `amount`, `balanceAfter` |
| `FundingPaymentEntity` | `funding_payments` | UNIQUE `(user_id, symbol, funding_time)`, INDEX `(user_id, created_at)`, INDEX `(funding_time)` | 이중 정산 DB 차원 원천 차단 |

- **타임스탬프 규칙**: 모든 시각 컬럼은 `java.time.Instant`(UTC)를 사용하며 Jackson에서 ISO-8601 밀리초 UTC 문자열(`"2026-12-20T09:00:00.000Z"`)로 직렬화합니다.
- **단조 증가 타임스탬프**: 계좌 리셋(`lastResetAt`) 직후 생성되는 주문·체결·원장·펀딩 레코드가 밀리초 동률로 필터링에서 누락되지 않도록 TS `mappers.ts`의 `nextPostResetDate` / `nextMonotonicTxBaseMs` 로직을 `EngineMapper`에 동일 구현합니다.
- **DDL 관리**: Phase 1에서는 독립 H2 파일 DB를 사용하므로 `spring.jpa.hibernate.ddl-auto=update` (테스트는 `create-drop`)로 엔티티 정의와 스키마를 자동 동기화합니다.

---

## 9. REST API · 인증 · 에러 · WebSocket 계약

모든 응답 DTO 필드명, 타입, null/생략 규약은 `packages/shared/src/api.ts` 및 `SPEC.md` 섹션 5를 단일 기준으로 삼습니다.

### 9.1 인증 및 Spring Security 구성
- **Stateless 세션**: `SessionCreationPolicy.STATELESS`, CSRF 비활성화(REST + SameSite=Lax 쿠키), CORS(`CLIENT_ORIGIN`, `allowCredentials=true`, `GET/POST/PATCH/DELETE/OPTIONS`).
- **토큰 추출 순서 (`JwtAuthFilter`)**: ① `Authorization: Bearer <token>` 헤더 → ② `cfs_token` 쿠키 (TS `auth/jwt.ts`와 완전 동일).
- **JWT 규약**: HS256, 클레임 `{ "userId": "<id>" }`, 만료 7일 (`604,800`초).
- **쿠키 속성 (`Set-Cookie`)**: `cfs_token=<jwt>; Path=/; Max-Age=604800; HttpOnly; SameSite=Lax` (HTTPS 요청 시 `Secure` 추가). 로그아웃 또는 삭제된 유저 감지 시 `Max-Age=0`으로 쿠키 삭제.
- **비밀번호 해싱**: 독립 DB이므로 Spring Security 정석인 `BCryptPasswordEncoder`를 사용합니다(TS의 `scryptSync`와 대비되는 포인트로 비교 문서에 명시).
- **접근 정책 (Fastify 라우트별 `preHandler`와 1:1 동일 동작 보장)**:
  - Spring Security가 catch-all `/api/**`를 무조건 `authenticated()`로 막으면, 미인증 사용자가 존재하지 않는 `/api/nonexistent`나 비활성화된 `/api/test/price`를 호출할 때 `DispatcherServlet`에 도달하기 전에 `401`이 반환되어 TS 백엔드(`404 NOT_FOUND`)와 동작이 달라집니다.
  - 따라서 `SecurityFilterChain`에서 **인증이 필요한 보호 경로만 명시적으로 `.authenticated()`로 지정**하고 나머지는 `DispatcherServlet`으로 통과(`.anyRequest().permitAll()`)시켜, 미매칭 경로·비활성 `/api/test/**`는 `404 NOT_FOUND`를 반환하도록 TS와 100% 일치시킵니다(설계자 결정):
    - **인증 필수 (`401 UNAUTHORIZED`)**: `POST /api/auth/logout`, `GET /api/auth/me`, `/api/account/**`, `/api/orders`, `/api/orders/**`, `/api/positions`, `/api/positions/**`, `/api/trades`
    - **공개 / 선택 인증**: `GET /api/health`, `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/market/**`, `GET /api/leaderboard`(선택 인증 — 유효 토큰이 있으면 `myRank`·`isMe` 포함), `/ws`(핸드셰이크 시 선택 인증), 조건부 `/api/test/**`, `/api/copilot/**`(Phase 1 스텁 `503 COPILOT_UNAVAILABLE`; Phase 2에서 인증 필수 테이블에 추가)
    - 미인증 상태로 보호 경로 접근 시 Spring Security `AuthenticationEntryPoint`가 `401 { "error": { "code": "UNAUTHORIZED", "message": "인증이 필요합니다." } }` 반환

### 9.2 REST 엔드포인트 전체 목록 (Phase 1)
- **Health**: `GET /api/health` (`200 { ok, feedSource, uptimeSec, symbols }`; `live` 모드 미준비 시 `ok: false`)
- **Auth**: `POST /api/auth/register` (`201`), `POST /api/auth/login` (`200`), `POST /api/auth/logout` (`200 { ok: true }`), `GET /api/auth/me` (`200`)
- **Market**: `GET /api/market/symbols`, `GET /api/market/klines?symbol&interval=15m&limit=300`, `GET /api/market/orderbook?symbol&limit=20`, `GET /api/market/trades?symbol&limit=50`
- **Account**: `GET /api/account/summary`, `GET /api/account/preferences`, `PATCH /api/account/preferences`, `POST /api/account/reset`, `GET /api/account/portfolio`, `GET /api/account/ledger?limit=100` *(전체 감사 이력 유지)*, `GET /api/account/funding?symbol?&limit=100` *(`lastResetAt` 이후만)*
- **Orders**: `POST /api/orders` (`201`), `GET /api/orders?status=OPEN|HISTORY&symbol?&limit=50` *(`lastResetAt` 이후만)*, `DELETE /api/orders/{id}`, `DELETE /api/orders?symbol?`
- **Positions & Trades**: `GET /api/positions`, `POST /api/positions/{symbol}/close`, `PATCH /api/positions/{symbol}/tpsl`, `PATCH /api/positions/{symbol}/margin`, `GET /api/trades?symbol?&limit=100` *(`lastResetAt` 이후만)*
- **Leaderboard**: `GET /api/leaderboard?sortBy=roi|realizedPnl|winRate&limit=50`
- **Test Controls** *(조건부 등록: `ENABLE_TEST_CONTROLS=true && MARKET_MODE=mock && env != production`)*:
  - `POST /api/test/price` (`{ symbol, price }` → 가격 주입 후 `liquidationMonitor.waitForPending()` 대기)
  - `POST /api/test/reset-prices` (기본 기준가 + 펀딩비율 초기화 후 대기)
  - `POST /api/test/funding-rate` (`{ symbol, fundingRate }`)
  - `POST /api/test/funding` (`{ symbol?, fundingRate?, markPrice?, fundingTime? }` → 즉시 정산 후 청산 감시 대기)
- **Copilot Phase 1 Stub**: `/api/copilot/**` → `503 { "error": { "code": "COPILOT_UNAVAILABLE", "message": "AI 코파일럿은 Spring 백엔드 2단계에서 제공될 예정입니다." } }`

### 9.3 공통 에러 응답 & JSON 직렬화 규칙
- 모든 4xx/5xx는 `{ "error": { "code": "<ApiErrorCode>", "message": "<한국어 메시지>", "details"?: ... } }` 반환 (`details`가 null이면 JSON 키 생략).
- `GlobalExceptionHandler` 매핑:
  - `AppException` → 지정 HTTP 상태 + `code` + `message` (+ `details`)
  - Bean Validation 실패 / 타입 변환 실패 / 잘못된 JSON 파싱 → `400 VALIDATION_ERROR` (첫 번째 필드 에러 메시지 또는 `'입력값이 올바르지 않습니다.'` / `'요청 JSON 형식이 올바르지 않습니다.'`)
  - 미매칭 경로 (`NoResourceFoundException` / `NoHandlerFoundException`) → `404 NOT_FOUND` (`'요청한 경로를 찾을 수 없습니다.'`)
  - 미처리 예외 → `500 INTERNAL_ERROR` (`'서버 내부 오류가 발생했습니다.'`)
- **DTO null vs 생략 규약**:
  - 기본 Jackson 직렬화는 `null` 필드 유지(`lastResetAt: null`, `price: null`, `profitFactor: null`, `myRank: null` 등 TS와 동일).
  - TS에서 optional property로 생략되는 필드만 `@JsonInclude(Include.NON_NULL)` 적용: `ApiErrorBody.details`, `LeaderboardEntryDto.isMe`, `UpdatePreferenceResponse.(account, position, openOrders)`, `WsUserEventMessage.pnl`.
- **입력 정규화**: 회원가입/로그인 이메일 `trim().toLowerCase()`, 닉네임 `trim()` 및 `^[a-zA-Z0-9가-힣_-]+$` (2~20자), 비밀번호 6~100자(가입)/1자 이상(로그인), 수량/가격 양수 유한수(`Double.isFinite`) 검증을 TS `schemas.ts`와 동일 메시지로 맞춥니다.

### 9.4 WebSocket (`/ws`) 프로토콜
- **핸드셰이크 (`WsAuthHandshakeInterceptor`)**: 업그레이드 요청의 `Authorization: Bearer` 헤더 또는 `Cookie` 헤더의 `cfs_token`을 검증해 유효하면 세션 속성에 `userId` 저장(미인증 연결도 허용).
- **스레드 안전 전송**: Spring Servlet `WebSocketSession`은 동시 `sendMessage` 호출 시 예외가 발생하므로, 연결 수락 직후 `ConcurrentWebSocketSessionDecorator`로 감싸서 브로드캐스트와 개인 이벤트 송신 충돌을 방지합니다.
- **연결 직후 동작**:
  1. 기본 구독(`BTCUSDT`, `15m`)으로 `MARKET_SNAPSHOT` 즉시 전송
  2. 인증된 연결(`userId != null`)이면 `TradingEngineService.getAccountSnapshot(userId)` 조회 후 `ACCOUNT_UPDATE` 전송
- **수신 메시지**:
  - `{ "type": "PING" }` → `{ "type": "PONG", "ts": <epochMs> }`
  - `{ "type": "SUBSCRIBE_MARKET", "symbol": "...", "interval": "..." }` → 구독 상태 갱신 후 해당 심볼 `MARKET_SNAPSHOT` 재전송
- **송신 브로드캐스트**: `MARKET_SNAPSHOT`, `TICKERS_UPDATE`, `ORDERBOOK_UPDATE`(심볼 필터), `AGG_TRADE`(심볼 필터), `KLINE_UPDATE`(심볼+인터벌 필터), `ACCOUNT_UPDATE`(해당 유저 소켓), `USER_EVENT`(해당 유저 소켓), `PONG`.

---

## 10. 핵심 도메인 엔진 설계 및 동등성 규칙

### 10.1 선물 수학 순수 계층 (`math/FuturesMath.java`)
`packages/shared/src/constants.ts`와 `futures-math.ts`의 모든 상수와 순수 함수를 1:1 정적 메서드로 이식합니다.
- 심볼 3종(`BTCUSDT`, `ETHUSDT`, `SOLUSDT`)의 `tickSize`, `stepSize`, `minQty`, `minNotional=5`, `maxLeverage=100`, `mmr`(`0.004`/`0.005`/`0.005`), `defaultReferencePrice`(`95000`/`3400`/`210`), `INITIAL_BALANCE_USDT=10000`, `MAKER_FEE_RATE=0.0002`, `TAKER_FEE_RATE=0.0005`.
- IEEE-754 부동소수점 반올림 오차까지 TS와 일치하도록 `roundToDecimals` (`Math.round((Math.abs(value) + 2.220446049250313e-16) * factor) / factor`, `-0.0` → `0.0` 정규화), `roundToStep`, `floorToStep` (`+ 1e-9` 보정), `roundUsdt` (소수 6자리)를 동일 수식으로 구현합니다.
- 이식 대상 함수 전수: `calculateUnrealizedPnl`, `calculateInitialMargin`, `calculateMaintenanceMargin`, `calculateRoePercent`, `calculateFee`, `calculateFundingFee`, `allocateFundingPayment`, `calculateMaxAddableIsolatedMargin`, `calculateMaxRemovableIsolatedMargin`, `planLeverageAdjustment`, `calculateOrderLockedMargin`, `calculateIsolatedLiquidationPrice`, `calculateCrossLiquidationPrice`, `isIsolatedLiquidated`, `isCrossLiquidated`, `calculateMergedEntryPrice`, `isTpSlTriggered`, `validateTpSlPrices`, `calculateMaxOrderQuantity`, `calculateAccountMetrics`.

### 10.2 시세 허브 · Binance Dual WS · Mock 피드 (`market/`)
- **`MarketHub`**: `MARKET_MODE=auto | live | mock` 상태 머신 및 리스너 팬아웃(`tick`, `ticker`, `orderbook`, `trade`, `kline`, `funding`, `statusChange`).
  - `auto`: `CONNECTING` 시작 → Binance REST 초기 스냅샷 + Dual WS 시도 → 실패/끊김 시 직전 마크가 기준 `MockMarketFeed`(`SIMULATED_FALLBACK`)로 자동 시드 전환(`isReadyForTrading() == true`, `isLiquidationMonitoringActive() == false`) → 백그라운드 Binance 복구 시 `BINANCE_LIVE` 자동 복귀.
  - `live`: Binance 전용 (`CONNECTING` → `BINANCE_LIVE` / `DISCONNECTED`). 미준비/끊김 시 `isReadyForTrading() == false`, `isLiquidationMonitoringActive() == false` → 주문/청산/TP·SL 설정 `503 MARKET_UNAVAILABLE`, `/api/health` `ok: false`.
  - `mock`: 로컬 시뮬레이터 전용 (`SIMULATED_FALLBACK`, `isReadyForTrading() == true`, `isLiquidationMonitoringActive() == true`). `setPrice`, `setFundingRate`, `resetFundingRates` 지원.
- **`BinanceFeed`**:
  - REST (`https://fapi.binance.com`): `ticker/24hr`, `premiumIndex`, `depth?limit=20`, `trades?limit=50`, `klines?limit=300`.
  - **Dual WebSocket 분리 준수 (`GEMINI.md` 규칙)**:
    - 공개 시세: `wss://fstream.binance.com/market/stream?streams=...` (3심볼 × 9스트림 = 27개: `@markPrice@1s`, `@miniTicker`, `@aggTrade`, `@kline_1m/5m/15m/1h/4h/1d`)
    - 호가창: `wss://fstream.binance.com/public/stream?streams=...` (3심볼 × `@depth20@100ms` = 3개, 마켓 WS 연결 후 독립 연결·재연결)
  - 지수 백오프 재연결(`1s → 2s → 4s → ... → 30s`) 및 안전한 소켓 종료(`stop()`).
- **`MockMarketFeed`**: `anchorPrices`, 24h 통계, 20호가, 50건 최근 체결, 6개 타임프레임 300개 캔들 생성 및 `autoTick` 시뮬레이션 + `setPrice` 호출 시 틱/티커/호가/체결/캔들 일관 갱신.

### 10.3 동시성 제어 & 트랜잭션 아키텍처 (핵심 Spring 설계 포인트)
TS의 `UserLock.withLock(userId, () => prisma.$transaction(...))`을 Spring에서 안전하게 구현할 때 주의할 점은 **`@Transactional` 프록시 내부에서 락을 잡으면 트랜잭션 커밋 전에 락이 풀려 다음 스레드가 커밋 전 데이터를 읽는 레이스 컨디션이 발생**한다는 점입니다.

따라서 아래 패턴을 강제합니다:
```text
userLock.withLock(userId, () -> {
    TxResult result = transactionTemplate.execute(status -> {
        // 1. DB 조회 · 검증 · 상태 변경 · 원장 기록
        // 2. 커밋 직전 AccountSnapshot 계산
        return result;
    });
    // 3. 트랜잭션 커밋 완료 후 WS 알림(ACCOUNT_UPDATE, USER_EVENT) 발행
    return result;
});
```
- `UserLock`: `ConcurrentHashMap<String, LockEntry>` (`ReentrantLock(true)` + `AtomicInteger refCount`로 대기 스레드가 0이 되면 맵에서 정리해 메모리 누수 방지).
- 알림 발행은 항상 DB 커밋 이후(단, 여전히 유저 락 내부 또는 순서 보장 직후) 수행해 클라이언트 WS 스냅샷과 DB 상태가 어긋나지 않게 보장합니다.

### 10.4 거래 · 포지션 · 청산 · 펀딩 · 집계 엔진 동등성
TS `apps/server/src/engine/*`의 모든 규칙을 1:1 이식합니다:
1. **`TradingEngineService` + `FillExecutor`**:
   - 시장가(`TAKER` 0.05%) · 지정가(`MAKER` 0.02%) · 즉시체결 지정가(`isMarketable`: BUY에서 `limitPrice >= markPrice`, SELL에서 `limitPrice <= markPrice`이면 즉시 체결)
   - `reduceOnly` 규칙(반대 포지션 없으면 `400 INVALID_ORDER`, 포지션 수량 초과 시 거부/검증), 비-반전 축소/청산 주문의 TP/SL 동시 설정 거부(`400 INVALID_ORDER`), 틱 라운딩(`roundPrice(symbol, markPrice)`) 기준 TP/SL 검증(`400 INVALID_TPSL`)
   - 단방향(One-Way) 진입(`OPEN`) · 동일방향 추가(`ADD`, 가중평균 진입가) · 부분청산(`PARTIAL_CLOSE`, 격리마진 비례 차감) · 전량청산(`CLOSE`, 연결 TP/SL 자동 취소) · 반전(`CLOSE` + 반대 `OPEN`)
   - 보유 중 레버리지 조정(`PATCH /api/account/preferences`): `marginMode` 변경은 포지션 보유 중 `409 POSITION_EXISTS`; `leverage` 변경은 `planLeverageAdjustment`로 포지션 증거금 + 동일 심볼 `OPEN LIMIT` 주문 `lockedMargin` 재계산 및 부족 시 `400 INSUFFICIENT_MARGIN`
   - 격리 마진 추가/제거(`PATCH /api/positions/:symbol/margin`): `calculateMaxAddableIsolatedMargin` / `calculateMaxRemovableIsolatedMargin` 한도 검증(`walletBalance` 불변, 원장 미기록)
   - 계좌 리셋(`POST /api/account/reset`): 포지션 삭제, 오픈 주문 취소, `walletBalance=10000`, `resetCount+1`, `lastResetAt` 갱신, `RESET` 원장 기록
2. **`LiquidationMonitor` + `LiquidationSettlementService`**:
   - `MarketHub`의 `tick` 이벤트 수신 시 심볼별 single-flight + `pendingRescan` 병합 루프로 ① 조건 충족 `OPEN LIMIT` 체결 ② `TP`/`SL` 트리거(시장가 Taker 전량 청산 + 형제 OCO 취소) ③ 2패스 강제청산 수행.
   - `waitForPending()` 제공(테스트 제어 `POST /api/test/price`·`reset-prices`·`funding`이 백그라운드 처리 완료까지 결정적으로 대기).
   - **2패스 강제청산**:
     - Pass 1 (`ISOLATED`): 유지증거금 미달 격리 포지션 청산(`fee=0`, `LIQUIDATION`), 해당 심볼 TP/SL 및 `reduceOnly` 주문 `LIQUIDATED` 처리, 교차 포지션 부재 시 `otherIsolatedUsed` 클램프, 교차 포지션 존재 시 Pass 2로 이연.
     - Pass 2 (`CROSS`): `crossEquity <= totalCrossMM || crossEquity <= 0` 시 비-`reduceOnly` 주문 및 교차 심볼 오픈 주문 `CANCELED`, 모든 `CROSS` 포지션 마크가 청산, `isolatedUsed` 하한 클램프, `clampOffset` 손실 크기 비례 분배로 **`sum(Trade.realizedPnl) == LedgerEntry.amount`** 불변식 보장.
3. **`FundingMonitor` + `FundingSettlementService`**:
   - 바이낸스 8시간 정시(UTC `00:00`/`08:00`/`16:00`) 롤오버 + 1초 스케줄 체커로 `isLiquidationMonitoringActive() == true`일 때만 자동 정산(오프라인 소급 생략).
   - `openedAt <= fundingTime` 오픈 포지션만 대상, `(userId, symbol, fundingTime)` 유니크 제약으로 이중 정산 차단.
   - 수취(`+`) → `CROSS` 지불 → `ISOLATED` 지불 순서, `allocateFundingPayment` 적용 후 동일 `UserLock` 내 `settleUserLiquidations` 즉시 실행.
4. **`AccountQueryService`**:
   - `getPortfolioStats`: `lastResetAt` 이후 체결/원장/펀딩 집계, `equityCurve`(시드 시작점 + 원장 변동점), `winRate`, `profitFactor`, `bestTradePnl`, `worstTradePnl`, `maxDrawdownPercent`.
   - `getLeaderboard`: `TradeRepository` Native SQL 집계 쿼리(`u.last_reset_at IS NULL OR t.created_at > u.last_reset_at`)로 유저별 `realizedPnl`, `totalTrades`, `closingTrades`, `winCount`를 DB에서 집계 후 현재 마크가 기준 `uPnL`/`totalEquity`/`roiPercent` 산출 및 `roi | realizedPnl | winRate` 정렬(동점 tie-breaker까지 TS `account-queries.ts`와 동일).

---

## 11. 개발자 실행 경험 · 비교 가이드 · 검증 전략

### 11.1 실행 전환 스크립트 (루트 `package.json` 추가)
기존 `npm run dev` (TS 백엔드)는 100% 그대로 유지하고, Spring 백엔드용 스크립트만 추가합니다:
- `npm run dev:spring`: `services/server-spring` (`8080`, `MARKET_MODE=auto`) + `apps/web` (`5173`, `VITE_API_TARGET=http://localhost:8080`, `VITE_WS_TARGET=ws://localhost:8080`) 동시 실행
- `npm run build:spring`: `gradlew.bat bootJar` (Windows/Unix 호환 래퍼 호출, 산출물 `services/server-spring/dist/libs/*.jar`)
- `npm run test:spring`: `gradlew.bat test` (JUnit 5 전체 단위 + 통합 테스트, 리포트 `services/server-spring/dist/reports/tests/test/`)
- `npm run test:e2e:spring`: `playwright test --config playwright.spring.config.ts` (Spring Boot `4002` + `apps/web` preview `5175`로 기존 코어 E2E 4종 실행)

### 11.2 1:1 비교 문서 (`docs/TS_VS_SPRING_COMPARISON.md`)
구현 완료 시점에 아래 항목을 실제 파일 링크와 코드 대조표로 정리합니다:
- 프로젝트 구조 및 요청 수명주기 (Fastify 플러그인/훅 vs Spring Filter/Controller/Advice)
- 입력 검증 및 에러 처리 (Zod vs Bean Validation + `GlobalExceptionHandler`)
- 영속성 & 트랜잭션 (Prisma `$transaction` vs Spring Data JPA + `TransactionTemplate`)
- 동시성 직렬화 (JS Promise 체인 `UserLock` vs Java `ReentrantLock` `UserLock`)
- 실시간 WebSocket & 외부 피드 (`ws` EventEmitter vs `TextWebSocketHandler` + Java `HttpClient` WS)

### 11.3 3단계 검증 게이트 (Phase 1 완료 기준)
1. **Spring 자체 단위 · 통합 테스트 (`npm run test:spring`)**:
   - `FuturesMathTest`: `packages/shared/src/__tests__/futures-math.test.ts`의 모든 핵심 케이스(1x/10x/50x/100x, 0 하한, 틱/스텝 라운딩, 펀딩 분배, 레버리지 조정, 격리 마진 추가/제거) 1:1 재현
   - `ConfigValidationTest`: `JWT_SECRET` 누락/짧음/플레이스홀더 거부, `.env` 로드 우선순위
   - `MarketFeedTest`: `auto`/`live`/`mock` 상태 전환, `live` 미준비 시 `503 MARKET_UNAVAILABLE`, `auto` 폴백 시 청산 감시 중지
   - `TradingEngineIntegrationTest` / `ApiIntegrationTest`: Auth, 주문/체결/반전/취소, TP/SL 검증 및 트리거, 2패스 강제청산 클램프 정합성, 펀딩 정산 및 청산 연동, 멀티스레드 동시성(`ExecutorService` + `CountDownLatch`) `UserLock` 정합성, 포트폴리오/리더보드/리셋, `/ws` 스냅샷·계좌·유저 이벤트 송수신
2. **기존 코어 Playwright E2E 교차 검증 (`npm run test:e2e:spring`)**:
   - `e2e/auth.spec.ts`, `e2e/trading-flow.spec.ts`, `e2e/deterministic-events.spec.ts`, `e2e/portfolio-leaderboard.spec.ts` 4개 스펙 전수 0실패 통과
3. **기존 TS 회귀 게이트 무영향 확인 (`npm run test:regression`)**:
   - Guardrail Audit → Prisma Generate → ESLint → Typecheck → Build → Vitest Coverage → TS Playwright E2E 7단계 전수 0에러 통과

---

## 12. 결정 사항 정리 및 빌더 재량 범위

### 사용자가 확정 / 동의한 결정
- **구현 방식**: 안 A — 정석 Spring Boot (`Spring MVC + Spring Data JPA + Spring Security + H2 내장 파일 DB`)
- **배치 및 전환**: 기존 `apps/server` 유지, 별도 폴더(`services/server-spring`) + `VITE_API_TARGET` 설정 전환
- **단계적 범위**: 1단계 거래소 코어 전체 → 2단계 AI 코파일럿

### 설계 단계에서 제안한 세부 결정 (검토 시 변경 가능)
- **Gradle 빌드 출력 경로 (`dist/`)**: 보호 하네스 파일(`eslint.config.mjs`)을 수정하지 않고도 Gradle HTML 테스트 리포트(`.js`)가 `npm run lint`를 깨뜨리지 않도록 `layout.buildDirectory`를 `dist`로 지정(기존 `**/dist/**` 무시 규칙 활용)
- **JWT 라이브러리 (`com.auth0:java-jwt`)**: `jjwt 0.12.x`의 32바이트 미만 키 거부(`WeakKeyException`)를 피하고 TS의 16자 최소 시크릿 규칙 및 기존 `.env` 시크릿과 100% 호환되도록 `auth0 java-jwt` 사용
- **Spring Security 명시적 보호 경로 매핑**: 미인증 상태의 미정의 `/api/*` 및 비활성 `/api/test/*` 호출이 `401` 대신 TS와 동일하게 `404 NOT_FOUND`를 반환하도록 보호 경로만 명시적으로 `.authenticated()` 지정
- **비밀번호 해싱**: 독립 H2 DB이므로 TS의 `scrypt` 대신 Spring Security 표준 `BCryptPasswordEncoder` 사용
- **Lombok 미도입**: Java 21 `record` + 명시적 클래스로 코드 비교 투명성 확보
- **기본 포트 분리**: TS(`4000`)와 동시 기동 가능하도록 Spring 기본 포트는 `8080`, 루트 `.env`의 `PORT`/`DATABASE_URL`은 Spring에서 자동 무시
- **Phase 1 `/api/copilot/**` 응답**: `404` 대신 프론트 에러 파서가 인식하는 `503 COPILOT_UNAVAILABLE` 스텁 반환
- **Spring E2E 포트**: 기존 TS E2E(`4001`/`5174`)와 충돌하지 않도록 Spring E2E는 `4002`/`5175` 사용

### 빌더(구현 단계) 재량에 맡기는 사항
- Gradle 마이너 버전 및 Spring Boot `3.4.x` 최신 패치 선택
- 엔티티 ID 문자열 생성 방식(UUID v4 또는 시간 정렬 가능한 ULID/CUID 호환 문자열 — 단, `orderBy createdAt desc, id desc` 정렬 안정성 유지)
- 내부 헬퍼 메서드 분해 및 JUnit 테스트 픽스처 구성 세부사항
- `BinanceFeed` 내부 JSON 파싱 DTO(Jackson `JsonNode` vs 내부 record)

---

## 13. Phase 2 확장 경계 (참고)

Phase 2(AI 트레이딩 코파일럿) 추가 시 Phase 1 코어 구조를 깨지 않고 그대로 확장할 수 있도록 아래 접점만 열어둡니다:
- `CopilotStubController`를 실제 `CopilotController` + `copilot/` 패키지로 교체
- JPA 엔티티 3종(`UserCopilotPreferenceEntity`, `CopilotSessionEntity`, `CopilotMessageEntity`) 추가
- `TradingEngineService`와 `MarketHub`의 공개 메서드를 코파일럿 `ContextBuilder` 및 `ActionExecutor`가 그대로 주입받아 재사용
