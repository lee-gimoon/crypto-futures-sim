package com.cryptofuturessim.engine;

import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.repository.PositionRepository;
import com.cryptofuturessim.dto.AccountDtos;
import com.cryptofuturessim.dto.MarketDtos.MarketTickerDto;
import com.cryptofuturessim.market.MarketEvents;
import com.cryptofuturessim.market.MarketEvents.MarketFundingEvent;
import com.cryptofuturessim.market.MarketHub;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

/**
 * Monitors 8-hour funding rollovers via {@link MarketHub} funding events and a 1-second
 * {@link ScheduledExecutorService} slot check, with a bounded 200-entry dedup cache.
 */
@Service
public class FundingMonitor {

    private static final Logger log = LoggerFactory.getLogger(FundingMonitor.class);
    private static final int MAX_SETTLED_SLOT_CACHE = 200;
    private static final long LIVE_ROLLOVER_WINDOW_MS = 60_000L;
    private static final long DEFAULT_CHECK_INTERVAL_MS = 1000L;
    private static final long DEFAULT_RETRY_BASE_DELAY_MS = 1000L;
    private static final int MAX_SETTLEMENT_RETRIES = 4;

    private final PositionRepository positionRepository;
    private final MarketHub marketHub;
    private final UserLock userLock;
    private final FundingSettlementService fundingSettlementService;
    private final long checkIntervalMs;
    private final long retryBaseDelayMs;

    private volatile EngineNotifier notifier;

    private final Object lifecycleLock = new Object();
    private volatile boolean running = false;
    private ScheduledExecutorService scheduler;
    private ScheduledFuture<?> timerFuture;
    private ExecutorService settlementExecutor;

    private final Set<String> settledSlots = Collections.newSetFromMap(new LinkedHashMap<>());
    private final Set<CompletableFuture<Void>> activeFutures = ConcurrentHashMap.newKeySet();
    private final Map<CompletableFuture<Void>, PendingRetry> pendingRetries = new HashMap<>();
    private final Map<SymbolCode, TrackedFundingSlot> lastKnownSlots = new ConcurrentHashMap<>();

    private final Consumer<MarketFundingEvent> onFundingEvent;
    private final Consumer<MarketTickerDto> onTicker;

    @Autowired
    public FundingMonitor(
            PositionRepository positionRepository,
            MarketHub marketHub,
            UserLock userLock,
            FundingSettlementService fundingSettlementService
    ) {
        this(positionRepository, marketHub, userLock, fundingSettlementService, DEFAULT_CHECK_INTERVAL_MS);
    }

    public FundingMonitor(
            PositionRepository positionRepository,
            MarketHub marketHub,
            UserLock userLock,
            FundingSettlementService fundingSettlementService,
            long checkIntervalMs
    ) {
        this(positionRepository, marketHub, userLock, fundingSettlementService, checkIntervalMs,
                DEFAULT_RETRY_BASE_DELAY_MS);
    }

    FundingMonitor(
            PositionRepository positionRepository,
            MarketHub marketHub,
            UserLock userLock,
            FundingSettlementService fundingSettlementService,
            long checkIntervalMs,
            long retryBaseDelayMs
    ) {
        this.positionRepository = positionRepository;
        this.marketHub = marketHub;
        this.userLock = userLock;
        this.fundingSettlementService = fundingSettlementService;
        this.checkIntervalMs = checkIntervalMs > 0L ? checkIntervalMs : DEFAULT_CHECK_INTERVAL_MS;
        this.retryBaseDelayMs = retryBaseDelayMs;
        this.onFundingEvent = this::handleFundingEvent;
        this.onTicker = this::handleTicker;
    }

    private void handleFundingEvent(MarketFundingEvent ev) {
        if (!running || !marketHub.isLiquidationMonitoringActive()) {
            return;
        }
        scheduleSlotSettlement(ev).exceptionally(err -> {
            if (running) {
                log.error("[FundingMonitor] Rollover settlement error", err);
            }
            return null;
        });
    }

    private void handleTicker(MarketTickerDto ticker) {
        if (!running) {
            return;
        }
        lastKnownSlots.put(ticker.symbol(), new TrackedFundingSlot(
                ticker.nextFundingTime(), ticker.fundingRate()
        ));
    }

    private record TrackedFundingSlot(long nextFundingTime, double fundingRate) {
    }

