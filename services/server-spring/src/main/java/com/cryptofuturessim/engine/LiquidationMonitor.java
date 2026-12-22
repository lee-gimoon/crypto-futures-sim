package com.cryptofuturessim.engine;

import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import com.cryptofuturessim.domain.entity.OrderEntity;
import com.cryptofuturessim.domain.entity.PositionEntity;
import com.cryptofuturessim.domain.entity.TradeEntity;
import com.cryptofuturessim.domain.entity.UserEntity;
import com.cryptofuturessim.domain.enums.FeeRole;
import com.cryptofuturessim.domain.enums.LedgerType;
import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.OrderSide;
import com.cryptofuturessim.domain.enums.OrderStatus;
import com.cryptofuturessim.domain.enums.OrderType;
import com.cryptofuturessim.domain.enums.PositionSide;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.enums.TradeAction;
import com.cryptofuturessim.domain.enums.UserEventType;
import com.cryptofuturessim.domain.repository.LedgerEntryRepository;
import com.cryptofuturessim.domain.repository.OrderRepository;
import com.cryptofuturessim.domain.repository.PositionRepository;
import com.cryptofuturessim.domain.repository.TradeRepository;
import com.cryptofuturessim.domain.repository.UserRepository;
import com.cryptofuturessim.dto.PositionDtos;
import com.cryptofuturessim.market.MarketEvents.MarketTickEvent;
import com.cryptofuturessim.market.MarketHub;
import com.cryptofuturessim.math.FuturesMath;
import com.cryptofuturessim.math.MathTypes;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Monitors market ticks with single-flight per-symbol evaluation and rescan coalescing:
 * pre-liquidation -> resting LIMIT Maker fills -> post-liquidation -> TP/SL Taker triggers.
 */
@Service
public class LiquidationMonitor {

    private static final Logger log = LoggerFactory.getLogger(LiquidationMonitor.class);
    private static final double QTY_EPSILON = 1e-9;

    private final OrderRepository orderRepository;
    private final PositionRepository positionRepository;
    private final UserRepository userRepository;
    private final TradeRepository tradeRepository;
    private final LedgerEntryRepository ledgerEntryRepository;
    private final MarketHub marketHub;
    private final UserLock userLock;
    private final AccountQueryService accountQueryService;
    private final FillExecutor fillExecutor;
    private final LiquidationSettlementService liquidationSettlementService;
    private final EngineMapper engineMapper;
    private final TransactionTemplate txTemplate;

    private volatile EngineNotifier notifier;

    private final Object lifecycleLock = new Object();
    private final Set<SymbolCode> inFlightSymbols = EnumSet.noneOf(SymbolCode.class);
    private final Set<SymbolCode> pendingRescan = EnumSet.noneOf(SymbolCode.class);
    private final Set<CompletableFuture<Void>> activeFutures = ConcurrentHashMap.newKeySet();
    private ExecutorService executor;
    private volatile boolean running = false;

    private final Consumer<MarketTickEvent> onTickHandler;

    public LiquidationMonitor(
            OrderRepository orderRepository,
            PositionRepository positionRepository,
            UserRepository userRepository,
            TradeRepository tradeRepository,
            LedgerEntryRepository ledgerEntryRepository,
            MarketHub marketHub,
            UserLock userLock,
            AccountQueryService accountQueryService,
            FillExecutor fillExecutor,
            LiquidationSettlementService liquidationSettlementService,
            EngineMapper engineMapper,
            PlatformTransactionManager transactionManager
    ) {
        this.orderRepository = orderRepository;
        this.positionRepository = positionRepository;
        this.userRepository = userRepository;
        this.tradeRepository = tradeRepository;
        this.ledgerEntryRepository = ledgerEntryRepository;
        this.marketHub = marketHub;
        this.userLock = userLock;
        this.accountQueryService = accountQueryService;
        this.fillExecutor = fillExecutor;
        this.liquidationSettlementService = liquidationSettlementService;
        this.engineMapper = engineMapper;
        this.txTemplate = new TransactionTemplate(transactionManager);
        this.onTickHandler = this::handleTick;
    }

