export interface AttemptLimiterOptions {
  /** Attempts allowed per key within one window. */
  limit: number;
  windowMs: number;
  /** Expired buckets are pruned once this many keys are tracked. */
  maxKeys?: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

/**
 * In-memory fixed-window attempt counter (per process), used to throttle
 * login failures and registrations.
 */
export class AttemptLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;

  constructor(options: AttemptLimiterOptions) {
    this.limit = options.limit;
    this.windowMs = options.windowMs;
    this.maxKeys = options.maxKeys ?? 10_000;
  }

  /** Milliseconds until `key` may try again; 0 when it is not blocked. */
  retryAfterMs(key: string, nowMs = Date.now()): number {
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= nowMs) return 0;
    return bucket.count >= this.limit ? bucket.resetAt - nowMs : 0;
  }

  record(key: string, nowMs = Date.now()): void {
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= nowMs) {
      if (this.buckets.size >= this.maxKeys) this.prune(nowMs);
      this.buckets.set(key, { count: 1, resetAt: nowMs + this.windowMs });
      return;
    }
    bucket.count += 1;
  }

  clear(key: string): void {
    this.buckets.delete(key);
  }

  private prune(nowMs: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= nowMs) this.buckets.delete(key);
    }
  }
}

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

export interface AuthAttemptLimiters {
  /** Failed logins per email. */
  loginFailuresByEmail: AttemptLimiter;
  /** Failed logins per client IP. */
  loginFailuresByIp: AttemptLimiter;
  /** Registration attempts per client IP. */
  registrationsByIp: AttemptLimiter;
}

export function createAuthAttemptLimiters(): AuthAttemptLimiters {
  return {
    loginFailuresByEmail: new AttemptLimiter({ limit: 10, windowMs: FIFTEEN_MINUTES_MS }),
    loginFailuresByIp: new AttemptLimiter({ limit: 30, windowMs: FIFTEEN_MINUTES_MS }),
    registrationsByIp: new AttemptLimiter({ limit: 60, windowMs: FIFTEEN_MINUTES_MS }),
  };
}
