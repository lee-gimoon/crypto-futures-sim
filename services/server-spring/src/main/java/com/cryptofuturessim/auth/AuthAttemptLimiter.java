package com.cryptofuturessim.auth;

import java.util.HashMap;
import java.util.Map;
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
        private final Map<String, Bucket> buckets = new HashMap<>();
        private final Map<String, Integer> inFlight = new HashMap<>();

        Window(int limit, long windowMs) {
            this.limit = limit;
            this.windowMs = windowMs;
        }

        /** Counts an attempt unless {@code key} is blocked. Returns 0, or the milliseconds until it may try again. */
        public synchronized long tryRecord(String key) {
            long nowMs = System.currentTimeMillis();
            long retryMs = retryAfterMs(key, nowMs);
            if (retryMs == 0L) {
                record(key, nowMs);
            }
            return retryMs;
        }

        /**
         * Reserves an attempt whose outcome is not known yet, so concurrent attempts cannot pass
         * the check together. Waits while running attempts could still use up the limit.
         * Returns 0 once reserved (the caller must {@link #release}), otherwise the retry delay in ms.
         */
        public synchronized long acquire(String key) {
            while (true) {
                long nowMs = System.currentTimeMillis();
                long retryMs = retryAfterMs(key, nowMs);
                if (retryMs > 0L) {
                    return retryMs;
                }
                Bucket bucket = buckets.get(key);
                int recorded = bucket != null && bucket.resetAt() > nowMs ? bucket.count() : 0;
                int running = inFlight.getOrDefault(key, 0);
                if (recorded + running < limit) {
                    inFlight.put(key, running + 1);
                    return 0L;
                }
                try {
                    wait();
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException("Interrupted while waiting for a login attempt slot", ex);
                }
            }
        }

        /** Ends a reservation; call {@link #record} first if the attempt has to count. */
        public synchronized void release(String key) {
            inFlight.computeIfPresent(key, (k, running) -> running > 1 ? running - 1 : null);
            notifyAll();
        }

        public synchronized void record(String key) {
            record(key, System.currentTimeMillis());
        }

        public synchronized void clear(String key) {
            buckets.remove(key);
        }

        private long retryAfterMs(String key, long nowMs) {
            Bucket bucket = buckets.get(key);
            if (bucket == null || bucket.resetAt() <= nowMs) {
                return 0L;
            }
            return bucket.count() >= limit ? bucket.resetAt() - nowMs : 0L;
        }

        private void record(String key, long nowMs) {
            if (buckets.size() >= MAX_KEYS) {
                buckets.values().removeIf(bucket -> bucket.resetAt() <= nowMs);
            }
            buckets.compute(key, (k, bucket) -> bucket == null || bucket.resetAt() <= nowMs
                    ? new Bucket(1, nowMs + windowMs)
                    : new Bucket(bucket.count() + 1, bucket.resetAt()));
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