    private record BatchSettlement(
            List<AccountDtos.FundingPaymentDto> payments,
            int liquidatedCount,
            Map<String, RuntimeException> failures
    ) {
    }

    private record PendingRetry(ScheduledFuture<?> timer, RuntimeException lastError) {
    }

    public record SettleFundingNowOptions(
            SymbolCode symbol,
            Double fundingRate,
            Double markPrice,
            Long fundingTime
    ) {
        public static SettleFundingNowOptions defaults() {
            return new SettleFundingNowOptions(null, null, null, null);
        }
    }

    public record FundingBatchResult(
            int settledCount,
            int liquidatedCount,
            Instant fundingTime,
            List<AccountDtos.FundingPaymentDto> payments
    ) {
    }

    public void setNotifier(EngineNotifier notifier) {
        this.notifier = notifier;
    }

    @PostConstruct
    public void start() {
        synchronized (lifecycleLock) {
            if (running) {
                return;
            }
            running = true;
            for (MarketTickerDto ticker : marketHub.getAllTickers()) {
                lastKnownSlots.put(ticker.symbol(), new TrackedFundingSlot(
                        ticker.nextFundingTime(), ticker.fundingRate()
                ));
            }
            if (scheduler == null || scheduler.isShutdown()) {
                scheduler = Executors.newSingleThreadScheduledExecutor(r -> {
                    Thread t = new Thread(r, "funding-monitor-timer");
                    t.setDaemon(true);
                    return t;
                });
            }
            if (settlementExecutor == null || settlementExecutor.isShutdown()) {
                settlementExecutor = Executors.newSingleThreadExecutor(r -> {
                    Thread t = new Thread(r, "funding-monitor-worker");
                    t.setDaemon(true);
                    return t;
                });
            }
            timerFuture = scheduler.scheduleAtFixedRate(
                    this::checkScheduledSlots,
                    checkIntervalMs,
                    checkIntervalMs,
                    TimeUnit.MILLISECONDS
            );
        }
        marketHub.onFunding(onFundingEvent);
        marketHub.onTicker(onTicker);
    }

    @PreDestroy
    public void stop() {
        ScheduledFuture<?> futureToCancel;
        ScheduledExecutorService schedulerToShutdown;
        ExecutorService workerToShutdown;
        synchronized (lifecycleLock) {
            if (!running && scheduler == null && settlementExecutor == null) {
                return;
            }
            running = false;
            futureToCancel = timerFuture;
            timerFuture = null;
            schedulerToShutdown = scheduler;
            workerToShutdown = settlementExecutor;
            // Give up on delayed retries so shutdown does not wait for them
            pendingRetries.forEach((future, retry) -> {
                retry.timer().cancel(false);
                activeFutures.remove(future);
                future.completeExceptionally(retry.lastError());
            });
            pendingRetries.clear();
        }
        marketHub.offFunding(onFundingEvent);
        marketHub.offTicker(onTicker);
        if (futureToCancel != null) {
            futureToCancel.cancel(false);
        }
        if (schedulerToShutdown != null) {
            shutdownExecutor(schedulerToShutdown);
        }
        waitForPending();
        if (workerToShutdown != null) {
            shutdownExecutor(workerToShutdown);
        }
        synchronized (lifecycleLock) {
            if (scheduler == schedulerToShutdown) {
                scheduler = null;
            }
            if (settlementExecutor == workerToShutdown) {
                settlementExecutor = null;
            }
        }
    }

    public void waitForPending() {
        while (true) {
            List<CompletableFuture<Void>> snapshot = new ArrayList<>(activeFutures);
            if (snapshot.isEmpty()) {
                return;
            }
            CompletableFuture.allOf(snapshot.toArray(new CompletableFuture[0]))
                    .exceptionally(ignored -> null)
                    .join();
        }
    }

    private static void shutdownExecutor(ExecutorService exec) {
        exec.shutdown();
        try {
            if (!exec.awaitTermination(5, TimeUnit.SECONDS)) {
                exec.shutdownNow();
            }
        } catch (InterruptedException ex) {
            exec.shutdownNow();
            Thread.currentThread().interrupt();
        }
    }

