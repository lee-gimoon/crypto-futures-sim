package com.cryptofuturessim.auth;

import com.auth0.jwt.JWT;
import com.auth0.jwt.JWTVerifier;
import com.auth0.jwt.algorithms.Algorithm;
import com.auth0.jwt.exceptions.JWTVerificationException;
import com.auth0.jwt.interfaces.Claim;
import com.auth0.jwt.interfaces.DecodedJWT;
import com.cryptofuturessim.config.AppProperties;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import java.time.Instant;
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.stereotype.Service;

@Service
public class JwtService {

    public static final String AUTH_COOKIE_NAME = "cfs_token";
    public static final long JWT_TTL_SECONDS = 604_800L;

    private static final String USER_ID_CLAIM = "userId";
    private static final Pattern BEARER_PATTERN =
            Pattern.compile("^Bearer\\s+(.+)$", Pattern.CASE_INSENSITIVE);

    private final Algorithm algorithm;
    private final JWTVerifier verifier;

    public JwtService(AppProperties appProperties) {
        this.algorithm = Algorithm.HMAC256(appProperties.getJwtSecret());
        this.verifier = JWT.require(this.algorithm).build();
    }

    public String sign(String userId) {
        Instant now = Instant.now();
        return JWT.create()
                .withClaim(USER_ID_CLAIM, userId)
                .withIssuedAt(now)
                .withExpiresAt(now.plusSeconds(JWT_TTL_SECONDS))
                .sign(algorithm);
    }

    public Optional<String> verify(String token) {
        if (token == null || token.isBlank()) {
            return Optional.empty();
        }
        try {
            DecodedJWT decoded = verifier.verify(token);
            Claim userIdClaim = decoded.getClaim(USER_ID_CLAIM);
            if (userIdClaim.isMissing() || userIdClaim.isNull()) {
                return Optional.empty();
            }
            String userId = userIdClaim.asString();
            if (userId == null || userId.isBlank()) {
                return Optional.empty();
            }
            return Optional.of(userId);
        } catch (JWTVerificationException ex) {
            return Optional.empty();
        }
    }

    public Optional<String> extractToken(HttpServletRequest req) {
        if (req == null) {
            return Optional.empty();
        }
        Optional<String> bearer = extractBearerToken(req.getHeader(HttpHeaders.AUTHORIZATION));
        if (bearer.isPresent()) {
            return bearer;
        }
        Cookie[] cookies = req.getCookies();
        if (cookies != null) {
            for (Cookie cookie : cookies) {
                if (AUTH_COOKIE_NAME.equals(cookie.getName())) {
                    String value = cookie.getValue();
                    if (value != null && !value.isEmpty()) {
                        return Optional.of(value);
                    }
                }
            }
        }
        return Optional.empty();
    }

    public Optional<String> extractTokenFromHeaders(String authHeader, String cookieHeader) {
        Optional<String> bearer = extractBearerToken(authHeader);
        if (bearer.isPresent()) {
            return bearer;
        }
        if (cookieHeader != null && !cookieHeader.isBlank()) {
            for (String segment : cookieHeader.split(";")) {
                String trimmed = segment.trim();
                int eq = trimmed.indexOf('=');
                if (eq <= 0) {
                    continue;
                }
                String name = trimmed.substring(0, eq).trim();
                if (AUTH_COOKIE_NAME.equals(name)) {
                    String value = trimmed.substring(eq + 1).trim();
                    if (!value.isEmpty()) {
                        return Optional.of(value);
                    }
                }
            }
        }
        return Optional.empty();
    }

    public ResponseCookie buildAuthCookie(String token, boolean secure) {
        return ResponseCookie.from(AUTH_COOKIE_NAME, token)
                .httpOnly(true)
                .sameSite("Lax")
                .path("/")
                .secure(secure)
                .maxAge(JWT_TTL_SECONDS)
                .build();
    }

    public ResponseCookie buildClearCookie(boolean secure) {
        return ResponseCookie.from(AUTH_COOKIE_NAME, "")
                .httpOnly(true)
                .sameSite("Lax")
                .path("/")
                .secure(secure)
                .maxAge(0)
                .build();
    }

    private static Optional<String> extractBearerToken(String authHeader) {
        if (authHeader == null) {
            return Optional.empty();
        }
        Matcher matcher = BEARER_PATTERN.matcher(authHeader);
        if (!matcher.matches()) {
            return Optional.empty();
        }
        String token = matcher.group(1).trim();
        return token.isEmpty() ? Optional.empty() : Optional.of(token);
    }
}