    private void handleTick(MarketTickEvent tick) {
        if (!running || !marketHub.isLiquidationMonitoringActive()) {
            return;
        }
        scheduleTick(tick.symbol()).exceptionally(err -> {
            if (running) {
                log.error("[LiquidationMonitor] Tick evaluation error", err);
            }
            return null;
        });
    }

    private record UserEvalOutcome(
            EngineNotifier.AccountSnapshotPayload snapshot,
            List<EngineNotifier.UserEventPayload> events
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
            ensureExecutorLocked();
        }
        marketHub.onTick(onTickHandler);
    }

    @PreDestroy
    public void stop() {
        ExecutorService toShutdown;
        synchronized (lifecycleLock) {
            if (!running && executor == null) {
                return;
            }
            running = false;
            toShutdown = executor;
            if (toShutdown != null) {
                toShutdown.shutdown();
            }
        }
        marketHub.offTick(onTickHandler);
        waitForPending();
        if (toShutdown != null) {
            shutdownExecutor(toShutdown);
        }
        synchronized (lifecycleLock) {
            if (executor == toShutdown) {
                executor = null;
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

    public CompletableFuture<Void> scheduleTick(SymbolCode symbol) {
        if (!marketHub.isLiquidationMonitoringActive()) {
            return CompletableFuture.completedFuture(null);
        }

        CompletableFuture<Void> future;
        synchronized (lifecycleLock) {
            if (!running || executor == null || executor.isShutdown()) {
                return CompletableFuture.completedFuture(null);
            }
            if (!inFlightSymbols.add(symbol)) {
                pendingRescan.add(symbol);
                return CompletableFuture.completedFuture(null);
            }
            ExecutorService exec = executor;
            future = new CompletableFuture<>();
            activeFutures.add(future);
            try {
                exec.execute(() -> runSymbolLoop(symbol, future));
            } catch (RejectedExecutionException ex) {
                inFlightSymbols.remove(symbol);
                activeFutures.remove(future);
                future.completeExceptionally(ex);
            }
        }
        return future;
    }

    public void processTick(SymbolCode symbol) {
        scheduleTick(symbol).join();
        waitForPending();
    }

    private void runSymbolLoop(SymbolCode symbol, CompletableFuture<Void> future) {
        try {
            while (true) {
                synchronized (lifecycleLock) {
                    pendingRescan.remove(symbol);
                }
                evaluateSymbol(symbol);
                boolean keepGoing;
                synchronized (lifecycleLock) {
                    if (pendingRescan.contains(symbol)
                            && running
                            && marketHub.isLiquidationMonitoringActive()) {
                        keepGoing = true;
                    } else {
                        inFlightSymbols.remove(symbol);
                        activeFutures.remove(future);
                        keepGoing = false;
                    }
                }
                if (!keepGoing) {
                    break;
                }
            }
            future.complete(null);
        } catch (Throwable ex) {
            synchronized (lifecycleLock) {
                inFlightSymbols.remove(symbol);
                activeFutures.remove(future);
            }
            future.completeExceptionally(ex);
        }
    }

    private ExecutorService ensureExecutorLocked() {
        if (executor == null || executor.isShutdown()) {
            executor = Executors.newSingleThreadExecutor(r -> {
                Thread t = new Thread(r, "liquidation-monitor");
                t.setDaemon(true);
                return t;
            });
        }
        return executor;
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

    private void evaluateSymbol(SymbolCode symbol) {
        if (!marketHub.isLiquidationMonitoringActive()) {
            return;
        }
        List<String> orderUsers = orderRepository.findDistinctUserIdsBySymbolAndStatusAndType(
                symbol, OrderStatus.OPEN, OrderType.LIMIT
        );
        List<String> posUsers = positionRepository.findDistinctUserIdsBySymbol(symbol);

        Set<String> userIds = new LinkedHashSet<>(orderUsers.size() + posUsers.size());
        userIds.addAll(orderUsers);
        userIds.addAll(posUsers);

        for (String userId : userIds) {
            try {
                evaluateUserForSymbol(userId, symbol);
            } catch (RuntimeException ex) {
                // One user's failure must not block the others; the next tick retries this user.
                log.error("[LiquidationMonitor] Evaluation failed (user={}, symbol={})", userId, symbol, ex);
            }
        }
    }

    private void evaluateUserForSymbol(String userId, SymbolCode symbol) {
        UserEvalOutcome outcome = userLock.withLock(userId, () -> {
            if (!marketHub.isLiquidationMonitoringActive()) {
                return new UserEvalOutcome(null, List.of());
            }

            double markPrice = marketHub.getMarkPrices().get(symbol);
            LiquidationSettlementService.LiquidationSettlementResult preLiq =
                    liquidationSettlementService.settleUserLiquidations(userId, symbol);
            boolean mutated = preLiq.mutated();
            List<EngineNotifier.UserEventPayload> events = new ArrayList<>(preLiq.events());

            // Step 1: Evaluate resting LIMIT orders on `symbol` (Maker 0.02%)
            List<OrderEntity> openLimits = new ArrayList<>(
                    orderRepository.findByUserIdAndSymbolAndStatusAndType(
                            userId, symbol, OrderStatus.OPEN, OrderType.LIMIT
                    )
            );
            openLimits.sort(Comparator.comparing(OrderEntity::getCreatedAt).thenComparing(OrderEntity::getId));

            for (OrderEntity staleOrder : openLimits) {
                OrderEntity order = orderRepository.findById(staleOrder.getId()).orElse(null);
                if (order == null || order.getStatus() != OrderStatus.OPEN || order.getPrice() == null) {
                    continue;
                }
                double limitPrice = order.getPrice();
                boolean crossed = (order.getSide() == OrderSide.BUY && markPrice <= limitPrice)
                        || (order.getSide() == OrderSide.SELL && markPrice >= limitPrice);
                if (!crossed) {
                    continue;
                }

                PositionEntity existingPos = positionRepository.findByUserIdAndSymbol(userId, symbol).orElse(null);
                PositionSide intendedSide = order.getSide() == OrderSide.BUY ? PositionSide.LONG : PositionSide.SHORT;

                double execQty = order.getQuantity();
                if (order.isReduceOnly()) {
                    if (existingPos == null || existingPos.getSide() == intendedSide) {
                        order.setStatus(OrderStatus.CANCELED);
                        order.setLockedMargin(0.0);
                        orderRepository.saveAndFlush(order);
                        mutated = true;
                        continue;
                    }
                    execQty = Math.min(order.getQuantity(), existingPos.getQuantity());
                } else {
                    if (!hasEnoughMarginForLimitFill(order, existingPos, intendedSide, symbol, limitPrice, execQty, userId)) {
                        order.setStatus(OrderStatus.REJECTED);
                        order.setLockedMargin(0.0);
                        order.setRejectReason("가용 증거금 부족으로 지정가 주문이 거절되었습니다.");
                        orderRepository.saveAndFlush(order);
                        mutated = true;
                        continue;
                    }
                }

                final double finalExecQty = execQty;
                final String orderId = order.getId();
                FillExecutor.ExecuteFillResult fillRes = txTemplate.execute(status -> {
                    OrderEntity txOrder = orderRepository.findById(orderId).orElse(null);
                    if (txOrder == null || txOrder.getStatus() != OrderStatus.OPEN || txOrder.getPrice() == null) {
                        return null;
                    }
                    // Persist FILLED before executeFill so cancelMatchingOpenOrders never cancels this order
                    txOrder.setStatus(OrderStatus.FILLED);
                    txOrder.setFilledQuantity(finalExecQty);
                    txOrder.setAvgFillPrice(limitPrice);
                    txOrder.setLockedMargin(0.0);
                    txOrder.setFilledAt(Instant.now());
                    orderRepository.saveAndFlush(txOrder);

                    return fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                            userId,
                            txOrder.getId(),
                            symbol,
                            txOrder.getSide(),
                            txOrder.getMarginMode(),
                            txOrder.getLeverage(),
                            finalExecQty,
                            limitPrice,
                            FeeRole.MAKER,
                            txOrder.isReduceOnly(),
                            txOrder.getTakeProfitPrice(),
                            txOrder.getStopLossPrice()
                    ));
                });

                if (fillRes != null) {
                    mutated = true;
                    events.add(new EngineNotifier.UserEventPayload(
                            UserEventType.ORDER_FILLED,
                            "지정가 주문 체결",
                            symbol + " " + order.getSide() + " " + formatNumber(finalExecQty)
                                    + " @ " + formatNumber(limitPrice) + " (Maker)",
                            symbol,
                            fillRes.realizedPnl() != 0.0 ? fillRes.realizedPnl() : null
                    ));
                }
            }

            // Step 2 & 3: Check ISOLATED and CROSS liquidation
            LiquidationSettlementService.LiquidationSettlementResult postLiq =
                    liquidationSettlementService.settleUserLiquidations(userId, symbol);
            if (postLiq.mutated()) {
                mutated = true;
                events.addAll(postLiq.events());
            }

            // Step 4: Check TP/SL trigger for remaining position on `symbol` (Taker 0.05%)
            PositionEntity posForTpSl = positionRepository.findByUserIdAndSymbol(userId, symbol).orElse(null);
            if (posForTpSl != null
                    && (posForTpSl.getTakeProfitPrice() != null || posForTpSl.getStopLossPrice() != null)) {
                MathTypes.TpSlTrigger trigger = FuturesMath.isTpSlTriggered(
                        posForTpSl.getSide(),
                        markPrice,
                        posForTpSl.getTakeProfitPrice(),
                        posForTpSl.getStopLossPrice()
                );

                if (trigger != null) {
                    double roundedMark = FuturesMath.roundPrice(symbol, markPrice);
                    double realizedPnl = FuturesMath.calculateUnrealizedPnl(
                            posForTpSl.getSide(), posForTpSl.getEntryPrice(), roundedMark, posForTpSl.getQuantity()
                    );
                    double fee = FuturesMath.calculateFee(roundedMark, posForTpSl.getQuantity(), FeeRole.TAKER);
                    OrderSide closeSide = posForTpSl.getSide() == PositionSide.LONG ? OrderSide.SELL : OrderSide.BUY;
                    OrderType triggerType = trigger == MathTypes.TpSlTrigger.TP
                            ? OrderType.TAKE_PROFIT_MARKET
                            : OrderType.STOP_MARKET;
                    Instant now = Instant.now();

                    boolean triggered = Boolean.TRUE.equals(txTemplate.execute(status -> {
                        UserEntity user = userRepository.findById(userId).orElse(null);
                        PositionEntity txPos = positionRepository.findById(posForTpSl.getId()).orElse(null);
                        if (user == null || txPos == null) {
                            return false;
                        }

                        long baseMs = engineMapper.nextMonotonicTxBaseMs(userId, user.getLastResetAt());
                        Instant txDate = Instant.ofEpochMilli(baseMs);
                        double balanceAfterPnl = FuturesMath.roundUsdt(user.getWalletBalance() + realizedPnl);
                        double newBalance = FuturesMath.roundUsdt(balanceAfterPnl - fee);

                        user.setWalletBalance(newBalance);
                        userRepository.saveAndFlush(user);

                        positionRepository.delete(txPos);
                        positionRepository.flush();

                        OrderEntity triggeredOrder = orderRepository
                                .findFirstByUserIdAndSymbolAndStatusAndType(userId, symbol, OrderStatus.OPEN, triggerType)
                                .orElse(null);
                        if (triggeredOrder != null) {
                            triggeredOrder.setStatus(OrderStatus.TRIGGERED);
                            triggeredOrder.setFilledQuantity(txPos.getQuantity());
                            triggeredOrder.setAvgFillPrice(roundedMark);
                            triggeredOrder.setFilledAt(now);
                            triggeredOrder.setLockedMargin(0.0);
                            orderRepository.saveAndFlush(triggeredOrder);
                        }

                        String excludeId = triggeredOrder != null ? triggeredOrder.getId() : null;
                        List<OrderEntity> siblingOrders = orderRepository
                                .findByUserIdAndSymbolAndStatus(userId, symbol, OrderStatus.OPEN)
                                .stream()
                                .filter(o -> !o.getId().equals(excludeId))
                                .filter(o -> isTpSlOrder(o) || o.isReduceOnly())
                                .toList();
                        if (!siblingOrders.isEmpty()) {
                            for (OrderEntity sib : siblingOrders) {
                                sib.setStatus(OrderStatus.CANCELED);
                                sib.setLockedMargin(0.0);
                            }
                            orderRepository.saveAllAndFlush(siblingOrders);
                        }

                        TradeEntity trade = new TradeEntity();
                        trade.setId(EngineMapper.nextId());
                        trade.setUserId(userId);
                        trade.setOrderId(excludeId);
                        trade.setSymbol(symbol);
                        trade.setSide(closeSide);
                        trade.setPositionSide(txPos.getSide());
                        trade.setAction(TradeAction.CLOSE);
                        trade.setPrice(roundedMark);
                        trade.setQuantity(txPos.getQuantity());
                        trade.setNotional(FuturesMath.roundUsdt(roundedMark * txPos.getQuantity()));
                        trade.setFee(fee);
                        trade.setFeeRole(FeeRole.TAKER);
                        trade.setRealizedPnl(realizedPnl);
                        trade.setCreatedAt(txDate);
                        tradeRepository.saveAndFlush(trade);

                        if (realizedPnl != 0.0) {
                            LedgerEntryEntity pnlLedger = new LedgerEntryEntity();
                            pnlLedger.setId(EngineMapper.nextId());
                            pnlLedger.setUserId(userId);
                            pnlLedger.setType(LedgerType.REALIZED_PNL);
                            pnlLedger.setAmount(realizedPnl);
                            pnlLedger.setBalanceAfter(balanceAfterPnl);
                            pnlLedger.setSymbol(symbol);
                            pnlLedger.setNote(symbol + " " + trigger + " 트리거 청산 손익");
                            pnlLedger.setCreatedAt(txDate);
                            ledgerEntryRepository.saveAndFlush(pnlLedger);
                        }

                        LedgerEntryEntity feeLedger = new LedgerEntryEntity();
                        feeLedger.setId(EngineMapper.nextId());
                        feeLedger.setUserId(userId);
                        feeLedger.setType(LedgerType.FEE);
                        feeLedger.setAmount(fee == 0.0 ? 0.0 : -fee);
                        feeLedger.setBalanceAfter(newBalance);
                        feeLedger.setSymbol(symbol);
                        feeLedger.setNote(symbol + " " + trigger + " 청산 수수료 (TAKER)");
                        feeLedger.setCreatedAt(txDate.plusMillis(1));
                        ledgerEntryRepository.saveAndFlush(feeLedger);
                        return true;
                    }));

                    if (triggered) {
                        mutated = true;
                        events.add(new EngineNotifier.UserEventPayload(
                                UserEventType.TPSL_TRIGGERED,
                                trigger == MathTypes.TpSlTrigger.TP ? "익절(TP) 트리거 체결" : "손절(SL) 트리거 체결",
                                symbol + " " + posForTpSl.getSide() + " " + trigger + " @ " + formatNumber(roundedMark),
                                symbol,
                                realizedPnl
                        ));
                    }
                }
            }

            EngineNotifier.AccountSnapshotPayload snapshot = null;
            if (mutated) {
                UserSnapshotResult snap = accountQueryService.buildUserSnapshot(userId);
                snapshot = new EngineNotifier.AccountSnapshotPayload(
                        snap.account(), snap.positions(), snap.openOrders()
                );
            }
            return new UserEvalOutcome(snapshot, events);
        });

        EngineNotifier currentNotifier = this.notifier;
        if (currentNotifier != null && outcome != null) {
            if (outcome.snapshot() != null) {
                currentNotifier.notifyAccountUpdate(userId, outcome.snapshot());
            }
            for (EngineNotifier.UserEventPayload ev : outcome.events()) {
                currentNotifier.notifyUserEvent(userId, ev);
            }
        }
    }

    private boolean hasEnoughMarginForLimitFill(
            OrderEntity order,
            PositionEntity existingPos,
            PositionSide intendedSide,
            SymbolCode symbol,
            double limitPrice,
            double execQty,
            String userId
    ) {
        UserSnapshotResult snap = accountQueryService.buildUserSnapshot(userId);
        double rawFreeMargin = accountQueryService.computeRawFreeMargin(snap);
        double availWithRelease = rawFreeMargin + order.getLockedMargin();

        if (existingPos == null || existingPos.getSide() == intendedSide) {
            int effLev = (existingPos != null && existingPos.getSide() == intendedSide)
                    ? existingPos.getLeverage()
                    : order.getLeverage();
            double reqMargin = FuturesMath.roundUsdt(
                    FuturesMath.calculateInitialMargin(limitPrice, execQty, effLev)
                            + FuturesMath.calculateFee(limitPrice, execQty, FeeRole.MAKER)
            );
            double entryCapacity = FuturesMath.calculateEntryMarginCapacity(
                    existingPos != null ? existingPos.getMarginMode() : order.getMarginMode(),
                    availWithRelease,
                    snap.user().getWalletBalance(),
                    snap.account().isolatedUsed()
            );
            return entryCapacity + QTY_EPSILON >= reqMargin;
        }

        if (execQty > existingPos.getQuantity() + QTY_EPSILON) {
            double closeQty = existingPos.getQuantity();
            double remQty = FuturesMath.roundQuantity(symbol, execQty - closeQty);
            double closePnl = FuturesMath.calculateUnrealizedPnl(
                    existingPos.getSide(), existingPos.getEntryPrice(), limitPrice, closeQty
            );
            double closeFee = FuturesMath.calculateFee(limitPrice, closeQty, FeeRole.MAKER);
            double releasedMargin = existingPos.getMarginMode() == MarginMode.ISOLATED
                    ? existingPos.getIsolatedMargin()
                    : FuturesMath.calculateInitialMargin(
                    existingPos.getEntryPrice(), closeQty, existingPos.getLeverage()
            );
            double existingCrossUPnL = existingPos.getMarginMode() == MarginMode.CROSS
                    ? snap.positions().stream()
                    .filter(p -> p.symbol() == symbol)
                    .mapToDouble(PositionDtos.EnrichedPositionDto::unrealizedPnl)
                    .findFirst()
                    .orElse(0.0)
                    : 0.0;
            double postCloseAvail = availWithRelease + releasedMargin + closePnl - existingCrossUPnL - closeFee;
            double remReq = FuturesMath.roundUsdt(
                    FuturesMath.calculateInitialMargin(limitPrice, remQty, order.getLeverage())
                            + FuturesMath.calculateFee(limitPrice, remQty, FeeRole.MAKER)
            );
            double postCloseCapacity = FuturesMath.calculateEntryMarginCapacity(
                    order.getMarginMode(),
                    postCloseAvail,
                    snap.user().getWalletBalance() + closePnl - closeFee,
                    snap.account().isolatedUsed() - existingPos.getIsolatedMargin()
            );
            return postCloseCapacity + QTY_EPSILON >= remReq;
        }

        return true;
    }

    private static boolean isTpSlOrder(OrderEntity order) {
        return order.getType() == OrderType.TAKE_PROFIT_MARKET || order.getType() == OrderType.STOP_MARKET;
    }

    private static String formatNumber(double value) {
        if (value == 0.0) {
            return "0";
        }
        return BigDecimal.valueOf(value).stripTrailingZeros().toPlainString();
    }
}
