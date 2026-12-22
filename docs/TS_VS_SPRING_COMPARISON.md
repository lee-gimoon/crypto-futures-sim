# CryptoFutures Sim — TypeScript(Fastify) vs Spring Boot(Java 21) 1:1 비교 가이드

> 이 문서는 동일한 **CryptoFutures Sim** 거래소 코어 도메인을 구현한 기존 TypeScript 백엔드([`apps/server`](../apps/server))와 신규 Spring Boot 3.4 (Java 21) 백엔드([`services/server-spring`](../services/server-spring))를 나란히 비교하기 위한 기준 가이드입니다.  
> 두 백엔드는 `apps/web` 프론트엔드 코드를 한 줄도 수정하지 않고 프록시 타깃(`VITE_API_TARGET` / `VITE_WS_TARGET`) 전환만으로 동일한 REST·WebSocket·쿠키/JWT·에러 계약을 제공합니다.

---

## 1. 빠른 실행 및 백엔드 전환

| 실행 목적 | TypeScript (`apps/server`, 포트 `4000`) | Spring Boot (`services/server-spring`, 포트 `8080`) |
|---|---|---|
| **개발 서버 (`MARKET_MODE=auto`)** | `npm run dev` | `npm run dev:spring` |
| **프로덕션 빌드** | `npm run build` | `npm run build:spring` |
| **단위 · 통합 테스트** | `npm test` (Vitest) | `npm run test:spring` (JUnit 5) |
| **Playwright 코어 E2E 검증** | `npm run test:e2e` (포트 `4001` / `5174`, 코파일럿 포함) | `npm run test:e2e:spring` (포트 `4002` / `5175`, 코어 4종) |

- **포트·DB 완전 분리**:
  - TypeScript 개발 서버는 포트 `4000` + SQLite([`apps/server/prisma/dev.db`](../apps/server/prisma))를 사용합니다.
  - Spring Boot 개발 서버는 포트 `8080` + H2 파일 DB(`services/server-spring/data/dev.mv.db`)를 사용합니다.
  - Spring의 [`DotenvEnvironmentPostProcessor.java`](../services/server-spring/src/main/java/com/cryptofuturessim/config/DotenvEnvironmentPostProcessor.java)는 루트 `.env`에서 `JWT_SECRET`, `MARKET_MODE`, `MOCK_AUTO_TICK`, `ENABLE_TEST_CONTROLS`, `CLIENT_ORIGIN`, `TRUST_PROXY`, `NODE_ENV`만 허용 목록으로 읽어 재사용하며, **루트 `.env`의 `PORT`와 `DATABASE_URL`은 의도적으로 무시**해 TS와 충돌을 방지합니다.
  - Windows에서 `JAVA_HOME`이 전역 환경 변수로 잡혀 있지 않아도 [`scripts/run-spring-server.mjs`](../scripts/run-spring-server.mjs)와 [`scripts/start-spring-e2e-server.mjs`](../scripts/start-spring-e2e-server.mjs)가 `C:\Program Files\Java\jdk-21.0.10`을 자동 감지합니다.
- **Phase 1 범위 안내**: 거래소 코어(인증 · 시세 · 주문/체결 · 2패스 강제청산 · 펀딩비 · 포트폴리오 · 리더보드 · `/ws` · `/api/test/**`)가 1:1 구현되어 있으며, AI 트레이딩 코파일럿(`/api/copilot/**`)은 Phase 1에서 [`CopilotStubController.java`](../services/server-spring/src/main/java/com/cryptofuturessim/controller/CopilotStubController.java)가 `503 COPILOT_UNAVAILABLE`을 반환합니다(Phase 2 확장 예정).

---

## 2. 아키텍처 · 기술 스택 비교표