    private boolean rememberSettledSlot(String key) {
        synchronized (settledSlots) {
            if (settledSlots.contains(key)) {
                return false;
            }
            settledSlots.add(key);
            if (settledSlots.size() > MAX_SETTLED_SLOT_CACHE) {
                Iterator<String> it = settledSlots.iterator();
                if (it.hasNext()) {
                    it.next();
                    it.remove();
                }
            }
            return true;
        }
    }

    private void checkScheduledSlots() {
        if (!running || !marketHub.isLiquidationMonitoringActive()) {
            return;
        }
        long nowMs = System.currentTimeMillis();

        for (SymbolCode symbol : SymbolCode.values()) {
            TrackedFundingSlot slot = lastKnownSlots.get(symbol);
            if (slot == null || slot.nextFundingTime() <= 0L) {
                continue;
            }

            long delta = nowMs - slot.nextFundingTime();
            if (delta >= 0L && delta <= LIVE_ROLLOVER_WINDOW_MS) {
                double markPrice = marketHub.getMarkPrice(symbol);
                MarketFundingEvent ev = new MarketFundingEvent(
                        symbol, slot.nextFundingTime(), slot.fundingRate(), markPrice
                );
                lastKnownSlots.put(symbol, new TrackedFundingSlot(
                        MarketEvents.getNextFundingTimeMs(nowMs), slot.fundingRate()
                ));
                scheduleSlotSettlement(ev).exceptionally(err -> {
                    if (running) {
                        log.error("[FundingMonitor] Scheduled settlement error", err);
                    }
                    return null;
                });
            } else if (delta > LIVE_ROLLOVER_WINDOW_MS) {
                // Offline / paused window elapsed: advance without backfilling missed cycle
                lastKnownSlots.put(symbol, new TrackedFundingSlot(
                        MarketEvents.getNextFundingTimeMs(nowMs), slot.fundingRate()
                ));
            }
        }
    }

    private CompletableFuture<Void> scheduleSlotSettlement(MarketFundingEvent ev) {
        if (!running || !marketHub.isLiquidationMonitoringActive()) {
            return CompletableFuture.completedFuture(null);
        }
        String key = ev.symbol().name() + ":" + ev.fundingTime();
        if (!rememberSettledSlot(key)) {
            return CompletableFuture.completedFuture(null);
        }

        FundingSettlementService.FundingSettlementTarget target =
                new FundingSettlementService.FundingSettlementTarget(
                        ev.symbol(),
                        Instant.ofEpochMilli(ev.fundingTime()),
                        ev.fundingRate(),
                        ev.markPrice()
                );
        CompletableFuture<Void> future = new CompletableFuture<>();
        synchronized (lifecycleLock) {
            if (!running || settlementExecutor == null || settlementExecutor.isShutdown()) {
                return CompletableFuture.completedFuture(null);
            }
            activeFutures.add(future);
            submitSettlementLocked(target, null, 0, future);
        }
        return future;
    }

    private void submitSettlementLocked(
            FundingSettlementService.FundingSettlementTarget target,
            List<String> userIds,
            int attempt,
            CompletableFuture<Void> future
    ) {
        try {
            settlementExecutor.execute(() -> runSettlementAttempt(target, userIds, attempt, future));
        } catch (RejectedExecutionException ex) {
            activeFutures.remove(future);
            future.completeExceptionally(ex);
        }
    }

    /**
     * A slot is settled only once, so users that failed are retried here. Retrying is safe:
     * FundingPayment is unique per (userId, symbol, fundingTime).
     */
    private void runSettlementAttempt(
            FundingSettlementService.FundingSettlementTarget target,
            List<String> userIds,
            int attempt,
            CompletableFuture<Void> future
    ) {
        List<String> retryUserIds = userIds;
        RuntimeException error;
        try {
            // Never settle against simulated prices if the feed fell back between attempts
            if (!marketHub.isLiquidationMonitoringActive()) {
                throw new IllegalStateException("Live market feed unavailable during funding settlement");
            }
            BatchSettlement result = settleTargets(List.of(target), userIds);
            if (result.failures().isEmpty()) {
                activeFutures.remove(future);
                future.complete(null);
                return;
            }
            retryUserIds = List.copyOf(result.failures().keySet());
            error = toSettlementError(result.failures());
        } catch (RuntimeException ex) {
            error = ex;
        } catch (Error ex) {
            activeFutures.remove(future);
            future.completeExceptionally(ex);
            throw ex;
        }

        synchronized (lifecycleLock) {
            if (attempt < MAX_SETTLEMENT_RETRIES && running && !scheduler.isShutdown()) {
                List<String> nextUserIds = retryUserIds;
                ScheduledFuture<?> timer = scheduler.schedule(() -> {
                    synchronized (lifecycleLock) {
                        // stop() already completed the future if the retry is no longer registered
                        if (pendingRetries.remove(future) != null) {
                            submitSettlementLocked(target, nextUserIds, attempt + 1, future);
                        }
                    }
                }, retryBaseDelayMs << attempt, TimeUnit.MILLISECONDS);
                pendingRetries.put(future, new PendingRetry(timer, error));
                return;
            }
        }
        activeFutures.remove(future);
        future.completeExceptionally(error);
    }

