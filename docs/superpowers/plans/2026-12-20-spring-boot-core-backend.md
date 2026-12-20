# Spring Boot (Java 21) Core Backend Implementation Plan (Phase 1)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a 1:1 functionally identical Spring Boot (Java 21) implementation of the CryptoFutures Sim core trading backend under `services/server-spring/`, switchable via `VITE_API_TARGET` with zero changes to `apps/web` or `apps/server`, verified by JUnit 5 tests and the existing 4 core Playwright E2E specs.

**Architecture:** Classic Spring Boot 3.4 (`Spring MVC + Spring Data JPA + Spring Security + Servlet WebSocket + H2 embedded file DB`) mirroring `apps/server/src` module-for-module. Per-user concurrency uses `UserLock` (`ConcurrentHashMap<String, ReentrantLock>`) acquired strictly *outside* `TransactionTemplate` commits so WebSocket notifications (`ConcurrentWebSocketSessionDecorator`) always publish committed snapshots.

**Tech Stack:** Java 21 (`jdk-21.0.10`), Spring Boot `3.4.5`, Gradle `8.13` Wrapper (`layout.buildDirectory = dist`), Spring Web MVC, Spring Data JPA (Hibernate 6), H2 embedded file/in-memory DB, Spring Security 6, `com.auth0:java-jwt:4.5.0`, Spring Validation, Spring WebSocket, Java 21 `java.net.http.HttpClient`, JUnit 5 + AssertJ + MockMvc, Playwright (existing core E2E specs via `playwright.spring.config.ts`).