| 관심사 | TypeScript (`apps/server` + `packages/shared`) | Spring Boot (`services/server-spring`) | 핵심 설계 차이 |
|---|---|---|---|
| **웹 프레임워크** | Fastify 5 (`src/app.ts`) | Spring Boot 3.4.5 + Spring MVC | 이벤트 루프 기반 플러그인/라우트 vs 서블릿 필터 체인 + `@RestController` |
| **ORM / 데이터 접근** | Prisma 6 + SQLite | Spring Data JPA (Hibernate 6) + H2 | `schema.prisma` 코드 생성 클라이언트 vs `@Entity` + `JpaRepository` 인터페이스 |
| **DTO & 입력 검증** | TypeScript 인터페이스 + Zod (`packages/shared/src/schemas.ts`) | Java 21 `record` + Bean Validation (`@Valid`) + 서비스 도메인 검증 | 단일 스키마 파싱/변환 vs 역직렬화 + 애너테이션 제약 검증 |
| **공통 에러 처리** | `AppError` + Fastify `setErrorHandler` | `AppException` + `@RestControllerAdvice` (`GlobalExceptionHandler`) | 동일한 `{ error: { code, message, details? } }` JSON 계약 |
| **비밀번호 해싱** | Node `crypto.scryptSync` + 랜덤 솔트 + `timingSafeEqual` | Spring Security `BCryptPasswordEncoder` | 독립 DB이므로 각 생태계 표준 해시 채택 |
| **JWT & 쿠키 인증** | `@fastify/jwt` + `cfs_token` HttpOnly 쿠키 | `com.auth0:java-jwt` (HS256) + `JwtAuthFilter` (`OncePerRequestFilter`) | `jjwt`의 32바이트 강제 예외를 피해 TS의 16자 최소 규칙과 100% 호환 |
| **권한 보호 경계** | 라우트별 `preHandler: [requireAuth]` | `SecurityFilterChain`에서 보호 경로만 `.authenticated()` 명시 | 미매칭 경로·비활성 `/api/test/**`가 `401`이 아닌 `404 NOT_FOUND`를 반환하도록 일치 |
| **유저 동시성 락** | `Map<userId, Promise<void>>` 체인 (`UserLock`) | `ConcurrentHashMap<String, LockEntry>` + 공정 `ReentrantLock(true)` + `refCount` | 단일 스레드 비동기 직렬화 vs 멀티스레드 블로킹 락 (대기 0 시 맵 정리) |
| **트랜잭션 경계** | `userLock.withLock(id, () => prisma.$transaction(...))` | `userLock.withLock(id, () => txTemplate.execute(...))` | `@Transactional` 프록시 대신 **락 내부**에서 `TransactionTemplate`으로 커밋 후 락 해제 |
| **실시간 WebSocket** | `@fastify/websocket` (`ws` EventEmitter) | `TextWebSocketHandler` + `ConcurrentWebSocketSessionDecorator` | 멀티스레드 동시 송신 예외 방지를 위해 세션 데코레이터 래핑 |
| **외부 시세 연동** | `ws` + `fetch` Dual WS (`/market/stream`, `/public/stream`) | Java 21 `java.net.http.HttpClient` Dual WS + REST | 외부 HTTP/WS 라이브러리 추가 없이 JDK 표준 클라이언트로 구현 |
| **코드 스타일 / 보일러플레이트** | TS strict (`any` 금지) | Java 21 `record` + 명시적 getter/setter (**Lombok 미사용**) | 바이트코드 생성 마법 없이 나란히 읽을 때 내부 동작을 100% 투명하게 노출 |

---

## 3. 모듈 · 파일 1:1 매핑표

