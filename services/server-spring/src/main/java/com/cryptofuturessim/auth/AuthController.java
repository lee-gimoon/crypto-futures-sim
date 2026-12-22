package com.cryptofuturessim.auth;

import com.cryptofuturessim.config.AppProperties;
import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import com.cryptofuturessim.domain.entity.UserEntity;
import com.cryptofuturessim.domain.entity.UserSymbolPreferenceEntity;
import com.cryptofuturessim.domain.enums.LedgerType;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.repository.LedgerEntryRepository;
import com.cryptofuturessim.domain.repository.UserRepository;
import com.cryptofuturessim.domain.repository.UserSymbolPreferenceRepository;
import com.cryptofuturessim.dto.AuthDtos;
import com.cryptofuturessim.engine.AccountQueryService;
import com.cryptofuturessim.engine.EngineMapper;
import com.cryptofuturessim.error.ApiErrorCode;
import com.cryptofuturessim.error.AppException;
import com.cryptofuturessim.math.TradingConstants;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/auth")
public class AuthController {

    private static final String INITIAL_SEED_NOTE = "신규 가입 초기 시드 지급 (10,000 USDT)";

    private final UserRepository userRepository;
    private final UserSymbolPreferenceRepository preferenceRepository;
    private final LedgerEntryRepository ledgerEntryRepository;
    private final PasswordService passwordService;
    private final JwtService jwtService;
    private final TransactionTemplate transactionTemplate;
    private final AccountQueryService accountQueryService;
    private final AuthAttemptLimiter attemptLimiter;
    private final ClientRequestResolver clientRequests;

    public AuthController(
            UserRepository userRepository,
            UserSymbolPreferenceRepository preferenceRepository,
            LedgerEntryRepository ledgerEntryRepository,
            PasswordService passwordService,
            JwtService jwtService,
            TransactionTemplate transactionTemplate,
            AccountQueryService accountQueryService
    ) {
        this(userRepository, preferenceRepository, ledgerEntryRepository, passwordService, jwtService,
                transactionTemplate, accountQueryService, new AuthAttemptLimiter(),
                new ClientRequestResolver(new AppProperties()));
    }

    @Autowired
    public AuthController(
            UserRepository userRepository,
            UserSymbolPreferenceRepository preferenceRepository,
            LedgerEntryRepository ledgerEntryRepository,
            PasswordService passwordService,
            JwtService jwtService,
            TransactionTemplate transactionTemplate,
            AccountQueryService accountQueryService,
            AuthAttemptLimiter attemptLimiter,
            ClientRequestResolver clientRequests
    ) {
        this.clientRequests = clientRequests;
        this.attemptLimiter = attemptLimiter;
        this.userRepository = userRepository;
        this.preferenceRepository = preferenceRepository;
        this.ledgerEntryRepository = ledgerEntryRepository;
        this.passwordService = passwordService;
        this.jwtService = jwtService;
        this.transactionTemplate = transactionTemplate;
        this.accountQueryService = accountQueryService;
    }

    @PostMapping("/register")
    public ResponseEntity<AuthDtos.AuthResponse> register(
            @Valid @RequestBody AuthDtos.RegisterRequest input,
            HttpServletRequest request
    ) {
        String ipKey = clientRequests.clientIp(request);
        long registerRetry = attemptLimiter.registrationsByIp().tryRecord(ipKey);
        if (registerRetry > 0) {
            throw rateLimited(registerRetry, "회원가입");
        }

        Optional<UserEntity> existing = userRepository.findFirstByEmailOrNickname(input.email(), input.nickname());
        if (existing.isPresent()) {
            if (input.email().equals(existing.get().getEmail())) {
                throw new AppException(409, ApiErrorCode.CONFLICT, "이미 사용 중인 이메일입니다.");
            }
            if (input.nickname().equals(existing.get().getNickname())) {
                throw new AppException(409, ApiErrorCode.CONFLICT, "이미 사용 중인 닉네임입니다.");
            }
        }

        String passwordHash = passwordService.hash(input.password());

        UserEntity createdUser;
        try {
            createdUser = transactionTemplate.execute(status -> {
                UserEntity user = new UserEntity();
                user.setId(EngineMapper.nextId());
                user.setEmail(input.email());
                user.setNickname(input.nickname());
                user.setPasswordHash(passwordHash);
                user.setWalletBalance(TradingConstants.INITIAL_BALANCE_USDT);
                user.setInitialBalance(TradingConstants.INITIAL_BALANCE_USDT);
                UserEntity saved = userRepository.saveAndFlush(user);

                List<UserSymbolPreferenceEntity> prefs = new ArrayList<>(SymbolCode.values().length);
                for (SymbolCode symbol : SymbolCode.values()) {
                    UserSymbolPreferenceEntity pref = new UserSymbolPreferenceEntity();
                    pref.setId(EngineMapper.nextId());
                    pref.setUserId(saved.getId());
                    pref.setSymbol(symbol);
                    pref.setLeverage(TradingConstants.DEFAULT_LEVERAGE);
                    pref.setMarginMode(TradingConstants.DEFAULT_MARGIN_MODE);
                    prefs.add(pref);
                }
                preferenceRepository.saveAll(prefs);

                LedgerEntryEntity seed = new LedgerEntryEntity();
                seed.setId(EngineMapper.nextId());
                seed.setUserId(saved.getId());
                seed.setType(LedgerType.INITIAL_SEED);
                seed.setAmount(TradingConstants.INITIAL_BALANCE_USDT);
                seed.setBalanceAfter(TradingConstants.INITIAL_BALANCE_USDT);
                seed.setSymbol(null);
                seed.setNote(INITIAL_SEED_NOTE);
                ledgerEntryRepository.save(seed);

                return saved;
            });
        } catch (DataIntegrityViolationException ex) {
            throw new AppException(409, ApiErrorCode.CONFLICT, "이미 사용 중인 이메일 또는 닉네임입니다.");
        }

        if (createdUser == null) {
            throw new AppException(500, ApiErrorCode.INTERNAL_ERROR, "서버 내부 오류가 발생했습니다.");
        }

        String token = jwtService.sign(createdUser.getId());
        ResponseCookie cookie = jwtService.buildAuthCookie(token, clientRequests.isSecure(request));
        AuthDtos.AuthResponse body = new AuthDtos.AuthResponse(
                EngineMapper.toUserDto(createdUser),
                accountQueryService.buildUserSnapshot(createdUser.getId()).account()
        );
        return ResponseEntity.status(HttpStatus.CREATED)
                .header(HttpHeaders.SET_COOKIE, cookie.toString())
                .body(body);
    }

