package com.cryptofuturessim.engine;

import com.cryptofuturessim.domain.entity.FundingPaymentEntity;
import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import com.cryptofuturessim.domain.entity.OrderEntity;
import com.cryptofuturessim.domain.entity.PositionEntity;
import com.cryptofuturessim.domain.entity.UserEntity;
import com.cryptofuturessim.domain.enums.LedgerType;
import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.OrderStatus;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.enums.UserEventType;
import com.cryptofuturessim.domain.repository.FundingPaymentRepository;
import com.cryptofuturessim.domain.repository.LedgerEntryRepository;
import com.cryptofuturessim.domain.repository.OrderRepository;
import com.cryptofuturessim.domain.repository.PositionRepository;
import com.cryptofuturessim.domain.repository.UserRepository;
import com.cryptofuturessim.dto.AccountDtos;
import com.cryptofuturessim.market.MarketHub;
import com.cryptofuturessim.math.FuturesMath;
import com.cryptofuturessim.math.MathTypes;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Settles funding payments for a single user across {@code targets}, then immediately
 * re-evaluates ISOLATED/CROSS liquidations under the same {@link UserLock}.
 * MUST be called inside {@link UserLock#withLock(String, java.util.function.Supplier)}.
 */
@Service
public class FundingSettlementService {

    private final UserRepository userRepository;
    private final PositionRepository positionRepository;
    private final OrderRepository orderRepository;
    private final FundingPaymentRepository fundingPaymentRepository;
    private final LedgerEntryRepository ledgerEntryRepository;
    private final MarketHub marketHub;
    private final AccountQueryService accountQueryService;
    private final LiquidationSettlementService liquidationSettlementService;
    private final EngineMapper engineMapper;
    private final TransactionTemplate txTemplate;

    public FundingSettlementService(
            UserRepository userRepository,
            PositionRepository positionRepository,
            OrderRepository orderRepository,
            FundingPaymentRepository fundingPaymentRepository,
            LedgerEntryRepository ledgerEntryRepository,
            MarketHub marketHub,
            AccountQueryService accountQueryService,
            LiquidationSettlementService liquidationSettlementService,
            EngineMapper engineMapper,
            PlatformTransactionManager transactionManager
    ) {
        this.userRepository = userRepository;
        this.positionRepository = positionRepository;
        this.orderRepository = orderRepository;
        this.fundingPaymentRepository = fundingPaymentRepository;
        this.ledgerEntryRepository = ledgerEntryRepository;
        this.marketHub = marketHub;
        this.accountQueryService = accountQueryService;
        this.liquidationSettlementService = liquidationSettlementService;
        this.engineMapper = engineMapper;
        this.txTemplate = new TransactionTemplate(transactionManager);
    }

    public record FundingSettlementTarget(
            SymbolCode symbol,
            Instant fundingTime,
            double fundingRate,
            double markPrice
    ) {
    }

    public record UserFundingSettlementResult(
            boolean mutated,
            List<AccountDtos.FundingPaymentDto> payments,
            List<EngineNotifier.UserEventPayload> events,
            int liquidatedCount,
            EngineNotifier.AccountSnapshotPayload snapshot
    ) {
        public static UserFundingSettlementResult empty() {
            return new UserFundingSettlementResult(false, List.of(), List.of(), 0, null);
        }
    }

    private record EligibleEntry(
            PositionEntity position,
            FundingSettlementTarget target,
            double roundedMark,
            double rawFee
    ) {
    }

    private record FundingTxOutcome(
            boolean mutated,
            List<AccountDtos.FundingPaymentDto> payments,
            List<EngineNotifier.UserEventPayload> events
    ) {
        static FundingTxOutcome empty() {
            return new FundingTxOutcome(false, List.of(), List.of());
        }
    }

    public UserFundingSettlementResult settleUserFunding(String userId, List<FundingSettlementTarget> targets) {
        if (targets == null || targets.isEmpty()) {
            return UserFundingSettlementResult.empty();
        }

        Map<SymbolCode, FundingSettlementTarget> targetBySymbol = new EnumMap<>(SymbolCode.class);
        for (FundingSettlementTarget target : targets) {
            targetBySymbol.put(target.symbol(), target);
        }

        Map<SymbolCode, Double> effectiveMarkPrices = new EnumMap<>(marketHub.getMarkPrices());
        for (FundingSettlementTarget target : targets) {
            effectiveMarkPrices.put(target.symbol(), FuturesMath.roundPrice(target.symbol(), target.markPrice()));
        }

        FundingTxOutcome txOutcome = txTemplate.execute(status -> {
            UserEntity freshUser = userRepository.findById(userId).orElse(null);
            if (freshUser == null) {
                return FundingTxOutcome.empty();
            }

            List<PositionEntity> txPositions = positionRepository.findByUserIdOrderByOpenedAtAsc(userId);
            if (txPositions.isEmpty()) {
                return FundingTxOutcome.empty();
            }
            List<OrderEntity> openOrders = orderRepository.findByUserIdAndStatus(userId, OrderStatus.OPEN);

            List<EligibleEntry> candidates = new ArrayList<>();
            for (PositionEntity pos : txPositions) {
                SymbolCode sym = pos.getSymbol();
                FundingSettlementTarget target = targetBySymbol.get(sym);
                if (target == null) {
                    continue;
                }
                if (pos.getOpenedAt().isAfter(target.fundingTime())) {
                    continue;
                }
                if (fundingPaymentRepository
                        .findByUserIdAndSymbolAndFundingTime(userId, sym, target.fundingTime())
                        .isPresent()) {
                    continue;
                }

                double roundedMark = FuturesMath.roundPrice(sym, target.markPrice());
                double rawFee = FuturesMath.calculateFundingFee(
                        pos.getSide(), roundedMark, pos.getQuantity(), target.fundingRate()
                );
                if (rawFee == 0.0) {
                    continue;
                }

                candidates.add(new EligibleEntry(pos, target, roundedMark, rawFee));
            }

            if (candidates.isEmpty()) {
                return FundingTxOutcome.empty();
            }

            // Order: credits (+) first -> CROSS debits -> ISOLATED debits -> symbol order
            candidates.sort(Comparator
                    .comparingInt((EligibleEntry entry) -> {
                        if (entry.rawFee() > 0.0) {
                            return 0;
                        }
                        return entry.position().getMarginMode() == MarginMode.CROSS ? 1 : 2;
                    })
                    .thenComparingInt(entry -> entry.target().symbol().ordinal()));

            double currentBalance = freshUser.getWalletBalance();
            Map<String, Double> isolatedMargins = new HashMap<>(txPositions.size());
            for (PositionEntity p : txPositions) {
                isolatedMargins.put(p.getId(), p.getIsolatedMargin());
            }
            long nextTsMs = engineMapper.nextMonotonicTxBaseMs(userId, freshUser.getLastResetAt());

            List<MathTypes.OpenOrderMarginInput> orderMarginInputs = openOrders.stream()
                    .map(o -> new MathTypes.OpenOrderMarginInput(o.getLockedMargin()))
                    .toList();

            List<AccountDtos.FundingPaymentDto> payments = new ArrayList<>(candidates.size());
            List<EngineNotifier.UserEventPayload> events = new ArrayList<>(candidates.size());
            boolean mutated = false;

            for (EligibleEntry entry : candidates) {
                PositionEntity pos = entry.position();
                FundingSettlementTarget target = entry.target();
                SymbolCode sym = target.symbol();
                MarginMode marginMode = pos.getMarginMode();
                double currentIsoMargin = isolatedMargins.getOrDefault(pos.getId(), pos.getIsolatedMargin());

                List<MathTypes.PositionMathInput> livePositionInputs = txPositions.stream()
                        .map(p -> new MathTypes.PositionMathInput(
                                p.getId(),
                                p.getSymbol(),
                                p.getSide(),
                                p.getMarginMode(),
                                p.getLeverage(),
                                p.getQuantity(),
                                p.getEntryPrice(),
                                isolatedMargins.getOrDefault(p.getId(), p.getIsolatedMargin()),
                                p.getTakeProfitPrice(),
                                p.getStopLossPrice()
                        ))
                        .toList();

                MathTypes.ComputedAccountResult liveMetrics = FuturesMath.calculateAccountMetrics(
                        new MathTypes.AccountMetricsInput(
                                currentBalance,
                                freshUser.getInitialBalance(),
                                0.0,
                                0,
                                livePositionInputs,
                                orderMarginInputs,
                                effectiveMarkPrices
                        )
                );

                double otherIsolatedUsed = txPositions.stream()
                        .filter(p -> p.getMarginMode() == MarginMode.ISOLATED && !p.getId().equals(pos.getId()))
                        .mapToDouble(p -> isolatedMargins.getOrDefault(p.getId(), p.getIsolatedMargin()))
                        .sum();

                MathTypes.FundingAllocationResult allocation = FuturesMath.allocateFundingPayment(
                        new MathTypes.FundingAllocationInput(
                                marginMode,
                                entry.rawFee(),
                                currentBalance,
                                liveMetrics.account().availableBalance(),
                                currentIsoMargin,
                                otherIsolatedUsed
                        )
                );

                Instant paymentDate = Instant.ofEpochMilli(nextTsMs++);
                FundingPaymentEntity payment = new FundingPaymentEntity();
                payment.setId(EngineMapper.nextId());
                payment.setUserId(userId);
                payment.setSymbol(sym);
                payment.setPositionSide(pos.getSide());
                payment.setMarginMode(marginMode);
                payment.setQuantity(pos.getQuantity());
                payment.setMarkPrice(entry.roundedMark());
                payment.setFundingRate(target.fundingRate());
                payment.setAmount(allocation.actualAmount());
                payment.setIsolatedMarginDelta(allocation.isolatedMarginDelta());
                payment.setFundingTime(target.fundingTime());
                payment.setCreatedAt(paymentDate);
                FundingPaymentEntity createdPayment = fundingPaymentRepository.saveAndFlush(payment);
                payments.add(EngineMapper.toFundingPaymentDto(createdPayment));
                mutated = true;

                if (allocation.actualAmount() != 0.0) {
                    currentBalance = allocation.walletBalanceAfter();
                    freshUser.setWalletBalance(currentBalance);
                    userRepository.saveAndFlush(freshUser);

                    if (allocation.isolatedMarginDelta() != 0.0) {
                        isolatedMargins.put(pos.getId(), allocation.isolatedMarginAfter());
                        pos.setIsolatedMargin(allocation.isolatedMarginAfter());
                        positionRepository.saveAndFlush(pos);
                    }

                    String rateStr = formatRatePercent(target.fundingRate());
                    String isoSuffix = allocation.isolatedMarginDelta() < 0.0 ? " · 격리 증거금 차감" : "";
                    Instant ledgerDate = Instant.ofEpochMilli(nextTsMs++);

                    LedgerEntryEntity ledger = new LedgerEntryEntity();
                    ledger.setId(EngineMapper.nextId());
                    ledger.setUserId(userId);
                    ledger.setType(LedgerType.FUNDING_FEE);
                    ledger.setAmount(allocation.actualAmount());
                    ledger.setBalanceAfter(currentBalance);
                    ledger.setSymbol(sym);
                    ledger.setNote(sym + " " + pos.getSide() + " 펀딩비 정산 (" + rateStr + ")" + isoSuffix);
                    ledger.setCreatedAt(ledgerDate);
                    ledgerEntryRepository.saveAndFlush(ledger);

                    events.add(new EngineNotifier.UserEventPayload(
                            UserEventType.FUNDING_SETTLED,
                            allocation.actualAmount() > 0.0 ? "펀딩비 수취 완료" : "펀딩비 정산 완료",
                            sym + " " + pos.getSide() + " " + formatSignedUsdt(allocation.actualAmount())
                                    + " (" + rateStr + ")" + isoSuffix,
                            sym,
                            allocation.actualAmount()
                    ));
                }
            }

            return new FundingTxOutcome(mutated, payments, events);
        });

        if (txOutcome == null || !txOutcome.mutated()) {
            return UserFundingSettlementResult.empty();
        }

        // Immediately re-evaluate ISOLATED and CROSS liquidations after funding balance/margin changes
        LiquidationSettlementService.LiquidationSettlementResult postLiq =
                liquidationSettlementService.settleUserLiquidations(userId, null);
        List<EngineNotifier.UserEventPayload> events = new ArrayList<>(
                txOutcome.events().size() + postLiq.events().size()
        );
        events.addAll(txOutcome.events());
        events.addAll(postLiq.events());

        int liquidatedCount = (int) postLiq.events().stream()
                .filter(ev -> ev.eventType() == UserEventType.LIQUIDATION)
                .count();

        EngineNotifier.AccountSnapshotPayload finalSnapshot = postLiq.snapshot();
        if (finalSnapshot == null) {
            UserSnapshotResult snap = accountQueryService.buildUserSnapshot(userId);
            finalSnapshot = new EngineNotifier.AccountSnapshotPayload(
                    snap.account(), snap.positions(), snap.openOrders()
            );
        }

        return new UserFundingSettlementResult(
                true,
                txOutcome.payments(),
                events,
                liquidatedCount,
                finalSnapshot
        );
    }

    private static String formatRatePercent(double rate) {
        double pct = rate * 100.0;
        String sign = pct > 0.0 ? "+" : "";
        return sign + String.format(Locale.ROOT, "%.4f", pct) + "%";
    }

    private static String formatSignedUsdt(double amount) {
        String sign = amount > 0.0 ? "+" : "";
        return sign + String.format(Locale.ROOT, "%.4f", amount) + " USDT";
    }
}