| 영역 | TypeScript 파일 | Spring Boot 파일 |
|---|---|---|
| **부트스트랩 / 설정** | [`apps/server/src/app.ts`](../apps/server/src/app.ts), [`apps/server/src/index.ts`](../apps/server/src/index.ts) | [`CryptoFuturesSpringApplication.java`](../services/server-spring/src/main/java/com/cryptofuturessim/CryptoFuturesSpringApplication.java), [`application.yml`](../services/server-spring/src/main/resources/application.yml) |
| **환경 변수 로드 · 검증** | [`apps/server/src/config.ts`](../apps/server/src/config.ts) | [`DotenvEnvironmentPostProcessor.java`](../services/server-spring/src/main/java/com/cryptofuturessim/config/DotenvEnvironmentPostProcessor.java), [`AppProperties.java`](../services/server-spring/src/main/java/com/cryptofuturessim/config/AppProperties.java) |
| **CORS · JSON · Security · WS 설정** | [`apps/server/src/app.ts`](../apps/server/src/app.ts) | [`CorsConfig.java`](../services/server-spring/src/main/java/com/cryptofuturessim/config/CorsConfig.java), [`JacksonConfig.java`](../services/server-spring/src/main/java/com/cryptofuturessim/config/JacksonConfig.java), [`SecurityConfig.java`](../services/server-spring/src/main/java/com/cryptofuturessim/config/SecurityConfig.java), [`WebMvcConvertersConfig.java`](../services/server-spring/src/main/java/com/cryptofuturessim/config/WebMvcConvertersConfig.java), [`WebSocketConfig.java`](../services/server-spring/src/main/java/com/cryptofuturessim/config/WebSocketConfig.java) |
| **공통 에러** | [`apps/server/src/errors.ts`](../apps/server/src/errors.ts) | [`AppException.java`](../services/server-spring/src/main/java/com/cryptofuturessim/error/AppException.java), [`ApiErrorCode.java`](../services/server-spring/src/main/java/com/cryptofuturessim/error/ApiErrorCode.java), [`ApiErrorBody.java`](../services/server-spring/src/main/java/com/cryptofuturessim/error/ApiErrorBody.java), [`ApiErrorResponse.java`](../services/server-spring/src/main/java/com/cryptofuturessim/error/ApiErrorResponse.java), [`GlobalExceptionHandler.java`](../services/server-spring/src/main/java/com/cryptofuturessim/error/GlobalExceptionHandler.java) |
| **상수 · 선물 수학** | [`packages/shared/src/constants.ts`](../packages/shared/src/constants.ts), [`packages/shared/src/futures-math.ts`](../packages/shared/src/futures-math.ts) | [`TradingConstants.java`](../services/server-spring/src/main/java/com/cryptofuturessim/math/TradingConstants.java), [`SymbolSpec.java`](../services/server-spring/src/main/java/com/cryptofuturessim/math/SymbolSpec.java), [`MathTypes.java`](../services/server-spring/src/main/java/com/cryptofuturessim/math/MathTypes.java), [`FuturesMath.java`](../services/server-spring/src/main/java/com/cryptofuturessim/math/FuturesMath.java) |
| **DTO 계약** | [`packages/shared/src/api.ts`](../packages/shared/src/api.ts), [`packages/shared/src/schemas.ts`](../packages/shared/src/schemas.ts) | [`dto/*Dtos.java`](../services/server-spring/src/main/java/com/cryptofuturessim/dto) (`AuthDtos`, `MarketDtos`, `AccountDtos`, `OrderDtos`, `PositionDtos`, `LeaderboardDtos`, `TestControlDtos`, `WsDtos`) |
| **DB 스키마 · 엔티티** | [`apps/server/prisma/schema.prisma`](../apps/server/prisma/schema.prisma) | [`domain/entity/*Entity.java`](../services/server-spring/src/main/java/com/cryptofuturessim/domain/entity) (`User`, `UserSymbolPreference`, `Position`, `Order`, `Trade`, `LedgerEntry`, `FundingPayment`) |
| **DB 레포지토리** | [`apps/server/src/db/prisma.ts`](../apps/server/src/db/prisma.ts) | [`domain/repository/*Repository.java`](../services/server-spring/src/main/java/com/cryptofuturessim/domain/repository) (`TradeRepository` Native SQL 리더보드 집계 포함) |
| **비밀번호 · JWT · 인증 라우트** | [`password.ts`](../apps/server/src/auth/password.ts), [`jwt.ts`](../apps/server/src/auth/jwt.ts), [`auth/routes.ts`](../apps/server/src/auth/routes.ts) | [`PasswordService.java`](../services/server-spring/src/main/java/com/cryptofuturessim/auth/PasswordService.java), [`JwtService.java`](../services/server-spring/src/main/java/com/cryptofuturessim/auth/JwtService.java), [`JwtAuthFilter.java`](../services/server-spring/src/main/java/com/cryptofuturessim/auth/JwtAuthFilter.java), [`AuthController.java`](../services/server-spring/src/main/java/com/cryptofuturessim/auth/AuthController.java) |
| **시세 허브 · 피드** | [`market-hub.ts`](../apps/server/src/market/market-hub.ts), [`binance-feed.ts`](../apps/server/src/market/binance-feed.ts), [`mock-feed.ts`](../apps/server/src/market/mock-feed.ts) | [`MarketHub.java`](../services/server-spring/src/main/java/com/cryptofuturessim/market/MarketHub.java), [`BinanceFeed.java`](../services/server-spring/src/main/java/com/cryptofuturessim/market/BinanceFeed.java), [`MockMarketFeed.java`](../services/server-spring/src/main/java/com/cryptofuturessim/market/MockMarketFeed.java) |
| **유저 직렬화 락** | [`user-lock.ts`](../apps/server/src/engine/user-lock.ts) | [`UserLock.java`](../services/server-spring/src/main/java/com/cryptofuturessim/engine/UserLock.java) |
| **거래 · 체결 · 매퍼** | [`trading-engine.ts`](../apps/server/src/engine/trading-engine.ts), [`fill-executor.ts`](../apps/server/src/engine/fill-executor.ts), [`mappers.ts`](../apps/server/src/engine/mappers.ts) | [`TradingEngineService.java`](../services/server-spring/src/main/java/com/cryptofuturessim/engine/TradingEngineService.java), [`FillExecutor.java`](../services/server-spring/src/main/java/com/cryptofuturessim/engine/FillExecutor.java), [`EngineMapper.java`](../services/server-spring/src/main/java/com/cryptofuturessim/engine/EngineMapper.java) |
| **강제청산 · 펀딩 · 감시 루프** | [`liquidation-settlement.ts`](../apps/server/src/engine/liquidation-settlement.ts), [`liquidation-monitor.ts`](../apps/server/src/engine/liquidation-monitor.ts), [`funding-settlement.ts`](../apps/server/src/engine/funding-settlement.ts), [`funding-monitor.ts`](../apps/server/src/engine/funding-monitor.ts) | [`LiquidationSettlementService.java`](../services/server-spring/src/main/java/com/cryptofuturessim/engine/LiquidationSettlementService.java), [`LiquidationMonitor.java`](../services/server-spring/src/main/java/com/cryptofuturessim/engine/LiquidationMonitor.java), [`FundingSettlementService.java`](../services/server-spring/src/main/java/com/cryptofuturessim/engine/FundingSettlementService.java), [`FundingMonitor.java`](../services/server-spring/src/main/java/com/cryptofuturessim/engine/FundingMonitor.java) |
| **계좌 · 리더보드 집계** | [`account-queries.ts`](../apps/server/src/engine/account-queries.ts) | [`AccountQueryService.java`](../services/server-spring/src/main/java/com/cryptofuturessim/engine/AccountQueryService.java) |
| **REST 컨트롤러** | [`routes/market.ts`](../apps/server/src/routes/market.ts), [`routes/account.ts`](../apps/server/src/routes/account.ts), [`routes/orders.ts`](../apps/server/src/routes/orders.ts), [`routes/positions.ts`](../apps/server/src/routes/positions.ts), [`routes/leaderboard.ts`](../apps/server/src/routes/leaderboard.ts), [`routes/test-controls.ts`](../apps/server/src/routes/test-controls.ts) | [`HealthController.java`](../services/server-spring/src/main/java/com/cryptofuturessim/controller/HealthController.java), [`MarketController.java`](../services/server-spring/src/main/java/com/cryptofuturessim/controller/MarketController.java), [`AccountController.java`](../services/server-spring/src/main/java/com/cryptofuturessim/controller/AccountController.java), [`OrderController.java`](../services/server-spring/src/main/java/com/cryptofuturessim/controller/OrderController.java), [`PositionController.java`](../services/server-spring/src/main/java/com/cryptofuturessim/controller/PositionController.java), [`LeaderboardController.java`](../services/server-spring/src/main/java/com/cryptofuturessim/controller/LeaderboardController.java), [`TestControlController.java`](../services/server-spring/src/main/java/com/cryptofuturessim/controller/TestControlController.java), [`CopilotStubController.java`](../services/server-spring/src/main/java/com/cryptofuturessim/controller/CopilotStubController.java) |
| **WebSocket `/ws`** | [`apps/server/src/ws/ws-server.ts`](../apps/server/src/ws/ws-server.ts) | [`WsAuthHandshakeInterceptor.java`](../services/server-spring/src/main/java/com/cryptofuturessim/ws/WsAuthHandshakeInterceptor.java), [`TradingWebSocketHandler.java`](../services/server-spring/src/main/java/com/cryptofuturessim/ws/TradingWebSocketHandler.java) |

