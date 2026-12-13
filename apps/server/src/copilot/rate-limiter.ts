import type { CopilotRateLimitDto } from '@crypto-futures-sim/shared';
import { AppError } from '../errors.js';

export interface CopilotRateLimiterOptions {
  minuteLimit: number;
  dailyLimit: number;
}

interface UserBucket {
  minuteHits: number[];
  dayKey: string;
  dayCount: number;
}

function toUtcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export class CopilotRateLimiter {
  private readonly minuteLimit: number;
  private readonly dailyLimit: number;
  private readonly buckets = new Map<string, UserBucket>();

  constructor(options: CopilotRateLimiterOptions) {
    this.minuteLimit = options.minuteLimit;
    this.dailyLimit = options.dailyLimit;
  }

  private getOrPruneBucket(userId: string, nowMs: number): UserBucket {
    const dayKey = toUtcDayKey(nowMs);
    const cutoff = nowMs - 60_000;
    let bucket = this.buckets.get(userId);
    if (!bucket) {
      bucket = { minuteHits: [], dayKey, dayCount: 0 };
      this.buckets.set(userId, bucket);
      return bucket;
    }

    bucket.minuteHits = bucket.minuteHits.filter((ts) => ts > cutoff);
    if (bucket.dayKey !== dayKey) {
      bucket.dayKey = dayKey;
      bucket.dayCount = 0;
    }
    return bucket;
  }

  getStatus(userId: string, nowMs = Date.now()): CopilotRateLimitDto {
    const bucket = this.getOrPruneBucket(userId, nowMs);
    return {
      minuteRemaining: Math.max(0, this.minuteLimit - bucket.minuteHits.length),
      dailyRemaining: Math.max(0, this.dailyLimit - bucket.dayCount),
      minuteLimit: this.minuteLimit,
      dailyLimit: this.dailyLimit,
    };
  }

  consume(userId: string, nowMs = Date.now()): CopilotRateLimitDto {
    const bucket = this.getOrPruneBucket(userId, nowMs);
    if (bucket.minuteHits.length >= this.minuteLimit) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        `분당 코파일럿 호출 한도(${this.minuteLimit}회)를 초과했습니다. 잠시 후 다시 시도해 주세요.`,
        this.getStatus(userId, nowMs),
      );
    }
    if (bucket.dayCount >= this.dailyLimit) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        `일일 코파일럿 호출 한도(${this.dailyLimit}회)를 초과했습니다. 내일(UTC 00:00) 이후 다시 시도해 주세요.`,
        this.getStatus(userId, nowMs),
      );
    }

    bucket.minuteHits.push(nowMs);
    bucket.dayCount += 1;

    return {
      minuteRemaining: Math.max(0, this.minuteLimit - bucket.minuteHits.length),
      dailyRemaining: Math.max(0, this.dailyLimit - bucket.dayCount),
      minuteLimit: this.minuteLimit,
      dailyLimit: this.dailyLimit,
    };
  }

  reset(userId?: string): void {
    if (userId) {
      this.buckets.delete(userId);
    } else {
      this.buckets.clear();
    }
  }
}