**Spec:** [docs/superpowers/specs/2026-12-20-spring-boot-core-backend-design.md](file:///c:/Users/yy123/Desktop/crypto-futures-sim/docs/superpowers/specs/2026-12-20-spring-boot-core-backend-design.md) and [SPEC.md](file:///c:/Users/yy123/Desktop/crypto-futures-sim/SPEC.md)

## Global Constraints

- **Monorepo placement:** All Spring Boot code lives under `services/server-spring/` (never under `apps/*`). Do not modify `apps/server/**`, `packages/shared/**`, `apps/web/**`, or any protected harness file (`eslint.config.mjs`, `playwright.config.ts`, `tsconfig*.json`, `scripts/audit-guardrails.mjs`, `scripts/run-regression.mjs`, `.githooks/*`, `.github/workflows/*`, etc.).
- **Gradle build output:** `build.gradle` MUST set `layout.buildDirectory = layout.projectDirectory.dir("dist")` so generated HTML test reports (`dist/reports/tests/test/js/report.js`) stay inside the existing `**/dist/**` ignore rule in `eslint.config.mjs` and `.gitignore`.
- **Java style:** Java 21 LTS, **no Lombok** (use Java 21 `record` for DTOs and explicit getters/setters for JPA entities). Keep files modular and focused (~300 lines guideline where practical).
- **Secrets & `.env` isolation:** Load order is `OS env > services/server-spring/.env > repo root .env > application.yml`. From root `.env`, NEVER read `PORT` or `DATABASE_URL` (prevents port 4000 / SQLite collision with TS server); inherit `JWT_SECRET`, `MARKET_MODE`, `MOCK_AUTO_TICK`, `ENABLE_TEST_CONTROLS`, `CLIENT_ORIGIN`, `NODE_ENV`. `JWT_SECRET` is required (>= 16 trimmed chars) and rejects all 5 TS placeholder secrets + `/^replace-with-/i` in every environment.
- **API & JSON parity:** Exact paths, HTTP statuses, Korean error messages, `{ error: { code, message, details? } }` format, `cfs_token` (`HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`), UTC ISO-8601 `Instant` strings (`Z`), explicit `null` preserved except optional fields annotated `@JsonInclude(NON_NULL)` (`ApiErrorBody.details`, `LeaderboardEntryDto.isMe`, `UpdatePreferenceResponse.(account,position,openOrders)`, `WsUserEventMessage.pnl`).
- **Binance Dual WS separation:** Public market streams (`@markPrice@1s`, `@miniTicker`, `@aggTrade`, `@kline_1m/5m/15m/1h/4h/1d`, 27 streams) use `wss://fstream.binance.com/market/stream?streams=`; depth (`@depth20@100ms`, 3 streams) uses `wss://fstream.binance.com/public/stream?streams=`.
- **Tick rounding & math parity:** Exact `packages/shared/src/futures-math.ts` formulas including `roundPrice(symbol, markPrice)` for all TP/SL validations, `MAKER_FEE_RATE = 0.0002`, `TAKER_FEE_RATE = 0.0005`, `INITIAL_BALANCE_USDT = 10000.0`.
- **TS/MJS scripts lint-clean:** Any new `.ts` / `.mjs` scripts at repo root (`playwright.spring.config.ts`, `scripts/run-spring-server.mjs`, `scripts/start-spring-e2e-server.mjs`) must satisfy strict ESLint + TypeScript (no `any`, no suppression comments).

## Review Focus

1. **Root `.env` collision:** Repo root `.env` contains `PORT=4000` and `DATABASE_URL="file:./dev.db"` alongside a valid `JWT_SECRET` — Spring must inherit `JWT_SECRET`, ignore root `PORT`/`DATABASE_URL`, listen on `8080`, and use H2 `./data/dev` (pinned in Task 1 `ConfigValidationTest`).
2. **Pre-liquidation persistence on rejected mutation:** A user already past liquidation calls `POST /api/orders` (e.g., failing with `INSUFFICIENT_MARGIN`) or `POST /api/positions/:symbol/close` — `settleUserLiquidations` must still commit the liquidation and emit WS `ACCOUNT_UPDATE`/`USER_EVENT` before rethrowing the API error (pinned in Task 8 `TradingEngineIntegrationTest`).
3. **Same-millisecond post-reset filtering (`lastResetAt`):** Immediately after `POST /api/account/reset`, a new order/trade/funding created in the same millisecond must receive a strictly greater monotonic timestamp (`createdAt > lastResetAt`) so it appears in `/api/orders`, `/api/trades`, `/api/account/funding`, `/api/account/portfolio`, and `/api/leaderboard`, while `/api/account/ledger` keeps pre-reset `INITIAL_SEED`/`RESET` entries (pinned in Task 9 `PortfolioLeaderboardIntegrationTest`).
4. **Cross liquidation clamp invariant (`sum(Trade.realizedPnl) == LedgerEntry.amount`):** An account holding an `ISOLATED` position plus two losing `CROSS` positions whose loss exceeds cross wallet balance must clamp `walletBalance` at `isolatedUsed` and proportionally distribute `clampOffset` across losing cross trades so `sum(Trade.realizedPnl) == LedgerEntry.amount` (pinned in Task 7 `LiquidationFundingIntegrationTest`).
5. **Concurrent same-user HTTP orders + simultaneous WS broadcasts:** Parallel HTTP orders/cancels for the same user during active market ticks must serialize cleanly via `UserLock` with zero balance corruption and zero Tomcat `IllegalStateException` on concurrent `WebSocketSession.sendMessage` (pinned in Task 8 & Task 10).

---

## File Structure Map

```text
services/server-spring/
├── build.gradle / settings.gradle / gradlew / gradlew.bat / gradle/wrapper/*
├── src/main/resources/
│   ├── application.yml
│   └── META-INF/spring.factories (DotenvEnvironmentPostProcessor registration)
├── src/main/java/com/cryptofuturessim/
│   ├── CryptoFuturesSpringApplication.java
│   ├── config/     DotenvEnvironmentPostProcessor, AppProperties, JacksonConfig, CorsConfig, SecurityConfig, WebSocketConfig
│   ├── error/      ApiErrorCode, AppException, ApiErrorBody, ApiErrorResponse, GlobalExceptionHandler
│   ├── math/       SymbolSpec, TradingConstants, FuturesMath, MathTypes (records)
│   ├── domain/
│   │   ├── enums/  SymbolCode, KlineInterval, MarginMode, MarginAdjustmentAction, PositionSide, OrderSide, OrderType, OrderStatus, TradeAction, FeeRole, LedgerType, FeedSource, LeaderboardSortBy, UserEventType
│   │   ├── entity/ UserEntity, UserSymbolPreferenceEntity, PositionEntity, OrderEntity, TradeEntity, LedgerEntryEntity, FundingPaymentEntity
│   │   └── repository/ UserRepository, UserSymbolPreferenceRepository, PositionRepository, OrderRepository, TradeRepository, LedgerEntryRepository, FundingPaymentRepository
│   ├── dto/        AuthDtos, MarketDtos, AccountDtos, OrderDtos, PositionDtos, LeaderboardDtos, TestControlDtos, WsDtos
│   ├── auth/       PasswordService, JwtService, JwtAuthFilter, AuthController
│   ├── market/     MarketMode, MarketFeed, MarketEvents, MockMarketFeed, BinanceFeed, MarketHub
│   ├── engine/     UserLock, EngineNotifier, EngineMapper, UserSnapshotResult, AccountQueryService, FillExecutor, LiquidationSettlementService, FundingSettlementService, LiquidationMonitor, FundingMonitor, TradingEngineService
│   ├── controller/ HealthController, CopilotStubController, MarketController, AccountController, OrderController, PositionController, LeaderboardController, TestControlController
│   └── ws/         WsAuthHandshakeInterceptor, TradingWebSocketHandler
└── src/test/java/com/cryptofuturessim/
    ├── config/ConfigValidationTest.java
    ├── math/FuturesMathTest.java
    ├── repository/RepositorySchemaTest.java
    ├── auth/AuthSecurityIntegrationTest.java
    ├── market/MarketFeedTest.java
    ├── engine/FillExecutorIntegrationTest.java
    ├── engine/LiquidationFundingIntegrationTest.java
    ├── integration/TradingEngineIntegrationTest.java
    ├── integration/PortfolioLeaderboardIntegrationTest.java
    └── ws/WebSocketIntegrationTest.java
```

---

### Task 1: Gradle Project Scaffold, `.env` Loader, Config Validation, Global Error Handler & Health/Copilot Stubs

**Files:**
- Create: `services/server-spring/settings.gradle`, `services/server-spring/build.gradle`, `services/server-spring/gradlew`, `services/server-spring/gradlew.bat`, `services/server-spring/gradle/wrapper/gradle-wrapper.properties`, `services/server-spring/gradle/wrapper/gradle-wrapper.jar`
- Create: `services/server-spring/src/main/resources/application.yml`, `services/server-spring/src/main/resources/META-INF/spring.factories`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/CryptoFuturesSpringApplication.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/config/DotenvEnvironmentPostProcessor.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/config/AppProperties.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/config/JacksonConfig.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/config/CorsConfig.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/error/ApiErrorCode.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/error/AppException.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/error/ApiErrorBody.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/error/ApiErrorResponse.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/error/GlobalExceptionHandler.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/controller/HealthController.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/controller/CopilotStubController.java`
- Modify: `.gitignore` (append `services/server-spring/.gradle/`, `services/server-spring/.env`, `services/server-spring/data/`)
- Test: `services/server-spring/src/test/java/com/cryptofuturessim/config/ConfigValidationTest.java`

**Interfaces:**
- Consumes: none (foundation task)
- Produces:
  - `AppProperties`: getters `getPort()`, `getJwtSecret()`, `getMarketMode()`, `isMockAutoTick()`, `isEnableTestControls()`, `getClientOrigin()`, `getAppEnv()`, `isTestControlsActive()` (`enableTestControls && "mock".equals(marketMode) && !"production".equals(appEnv)`).
  - `ApiErrorCode`: enum with `VALIDATION_ERROR`, `UNAUTHORIZED`, `CONFLICT`, `NOT_FOUND`, `MARKET_UNAVAILABLE`, `INSUFFICIENT_MARGIN`, `INVALID_ORDER`, `INVALID_TPSL`, `POSITION_EXISTS`, `RATE_LIMITED`, `COPILOT_UNAVAILABLE`, `PRICE_DRIFT`, `INTERNAL_ERROR`.
  - `AppException(int statusCode, ApiErrorCode code, String message)` and `AppException(int statusCode, ApiErrorCode code, String message, Object details)`.
  - `ApiErrorBody(ApiErrorCode code, String message, @JsonInclude(Include.NON_NULL) Object details)` and `ApiErrorResponse(ApiErrorBody error)`.
  - `GlobalExceptionHandler`: `@RestControllerAdvice` handling `AppException`, `MethodArgumentNotValidException`, `ConstraintViolationException`, `MethodArgumentTypeMismatchException`, `MissingServletRequestParameterException`, `HttpMessageNotReadableException`, `NoResourceFoundException`, `Exception`.

- [ ] **Step 1: Scaffold Gradle Wrapper & `build.gradle` with `layout.buildDirectory = dist`**

Create `settings.gradle` (`rootProject.name = 'server-spring'`), `build.gradle` (Java 21 toolchain, Spring Boot `3.4.5`, `io.spring.dependency-management`, `layout.buildDirectory = layout.projectDirectory.dir("dist")`, dependencies: `spring-boot-starter-web`, `spring-boot-starter-data-jpa`, `spring-boot-starter-security`, `spring-boot-starter-validation`, `spring-boot-starter-websocket`, `com.h2database:h2`, `com.auth0:java-jwt:4.5.0`, test `spring-boot-starter-test`, `spring-security-test`), and Gradle `8.13` wrapper files. Update `.gitignore` with `services/server-spring/.gradle/`, `services/server-spring/.env`, `services/server-spring/data/`.

- [ ] **Step 2: Write failing `ConfigValidationTest.java`**

```java
class ConfigValidationTest {
    @Test void rejectsMissingJwtSecret() {
        assertThatThrownBy(() -> AppProperties.validateJwtSecret(null))
            .isInstanceOf(IllegalStateException.class)
            .hasMessageContaining("JWT_SECRET");
    }

    @Test void rejectsShortJwtSecretUnder16Chars() {
        assertThatThrownBy(() -> AppProperties.validateJwtSecret("123456789012345"))
            .isInstanceOf(IllegalStateException.class);
    }

    @Test void rejectsPlaceholderJwtSecrets() {
        for (String bad : List.of(
            "replace-with-secure-random-secret-at-least-32-chars",
            "REPLACE-WITH-anything-really-long-here",
            "crypto-futures-sim-local-dev-jwt-secret-key-32bytes",
            "your-secret-key",
            "change-me-in-production",
            "changeme-changeme-changeme"
        )) {
            assertThatThrownBy(() -> AppProperties.validateJwtSecret(bad))
                .isInstanceOf(IllegalStateException.class);
        }
    }

    @Test void accepts16CharNonPlaceholderJwtSecret() {
        assertThat(AppProperties.validateJwtSecret("  abcdefghijklmnop  "))
            .isEqualTo("abcdefghijklmnop");
    }

    @Test void rootDotenvIgnoresPortAndDatabaseUrlWhileInheritingJwtSecret(@TempDir Path tempRepo) throws Exception {
        Files.writeString(tempRepo.resolve(".env"),
            "PORT=4000\nDATABASE_URL=\"file:./dev.db\"\nJWT_SECRET=\"valid-test-secret-012345\"\nMARKET_MODE=mock\n");
        Map<String, Object> loaded = DotenvEnvironmentPostProcessor.loadMergedDotenv(
            tempRepo.resolve("services/server-spring/.env"),
            tempRepo.resolve(".env"));
        assertThat(loaded).containsEntry("JWT_SECRET", "valid-test-secret-012345");
        assertThat(loaded).containsEntry("MARKET_MODE", "mock");
        assertThat(loaded).doesNotContainKeys("PORT", "SERVER_PORT", "DATABASE_URL", "SPRING_DATASOURCE_URL");
    }

    @Test void healthUnknownRouteAndCopilotStubReturnSpecContracts() {
        // @SpringBootTest MockMvc assertions:
        // GET /api/health -> 200 { ok: true, feedSource: "SIMULATED_FALLBACK", symbols: ["BTCUSDT","ETHUSDT","SOLUSDT"] }
        // GET /api/does-not-exist -> 404 { error: { code: "NOT_FOUND", message: "요청한 경로를 찾을 수 없습니다." } } (no "details" key)
        // GET /api/copilot/sessions -> 503 { error: { code: "COPILOT_UNAVAILABLE", message: ... } }
    }
}
```

- [ ] **Step 3: Run test to verify it fails**

Run (from `services/server-spring`): `.\gradlew.bat test --tests com.cryptofuturessim.config.ConfigValidationTest`
Expected: FAIL (missing classes)

- [ ] **Step 4: Implement config, error handler, application bootstrap, `HealthController` & `CopilotStubController`**

- `DotenvEnvironmentPostProcessor`: parses `.env` files (`KEY=VALUE` stripping matching surrounding quotes), loads `services/server-spring/.env` (all keys, mapping `SPRING_PORT` → `server.port`) over repo root `.env` (allowlist ONLY: `JWT_SECRET`, `MARKET_MODE`, `MOCK_AUTO_TICK`, `ENABLE_TEST_CONTROLS`, `CLIENT_ORIGIN`, `NODE_ENV`), adding a `MapPropertySource` at lower priority than OS/system properties. Register in `META-INF/spring.factories` under `org.springframework.boot.env.EnvironmentPostProcessor`.
- `application.yml`: defaults `server.port: ${SPRING_PORT:${SERVER_PORT:8080}}`, H2 `jdbc:h2:file:./data/dev;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;AUTO_SERVER=FALSE`, `spring.jpa.hibernate.ddl-auto: update`, `spring.jpa.open-in-view: false`, `spring.mvc.throw-exception-if-no-handler-found: true`, `spring.web.resources.add-mappings: false` (so unknown routes hit `GlobalExceptionHandler` → `404 NOT_FOUND`).
- `AppProperties` (`@ConfigurationProperties(prefix = "app")` + `InitializingBean`): binds `jwtSecret` (`${JWT_SECRET:}`), `marketMode` (`${MARKET_MODE:auto}`), `mockAutoTick` (`${MOCK_AUTO_TICK:true}`), `enableTestControls` (`${ENABLE_TEST_CONTROLS:false}`), `clientOrigin` (`${CLIENT_ORIGIN:http://localhost:5173}`), `appEnv` (`${APP_ENV:${NODE_ENV:development}}`) and validates `jwtSecret` & `marketMode` on startup.
- `JacksonConfig`: ensures `JavaTimeModule` serializes `Instant` as ISO-8601 UTC string (`WRITE_DATES_AS_TIMESTAMPS = false`).
- Temporary permissive `SecurityFilterChain` in Task 1 (replaced by full JWT `SecurityConfig` in Task 4) OR configure basic permit-all placeholder only until Task 4 so Task 1 MockMvc tests `/api/health`, `/api/does-not-exist`, and `/api/copilot/**`.
- `HealthController`: `GET /api/health` returning `200 { ok, feedSource, uptimeSec, symbols }` (wired to `MarketHub` in Task 5; returns `SIMULATED_FALLBACK` placeholder when `MarketHub` bean absent).
- `CopilotStubController`: `@RequestMapping("/api/copilot/**")` throwing `new AppException(503, ApiErrorCode.COPILOT_UNAVAILABLE, "AI 코파일럿은 Spring 백엔드 2단계에서 제공될 예정입니다.")`.

- [ ] **Step 5: Run tests and verify ESLint stays clean**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.config.ConfigValidationTest` and from repo root `npm run lint`
Expected: Gradle tests PASS; `services/server-spring/dist/reports/tests/test/` created; `npm run lint` exits 0 with zero errors.

- [ ] **Step 6: Commit**

```bash
git add .gitignore services/server-spring
git commit -m "feat(spring): scaffold Spring Boot 3.4 project with dotenv isolation, error contract and health endpoints"
```

---

### Task 2: Domain Enums, Symbol Specs & Pure Futures Math (`FuturesMath`)

**Files:**
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/domain/enums/` — `SymbolCode.java`, `KlineInterval.java`, `MarginMode.java`, `MarginAdjustmentAction.java`, `PositionSide.java`, `OrderSide.java`, `OrderType.java`, `OrderStatus.java`, `TradeAction.java`, `FeeRole.java`, `LedgerType.java`, `FeedSource.java`, `LeaderboardSortBy.java`, `UserEventType.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/math/SymbolSpec.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/math/TradingConstants.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/math/MathTypes.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/math/FuturesMath.java`
- Test: `services/server-spring/src/test/java/com/cryptofuturessim/math/FuturesMathTest.java`

**Interfaces:**
- Consumes: none
- Produces:
  - `SymbolCode` (`BTCUSDT`, `ETHUSDT`, `SOLUSDT`), `KlineInterval` (`_1M("1m", 60)`, `_5M("5m", 300)`, `_15M("15m", 900)`, `_1H("1h", 3600)`, `_4H("4h", 14400)`, `_1D("1d", 86400)` with `@JsonValue getWireValue()` and `@JsonCreator fromWireValue(String)`).
  - `LeaderboardSortBy` (`ROI("roi")`, `REALIZED_PNL("realizedPnl")`, `WIN_RATE("winRate")` with `@JsonValue`/`@JsonCreator`).
  - `TradingConstants`: `INITIAL_BALANCE_USDT = 10_000.0`, `MAKER_FEE_RATE = 0.0002`, `TAKER_FEE_RATE = 0.0005`, `MIN_LEVERAGE = 1`, `MAX_LEVERAGE = 100`, `DEFAULT_LEVERAGE = 10`, `DEFAULT_MARGIN_MODE = MarginMode.ISOLATED`, `spec(SymbolCode)`.
  - `FuturesMath` static methods mirroring `packages/shared/src/futures-math.ts` verbatim:
    `roundToDecimals`, `roundToStep`, `floorToStep`, `roundPrice`, `roundQuantity`, `floorQuantity`, `roundUsdt`, `calculateUnrealizedPnl`, `calculateInitialMargin`, `calculateMaintenanceMargin`, `calculateRoePercent`, `calculateFee`, `calculateFundingFee`, `allocateFundingPayment`, `calculateMaxAddableIsolatedMargin`, `calculateMaxRemovableIsolatedMargin`, `planLeverageAdjustment`, `calculateOrderLockedMargin`, `calculateIsolatedLiquidationPrice`, `calculateCrossLiquidationPrice`, `isIsolatedLiquidated`, `isCrossLiquidated`, `calculateMergedEntryPrice`, `isTpSlTriggered`, `validateTpSlPrices`, `calculateMaxOrderQuantity`, `calculateAccountMetrics`.

- [ ] **Step 1: Write failing `FuturesMathTest.java`**

Port concrete assertions from `packages/shared/src/__tests__/futures-math.test.ts` covering:
- `roundPrice`/`roundQuantity`/`floorQuantity`/`roundUsdt` (including `-0.0` → `0.0` and IEEE-754 multiples like `0.3 / 0.1`)
- `LONG`/`SHORT` × `ISOLATED`/`CROSS` × `1x/10x/50x/100x` uPnL, ROE%, IM, MM, isolated/cross liquidation prices, 100x non-inversion, 0 floor clamp
- `calculateMergedEntryPrice` weighted average rounded to symbol tickSize
- `validateTpSlPrices` exact Korean messages (`롱 포지션의 익절가(TP)는 기준 가격보다 높아야 합니다.`, etc.) and `isTpSlTriggered`
- `calculateFundingFee` sign convention (`LONG` pays when `fundingRate > 0`) & `allocateFundingPayment` (credit, CROSS clamp at `otherIsolatedUsed`, ISOLATED free-available-first then isolatedMargin shortfall)
- `calculateMaxAddableIsolatedMargin`, `calculateMaxRemovableIsolatedMargin` (blocks unrealized profit withdrawal & floor below `max(IM, MM)`)
- `planLeverageAdjustment` (ISOLATED lower adds shortfall / raise preserves isolatedMargin; CROSS recalculates delta; open LIMIT orders recalculate `lockedMargin`)
- `calculateAccountMetrics` full snapshot (`availableBalance`, `totalEquity`, `crossEquity`, `totalCrossMM`, `marginRatio`, `isCrossLiquidated`)

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.math.FuturesMathTest`
Expected: FAIL (missing symbols)

- [ ] **Step 3: Implement enums, `SymbolSpec`, `TradingConstants`, `MathTypes`, and `FuturesMath`**

Use `Math.round((Math.abs(value) + 2.220446049250313e-16) * factor) / factor` in `roundToDecimals` to match JS `Number.EPSILON` rounding identically, and `Math.floor(value / step + 1e-9) * step` in `floorToStep`.

- [ ] **Step 4: Run tests to verify pass**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.math.FuturesMathTest`
Expected: PASS (all cases green)

- [ ] **Step 5: Commit**

```bash
git add services/server-spring/src
git commit -m "feat(spring): add domain enums, symbol specs and FuturesMath parity implementation"
```

---

### Task 3: JPA Entities (7 Tables), Repositories, DTO Records & `EngineMapper`

**Files:**
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/domain/entity/` — `UserEntity.java`, `UserSymbolPreferenceEntity.java`, `PositionEntity.java`, `OrderEntity.java`, `TradeEntity.java`, `LedgerEntryEntity.java`, `FundingPaymentEntity.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/domain/repository/` — `UserRepository.java`, `UserSymbolPreferenceRepository.java`, `PositionRepository.java`, `OrderRepository.java`, `TradeRepository.java`, `LedgerEntryRepository.java`, `FundingPaymentRepository.java`, `LeaderboardTradeAggProjection.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/dto/` — `AuthDtos.java`, `MarketDtos.java`, `AccountDtos.java`, `OrderDtos.java`, `PositionDtos.java`, `LeaderboardDtos.java`, `TestControlDtos.java`, `WsDtos.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/engine/EngineMapper.java`
- Test: `services/server-spring/src/test/java/com/cryptofuturessim/repository/RepositorySchemaTest.java`

**Interfaces:**
- Consumes: Task 2 enums & `MathTypes`
- Produces:
  - 7 JPA entities mapped to tables `users`, `user_symbol_preferences`, `positions`, `orders`, `trades`, `ledger_entries`, `funding_payments` with `@OnDelete(CASCADE)` / `cascade` and exact unique constraints `(user_id, symbol)` on preferences & positions, `(user_id, symbol, funding_time)` on funding payments, plus all schema indexes.
  - `TradeRepository.aggregateLeaderboardTrades()` native SQL query returning `List<LeaderboardTradeAggProjection>` (`userId`, `realizedPnl`, `totalTrades`, `closingTrades`, `winCount`) filtered by `u.last_reset_at IS NULL OR t.created_at > u.last_reset_at`.
  - All Java 21 `record` DTOs matching `packages/shared/src/api.ts` field-for-field, with `@JsonInclude(Include.NON_NULL)` on `LeaderboardEntryDto.isMe`, `UpdatePreferenceResponse.(account,position,openOrders)`, `WsUserEventMessage.pnl`.
  - `EngineMapper`: `nextId()`, `nextPostResetInstant(Instant lastResetAt, Long minTimeMs)`, `nextMonotonicTxBaseMs(String userId, Instant lastResetAt)`, `toUserDto`, `toPositionMathInput`, `toEnrichedPositionDto`, `toOrderDto`, `toTradeDto`, `toLedgerDto`, `toFundingPaymentDto`.

- [ ] **Step 1: Write failing `RepositorySchemaTest.java`**

```java
@DataJpaTest
class RepositorySchemaTest {
    @Test void enforcesUniqueConstraintsAndLeaderboardSqlResetFilter() {
        // 1. Save User with email/nickname; duplicate email or nickname throws DataIntegrityViolationException
        // 2. Save Position (userId, BTCUSDT); duplicate (userId, BTCUSDT) throws DataIntegrityViolationException
        // 3. Save FundingPayment (userId, BTCUSDT, fundingTime); duplicate throws DataIntegrityViolationException
        // 4. Insert Trade before lastResetAt and Trade after lastResetAt;
        //    assert tradeRepository.aggregateLeaderboardTrades() counts ONLY post-reset trade
        // 5. Assert EngineMapper.nextMonotonicTxBaseMs returns > max(lastResetAt, latestTrade, latestLedger, latestFunding)
    }
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.repository.RepositorySchemaTest`
Expected: FAIL

- [ ] **Step 3: Implement the 7 entities, 7 repositories, DTO records, and `EngineMapper`**

- Use `UUID.randomUUID().toString()` (or time-ordered string IDs) generated in `@PrePersist` when `id == null`.
- Store enum columns with `@Enumerated(EnumType.STRING)` and timestamps as `Instant`.
- In `PositionRepository`, `OrderRepository`, `TradeRepository`, `LedgerEntryRepository`, `FundingPaymentRepository`, include query methods matching all TS Prisma queries (including `orderBy createdAt desc, id desc` with `Pageable` limit, `findByUserIdAndStatus`, `findDistinctUserIdsBySymbol`, bulk status update queries with `@Modifying(clearAutomatically = true, flushAutomatically = true)`).
- Ensure `OrderBookDto` serializes `bids` and `asks` as `List<List<Double>>` (`[[price, quantity], ...]`) matching TS `OrderBookLevel = [price, quantity]`.

- [ ] **Step 4: Run test to verify it passes**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.repository.RepositorySchemaTest`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add services/server-spring/src
git commit -m "feat(spring): add 7 JPA entities, repositories, DTO records and EngineMapper"
```

---

### Task 4: Authentication & Spring Security (`BCrypt`, `auth0 java-jwt`, `cfs_token` Cookie, Explicit Protected Matchers)

**Files:**
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/auth/PasswordService.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/auth/JwtService.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/auth/JwtAuthFilter.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/auth/AuthController.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/config/SecurityConfig.java`
- Test: `services/server-spring/src/test/java/com/cryptofuturessim/auth/AuthSecurityIntegrationTest.java`

**Interfaces:**
- Consumes: Task 1 (`AppProperties`, `AppException`, `ApiErrorCode`, `GlobalExceptionHandler`), Task 2 (`TradingConstants`), Task 3 (`UserRepository`, `UserSymbolPreferenceRepository`, `LedgerEntryRepository`, `AuthDtos`, `EngineMapper`)
- Produces:
  - `PasswordService`: `String hash(String raw)`, `boolean matches(String raw, String encoded)` (`BCryptPasswordEncoder`).
  - `JwtService`: `AUTH_COOKIE_NAME = "cfs_token"`, `JWT_TTL_SECONDS = 604_800L`, `String sign(String userId)` (HS256 via `com.auth0.jwt.JWT` with claim `"userId"`), `Optional<String> verify(String token)`, `Optional<String> extractToken(HttpServletRequest req)`, `Optional<String> extractTokenFromHeaders(String authHeader, String cookieHeader)`, `ResponseCookie buildAuthCookie(String token, boolean secure)`, `ResponseCookie buildClearCookie()`.
  - `JwtAuthFilter`: populates `SecurityContextHolder` with principal `String userId` when token is valid; invalid/missing token leaves anonymous so `SecurityConfig` decides `401` vs public/optional-auth/`404`.
  - `SecurityConfig`: stateless filter chain, CORS from `CLIENT_ORIGIN` (`allowCredentials=true`), explicit `.requestMatchers("/api/auth/logout", "/api/auth/me", "/api/account/**", "/api/orders", "/api/orders/**", "/api/positions", "/api/positions/**", "/api/trades").authenticated()`, `.anyRequest().permitAll()`, custom `AuthenticationEntryPoint` writing `401 { error: { code: "UNAUTHORIZED", message: "인증이 필요합니다." } }`.
  - `AuthController`: `POST /api/auth/register` (`201`), `POST /api/auth/login` (`200`), `POST /api/auth/logout` (`200 { ok: true }`), `GET /api/auth/me` (`200`).

- [ ] **Step 1: Write failing `AuthSecurityIntegrationTest.java`**

Assert via `@SpringBootTest` + `MockMvc` (using a 16-char `JWT_SECRET="0123456789abcdef"` to pin the 16-char `auth0 java-jwt` boundary!):
- `POST /api/auth/register` → `201`, sets `HttpOnly; SameSite=Lax` `cfs_token` cookie, returns `user` + `account` (`walletBalance=10000`, `availableBalance=10000`), creates 3 `UserSymbolPreferenceEntity` rows (`10x`, `ISOLATED`) and `INITIAL_SEED` `LedgerEntryEntity` (`note = "신규 가입 초기 시드 지급 (10,000 USDT)"`).
- Duplicate email (case-insensitive trimmed) → `409 CONFLICT` (`이미 사용 중인 이메일입니다.`); duplicate nickname → `409 CONFLICT` (`이미 사용 중인 닉네임입니다.`).
- Invalid email / password `< 6` / nickname with special chars → `400 VALIDATION_ERROR`.
- `POST /api/auth/login` valid → `200` + cookie; wrong password → `401 UNAUTHORIZED` (`이메일 또는 비밀번호가 올바르지 않습니다.`).
- `GET /api/auth/me` with cookie OR `Authorization: Bearer` → `200`; without token → `401 UNAUTHORIZED`; for deleted user → `401 UNAUTHORIZED` + clears cookie.
- `POST /api/auth/logout` → `200 { ok: true }` + clears cookie (`Max-Age=0`).
- Unauthenticated `GET /api/nonexistent-endpoint` → `404 NOT_FOUND` (NOT `401`); unauthenticated disabled `POST /api/test/price` → `404 NOT_FOUND` (NOT `401`).

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.auth.AuthSecurityIntegrationTest`
Expected: FAIL

- [ ] **Step 3: Implement `PasswordService`, `JwtService`, `JwtAuthFilter`, `SecurityConfig`, and `AuthController`**

Note: In Task 4 before `TradingEngineService` exists, `AuthController` can compute the initial `AccountSummaryDto` via an `AccountSummaryProvider` interface (initially simple default or directly via `AccountQueryService` once added in Task 6 — or implement a minimal `AccountQueryService.getAccountSummary(userId)` right away/delegate cleanly). Even cleaner: inject `ObjectProvider<AccountSummaryProvider>` or a tiny `InitialAccountSummaryCalculator` replaced cleanly by `AccountQueryService` in Task 6 so Task 4 compiles & passes completely standalone.

- [ ] **Step 4: Run tests to verify pass**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.auth.AuthSecurityIntegrationTest --tests com.cryptofuturessim.config.ConfigValidationTest`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add services/server-spring/src
git commit -m "feat(spring): implement auth routes, BCrypt, auth0 HS256 JWT cookie and explicit Spring Security matchers"
```

---

### Task 5: Market Data Hub, MockMarketFeed, BinanceFeed (Dual WS + REST) & `MarketController`

**Files:**
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/market/MarketMode.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/market/MarketEvents.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/market/MarketFeed.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/market/MockMarketFeed.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/market/BinanceFeed.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/market/MarketHub.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/controller/MarketController.java`
- Modify: `services/server-spring/src/main/java/com/cryptofuturessim/controller/HealthController.java` (inject `MarketHub`)
- Test: `services/server-spring/src/test/java/com/cryptofuturessim/market/MarketFeedTest.java`

**Interfaces:**
- Consumes: Task 1 (`AppProperties`, `AppException`), Task 2 (`SymbolCode`, `KlineInterval`, `FeedSource`, `TradingConstants`, `FuturesMath`), Task 3 (`MarketDtos`)
- Produces:
  - `MarketHub` (Spring `@Component` with `@PostConstruct`/`@PreDestroy` lifecycle, plus constructor for unit tests):
    - `MarketMode getMode()`, `FeedSource getFeedSource()`, `boolean isReadyForTrading()`, `boolean isLiquidationMonitoringActive()`
    - `double getMarkPrice(SymbolCode)`, `Map<SymbolCode, Double> getMarkPrices()`, `MarketTickerDto getTicker(SymbolCode)`, `List<MarketTickerDto> getAllTickers()`, `OrderBookDto getOrderBook(SymbolCode, int limit)`, `List<MarketTradeDto> getRecentTrades(SymbolCode, int limit)`, `List<CandleDto> getKlines(SymbolCode, KlineInterval, int limit)`
    - Deterministic mock mutators: `setPrice(SymbolCode, double)`, `setFundingRate(SymbolCode, double)`, `resetFundingRates(double defaultRate)`
    - Listener registration (`CopyOnWriteArrayList`): `onTick`, `onTicker`, `onOrderBook`, `onTrade`, `onKline`, `onFunding`, `onStatusChange` (with `off*` unsubscribe)
  - `BinanceFeed`: `buildMarketStreamUrl()` (`wss://fstream.binance.com/market/stream?streams=...`, 27 streams) and `buildPublicDepthStreamUrl()` (`wss://fstream.binance.com/public/stream?streams=...`, 3 streams) using Java 21 `java.net.http.HttpClient`, REST bootstrap (`https://fapi.binance.com`), exponential backoff (`1s -> 2s -> 4s -> ... -> 30s`), safe socket shutdown.
  - `MarketController`: `GET /api/market/symbols`, `GET /api/market/klines?symbol&interval=15m&limit=300`, `GET /api/market/orderbook?symbol&limit=20`, `GET /api/market/trades?symbol&limit=50`.

- [ ] **Step 1: Write failing `MarketFeedTest.java`**

Test cases:
- `mock` mode (`MOCK_AUTO_TICK=false`): `feedSource == SIMULATED_FALLBACK`, `isReadyForTrading() == true`, `isLiquidationMonitoringActive() == true`, `setPrice(BTCUSDT, 96000)` updates ticker/orderbook/candles/trades and emits `tick`/`ticker`/`orderbook`/`trade`/`kline` events; `getKlines` returns 300 candles; `getOrderBook` returns 20 levels; `getRecentTrades` returns 50 trades.
- `auto` mode when Binance connector fails: falls back to `SIMULATED_FALLBACK`, seeds mock prices from last prices, keeps `isReadyForTrading() == true`, sets `isLiquidationMonitoringActive() == false`; when Binance recovers (`connected && bootstrapped`), switches back to `BINANCE_LIVE` and sets `isLiquidationMonitoringActive() == true`.
- `live` mode before connect / on disconnect: `feedSource == CONNECTING` / `DISCONNECTED`, `isReadyForTrading() == false`, `isLiquidationMonitoringActive() == false`, `/api/health` returns `{ ok: false, feedSource: "DISCONNECTED" }`.
- `BinanceFeed.buildMarketStreamUrl()` starts with `wss://fstream.binance.com/market/stream?streams=` and contains all 27 streams; `buildPublicDepthStreamUrl()` starts with `wss://fstream.binance.com/public/stream?streams=` and contains 3 `@depth20@100ms` streams.
- `MarketController` MockMvc tests for valid queries + invalid symbol/interval/limit (`400 VALIDATION_ERROR`).

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.market.MarketFeedTest`
Expected: FAIL

- [ ] **Step 3: Implement `MockMarketFeed`, `BinanceFeed`, `MarketHub`, `MarketController`, and wire `HealthController`**

Mirror `apps/server/src/market/mock-feed.ts`, `binance-feed.ts`, and `market-hub.ts` semantics cleanly. Support constructor-injectable transport/connector in `BinanceFeed` so `MarketFeedTest` tests `auto`/`live` transitions deterministically without external network calls.

- [ ] **Step 4: Run tests to verify pass**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.market.MarketFeedTest --tests com.cryptofuturessim.config.ConfigValidationTest`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add services/server-spring/src
git commit -m "feat(spring): implement MarketHub, MockMarketFeed, Binance Dual WS feed and MarketController"
```

---

### Task 6: `UserLock`, `AccountQueryService` & `FillExecutor`

**Files:**
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/engine/UserLock.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/engine/EngineNotifier.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/engine/UserSnapshotResult.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/engine/AccountQueryService.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/engine/FillExecutor.java`
- Modify: `services/server-spring/src/main/java/com/cryptofuturessim/auth/AuthController.java` (inject `AccountQueryService` directly)
- Test: `services/server-spring/src/test/java/com/cryptofuturessim/engine/FillExecutorIntegrationTest.java`

**Interfaces:**
- Consumes: Task 2 (`FuturesMath`), Task 3 (7 repositories + DTOs + `EngineMapper`), Task 5 (`MarketHub`)
- Produces:
  - `UserLock`: `<T> T withLock(String userId, Supplier<T> action)`, `void withLockVoid(String userId, Runnable action)`, `int getActiveLockCount()` (fair `ReentrantLock(true)` + `AtomicInteger` ref-count cleanup on unlock).
  - `EngineNotifier`: `void notifyAccountUpdate(String userId, AccountSnapshotPayload payload)`, `void notifyUserEvent(String userId, UserEventPayload event)`.
  - `AccountQueryService`:
    - `UserSnapshotResult buildUserSnapshot(String userId)`
    - `double computeRawFreeMargin(UserSnapshotResult snapshot)`
    - `Instant getUserLastResetAt(String userId)`
    - `PortfolioStatsDto queryPortfolioStats(String userId)`
    - `LeaderboardResponse queryLeaderboard(LeaderboardSortBy sortBy, int limit, String currentUserId)`
  - `FillExecutor`:
    - `void syncTpSlOrders(SyncTpSlParams params)`
    - `ExecuteFillResult executeFill(ExecuteFillParams params)` (5 branches: OPEN, ADD, PARTIAL_CLOSE, FULL_CLOSE, FLIP; exact ledger entries and monotonic timestamps)
    - `void clearPositionTpSlOnOrderCancel(List<OrderEntity> canceledOrders)`

- [ ] **Step 1: Write failing `FillExecutorIntegrationTest.java`**

Test cases:
- `UserLock`: 20 concurrent threads mutating a shared counter for the same `userId` execute strictly serially and `activeLockCount` returns to `0` after completion.
- `FillExecutor.executeFill`:
  - Case 1 `OPEN` (LONG ISOLATED 10x): deducts Taker/Maker fee from `walletBalance`, sets `isolatedMargin = entry * qty / leverage`, creates TP/SL child orders, creates `Trade(OPEN)` + `LedgerEntry(FEE)`.
  - Case 2 `ADD`: merges weighted `entryPrice`, adds `isolatedMargin`, updates TP/SL order quantities, creates `Trade(ADD)`.
  - Case 3 `PARTIAL_CLOSE`: reduces `quantity` & proportional `isolatedMargin`, credits `realizedPnl` & deducts fee, updates TP/SL order quantities, creates `Trade(PARTIAL_CLOSE)` + `LedgerEntry(REALIZED_PNL)` + `LedgerEntry(FEE)`.
  - Case 4 `FULL_CLOSE`: deletes position, cancels open TP/SL and `reduceOnly` orders on symbol, settles `realizedPnl` + fee.
  - Case 5 `FLIP`: closes existing position (canceling old TP/SL), opens opposite position with remainder quantity and new TP/SL, writes close trade + open trade with strictly increasing monotonic timestamps.
  - `clearPositionTpSlOnOrderCancel`: canceling `TAKE_PROFIT_MARKET` nulls `position.takeProfitPrice`; canceling `STOP_MARKET` nulls `position.stopLossPrice`.

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.engine.FillExecutorIntegrationTest`
Expected: FAIL

- [ ] **Step 3: Implement `UserLock`, `EngineNotifier`, `UserSnapshotResult`, `AccountQueryService`, `FillExecutor` & wire `AuthController`**

Match `apps/server/src/engine/account-queries.ts` and `fill-executor.ts` line-for-line (including `computeRawFreeMargin`, `equityCurve`, `maxDrawdownPercent`, leaderboard sort tie-breakers).

- [ ] **Step 4: Run tests to verify pass**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.engine.FillExecutorIntegrationTest --tests com.cryptofuturessim.auth.AuthSecurityIntegrationTest`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add services/server-spring/src
git commit -m "feat(spring): implement UserLock, AccountQueryService and FillExecutor"
```

---

### Task 7: Two-Pass Liquidation Settlement, Funding Settlement & Background Monitors

**Files:**
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/engine/LiquidationSettlementService.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/engine/FundingSettlementService.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/engine/LiquidationMonitor.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/engine/FundingMonitor.java`
- Test: `services/server-spring/src/test/java/com/cryptofuturessim/engine/LiquidationFundingIntegrationTest.java`

**Interfaces:**
- Consumes: Task 2 (`FuturesMath`), Task 3 (repositories + `EngineMapper`), Task 5 (`MarketHub`), Task 6 (`UserLock`, `EngineNotifier`, `AccountQueryService`, `FillExecutor`)
- Produces:
  - `LiquidationSettlementService`: `LiquidationSettlementResult settleUserLiquidations(String userId, SymbolCode triggerSymbol)` (MUST be called inside `UserLock`; runs own `TransactionTemplate` for Pass 1 ISOLATED + Pass 2 CROSS).
  - `FundingSettlementService`: `UserFundingSettlementResult settleUserFunding(String userId, List<FundingSettlementTarget> targets)` (MUST be called inside `UserLock`; settles funding in TX then calls `settleUserLiquidations`).
  - `LiquidationMonitor`: `start()`, `stop()`, `setNotifier(EngineNotifier)`, `CompletableFuture<Void> scheduleTick(SymbolCode)`, `void processTick(SymbolCode)`, `void waitForPending()` (single-flight per symbol with `pendingRescan`, evaluates pre-liq → resting LIMIT Maker fills → post-liq → TP/SL Taker triggers).
  - `FundingMonitor`: `start()`, `stop()`, `setNotifier(EngineNotifier)`, `FundingBatchResult settleFundingNow(SettleFundingNowOptions)`, `void waitForPending()` (8h rollover + 1s `ScheduledExecutorService` slot check, dedup cache max 200).

- [ ] **Step 1: Write failing `LiquidationFundingIntegrationTest.java`**

Test cases:
- **Pass 1 ISOLATED (no CROSS)**: liquidates underwater isolated position, marks symbol TP/SL & `reduceOnly` orders `LIQUIDATED`, protects other isolated position's margin (`newBalance >= otherIsolatedUsed`), records `fee=0`, `feeRole=LIQUIDATION`, `Trade.realizedPnl == LedgerEntry.amount`.
- **Pass 2 CROSS clamp invariant (Review Focus #4)**: user holds 1 healthy `ISOLATED` position (`isolatedMargin = 1000`) + 2 losing `CROSS` positions whose combined loss exceeds remaining cross wallet balance → Pass 2 cancels non-reduceOnly & cross-symbol open orders, liquidates both CROSS positions, clamps `walletBalance` to `1000.0`, and proportionally distributes `clampOffset` so `sum(crossTrades.realizedPnl) == ledgerEntry.amount` (exact to 6 decimals).
- **Resting LIMIT order**: price crosses → fills at `limitPrice` with `MAKER` fee (`0.02%`); if margin became insufficient → marks `REJECTED` with exact `rejectReason`; if `reduceOnly` and no opposite position → marks `CANCELED`.
- **TP/SL trigger**: LONG/SHORT TP and SL triggers execute market close (`TAKER` `0.05%`), mark triggered order `TRIGGERED`, cancel sibling OCO TP/SL + `reduceOnly` orders, emit `TPSL_TRIGGERED`.
- **Funding settlement**: credits (`+`) processed before `CROSS` debits before `ISOLATED` debits; `ISOLATED` debit drains available balance first then deducts shortfall from `isolatedMargin` and immediately triggers liquidation if below MM; repeating same `(userId, symbol, fundingTime)` is idempotent (0 new payments).
- **`auto` fallback pause**: when `marketHub.isLiquidationMonitoringActive() == false`, tick evaluation performs 0 fills/triggers/liquidations.

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.engine.LiquidationFundingIntegrationTest`
Expected: FAIL

- [ ] **Step 3: Implement `LiquidationSettlementService`, `FundingSettlementService`, `LiquidationMonitor`, and `FundingMonitor`**

Mirror `liquidation-settlement.ts`, `funding-settlement.ts`, `liquidation-monitor.ts`, and `funding-monitor.ts` exactly, ensuring `LiquidationMonitor` uses a dedicated single/bounded `ExecutorService` with `inFlightSymbols` + `pendingRescan` + tracked `CompletableFuture`s so `waitForPending()` blocks until every rescan drains.

- [ ] **Step 4: Run test to verify it passes**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.engine.LiquidationFundingIntegrationTest`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add services/server-spring/src
git commit -m "feat(spring): implement two-pass liquidation, funding settlement and background monitors"
```

---

### Task 8: `TradingEngineService` & Core Trading Controllers (Account, Orders, Positions, TestControls)

**Files:**
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/engine/TradingEngineService.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/controller/AccountController.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/controller/OrderController.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/controller/PositionController.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/controller/TestControlController.java`
- Test: `services/server-spring/src/test/java/com/cryptofuturessim/integration/TradingEngineIntegrationTest.java`

**Interfaces:**
- Consumes: Task 1–7 (`AppProperties`, `FuturesMath`, repositories, DTOs, `MarketHub`, `UserLock`, `EngineNotifier`, `AccountQueryService`, `FillExecutor`, `LiquidationSettlementService`, `LiquidationMonitor`, `FundingMonitor`)
- Produces:
  - `TradingEngineService`:
    - `AccountSnapshotPayload getAccountSnapshot(String userId)`
    - `AccountSummaryDto getAccountSummary(String userId)`
    - `List<EnrichedPositionDto> getPositions(String userId)`
    - `List<SymbolPreferenceDto> getPreferences(String userId)`
    - `UpdatePreferenceResponse updatePreferenceWithSnapshot(String userId, UpdatePreferenceRequest input)`
    - `ResetAccountResponse resetAccount(String userId)`
    - `PortfolioStatsDto getPortfolioStats(String userId)`
    - `LeaderboardResponse getLeaderboard(LeaderboardSortBy sortBy, int limit, String currentUserId)`
    - `CreateOrderResponse placeOrder(String userId, CreateOrderRequest input)`
    - `CancelOrderResponse cancelOrder(String userId, String orderId)`
    - `CancelAllOrdersResponse cancelAllOrders(String userId, SymbolCode symbol)`
    - `ClosePositionResponse closePosition(String userId, SymbolCode symbol, Double quantity)`
    - `UpdateTpSlResponse updatePositionTpSl(String userId, SymbolCode symbol, UpdateTpSlRequest input)`
    - `AdjustPositionMarginResponse adjustPositionMargin(String userId, SymbolCode symbol, AdjustPositionMarginRequest input)`
  - REST Controllers:
    - `AccountController`: `GET /api/account/summary`, `GET /api/account/preferences`, `PATCH /api/account/preferences`, `POST /api/account/reset`, `GET /api/account/portfolio`, `GET /api/account/ledger`, `GET /api/account/funding`
    - `OrderController`: `POST /api/orders` (`201`), `GET /api/orders`, `DELETE /api/orders/{id}`, `DELETE /api/orders`
    - `PositionController`: `GET /api/positions`, `POST /api/positions/{symbol}/close`, `PATCH /api/positions/{symbol}/tpsl`, `PATCH /api/positions/{symbol}/margin`, `GET /api/trades`
    - `TestControlController`: registered ONLY when `app.test-controls-active` (`@ConditionalOnExpression` / custom `Condition` checking `ENABLE_TEST_CONTROLS=true && MARKET_MODE=mock && APP_ENV != production`) exposing `POST /api/test/price`, `POST /api/test/reset-prices`, `POST /api/test/funding-rate`, `POST /api/test/funding`.

- [ ] **Step 1: Write failing `TradingEngineIntegrationTest.java`**

Mirror `apps/server/src/__tests__/trading-engine.test.ts`, `api-integration.test.ts`, and `test-controls.test.ts` via MockMvc + service calls:
- Market LONG/SHORT (`201`, Taker 0.05%), same-side ADD, opposite PARTIAL_CLOSE / CLOSE / FLIP.
- Resting LIMIT (`lockedMargin` deducted) → `DELETE /api/orders/{id}` restores margin → `DELETE /api/orders?symbol=BTCUSDT` bulk cancels; marketable LIMIT fills immediately at `roundPrice(symbol, markPrice)` (Taker).
- Guards: `reduceOnly` without opposite position / exceeding qty / with TP·SL (`400 INVALID_ORDER`), non-flip closing order with TP·SL (`400 INVALID_ORDER`), tick/step/minQty/minNotional violations (`400`), TP/SL invalid side or tick against `roundPrice(symbol, markPrice)` (`400 INVALID_TPSL`), insufficient margin (`400 INSUFFICIENT_MARGIN`).
- Preferences: changing `marginMode` with open position → `409 POSITION_EXISTS`; changing `leverage` with open position & open LIMIT orders recalculates `isolatedMargin`/`crossInitialMargin` & `order.lockedMargin` (returns `preference`, `account`, `position`, `openOrders`); lowering leverage without enough free margin → `400 INSUFFICIENT_MARGIN`.
- Isolated margin adjustment (`PATCH /api/positions/{symbol}/margin`): `ADD` and `REMOVE` happy paths, `CROSS` position rejected (`400 INVALID_ORDER`), exceeding max addable/removable rejected (`400 INSUFFICIENT_MARGIN`).
- **Pre-liquidation persistence on rejected mutation (Review Focus #2)**: move price past isolated liquidation (without monitor tick), invoke `POST /api/orders` that fails `INSUFFICIENT_MARGIN` → assert `400 INSUFFICIENT_MARGIN` returned AND position is liquidated in DB AND mock `EngineNotifier` received both `ACCOUNT_UPDATE` and `USER_EVENT(LIQUIDATION)`.
- **Concurrent HTTP race (Review Focus #5)**: 10 parallel threads submitting orders/cancels for the same user via `ExecutorService` + `CountDownLatch` → zero exceptions/deadlocks, exact `walletBalance` and `lockedMargin` invariants preserved.
- `POST /api/test/price`, `/api/test/reset-prices`, `/api/test/funding-rate`, `/api/test/funding` deterministic end-to-end flows when enabled.

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.integration.TradingEngineIntegrationTest`
Expected: FAIL

- [ ] **Step 3: Implement `TradingEngineService` and the 4 REST controllers**

Enforce the exact `UserLock` → `settleUserLiquidations` → `TransactionTemplate` → post-commit `notifier` pattern (including publishing `preLiq` snapshot/events even when the user mutation throws `AppException`).

- [ ] **Step 4: Run tests to verify pass**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.integration.TradingEngineIntegrationTest`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add services/server-spring/src
git commit -m "feat(spring): implement TradingEngineService and Account/Order/Position/TestControl controllers"
```

---

### Task 9: `LeaderboardController`, Portfolio & Post-Reset Round Filtering Verification

**Files:**
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/controller/LeaderboardController.java`
- Test: `services/server-spring/src/test/java/com/cryptofuturessim/integration/PortfolioLeaderboardIntegrationTest.java`

**Interfaces:**
- Consumes: Task 4 (`JwtAuthFilter` optional authentication on `/api/leaderboard`), Task 8 (`TradingEngineService`, `AccountController`, `OrderController`, `PositionController`)
- Produces:
  - `LeaderboardController`: `GET /api/leaderboard?sortBy=roi|realizedPnl|winRate&limit=50` reading optional `Authentication` principal (`userId` or `null`).

- [ ] **Step 1: Write failing `PortfolioLeaderboardIntegrationTest.java`**

Test cases:
- Multi-user leaderboard sorting by `roi` (default), `realizedPnl`, and `winRate` with deterministic tie-breakers (`nickname` ascending); unauthenticated call returns `myRank: null` and omits `isMe`; authenticated call populates `myRank` and sets `isMe: true` ONLY on current user's entry (omitted on other entries!).
- Portfolio stats (`GET /api/account/portfolio`): verifies `totalTrades`, `closingTrades`, `winCount`, `lossCount`, `winRate`, `profitFactor` (null when `grossLoss == 0`, 2-decimal ratio otherwise), `totalRealizedPnl`, `totalFees`, `totalFundingFee`, `bestTradePnl`, `worstTradePnl`, `maxDrawdownPercent`, `equityCurve`.
- **Same-millisecond post-reset monotonic filtering (Review Focus #3)**: user executes trades & funding → calls `POST /api/account/reset` (`resetCount` increments, `walletBalance == 10000`, `RESET` ledger written) → immediately places new order/trade/funding → asserts `/api/orders`, `/api/trades`, `/api/account/funding`, `/api/account/portfolio`, and `/api/leaderboard` reflect ONLY post-reset activity, while `/api/account/ledger` retains `INITIAL_SEED`, pre-reset entries, and `RESET`.

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.integration.PortfolioLeaderboardIntegrationTest`
Expected: FAIL (`404` on `/api/leaderboard`)

- [ ] **Step 3: Implement `LeaderboardController` (and fix any query edge cases surfaced by tests)**

- [ ] **Step 4: Run test to verify it passes**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.integration.PortfolioLeaderboardIntegrationTest`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add services/server-spring/src
git commit -m "feat(spring): add LeaderboardController and portfolio/reset-boundary integration tests"
```

---

### Task 10: Real-Time WebSocket (`/ws`) Server & `EngineNotifier` Wiring

**Files:**
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/ws/WsAuthHandshakeInterceptor.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/ws/TradingWebSocketHandler.java`
- Create: `services/server-spring/src/main/java/com/cryptofuturessim/config/WebSocketConfig.java`
- Test: `services/server-spring/src/test/java/com/cryptofuturessim/ws/WebSocketIntegrationTest.java`

**Interfaces:**
- Consumes: Task 1 (`AppProperties`), Task 3 (`WsDtos`), Task 4 (`JwtService`), Task 5 (`MarketHub`), Task 7 (`LiquidationMonitor`, `FundingMonitor`), Task 8 (`TradingEngineService`)
- Produces:
  - `WsAuthHandshakeInterceptor` (`HandshakeInterceptor`): extracts `Authorization: Bearer` or `cfs_token` cookie during HTTP upgrade, verifies JWT, stores `userId` attribute on session (never rejects unauthenticated clients).
  - `TradingWebSocketHandler` (`TextWebSocketHandler` implementing `EngineNotifier`):
    - Wraps each `WebSocketSession` in `new ConcurrentWebSocketSessionDecorator(session, 5_000, 256 * 1024)` for thread-safe concurrent writes.
    - Subscribes to `MarketHub` events (`ticker`, `statusChange`, `orderbook`, `trade`, `kline`), filters `ORDERBOOK_UPDATE`/`AGG_TRADE` by client `symbol` and `KLINE_UPDATE` by `symbol + interval`.
    - Handles client `PING` → `PONG`, `SUBSCRIBE_MARKET` → updates subscription and sends fresh `MARKET_SNAPSHOT`.
    - Sends `MARKET_SNAPSHOT` on connect (+ `ACCOUNT_UPDATE` if `userId != null`).
    - Registers itself as `EngineNotifier` on `TradingEngineService`, `LiquidationMonitor`, and `FundingMonitor`.
  - `WebSocketConfig`: maps `/ws` with `WsAuthHandshakeInterceptor` and allowed origins (`CLIENT_ORIGIN` + localhost pattern for proxied Vite requests).

- [ ] **Step 1: Write failing `WebSocketIntegrationTest.java`**

`@SpringBootTest(webEnvironment = WebEnvironment.RANDOM_PORT)` using Spring `StandardWebSocketClient`:
- Unauthenticated connect to `ws://localhost:{port}/ws` receives `MARKET_SNAPSHOT` (`BTCUSDT`, 3 tickers, 20 orderbook levels, 50 recent trades).
- Sending `{"type":"PING"}` receives `{"type":"PONG","ts":...}`.
- Sending `{"type":"SUBSCRIBE_MARKET","symbol":"ETHUSDT","interval":"1h"}` receives `MARKET_SNAPSHOT` with `orderbook.symbol == "ETHUSDT"`, and subsequent `marketHub.setPrice(ETHUSDT, ...)` delivers `TICKERS_UPDATE` + `ORDERBOOK_UPDATE` + `KLINE_UPDATE(ETHUSDT, 1h)`.
- Authenticated connect (passing `Cookie: cfs_token=<jwt>` handshake header) receives `ACCOUNT_UPDATE` on connect, and placing a market order delivers `ACCOUNT_UPDATE` + `USER_EVENT(ORDER_FILLED)`.
- **Concurrent WS send stability (Review Focus #5)**: burst 20 rapid price ticks + 5 order placements simultaneously against an open authenticated WS session → zero server exceptions and session remains open & responsive to `PING`.

- [ ] **Step 2: Run test to verify it fails**

Run: `.\gradlew.bat test --tests com.cryptofuturessim.ws.WebSocketIntegrationTest`
Expected: FAIL

- [ ] **Step 3: Implement `WsAuthHandshakeInterceptor`, `TradingWebSocketHandler`, and `WebSocketConfig`**

Ensure `@PreDestroy` stops `FundingMonitor`, `LiquidationMonitor`, `TradingWebSocketHandler` (unsubscribes from `MarketHub` and closes active sessions cleanly), and `MarketHub`.

- [ ] **Step 4: Run full Spring JUnit test suite**

Run: `.\gradlew.bat test`
Expected: ALL JUnit 5 unit & integration tests PASS with 0 failures.

- [ ] **Step 5: Commit**

```bash
git add services/server-spring/src
git commit -m "feat(spring): implement /ws WebSocket server and wire EngineNotifier broadcasts"
```

---

### Task 11: Dev/E2E Launcher Scripts, Cross-Backend Playwright E2E Verification, Comparison Guide & Full Regression Gate

**Files:**
- Create: `scripts/run-spring-server.mjs`
- Create: `scripts/start-spring-e2e-server.mjs`
- Create: `playwright.spring.config.ts`
- Create: `docs/TS_VS_SPRING_COMPARISON.md`
- Modify: `package.json` (add `dev:spring`, `build:spring`, `test:spring`, `test:e2e:spring`)
- Modify: `README.md` & `TESTING.md` (document Spring Boot side-by-side dev/test/E2E commands per `GEMINI.md` doc sync rule)

**Interfaces:**
- Consumes: All of Tasks 1–10 (`services/server-spring/gradlew.bat`, `dist/libs/*.jar`), existing `apps/web`, existing `e2e/{auth,trading-flow,deterministic-events,portfolio-leaderboard}.spec.ts`
- Produces:
  - `npm run dev:spring`: launches Spring Boot (`8080`, `MARKET_MODE=auto`) + Vite web (`5173`, `VITE_API_TARGET=http://localhost:8080`, `VITE_WS_TARGET=ws://localhost:8080`).
  - `npm run build:spring` / `npm run test:spring`: cross-platform Gradle Wrapper invocation.
  - `npm run test:e2e:spring`: runs `playwright test --config playwright.spring.config.ts` targeting Spring Boot (`4002`, `MARKET_MODE=mock`, `MOCK_AUTO_TICK=false`, `ENABLE_TEST_CONTROLS=true`, wiped `services/server-spring/data/e2e*`) + `apps/web` preview (`5175`) across the 4 existing core E2E specs (`testIgnore: ['**/copilot.spec.ts']`).
  - `docs/TS_VS_SPRING_COMPARISON.md`: clickable 1:1 file mapping & side-by-side pattern comparison (Fastify vs Spring MVC, Prisma vs JPA, Zod vs Bean Validation, Promise `UserLock` vs `ReentrantLock`, `ws` vs `TextWebSocketHandler`, `scrypt` vs `BCrypt`).

- [ ] **Step 1: Add launcher scripts, `playwright.spring.config.ts`, and root `package.json` scripts**

- `scripts/run-spring-server.mjs`: spawns `gradlew.bat bootRun` (or `./gradlew` on non-Windows) in `services/server-spring/` with `SPRING_PORT=8080` and forwards signals cleanly.
- `scripts/start-spring-e2e-server.mjs`: wipes `services/server-spring/data/e2e*`, builds `bootJar` if missing or stale (or runs built jar via `java -jar` for fast deterministic E2E startup under 10s), binds `SERVER_PORT=4002`, `SPRING_DATASOURCE_URL=jdbc:h2:file:./data/e2e;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;AUTO_SERVER=FALSE`, `MARKET_MODE=mock`, `MOCK_AUTO_TICK=false`, `ENABLE_TEST_CONTROLS=true`, `APP_ENV=test`, `CLIENT_ORIGIN=http://localhost:5175`, `JWT_SECRET=crypto-futures-sim-e2e-jwt-secret-key-32bytes`.
- `playwright.spring.config.ts`: mirrors `playwright.config.ts` with ports `4002`/`5175`, `testIgnore: ['**/copilot.spec.ts']`, `E2E_USE_BUILD` preview server, and strict TypeScript (no `any`).

- [ ] **Step 2: Run `npm run test:spring` and `npm run test:e2e:spring`**

Run: `npm run test:spring`
Expected: PASS (all JUnit 5 tests green)

Run: `npm run build` then `npm run test:e2e:spring`
Expected: ALL 4 existing core Playwright E2E specs (`auth.spec.ts`, `trading-flow.spec.ts`, `deterministic-events.spec.ts`, `portfolio-leaderboard.spec.ts`) PASS with 0 failures against the Spring Boot backend! Fix any parity discrepancies surfaced by E2E (writing a reproducing JUnit test first per `GEMINI.md` bugfix rule).

- [ ] **Step 3: Write `docs/TS_VS_SPRING_COMPARISON.md` and sync `README.md` / `TESTING.md`**

Include clickable file links to real TS and Spring files, architecture comparison tables, concurrency/transaction comparison, and instructions for switching `npm run dev` ↔ `npm run dev:spring`.

- [ ] **Step 4: Run full TS regression gate (`npm run test:regression`)**

Run: `npm run test:regression`
Expected: ALL 7 existing gates (Guardrail Audit, Prisma Generate, ESLint, Typecheck, Build, Vitest+Coverage, TS Playwright E2E) PASS with 0 errors and a fresh regression receipt saved.

- [ ] **Step 5: Commit**

```bash
git add package.json playwright.spring.config.ts scripts/run-spring-server.mjs scripts/start-spring-e2e-server.mjs docs/TS_VS_SPRING_COMPARISON.md README.md TESTING.md
git commit -m "feat(spring): add dev/e2e switching scripts, Playwright parity gate and TS-vs-Spring comparison guide"
```

---

## Self-Review Checklist Results

- **Spec coverage:** Every section of `2026-12-20-spring-boot-core-backend-design.md` (§1–§13) maps cleanly to Tasks 1–11 (including Gradle `dist/` output, `auth0 java-jwt`, explicit Spring Security matchers, Dual Binance WS, 7 JPA entities, 2-pass liquidation, funding settlement, `/ws` concurrency decorator, `503 COPILOT_UNAVAILABLE` stub, E2E cross-verification, and `TS_VS_SPRING_COMPARISON.md`).
- **Step scan & type consistency:** Every interface in `Produces` matches `Consumes` in downstream tasks (`AppProperties`, `ApiErrorCode`, `AppException`, `FuturesMath`, `EngineMapper`, `JwtService`, `MarketHub`, `UserLock`, `EngineNotifier`, `AccountQueryService`, `FillExecutor`, `LiquidationSettlementService`, `FundingSettlementService`, `LiquidationMonitor`, `FundingMonitor`, `TradingEngineService`).
- **Review Focus:** All 5 uncovered failure modes are explicitly pinned with assertions inside Tasks 1, 7, 8, 9, and 10.
- **Proportion:** Concise task-by-task plan (~380 lines) proportional to the spec (~255 lines), specifying signatures, exact spec values, and test assertions without writing full program transcripts.