---

## 4. 핵심 코드 패턴 나란히 비교

### 4.1 유저 직렬화 락 (`UserLock`) — Promise 체인 vs 공정 `ReentrantLock`

Node.js는 단일 스레드 이벤트 루프이므로 `await` 지점 간 인터리빙만 막으면 되고, JVM은 진짜 OS 스레드들이 동시에 실행되므로 상호 배제 락과 참조 카운트 정리가 필요합니다.

**TypeScript ([`apps/server/src/engine/user-lock.ts`](../apps/server/src/engine/user-lock.ts))**
```ts
export class UserLock {
  private readonly tails = new Map<string, Promise<void>>();

  async withLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(userId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tails.set(userId, current);

    try {
      await prev;
      return await fn();
    } finally {
      release();
      if (this.tails.get(userId) === current) {
        this.tails.delete(userId);
      }
    }
  }
}
```

**Spring Boot ([`UserLock.java`](../services/server-spring/src/main/java/com/cryptofuturessim/engine/UserLock.java))**
```java
@Component
public class UserLock {
    private static final class LockEntry {
        final ReentrantLock lock = new ReentrantLock(true);
        final AtomicInteger refCount = new AtomicInteger(0);
    }

    private final ConcurrentHashMap<String, LockEntry> locks = new ConcurrentHashMap<>();

    public <T> T withLock(String userId, Supplier<T> action) {
        LockEntry entry = locks.compute(userId, (key, existing) -> {
            LockEntry target = existing != null ? existing : new LockEntry();
            target.refCount.incrementAndGet();
            return target;
        });
        entry.lock.lock();
        try {
            return action.get();
        } finally {
            entry.lock.unlock();
            locks.compute(userId, (key, existing) -> {
                if (existing == entry && existing.refCount.decrementAndGet() == 0) {
                    return null;
                }
                return existing;
            });
        }
    }
}
```

