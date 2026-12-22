import type { PrismaClient } from '@prisma/client';
import {
  SYMBOLS,
  type FundingPaymentDto,
  type MarketTickerDto,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import type { MarketHub } from '../market/market-hub.js';
import {
  getNextFundingTimeMs,
  type MarketFundingEvent,
} from '../market/types.js';
import {
  settleUserFunding,
  type FundingSettlementTarget,
} from './funding-settlement.js';
import type { EngineNotifier } from './mappers.js';
import type { UserLock } from './user-lock.js';

export interface FundingMonitorDeps {
  prisma: PrismaClient;
  marketHub: MarketHub;
  userLock: UserLock;
  notifier?: EngineNotifier;
  checkIntervalMs?: number;
  /** First retry delay for users whose scheduled settlement failed; doubles on each retry. */
  retryBaseDelayMs?: number;
}

export interface SettleFundingNowOptions {
  symbol?: SymbolCode;
  fundingRate?: number;
  markPrice?: number;
  fundingTime?: number;
}

export interface FundingBatchResult {
  settledCount: number;
  liquidatedCount: number;
  fundingTime: string;
  payments: FundingPaymentDto[];
}

interface TrackedFundingSlot {
  nextFundingTime: number;
  fundingRate: number;
}

const MAX_SETTLED_SLOT_CACHE = 200;
const LIVE_ROLLOVER_WINDOW_MS = 60_000;
const MAX_SETTLEMENT_RETRIES = 4;

interface FundingSettlementFailure {
  userId: string;
  error: unknown;
}

function toSettlementError(failures: FundingSettlementFailure[]): AggregateError {
  return new AggregateError(
    failures.map((f) => f.error),
    `Funding settlement failed for ${failures.length} user(s): ${failures.map((f) => f.userId).join(', ')}`,
  );
}

export class FundingMonitor {
  private readonly prisma: PrismaClient;
  private readonly marketHub: MarketHub;
  private readonly userLock: UserLock;
  private readonly checkIntervalMs: number;
  private readonly retryBaseDelayMs: number;
  private notifier: EngineNotifier | undefined;

  private running = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly settledSlots = new Set<string>();
  private readonly activePromises = new Set<Promise<void>>();
  private readonly retryWakeups = new Set<() => void>();
  private readonly lastKnownSlots = new Map<SymbolCode, TrackedFundingSlot>();

  private readonly onFundingEvent = (ev: MarketFundingEvent): void => {
    if (!this.running || !this.marketHub.isLiquidationMonitoringActive()) return;
    void this.scheduleSlotSettlement(ev).catch((err: unknown) => {
      if (this.running) {
        console.error('[FundingMonitor] Rollover settlement error:', err);
      }
    });
  };

  private readonly onTicker = (ticker: MarketTickerDto): void => {
    if (!this.running) return;
    this.lastKnownSlots.set(ticker.symbol, {
      nextFundingTime: ticker.nextFundingTime,
      fundingRate: ticker.fundingRate,
    });
  };

  constructor(deps: FundingMonitorDeps) {
    this.prisma = deps.prisma;
    this.marketHub = deps.marketHub;
    this.userLock = deps.userLock;
    this.notifier = deps.notifier;
    this.checkIntervalMs = deps.checkIntervalMs ?? 1000;
    this.retryBaseDelayMs = deps.retryBaseDelayMs ?? 1000;
  }

  setNotifier(notifier: EngineNotifier): void {
    this.notifier = notifier;
  }

  start(): void {
    if (this.running) return;
    this.running = true;

    for (const ticker of this.marketHub.getAllTickers()) {
      this.lastKnownSlots.set(ticker.symbol, {
        nextFundingTime: ticker.nextFundingTime,
        fundingRate: ticker.fundingRate,
      });
    }

    this.marketHub.on('funding', this.onFundingEvent);
    this.marketHub.on('ticker', this.onTicker);

    this.timer = setInterval(() => {
      this.checkScheduledSlots();
    }, this.checkIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.marketHub.off('funding', this.onFundingEvent);
    this.marketHub.off('ticker', this.onTicker);
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    // Cut pending retry delays short so shutdown does not wait for them
    for (const wake of [...this.retryWakeups]) wake();
  }

  async waitForPending(): Promise<void> {
    while (this.activePromises.size > 0) {
      await Promise.all([...this.activePromises]);
    }
  }

  private rememberSettledSlot(key: string): boolean {
    if (this.settledSlots.has(key)) {
      return false;
    }
    this.settledSlots.add(key);
    if (this.settledSlots.size > MAX_SETTLED_SLOT_CACHE) {
      const oldest = this.settledSlots.values().next().value;
      if (oldest !== undefined) {
        this.settledSlots.delete(oldest);
      }
    }
    return true;
  }

  private checkScheduledSlots(): void {
    if (!this.running || !this.marketHub.isLiquidationMonitoringActive()) return;
    const nowMs = Date.now();

    for (const symbol of SYMBOLS) {
      const slot = this.lastKnownSlots.get(symbol);
      if (!slot || slot.nextFundingTime <= 0) continue;

      const delta = nowMs - slot.nextFundingTime;
      if (delta >= 0 && delta <= LIVE_ROLLOVER_WINDOW_MS) {
        const markPrice = this.marketHub.getMarkPrice(symbol);
        const ev: MarketFundingEvent = {
          symbol,
          fundingTime: slot.nextFundingTime,
          fundingRate: slot.fundingRate,
          markPrice,
        };
        slot.nextFundingTime = getNextFundingTimeMs(nowMs);
        void this.scheduleSlotSettlement(ev).catch((err: unknown) => {
          if (this.running) {
            console.error('[FundingMonitor] Scheduled settlement error:', err);
          }
        });
      } else if (delta > LIVE_ROLLOVER_WINDOW_MS) {
        // Offline / paused window elapsed: advance without backfilling missed cycle
        slot.nextFundingTime = getNextFundingTimeMs(nowMs);
      }
    }
  }

  private scheduleSlotSettlement(ev: MarketFundingEvent): Promise<void> {
    if (!this.running || !this.marketHub.isLiquidationMonitoringActive()) {
      return Promise.resolve();
    }
    const key = `${ev.symbol}:${ev.fundingTime}`;
    if (!this.rememberSettledSlot(key)) {
      return Promise.resolve();
    }

    const task = this.settleSlotWithRetry({
      symbol: ev.symbol,
      fundingTime: new Date(ev.fundingTime),
      fundingRate: ev.fundingRate,
      markPrice: ev.markPrice,
    });

    this.activePromises.add(task);
    void task
      .finally(() => {
        this.activePromises.delete(task);
      })
      .catch(() => {
        // Errors handled by callers
      });
    return task;
  }

  private waitForRetry(delayMs: number): Promise<void> {
    return new Promise((resolve) => {
      const wake = (): void => {
        clearTimeout(timer);
        this.retryWakeups.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, delayMs);
      this.retryWakeups.add(wake);
    });
  }

  /**
   * A slot is settled only once, so users that failed are retried here. Retrying is safe:
   * `FundingPayment` is unique per (userId, symbol, fundingTime).
   */
  private async settleSlotWithRetry(target: FundingSettlementTarget): Promise<void> {
    let userIds: string[] | undefined;
    for (let attempt = 0; ; attempt += 1) {
      let error: unknown;
      try {
        // Never settle against simulated prices if the feed fell back between attempts
        if (!this.marketHub.isLiquidationMonitoringActive()) {
          throw new Error('Live market feed unavailable during funding settlement retry');
        }
        const { failures } = await this.settleTargets([target], userIds);
        if (failures.length === 0) return;
        userIds = failures.map((f) => f.userId);
        error = toSettlementError(failures);
      } catch (err) {
        error = err;
      }
      if (attempt >= MAX_SETTLEMENT_RETRIES || !this.running) throw error;
      await this.waitForRetry(this.retryBaseDelayMs * 2 ** attempt);
      if (!this.running) throw error;
    }
  }

  /**
   * Deterministic manual/test trigger to settle funding immediately for all users
   * with open positions in the specified symbol(s).
   */
  async settleFundingNow(
    options: SettleFundingNowOptions = {},
  ): Promise<FundingBatchResult> {
    const fundingTimeMs = options.fundingTime ?? Date.now();
    const fundingTime = new Date(fundingTimeMs);
    const targetSymbols: SymbolCode[] = options.symbol
      ? [options.symbol]
      : [...SYMBOLS];

    const targets: FundingSettlementTarget[] = targetSymbols.map((symbol) => {
      const ticker = this.marketHub.getTicker(symbol);
      return {
        symbol,
        fundingTime,
        fundingRate: options.fundingRate ?? ticker.fundingRate,
        markPrice: options.markPrice ?? ticker.markPrice,
      };
    });

    const result = await this.settleTargets(targets);
    if (result.failures.length > 0) {
      throw toSettlementError(result.failures);
    }
    return {
      settledCount: result.payments.length,
      liquidatedCount: result.liquidatedCount,
      fundingTime: fundingTime.toISOString(),
      payments: result.payments,
    };
  }

  private async findUserIdsWithPositions(symbols: SymbolCode[]): Promise<string[]> {
    const rows = await this.prisma.position.findMany({
      where: { symbol: { in: symbols } },
      distinct: ['userId'],
      select: { userId: true },
    });
    return rows.map((row) => row.userId);
  }

  private async settleTargets(
    targets: FundingSettlementTarget[],
    onlyUserIds?: string[],
  ): Promise<{
    payments: FundingPaymentDto[];
    liquidatedCount: number;
    failures: FundingSettlementFailure[];
  }> {
    if (targets.length === 0) {
      return { payments: [], liquidatedCount: 0, failures: [] };
    }

    const userIds =
      onlyUserIds ?? (await this.findUserIdsWithPositions(targets.map((t) => t.symbol)));

    const allPayments: FundingPaymentDto[] = [];
    let totalLiquidated = 0;
    const failures: FundingSettlementFailure[] = [];

    for (const userId of userIds) {
      try {
        const outcome = await this.userLock.withLock(userId, () =>
          settleUserFunding(this.prisma, this.marketHub, userId, targets),
        );

        if (outcome.mutated) {
          allPayments.push(...outcome.payments);
          totalLiquidated += outcome.liquidatedCount;
          if (outcome.snapshot) {
            this.notifier?.notifyAccountUpdate(userId, outcome.snapshot);
          }
          for (const ev of outcome.events) {
            this.notifier?.notifyUserEvent(userId, ev);
          }
        }
      } catch (error) {
        // One user's failure must not block the others
        console.error(`[FundingMonitor] Settlement failed (user=${userId}):`, error);
        failures.push({ userId, error });
      }
    }

    return {
      payments: allPayments,
      liquidatedCount: totalLiquidated,
      failures,
    };
  }
}