    private static RuntimeException toSettlementError(Map<String, RuntimeException> failures) {
        IllegalStateException error = new IllegalStateException(
                "Funding settlement failed for " + failures.size() + " user(s): "
                        + String.join(", ", failures.keySet())
        );
        failures.values().forEach(error::addSuppressed);
        return error;
    }

    /**
     * Deterministic manual/test trigger to settle funding immediately for all users
     * with open positions in the specified symbol(s).
     */
    public FundingBatchResult settleFundingNow(SettleFundingNowOptions options) {
        SettleFundingNowOptions resolved = options != null ? options : SettleFundingNowOptions.defaults();
        long fundingTimeMs = resolved.fundingTime() != null ? resolved.fundingTime() : System.currentTimeMillis();
        Instant fundingTime = Instant.ofEpochMilli(fundingTimeMs);
        List<SymbolCode> targetSymbols = resolved.symbol() != null
                ? List.of(resolved.symbol())
                : List.of(SymbolCode.values());

        List<FundingSettlementService.FundingSettlementTarget> targets = new ArrayList<>(targetSymbols.size());
        for (SymbolCode symbol : targetSymbols) {
            MarketTickerDto ticker = marketHub.getTicker(symbol);
            targets.add(new FundingSettlementService.FundingSettlementTarget(
                    symbol,
                    fundingTime,
                    resolved.fundingRate() != null ? resolved.fundingRate() : ticker.fundingRate(),
                    resolved.markPrice() != null ? resolved.markPrice() : ticker.markPrice()
            ));
        }

        BatchSettlement result = settleTargets(targets, null);
        if (!result.failures().isEmpty()) {
            throw toSettlementError(result.failures());
        }
        return new FundingBatchResult(
                result.payments().size(),
                result.liquidatedCount(),
                fundingTime,
                result.payments()
        );
    }

    private BatchSettlement settleTargets(
            List<FundingSettlementService.FundingSettlementTarget> targets,
            List<String> onlyUserIds
    ) {
        if (targets.isEmpty()) {
            return new BatchSettlement(List.of(), 0, Map.of());
        }

        List<String> userIds = onlyUserIds != null
                ? onlyUserIds
                : positionRepository.findDistinctUserIdsBySymbolIn(targets.stream()
                        .map(FundingSettlementService.FundingSettlementTarget::symbol)
                        .toList());

        List<AccountDtos.FundingPaymentDto> allPayments = new ArrayList<>();
        Map<String, RuntimeException> failures = new LinkedHashMap<>();
        int totalLiquidated = 0;

        for (String userId : userIds) {
            try {
                FundingSettlementService.UserFundingSettlementResult outcome = userLock.withLock(
                        userId,
                        () -> fundingSettlementService.settleUserFunding(userId, targets)
                );
                if (outcome.mutated()) {
                    allPayments.addAll(outcome.payments());
                    totalLiquidated += outcome.liquidatedCount();
                    EngineNotifier currentNotifier = this.notifier;
                    if (currentNotifier != null) {
                        if (outcome.snapshot() != null) {
                            currentNotifier.notifyAccountUpdate(userId, outcome.snapshot());
                        }
                        for (EngineNotifier.UserEventPayload ev : outcome.events()) {
                            currentNotifier.notifyUserEvent(userId, ev);
                        }
                    }
                }
            } catch (RuntimeException ex) {
                // One user's failure must not block the others
                log.error("[FundingMonitor] Settlement failed (user={})", userId, ex);
                failures.put(userId, ex);
            }
        }

        return new BatchSettlement(allPayments, totalLiquidated, failures);
    }
}
