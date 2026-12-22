package com.cryptofuturessim.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.hamcrest.Matchers.containsString;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.options;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import com.cryptofuturessim.domain.entity.UserEntity;
import com.cryptofuturessim.domain.entity.UserSymbolPreferenceEntity;
import com.cryptofuturessim.domain.enums.LedgerType;
import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.repository.LedgerEntryRepository;
import com.cryptofuturessim.domain.repository.UserRepository;
import com.cryptofuturessim.domain.repository.UserSymbolPreferenceRepository;
import com.cryptofuturessim.dto.AuthDtos;
import com.cryptofuturessim.engine.AccountQueryService;
import com.cryptofuturessim.error.ApiErrorCode;
import com.cryptofuturessim.error.AppException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.Cookie;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.IntFunction;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.support.TransactionCallback;
import org.springframework.transaction.support.TransactionTemplate;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:authsecuritytest;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "JWT_SECRET=0123456789abcdef",
        "MARKET_MODE=mock",
        "ENABLE_TEST_CONTROLS=false"
})
@AutoConfigureMockMvc
class AuthSecurityIntegrationTest {

    private static final Pattern COOKIE_VALUE_PATTERN = Pattern.compile("cfs_token=([^;]+)");

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private UserSymbolPreferenceRepository preferenceRepository;

    @Autowired
    private LedgerEntryRepository ledgerEntryRepository;

    @Autowired
    private JwtService jwtService;

    @BeforeEach
    void cleanDb() {
        ledgerEntryRepository.deleteAll();
        preferenceRepository.deleteAll();
        userRepository.deleteAll();
    }

