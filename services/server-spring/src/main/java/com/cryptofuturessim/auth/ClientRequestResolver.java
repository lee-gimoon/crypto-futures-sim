package com.cryptofuturessim.auth;

import com.cryptofuturessim.config.AppProperties;
import com.cryptofuturessim.config.TrustedProxies;
import jakarta.servlet.http.HttpServletRequest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/** Resolves the real client IP and protocol; X-Forwarded-* counts only from trusted proxies. */
@Component
public class ClientRequestResolver {

    private static final Logger log = LoggerFactory.getLogger(ClientRequestResolver.class);

    private final TrustedProxies trustedProxies;
    private final boolean httpsSite;

    public ClientRequestResolver(AppProperties appProperties) {
        this.trustedProxies = TrustedProxies.parse(appProperties.getTrustProxy());
        this.httpsSite = appProperties.isHttpsSite();
        if (httpsSite && trustedProxies.isEmpty()) {
            log.warn("CLIENT_ORIGIN이 HTTPS인데 TRUST_PROXY가 비어 있습니다. 프록시 뒤에서는 모든 사용자가 "
                    + "같은 IP로 집계되어 로그인·회원가입 제한을 공유하므로, 프록시 주소를 TRUST_PROXY에 설정하세요.");
        }
    }

    /** Walks back from the direct peer and stops at the first address that is not a trusted proxy. */
    public String clientIp(HttpServletRequest request) {
        String address = request.getRemoteAddr();
        for (String previous : reversedEntries(request, "X-Forwarded-For")) {
            if (!trustedProxies.contains(address)) {
                break;
            }
            address = previous;
        }
        return address;
    }

    public boolean isSecure(HttpServletRequest request) {
        if (httpsSite || request.isSecure()) {
            return true;
        }
        if (!trustedProxies.contains(request.getRemoteAddr())) {
            return false;
        }
        List<String> protocols = reversedEntries(request, "X-Forwarded-Proto");
        return !protocols.isEmpty() && "https".equalsIgnoreCase(protocols.get(0));
    }

    private static List<String> reversedEntries(HttpServletRequest request, String header) {
        List<String> entries = new ArrayList<>();
        for (String value : Collections.list(request.getHeaders(header))) {
            for (String entry : value.split(",")) {
                if (!entry.isBlank()) {
                    entries.add(entry.trim());
                }
            }
        }
        Collections.reverse(entries);
        return entries;
    }
}