### 4.2 트랜잭션 경계 — 왜 `@Transactional` 대신 `TransactionTemplate`인가?

Spring에서 메서드에 `@Transactional`을 붙이고 그 안에서 `userLock.withLock(...)`을 호출하면, **락이 풀린 뒤 프록시가 트랜잭션을 커밋**하므로 다음 스레드가 커밋 전 데이터를 읽어 레이스 컨디션이 발생합니다. 따라서 Spring 백엔드도 TS와 똑같이 **락을 먼저 잡은 뒤 그 안에서 트랜잭션을 시작·커밋하고, 커밋 완료 후 WebSocket 알림을 발행**합니다.

```text
userLock.withLock(userId) {
    result = txTemplate.execute {
        // 1. DB 조회 · 검증 · 주문/포지션/잔고/원장 갱신
        // 2. 커밋 직전 AccountSnapshot 계산
    }
    // 3. DB 커밋 완료 후 ACCOUNT_UPDATE / USER_EVENT 발행
}
```

### 4.3 비밀번호 해싱 — `scryptSync` vs `BCryptPasswordEncoder`

**TypeScript ([`apps/server/src/auth/password.ts`](../apps/server/src/auth/password.ts))**
```ts
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}
```

**Spring Boot ([`PasswordService.java`](../services/server-spring/src/main/java/com/cryptofuturessim/auth/PasswordService.java))**
```java
@Service
public class PasswordService {
    private final BCryptPasswordEncoder encoder = new BCryptPasswordEncoder();

    public String hash(String raw) {
        return encoder.encode(raw);
    }

    public boolean matches(String raw, String encoded) {
        return raw != null && encoded != null && !encoded.isBlank() && encoder.matches(raw, encoded);
    }
}
```