    @Test
    void registerCreatesUserPreferencesLedgerAndSetsAuthCookie() throws Exception {
        String payload = """
                {
                  "email": "  Alice@Test.com  ",
                  "password": "password123",
                  "nickname": "  앨리스_01  "
                }
                """;

        MvcResult result = mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(payload))
                .andExpect(status().isCreated())
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("cfs_token=")))
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("HttpOnly")))
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("SameSite=Lax")))
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("Path=/")))
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("Max-Age=604800")))
                .andExpect(jsonPath("$.user.email").value("alice@test.com"))
                .andExpect(jsonPath("$.user.nickname").value("앨리스_01"))
                .andExpect(jsonPath("$.user.resetCount").value(0))
                .andExpect(jsonPath("$.user.passwordHash").doesNotExist())
                .andExpect(jsonPath("$.account.walletBalance").value(10000.0))
                .andExpect(jsonPath("$.account.initialBalance").value(10000.0))
                .andExpect(jsonPath("$.account.availableBalance").value(10000.0))
                .andExpect(jsonPath("$.account.totalEquity").value(10000.0))
                .andReturn();

        String token = extractCookieToken(result.getResponse().getHeader(HttpHeaders.SET_COOKIE));
        assertThat(token).isNotBlank();

        JsonNode body = objectMapper.readTree(result.getResponse().getContentAsString());
        String userId = body.path("user").path("id").asText();
        assertThat(userId).isNotBlank();

        UserEntity savedUser = userRepository.findById(userId).orElseThrow();
        assertThat(savedUser.getEmail()).isEqualTo("alice@test.com");
        assertThat(savedUser.getNickname()).isEqualTo("앨리스_01");
        assertThat(savedUser.getPasswordHash()).startsWith("$2").isNotEqualTo("password123");

        List<UserSymbolPreferenceEntity> prefs = preferenceRepository.findByUserId(userId);
        assertThat(prefs).hasSize(3);
        assertThat(prefs)
                .extracting(UserSymbolPreferenceEntity::getSymbol)
                .containsExactlyInAnyOrder(SymbolCode.BTCUSDT, SymbolCode.ETHUSDT, SymbolCode.SOLUSDT);
        assertThat(prefs).allSatisfy(pref -> {
            assertThat(pref.getLeverage()).isEqualTo(10);
            assertThat(pref.getMarginMode()).isEqualTo(MarginMode.ISOLATED);
        });

        List<LedgerEntryEntity> ledgers = ledgerEntryRepository.findByUserIdOrderByCreatedAtAscIdAsc(userId);
        assertThat(ledgers).hasSize(1);
        LedgerEntryEntity seed = ledgers.get(0);
        assertThat(seed.getType()).isEqualTo(LedgerType.INITIAL_SEED);
        assertThat(seed.getAmount()).isEqualTo(10000.0);
        assertThat(seed.getBalanceAfter()).isEqualTo(10000.0);
        assertThat(seed.getSymbol()).isNull();
        assertThat(seed.getNote()).isEqualTo("신규 가입 초기 시드 지급 (10,000 USDT)");
    }

    @Test
    void registerRejectsDuplicateEmailCaseInsensitiveTrimmedAndDuplicateNickname() throws Exception {
        registerUser("alice@test.com", "password123", "alice_one");

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "email": "  ALICE@TEST.COM  ",
                                  "password": "password123",
                                  "nickname": "other_nick"
                                }
                                """))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.error.code").value("CONFLICT"))
                .andExpect(jsonPath("$.error.message").value("이미 사용 중인 이메일입니다."));

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "email": "bob@test.com",
                                  "password": "password123",
                                  "nickname": "  alice_one  "
                                }
                                """))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.error.code").value("CONFLICT"))
                .andExpect(jsonPath("$.error.message").value("이미 사용 중인 닉네임입니다."));
    }

    @Test
    void registerValidationRejectsInvalidEmailShortPasswordAndBadNickname() throws Exception {
        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "email": "not-an-email",
                                  "password": "password123",
                                  "nickname": "valid_nick"
                                }
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "email": "shortpw@test.com",
                                  "password": "12345",
                                  "nickname": "valid_nick"
                                }
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "email": "badnick@test.com",
                                  "password": "password123",
                                  "nickname": "bad!nick"
                                }
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "email": "shortnick@test.com",
                                  "password": "password123",
                                  "nickname": "  a  "
                                }
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));
    }

    @Test
    void loginValidReturns200WithCookieAndWrongCredentialsReturn401() throws Exception {
        registerUser("bob@test.com", "secret123", "bob_user");

        mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "email": "  BOB@Test.com  ",
                                  "password": "secret123"
                                }
                                """))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("cfs_token=")))
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("HttpOnly")))
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("SameSite=Lax")))
                .andExpect(jsonPath("$.user.email").value("bob@test.com"))
                .andExpect(jsonPath("$.account.walletBalance").value(10000.0));

        mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "email": "bob@test.com",
                                  "password": "wrong-password"
                                }
                                """))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error.code").value("UNAUTHORIZED"))
                .andExpect(jsonPath("$.error.message").value("이메일 또는 비밀번호가 올바르지 않습니다."));

        mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "email": "nobody@test.com",
                                  "password": "secret123"
                                }
                                """))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error.code").value("UNAUTHORIZED"))
                .andExpect(jsonPath("$.error.message").value("이메일 또는 비밀번호가 올바르지 않습니다."));
    }

    private List<Integer> loginConcurrently(int count, String email, IntFunction<String> password, String ip)
            throws Exception {
        CountDownLatch gate = new CountDownLatch(1);
        ExecutorService callers = Executors.newFixedThreadPool(count);
        try {
            List<Future<Integer>> results = new ArrayList<>(count);
            for (int i = 0; i < count; i++) {
                String body = "{\"email\":\"%s\",\"password\":\"%s\"}".formatted(email, password.apply(i));
                results.add(callers.submit(() -> {
                    gate.await();
                    return mockMvc.perform(post("/api/auth/login")
                                    .with(req -> {
                                        req.setRemoteAddr(ip);
                                        return req;
                                    })
                                    .contentType(MediaType.APPLICATION_JSON)
                                    .content(body))
                            .andReturn().getResponse().getStatus();
                }));
            }
            gate.countDown();
            List<Integer> statuses = new ArrayList<>(count);
            for (Future<Integer> result : results) {
                statuses.add(result.get(30, TimeUnit.SECONDS));
            }
            return statuses;
        } finally {
            callers.shutdownNow();
        }
    }

    @Test
    void concurrentWrongLoginsCannotExceedTheFailureLimit() throws Exception {
        List<Integer> statuses = loginConcurrently(50, "burst@test.com", i -> "wrong-" + i, "10.0.0.1");
        assertThat(statuses).filteredOn(status -> status == 401).hasSize(10);
        assertThat(statuses).filteredOn(status -> status == 429).hasSize(40);
    }

    @Test
    void concurrentCorrectLoginsAreNeverThrottled() throws Exception {
        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"many@test.com\",\"password\":\"password123\",\"nickname\":\"many\"}"))
                .andExpect(status().isCreated());
        // More than both the per-email (10) and per-IP (30) limits
        assertThat(loginConcurrently(40, "many@test.com", i -> "password123", "10.0.0.2")).containsOnly(200);
    }

    @Test
    void meWorksWithCookieAndBearerTokenAndRejectsMissingOrInvalidToken() throws Exception {
        String token = registerUser("carol@test.com", "secret123", "carol_user");

        mockMvc.perform(get("/api/auth/me")
                        .cookie(new Cookie("cfs_token", token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.user.email").value("carol@test.com"))
                .andExpect(jsonPath("$.account.walletBalance").value(10000.0));

        mockMvc.perform(get("/api/auth/me")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.user.email").value("carol@test.com"))
                .andExpect(jsonPath("$.account.availableBalance").value(10000.0));

        mockMvc.perform(get("/api/auth/me"))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentType("application/json;charset=UTF-8"))
                .andExpect(content().json("""
                        {"error":{"code":"UNAUTHORIZED","message":"인증이 필요합니다."}}
                        """, true));

        mockMvc.perform(get("/api/auth/me")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer invalid.jwt.token"))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentType("application/json;charset=UTF-8"))
                .andExpect(jsonPath("$.error.code").value("UNAUTHORIZED"))
                .andExpect(jsonPath("$.error.message").value("인증이 필요합니다."));

        // Bearer takes precedence over cookie: invalid Bearer + valid cookie must still be 401.
        mockMvc.perform(get("/api/auth/me")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer invalid.jwt.token")
                        .cookie(new Cookie("cfs_token", token)))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error.code").value("UNAUTHORIZED"))
                .andExpect(jsonPath("$.error.message").value("인증이 필요합니다."));
    }

    @Test
    void meForDeletedUserReturns401AndClearsCookie() throws Exception {
        String token = registerUser("dave@test.com", "secret123", "dave_user");
        userRepository.deleteAll();

        mockMvc.perform(get("/api/auth/me")
                        .cookie(new Cookie("cfs_token", token)))
                .andExpect(status().isUnauthorized())
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("cfs_token=")))
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("Max-Age=0")))
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("HttpOnly")))
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("SameSite=Lax")))
                .andExpect(jsonPath("$.error.code").value("UNAUTHORIZED"))
                .andExpect(jsonPath("$.error.message").value("유효하지 않은 사용자 세션입니다."));
    }

    @Test
    void logoutRequiresAuthAndClearsCookie() throws Exception {
        mockMvc.perform(post("/api/auth/logout"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error.code").value("UNAUTHORIZED"))
                .andExpect(jsonPath("$.error.message").value("인증이 필요합니다."));

        String token = registerUser("eve@test.com", "secret123", "eve_user");
        mockMvc.perform(post("/api/auth/logout")
                        .cookie(new Cookie("cfs_token", token)))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("cfs_token=")))
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("Max-Age=0")))
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("HttpOnly")))
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("SameSite=Lax")))
                .andExpect(content().json("""
                        {"ok":true}
                        """, true));
    }

    @Test
    void unauthenticatedUnknownAndDisabledTestEndpointsReturn404Not401() throws Exception {
        mockMvc.perform(get("/api/nonexistent-endpoint"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("NOT_FOUND"));

        mockMvc.perform(post("/api/test/price")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","price":90000}
                                """))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("NOT_FOUND"));
    }

    @Test
    void protectedRoutesReturn401WhenUnauthenticated() throws Exception {
        mockMvc.perform(get("/api/account"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error.code").value("UNAUTHORIZED"));

        mockMvc.perform(get("/api/orders"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error.code").value("UNAUTHORIZED"));

        mockMvc.perform(post("/api/orders")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error.code").value("UNAUTHORIZED"));

        mockMvc.perform(get("/api/positions"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error.code").value("UNAUTHORIZED"));

        mockMvc.perform(get("/api/trades"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error.code").value("UNAUTHORIZED"));
    }

    @Test
    void corsPreflightAllowsConfiguredClientOriginWithCredentials() throws Exception {
        mockMvc.perform(options("/api/auth/me")
                        .header(HttpHeaders.ORIGIN, "http://localhost:5173")
                        .header(HttpHeaders.ACCESS_CONTROL_REQUEST_METHOD, "GET"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, "http://localhost:5173"))
                .andExpect(header().string(HttpHeaders.ACCESS_CONTROL_ALLOW_CREDENTIALS, "true"));
    }

    @Test
    void jwtServiceHeaderExtractionAndVerificationFollowPrecedenceAndBoundary() {
        String signed = jwtService.sign("user-123");
        assertThat(jwtService.verify(signed)).contains("user-123");
        assertThat(jwtService.verify("tampered.token.value")).isEmpty();
        assertThat(jwtService.verify("   ")).isEmpty();

        assertThat(jwtService.extractTokenFromHeaders("bearer  from-header  ", "cfs_token=from-cookie"))
                .contains("from-header");
        assertThat(jwtService.extractTokenFromHeaders("Bearer   ", "foo=bar; cfs_token=from-cookie; baz=1"))
                .contains("from-cookie");
        assertThat(jwtService.extractTokenFromHeaders(null, "other=1; another=2"))
                .isEmpty();
        assertThat(jwtService.extractTokenFromHeaders(null, "cfs_token="))
                .isEmpty();
    }

    @Test
    @SuppressWarnings("unchecked")
    void registerHandlesConcurrentDataIntegrityViolationAs409Conflict() {
        UserRepository mockUsers = mock(UserRepository.class);
        UserSymbolPreferenceRepository mockPrefs = mock(UserSymbolPreferenceRepository.class);
        LedgerEntryRepository mockLedgers = mock(LedgerEntryRepository.class);
        PasswordService mockPasswords = mock(PasswordService.class);
        TransactionTemplate mockTx = mock(TransactionTemplate.class);
        AccountQueryService mockAccountQueryService = mock(AccountQueryService.class);

        when(mockUsers.findFirstByEmailOrNickname("race@test.com", "race_user")).thenReturn(Optional.empty());
        when(mockPasswords.hash("password123")).thenReturn("$2a$10$dummy");
        when(mockTx.execute(any(TransactionCallback.class)))
                .thenThrow(new DataIntegrityViolationException("unique violation"));

        AuthController controller = new AuthController(
                mockUsers, mockPrefs, mockLedgers, mockPasswords, jwtService, mockTx, mockAccountQueryService
        );
        AuthDtos.RegisterRequest request = new AuthDtos.RegisterRequest(
                "  RACE@TEST.COM  ", "password123", "  race_user  "
        );

        assertThatThrownBy(() -> controller.register(request, new MockHttpServletRequest()))
                .isInstanceOf(AppException.class)
                .satisfies(ex -> {
                    AppException appEx = (AppException) ex;
                    assertThat(appEx.getStatusCode()).isEqualTo(409);
                    assertThat(appEx.getCode()).isEqualTo(ApiErrorCode.CONFLICT);
                    assertThat(appEx.getMessage()).isEqualTo("이미 사용 중인 이메일 또는 닉네임입니다.");
                });
    }

    private String registerUser(String email, String password, String nickname) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(new RegisterPayload(email, password, nickname))))
                .andExpect(status().isCreated())
                .andReturn();
        return extractCookieToken(result.getResponse().getHeader(HttpHeaders.SET_COOKIE));
    }

    private static String extractCookieToken(String setCookieHeader) {
        assertThat(setCookieHeader).isNotNull();
        Matcher matcher = COOKIE_VALUE_PATTERN.matcher(setCookieHeader);
        assertThat(matcher.find()).as("Set-Cookie should contain cfs_token value").isTrue();
        return matcher.group(1);
    }

    private record RegisterPayload(String email, String password, String nickname) {
    }
}
