package com.cryptofuturessim.auth;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.stereotype.Component;

/**
 * In-memory fixed-window attempt counters (per process) that throttle failed logins and
 * registrations. Mirrors apps/server/src/auth/attempt-limiter.ts.
 */
@Component
public class AuthAttemptLimiter {

    private static final long FIFTEEN_MINUTES_MS = 15L * 60L * 1000L;
    private static final int MAX_KEYS = 10_000;

    private record Bucket(int count, long resetAt) {
    }

    /** One fixed-window counter keyed by email or client IP. */
    public static final class Window {
        private final int limit;
        private final long windowMs;
        private final Map<String, Bucket> buckets = new ConcurrentHashMap<>();

        Window(int limit, long windowMs) {
            this.limit = limit;
            this.windowMs = windowMs;
        }

        /** Milliseconds until {@code key} may try again; 0 when it is not blocked. */
        public long retryAfterMs(String key, long nowMs) {
            Bucket bucket = buckets.get(key);
            if (bucket == null || bucket.resetAt() <= nowMs) {
                return 0L;
            }
            return bucket.count() >= limit ? bucket.resetAt() - nowMs : 0L;
        }

        public void record(String key, long nowMs) {
            if (buckets.size() >= MAX_KEYS) {
                buckets.entrySet().removeIf(e -> e.getValue().resetAt() <= nowMs);
            }
            buckets.compute(key, (k, bucket) -> bucket == null || bucket.resetAt() <= nowMs
                    ? new Bucket(1, nowMs + windowMs)
                    : new Bucket(bucket.count() + 1, bucket.resetAt()));
        }

        public void clear(String key) {
            buckets.remove(key);
        }
    }

    private final Window loginFailuresByEmail = new Window(10, FIFTEEN_MINUTES_MS);
    private final Window loginFailuresByIp = new Window(30, FIFTEEN_MINUTES_MS);
    private final Window registrationsByIp = new Window(60, FIFTEEN_MINUTES_MS);

    public Window loginFailuresByEmail() {
        return loginFailuresByEmail;
    }

    public Window loginFailuresByIp() {
        return loginFailuresByIp;
    }

    public Window registrationsByIp() {
        return registrationsByIp;
    }
}
