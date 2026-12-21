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
import com.cryptofuturessim.market.MarketHub;
import com.cryptofuturessim.math.FuturesMath;
import com.cryptofuturessim.math.MathTypes;
import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Two-pass liquidation settlement (Pass 1: ISOLATED, Pass 2: CROSS with wallet clamp).
 * MUST be called inside {@link UserLock#withLock(String, java.util.function.Supplier)}.
 */
@Service
public class LiquidationSettlementService {

    private final UserRepository userRepository;
    private final PositionRepository positionRepository;
    private final OrderRepository orderRepository;
    private final TradeRepository tradeRepository;
    private final LedgerEntryRepository ledgerEntryRepository;
    private final MarketHub marketHub;
    private final AccountQueryService accountQueryService;
    private final EngineMapper engineMapper;
    private final TransactionTemplate txTemplate;

    public LiquidationSettlementService(
            UserRepository userRepository,
            PositionRepository positionRepository,
            OrderRepository orderRepository,
            TradeRepository tradeRepository,
            LedgerEntryRepository ledgerEntryRepository,
            MarketHub marketHub,
            AccountQueryService accountQueryService,
            EngineMapper engineMapper,
            PlatformTransactionManager transactionManager
    ) {
        this.userRepository = userRepository;
        this.positionRepository = positionRepository;
        this.orderRepository = orderRepository;
        this.tradeRepository = tradeRepository;
        this.ledgerEntryRepository = ledgerEntryRepository;
        this.marketHub = marketHub;
        this.accountQueryService = accountQueryService;
        this.engineMapper = engineMapper;
        this.txTemplate = new TransactionTemplate(transactionManager);
    }

    public record LiquidationSettlementResult(
            boolean mutated,
            List<EngineNotifier.UserEventPayload> events,
            EngineNotifier.AccountSnapshotPayload snapshot
    ) {
        public static LiquidationSettlementResult empty() {
            return new LiquidationSettlementResult(false, List.of(), null);
        }
    }

    private record CrossLiquidationItem(
            PositionEntity position,
            SymbolCode symbol,
            double markPrice,
            double pnl
    ) {
    }

    public LiquidationSettlementResult settleUserLiquidations(String userId, SymbolCode triggerSymbol) {
        if (!marketHub.isLiquidationMonitoringActive()) {
            return LiquidationSettlementResult.empty();
        }

        Map<SymbolCode, Double> markPrices = marketHub.getMarkPrices();

        // Fast pre-check outside a write transaction
        UserEntity user = userRepository.findById(userId).orElse(null);
        List<PositionEntity> positions = positionRepository.findByUserIdOrderByOpenedAtAsc(userId);
        if (user == null || positions.isEmpty()) {
            return LiquidationSettlementResult.empty();
        }
        List<OrderEntity> openOrders = orderRepository.findByUserIdAndStatus(userId, OrderStatus.OPEN);

        boolean hasLiquidatedIsolated = positions.stream().anyMatch(p ->
                p.getMarginMode() == MarginMode.ISOLATED
                        && FuturesMath.isIsolatedLiquidated(
                        p.getSymbol(),
                        p.getSide(),
                        p.getEntryPrice(),
                        markPrices.get(p.getSymbol()),
                        p.getQuantity(),
                        p.getIsolatedMargin()
                )
        );

        boolean crossPreCheck = positions.stream().anyMatch(p -> p.getMarginMode() == MarginMode.CROSS)
                && FuturesMath.calculateAccountMetrics(new MathTypes.AccountMetricsInput(
                user.getWalletBalance(),
                user.getInitialBalance(),
                0.0,
                0,
                positions.stream().map(EngineMapper::toPositionMathInput).toList(),
                openOrders.stream().map(o -> new MathTypes.OpenOrderMarginInput(o.getLockedMargin())).toList(),
                markPrices
        )).isCrossLiquidated();

        if (!hasLiquidatedIsolated && !crossPreCheck) {
            return LiquidationSettlementResult.empty();
        }

        LiquidationSettlementResult txResult = txTemplate.execute(status -> {
            if (!marketHub.isLiquidationMonitoringActive()) {
                return LiquidationSettlementResult.empty();
            }

            UserEntity freshUser = userRepository.findById(userId).orElse(null);
            if (freshUser == null) {
                return LiquidationSettlementResult.empty();
            }

            List<PositionEntity> txPositions = positionRepository.findByUserIdOrderByOpenedAtAsc(userId);
            if (txPositions.isEmpty()) {
                return LiquidationSettlementResult.empty();
            }

            double currentBalance = freshUser.getWalletBalance();
            long nextTsMs = engineMapper.nextMonotonicTxBaseMs(userId, freshUser.getLastResetAt());
            boolean mutated = false;
            List<EngineNotifier.UserEventPayload> events = new ArrayList<>();

            // Pass 1: ISOLATED liquidations
            boolean hasCrossPositions = txPositions.stream().anyMatch(p -> p.getMarginMode() == MarginMode.CROSS);
            List<PositionEntity> remainingIso = new ArrayList<>(
                    txPositions.stream().filter(p -> p.getMarginMode() == MarginMode.ISOLATED).toList()
            );

            for (PositionEntity isoPos : txPositions) {
                if (isoPos.getMarginMode() != MarginMode.ISOLATED) {
                    continue;
                }
                SymbolCode sym = isoPos.getSymbol();
                double symMark = markPrices.get(sym);
                boolean liquidated = FuturesMath.isIsolatedLiquidated(
                        sym,
                        isoPos.getSide(),
                        isoPos.getEntryPrice(),
                        symMark,
                        isoPos.getQuantity(),
                        isoPos.getIsolatedMargin()
                );
                if (!liquidated) {
                    continue;
                }

                double loss = FuturesMath.roundUsdt(isoPos.getIsolatedMargin());
                double otherIsolatedUsed = FuturesMath.roundUsdt(
                        remainingIso.stream()
                                .filter(p -> !p.getId().equals(isoPos.getId()))
                                .mapToDouble(PositionEntity::getIsolatedMargin)
                                .sum()
                );
                remainingIso.removeIf(p -> p.getId().equals(isoPos.getId()));

                double newBalance = hasCrossPositions
                        ? FuturesMath.roundUsdt(currentBalance - loss)
                        : FuturesMath.roundUsdt(Math.max(otherIsolatedUsed, currentBalance - loss));
                double ledgerDelta = FuturesMath.roundUsdt(newBalance - currentBalance);
                double realizedPnl = ledgerDelta;
                currentBalance = newBalance;

                double roundedMark = FuturesMath.roundPrice(sym, symMark);
                OrderSide closeSide = isoPos.getSide() == PositionSide.LONG ? OrderSide.SELL : OrderSide.BUY;
                Instant txDate = Instant.ofEpochMilli(nextTsMs++);
                Instant ledgerDate = Instant.ofEpochMilli(nextTsMs++);

                freshUser.setWalletBalance(newBalance);
                userRepository.saveAndFlush(freshUser);

                positionRepository.delete(isoPos);
                positionRepository.flush();

                markSymbolTpSlAndReduceOnlyLiquidated(userId, sym);
                saveLiquidationTrade(userId, sym, closeSide, isoPos.getSide(), roundedMark,
                        isoPos.getQuantity(), realizedPnl, txDate);
                saveLiquidationLedger(userId, ledgerDelta, newBalance, sym,
                        sym + " 격리(ISOLATED) 포지션 강제청산", ledgerDate);

                mutated = true;
                events.add(new EngineNotifier.UserEventPayload(
                        UserEventType.LIQUIDATION,
                        "격리 포지션 강제청산",
                        sym + " " + isoPos.getSide() + " 포지션이 강제청산되었습니다.",
                        sym,
                        realizedPnl
                ));
            }

            // Pass 2: CROSS liquidation
            List<PositionEntity> allPositionsAfterIso = positionRepository.findByUserIdOrderByOpenedAtAsc(userId);
            List<OrderEntity> openOrdersAfterIso = orderRepository.findByUserIdAndStatus(userId, OrderStatus.OPEN);
            List<PositionEntity> crossPositions = allPositionsAfterIso.stream()
                    .filter(p -> p.getMarginMode() == MarginMode.CROSS)
                    .toList();

            if (!crossPositions.isEmpty()) {
                MathTypes.ComputedAccountResult computed = FuturesMath.calculateAccountMetrics(
                        new MathTypes.AccountMetricsInput(
                                currentBalance,
                                freshUser.getInitialBalance(),
                                0.0,
                                0,
                                allPositionsAfterIso.stream().map(EngineMapper::toPositionMathInput).toList(),
                                openOrdersAfterIso.stream()
                                        .map(o -> new MathTypes.OpenOrderMarginInput(o.getLockedMargin()))
                                        .toList(),
                                markPrices
                        )
                );

                if (computed.isCrossLiquidated()) {
                    Set<SymbolCode> crossSymbolSet = EnumSet.noneOf(SymbolCode.class);
                    List<SymbolCode> crossSymbols = new ArrayList<>(crossPositions.size());
                    for (PositionEntity cp : crossPositions) {
                        crossSymbolSet.add(cp.getSymbol());
                        crossSymbols.add(cp.getSymbol());
                    }

                    cancelOrdersForCrossLiquidation(openOrdersAfterIso, crossSymbolSet);

                    List<CrossLiquidationItem> crossItems = new ArrayList<>(crossPositions.size());
                    double rawCrossPnlSum = 0.0;
                    for (PositionEntity cp : crossPositions) {
                        SymbolCode cpSym = cp.getSymbol();
                        double cpMark = FuturesMath.roundPrice(cpSym, markPrices.get(cpSym));
                        double cpPnl = FuturesMath.calculateUnrealizedPnl(
                                cp.getSide(), cp.getEntryPrice(), cpMark, cp.getQuantity()
                        );
                        crossItems.add(new CrossLiquidationItem(cp, cpSym, cpMark, cpPnl));
                        rawCrossPnlSum += cpPnl;
                    }

                    double totalCrossPnl = FuturesMath.roundUsdt(rawCrossPnlSum);
                    double isolatedUsed = FuturesMath.roundUsdt(
                            allPositionsAfterIso.stream()
                                    .filter(p -> p.getMarginMode() == MarginMode.ISOLATED)
                                    .mapToDouble(PositionEntity::getIsolatedMargin)
                                    .sum()
                    );
                    double rawBalance = FuturesMath.roundUsdt(currentBalance + totalCrossPnl);
                    double clampedBalance = FuturesMath.roundUsdt(Math.max(isolatedUsed, rawBalance));
                    double ledgerDelta = FuturesMath.roundUsdt(clampedBalance - currentBalance);

                    double[] adjustedPnls = distributeCrossClampOffset(crossItems, totalCrossPnl, ledgerDelta);

                    for (int i = 0; i < crossItems.size(); i++) {
                        CrossLiquidationItem item = crossItems.get(i);
                        PositionEntity cp = item.position();
                        double realizedPnl = adjustedPnls[i];
                        OrderSide closeSide = cp.getSide() == PositionSide.LONG ? OrderSide.SELL : OrderSide.BUY;

                        positionRepository.delete(cp);
                        positionRepository.flush();

                        saveLiquidationTrade(userId, item.symbol(), closeSide, cp.getSide(), item.markPrice(),
                                cp.getQuantity(), realizedPnl, Instant.ofEpochMilli(nextTsMs++));

                        events.add(new EngineNotifier.UserEventPayload(
                                UserEventType.LIQUIDATION,
                                "교차 포지션 강제청산",
                                item.symbol() + " " + cp.getSide() + " 교차 포지션이 강제청산되었습니다.",
                                item.symbol(),
                                realizedPnl
                        ));
                    }

                    SymbolCode ledgerSym = (triggerSymbol != null && crossSymbolSet.contains(triggerSymbol))
                            ? triggerSymbol
                            : crossSymbols.get(0);

                    freshUser.setWalletBalance(clampedBalance);
                    userRepository.saveAndFlush(freshUser);

                    saveLiquidationLedger(userId, ledgerDelta, clampedBalance, ledgerSym,
                            "교차(CROSS) 포지션 일괄 강제청산", Instant.ofEpochMilli(nextTsMs++));

                    mutated = true;
                }
            }

            if (!mutated) {
                return LiquidationSettlementResult.empty();
            }

            UserSnapshotResult snap = accountQueryService.buildUserSnapshot(userId);
            return new LiquidationSettlementResult(
                    true,
                    events,
                    new EngineNotifier.AccountSnapshotPayload(snap.account(), snap.positions(), snap.openOrders())
            );
        });

        return txResult != null ? txResult : LiquidationSettlementResult.empty();
    }

    private double[] distributeCrossClampOffset(
            List<CrossLiquidationItem> crossItems,
            double totalCrossPnl,
            double ledgerDelta
    ) {
        double[] adjustedPnls = new double[crossItems.size()];
        for (int i = 0; i < crossItems.size(); i++) {
            adjustedPnls[i] = crossItems.get(i).pnl();
        }
        if (ledgerDelta == totalCrossPnl || crossItems.isEmpty()) {
            return adjustedPnls;
        }

        double clampOffset = FuturesMath.roundUsdt(ledgerDelta - totalCrossPnl);
        List<Integer> losingIndices = new ArrayList<>();
        double totalLoss = 0.0;
        for (int i = 0; i < crossItems.size(); i++) {
            double pnl = crossItems.get(i).pnl();
            if (pnl < 0.0) {
                losingIndices.add(i);
                totalLoss += Math.abs(pnl);
            }
        }

        if (!losingIndices.isEmpty() && totalLoss > 0.0) {
            for (int i = 0; i < losingIndices.size() - 1; i++) {
                int idx = losingIndices.get(i);
                double pnl = crossItems.get(idx).pnl();
                adjustedPnls[idx] = FuturesMath.roundUsdt(
                        pnl + FuturesMath.roundUsdt(clampOffset * (Math.abs(pnl) / totalLoss))
                );
            }
            int lastIdx = losingIndices.get(losingIndices.size() - 1);
            adjustedPnls[lastIdx] = FuturesMath.roundUsdt(ledgerDelta - sumExcept(adjustedPnls, lastIdx));
        } else {
            int lastIdx = crossItems.size() - 1;
            adjustedPnls[lastIdx] = FuturesMath.roundUsdt(ledgerDelta - sumExcept(adjustedPnls, lastIdx));
        }
        return adjustedPnls;
    }

    private static double sumExcept(double[] values, int excludedIndex) {
        double sum = 0.0;
        for (int i = 0; i < values.length; i++) {
            if (i != excludedIndex) {
                sum += values[i];
            }
        }
        return sum;
    }

    private void markSymbolTpSlAndReduceOnlyLiquidated(String userId, SymbolCode symbol) {
        List<OrderEntity> liqOrders = orderRepository
                .findByUserIdAndSymbolAndStatus(userId, symbol, OrderStatus.OPEN)
                .stream()
                .filter(o -> isTpSlOrder(o) || o.isReduceOnly())
                .toList();
        if (!liqOrders.isEmpty()) {
            for (OrderEntity ord : liqOrders) {
                ord.setStatus(OrderStatus.LIQUIDATED);
                ord.setLockedMargin(0.0);
            }
            orderRepository.saveAllAndFlush(liqOrders);
        }
    }

    private void cancelOrdersForCrossLiquidation(List<OrderEntity> openOrders, Set<SymbolCode> crossSymbols) {
        List<OrderEntity> toCancel = openOrders.stream()
                .filter(o -> !o.isReduceOnly() || crossSymbols.contains(o.getSymbol()))
                .toList();
        if (!toCancel.isEmpty()) {
            for (OrderEntity ord : toCancel) {
                ord.setStatus(OrderStatus.CANCELED);
                ord.setLockedMargin(0.0);
            }
            orderRepository.saveAllAndFlush(toCancel);
        }
    }

    private static boolean isTpSlOrder(OrderEntity order) {
        return order.getType() == OrderType.TAKE_PROFIT_MARKET || order.getType() == OrderType.STOP_MARKET;
    }

    private void saveLiquidationTrade(
            String userId,
            SymbolCode symbol,
            OrderSide closeSide,
            PositionSide positionSide,
            double price,
            double quantity,
            double realizedPnl,
            Instant createdAt
    ) {
        TradeEntity trade = new TradeEntity();
        trade.setId(EngineMapper.nextId());
        trade.setUserId(userId);
        trade.setOrderId(null);
        trade.setSymbol(symbol);
        trade.setSide(closeSide);
        trade.setPositionSide(positionSide);
        trade.setAction(TradeAction.LIQUIDATION);
        trade.setPrice(price);
        trade.setQuantity(quantity);
        trade.setNotional(FuturesMath.roundUsdt(price * quantity));
        trade.setFee(0.0);
        trade.setFeeRole(FeeRole.LIQUIDATION);
        trade.setRealizedPnl(realizedPnl);
        trade.setCreatedAt(createdAt);
        tradeRepository.saveAndFlush(trade);
    }

    private void saveLiquidationLedger(
            String userId,
            double amount,
            double balanceAfter,
            SymbolCode symbol,
            String note,
            Instant createdAt
    ) {
        LedgerEntryEntity entry = new LedgerEntryEntity();
        entry.setId(EngineMapper.nextId());
        entry.setUserId(userId);
        entry.setType(LedgerType.LIQUIDATION);
        entry.setAmount(amount);
        entry.setBalanceAfter(balanceAfter);
        entry.setSymbol(symbol);
        entry.setNote(note);
        entry.setCreatedAt(createdAt);
        ledgerEntryRepository.saveAndFlush(entry);
    }
}
