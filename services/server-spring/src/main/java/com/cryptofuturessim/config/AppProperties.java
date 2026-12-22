package com.cryptofuturessim.config;

import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.beans.factory.InitializingBean;
import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "app")
public class AppProperties implements InitializingBean {

    private static final Set<String> KNOWN_PLACEHOLDER_JWT_SECRETS = Set.of(
            "replace-with-secure-random-secret-at-least-32-chars",
            "crypto-futures-sim-local-dev-jwt-secret-key-32bytes",
            "your-secret-key",
            "change-me-in-production",
            "changeme-changeme-changeme"
    );

    private static final Pattern REPLACE_WITH_PATTERN =
            Pattern.compile("^replace-with-", Pattern.CASE_INSENSITIVE);

    private static final Set<String> VALID_MARKET_MODES = Set.of("auto", "live", "mock");

    private int port = 8080;
    private String jwtSecret = "";
    private String marketMode = "auto";
    private boolean mockAutoTick = true;
    private boolean enableTestControls = false;
    private String clientOrigin = "http://localhost:5173";
    private String trustProxy = "";
    private String appEnv = "development";

    @Override
    public void afterPropertiesSet() {
        if (port < 1 || port > 65535) {
            throw new IllegalStateException("PORT는 1~65535 범위여야 합니다.");
        }
        this.jwtSecret = validateJwtSecret(this.jwtSecret);
        if (marketMode == null || !VALID_MARKET_MODES.contains(marketMode)) {
            throw new IllegalStateException("MARKET_MODE는 auto, live, mock 중 하나여야 합니다.");
        }
        TrustedProxies.parse(trustProxy);
    }

    public static String validateJwtSecret(String raw) {
        if (raw == null) {
            throw new IllegalStateException("JWT_SECRET 환경 변수가 필요합니다.");
        }
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) {
            throw new IllegalStateException("JWT_SECRET 환경 변수가 필요합니다.");
        }
        if (trimmed.length() < 16) {
            throw new IllegalStateException("JWT_SECRET은 최소 16자 이상이어야 합니다.");
        }
        if (KNOWN_PLACEHOLDER_JWT_SECRETS.contains(trimmed.toLowerCase(Locale.ROOT))
                || REPLACE_WITH_PATTERN.matcher(trimmed).find()) {
            throw new IllegalStateException("JWT_SECRET에 기본값이나 예시 플레이스홀더를 사용할 수 없습니다.");
        }
        return trimmed;
    }

    public boolean isTestControlsActive() {
        return enableTestControls && "mock".equals(marketMode) && !"production".equals(appEnv);
    }

    /** The site itself is served over HTTPS, even if a proxy talks to this server over HTTP. */
    public boolean isHttpsSite() {
        return clientOrigin != null && clientOrigin.trim().toLowerCase(Locale.ROOT).startsWith("https://");
    }

    public int getPort() {
        return port;
    }

    public void setPort(int port) {
        this.port = port;
    }

    public String getJwtSecret() {
        return jwtSecret;
    }

    public void setJwtSecret(String jwtSecret) {
        this.jwtSecret = jwtSecret;
    }

    public String getMarketMode() {
        return marketMode;
    }

    public void setMarketMode(String marketMode) {
        this.marketMode = marketMode;
    }

    public boolean isMockAutoTick() {
        return mockAutoTick;
    }

    public void setMockAutoTick(boolean mockAutoTick) {
        this.mockAutoTick = mockAutoTick;
    }

    public boolean isEnableTestControls() {
        return enableTestControls;
    }

    public void setEnableTestControls(boolean enableTestControls) {
        this.enableTestControls = enableTestControls;
    }

    public String getClientOrigin() {
        return clientOrigin;
    }

    public void setClientOrigin(String clientOrigin) {
        this.clientOrigin = clientOrigin;
    }

    public String getTrustProxy() {
        return trustProxy;
    }

    public void setTrustProxy(String trustProxy) {
        this.trustProxy = trustProxy;
    }

    public String getAppEnv() {
        return appEnv;
    }

    public void setAppEnv(String appEnv) {
        this.appEnv = appEnv;
    }
}