    @PostMapping("/login")
    public ResponseEntity<AuthDtos.AuthResponse> login(
            @Valid @RequestBody AuthDtos.LoginRequest input,
            HttpServletRequest request
    ) {
        String ipKey = clientRequests.clientIp(request);
        String emailKey = input.email();
        long emailRetry = attemptLimiter.loginFailuresByEmail().acquire(emailKey);
        if (emailRetry > 0) {
            throw rateLimited(emailRetry, "로그인");
        }
        UserEntity user;
        try {
            long ipRetry = attemptLimiter.loginFailuresByIp().acquire(ipKey);
            if (ipRetry > 0) {
                throw rateLimited(ipRetry, "로그인");
            }
            try {
                user = verifyCredentials(input);
                if (user == null) {
                    attemptLimiter.loginFailuresByIp().record(ipKey);
                    attemptLimiter.loginFailuresByEmail().record(emailKey);
                    throw new AppException(
                            401, ApiErrorCode.UNAUTHORIZED, "이메일 또는 비밀번호가 올바르지 않습니다.");
                }
                attemptLimiter.loginFailuresByEmail().clear(emailKey);
            } finally {
                attemptLimiter.loginFailuresByIp().release(ipKey);
            }
        } finally {
            attemptLimiter.loginFailuresByEmail().release(emailKey);
        }

        String token = jwtService.sign(user.getId());
        ResponseCookie cookie = jwtService.buildAuthCookie(token, clientRequests.isSecure(request));
        AuthDtos.AuthResponse body = new AuthDtos.AuthResponse(
                EngineMapper.toUserDto(user),
                accountQueryService.buildUserSnapshot(user.getId()).account()
        );
        return ResponseEntity.ok()
                .header(HttpHeaders.SET_COOKIE, cookie.toString())
                .body(body);
    }

    /** Returns the user when the password matches, otherwise null. */
    private UserEntity verifyCredentials(AuthDtos.LoginRequest input) {
        UserEntity user = userRepository.findByEmail(input.email()).orElse(null);
        if (user == null) {
            // Same bcrypt cost as a real check so response time does not reveal accounts.
            passwordService.matchDummy(input.password());
            return null;
        }
        return passwordService.matches(input.password(), user.getPasswordHash()) ? user : null;
    }

    private static AppException rateLimited(long retryAfterMs, String action) {
        long minutes = Math.max(1L, (retryAfterMs + 59_999L) / 60_000L);
        return new AppException(
                429,
                ApiErrorCode.RATE_LIMITED,
                action + " 시도가 너무 많습니다. " + minutes + "분 후 다시 시도해 주세요.",
                Map.of("retryAfterSec", (retryAfterMs + 999L) / 1000L)
        );
    }

    @PostMapping("/logout")
    public ResponseEntity<AuthDtos.LogoutResponse> logout(HttpServletRequest request) {
        ResponseCookie clearCookie = jwtService.buildClearCookie(clientRequests.isSecure(request));
        return ResponseEntity.ok()
                .header(HttpHeaders.SET_COOKIE, clearCookie.toString())
                .body(new AuthDtos.LogoutResponse(true));
    }

    @GetMapping("/me")
    public ResponseEntity<AuthDtos.AuthResponse> me(
            Authentication authentication,
            HttpServletRequest request,
            HttpServletResponse response
    ) {
        if (authentication == null
                || !(authentication.getPrincipal() instanceof String userId)
                || userId.isBlank()) {
            throw new AppException(401, ApiErrorCode.UNAUTHORIZED, "인증이 필요합니다.");
        }

        UserEntity user = userRepository.findById(userId).orElse(null);
        if (user == null) {
            response.addHeader(
                    HttpHeaders.SET_COOKIE,
                    jwtService.buildClearCookie(clientRequests.isSecure(request)).toString());
            throw new AppException(401, ApiErrorCode.UNAUTHORIZED, "유효하지 않은 사용자 세션입니다.");
        }

        return ResponseEntity.ok(new AuthDtos.AuthResponse(
                EngineMapper.toUserDto(user),
                accountQueryService.buildUserSnapshot(user.getId()).account()
        ));
    }
}