### 4.4 인증 필터와 `404` 계약 일치 (`SecurityConfig`)

Fastify에서는 라우트별 `preHandler: [requireAuth]`를 거치므로 미인증 사용자가 존재하지 않는 `/api/unknown`이나 비활성 `/api/test/price`를 호출해도 `404 NOT_FOUND`를 반환합니다. Spring Security에서 `/api/**` 전체를 `.authenticated()`로 묶으면 `DispatcherServlet` 진입 전에 `401`이 반환되므로, [`SecurityConfig.java`](../services/server-spring/src/main/java/com/cryptofuturessim/config/SecurityConfig.java)에서 보호 경로만 명시적으로 선언하고 나머지는 `.anyRequest().permitAll()`로 통과시킵니다.

```java
.authorizeHttpRequests(auth -> auth
        .requestMatchers(
                "/api/auth/logout",
                "/api/auth/me",
                "/api/account/**",
                "/api/orders",
                "/api/orders/**",
                "/api/positions",
                "/api/positions/**",
                "/api/trades"
        ).authenticated()
        .anyRequest().permitAll()
)
```

### 4.5 환경 변수 검증 — Zod vs `InitializingBean`

- TypeScript([`config.ts`](../apps/server/src/config.ts))는 `zod` 스키마로 `PORT`, `JWT_SECRET`(16자 이상 · 금지 플레이스홀더 차단), `MARKET_MODE`를 한 번에 파싱합니다.
- Spring Boot([`AppProperties.java`](../services/server-spring/src/main/java/com/cryptofuturessim/config/AppProperties.java))는 `@ConfigurationProperties(prefix = "app")` 바인딩 후 `InitializingBean.afterPropertiesSet()`에서 동일한 규칙과 한국어 에러 메시지로 기동 시 즉시 검증합니다.

### 4.6 리더보드 집계 — `prisma.$queryRaw` vs Native `@Query`

[`TradeRepository.java`](../services/server-spring/src/main/java/com/cryptofuturessim/domain/repository/TradeRepository.java)의 `aggregateLeaderboardTrades()`는 H2(`MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE`)에서 계좌 리셋 경계(`u.last_reset_at IS NULL OR t.created_at > u.last_reset_at`)를 반영해 유저별 실현손익·총 체결 수·청산 체결 수·승리 횟수를 한 번의 SQL로 집계합니다.

---

## 5. E2E 교차 검증 구조 (`playwright.spring.config.ts`)

| 항목 | TS E2E (`playwright.config.ts`) | Spring E2E (`playwright.spring.config.ts`) |
|---|---|---|
| **백엔드 서버 / 포트** | `scripts/start-e2e-server.mjs` (`4001`) | [`scripts/start-spring-e2e-server.mjs`](../scripts/start-spring-e2e-server.mjs) (`4002`) |
| **DB 초기화** | `apps/server/prisma/e2e.db*` 삭제 후 `prisma db push` | `services/server-spring/data/e2e*` 삭제 후 H2 파일 DB 재생성 |
| **프론트엔드 서버 / 포트** | `apps/web` (`5174`) | `apps/web` (`5175`, 기본 `vite preview` — `pretest:e2e:spring`이 `shared`·`web`을 자동 빌드하며 `E2E_USE_BUILD=false` 시 `dev`) |
| **테스트 스펙** | 코어 4종 + `copilot.spec.ts` (5개 스펙) | 코어 4종 (`auth`, `trading-flow`, `deterministic-events`, `portfolio-leaderboard`) — `testIgnore: ['**/copilot.spec.ts']` |
| **산출물 분리** | `test-results/` · `playwright-report/` | `test-results/spring/` · `playwright-report/spring/` |

> Gradle 빌드 출력 경로는 [`services/server-spring/build.gradle`](../services/server-spring/build.gradle)에서 `layout.buildDirectory = layout.projectDirectory.dir("dist")`로 지정해, 보호 하네스 파일([`eslint.config.mjs`](../eslint.config.mjs)) 수정 없이 기존 `**/dist/**` 무시 규칙을 그대로 재사용합니다.
