package com.cryptofuturessim.config;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.security.web.util.matcher.IpAddressMatcher;

/** Parsed {@code TRUST_PROXY}: the proxies whose X-Forwarded-* headers are believed. */
public final class TrustedProxies {

    static final String INVALID_MESSAGE =
            "TRUST_PROXY에는 프록시의 IP·CIDR 또는 loopback, linklocal, uniquelocal을 쉼표로 구분해 입력하세요. "
                    + "(모두 신뢰하는 true·0.0.0.0/0은 IP 위조를 허용하므로 사용할 수 없습니다.)";

    /** Same ranges as the presets of the TypeScript server (proxy-addr). */
    private static final Map<String, List<String>> PRESETS = Map.of(
            "loopback", List.of("127.0.0.1/8", "::1/128"),
            "linklocal", List.of("169.254.0.0/16", "fe80::/10"),
            "uniquelocal", List.of("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7")
    );

    private static final Pattern IPV4 = Pattern.compile(
            "(?:(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)(?:\\.(?!$)|$)){4}");
    private static final Pattern IPV6 = Pattern.compile("(?=.*:)[0-9a-fA-F:.]+");
    private static final Pattern ENTRY = Pattern.compile("([^/]+)(?:/(\\d{1,3}))?");

    private final List<IpAddressMatcher> matchers;

    private TrustedProxies(List<IpAddressMatcher> matchers) {
        this.matchers = List.copyOf(matchers);
    }

    public static TrustedProxies parse(String raw) {
        List<IpAddressMatcher> matchers = new ArrayList<>();
        for (String part : (raw == null ? "" : raw).split(",")) {
            String entry = part.trim();
            if (entry.isEmpty()) {
                continue;
            }
            for (String range : PRESETS.getOrDefault(entry, List.of(entry))) {
                matchers.add(toMatcher(range));
            }
        }
        return new TrustedProxies(matchers);
    }

    private static IpAddressMatcher toMatcher(String range) {
        Matcher parts = ENTRY.matcher(range);
        if (!parts.matches() || !isIpAddress(parts.group(1))) {
            throw new IllegalStateException(INVALID_MESSAGE);
        }
        if (parts.group(2) != null) {
            int prefix = Integer.parseInt(parts.group(2));
            // "/0" would trust every client, which lets anyone fake their IP.
            if (prefix < 1 || prefix > (parts.group(1).contains(":") ? 128 : 32)) {
                throw new IllegalStateException(INVALID_MESSAGE);
            }
        }
        try {
            return new IpAddressMatcher(range);
        } catch (IllegalArgumentException ex) {
            throw new IllegalStateException(INVALID_MESSAGE, ex);
        }
    }

    /** Literal addresses only, so that no value can ever trigger a DNS lookup. */
    private static boolean isIpAddress(String value) {
        return IPV4.matcher(value).matches() || IPV6.matcher(value).matches();
    }

    public boolean isEmpty() {
        return matchers.isEmpty();
    }

    public boolean contains(String address) {
        if (address == null || !isIpAddress(address)) {
            return false;
        }
        try {
            return matchers.stream().anyMatch(matcher -> matcher.matches(address));
        } catch (IllegalArgumentException ex) {
            return false;
        }
    }
}
