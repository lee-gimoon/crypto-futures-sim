package com.cryptofuturessim.engine;

import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import com.cryptofuturessim.domain.entity.OrderEntity;
import com.cryptofuturessim.domain.entity.PositionEntity;
import com.cryptofuturessim.domain.entity.UserEntity;
import com.cryptofuturessim.domain.entity.UserSymbolPreferenceEntity;
import com.cryptofuturessim.domain.enums.FeeRole;
import com.cryptofuturessim.domain.enums.LeaderboardSortBy;
import com.cryptofuturessim.domain.enums.LedgerType;
import com.cryptofuturessim.domain.enums.MarginAdjustmentAction;
import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.OrderSide;
import com.cryptofuturessim.domain.enums.OrderStatus;
import com.cryptofuturessim.domain.enums.OrderType;
import com.cryptofuturessim.domain.enums.PositionSide;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.enums.UserEventType;
import com.cryptofuturessim.domain.repository.FundingPaymentRepository;
import com.cryptofuturessim.domain.repository.LedgerEntryRepository;
import com.cryptofuturessim.domain.repository.OrderRepository;
import com.cryptofuturessim.domain.repository.PositionRepository;
import com.cryptofuturessim.domain.repository.TradeRepository;
import com.cryptofuturessim.domain.repository.UserRepository;
import com.cryptofuturessim.domain.repository.UserSymbolPreferenceRepository;
import com.cryptofuturessim.dto.AccountDtos;
import com.cryptofuturessim.dto.LeaderboardDtos;
import com.cryptofuturessim.dto.OrderDtos;
import com.cryptofuturessim.dto.PositionDtos;
import com.cryptofuturessim.engine.EngineNotifier.AccountSnapshotPayload;
import com.cryptofuturessim.engine.EngineNotifier.UserEventPayload;
import com.cryptofuturessim.engine.LiquidationSettlementService.LiquidationSettlementResult;
import com.cryptofuturessim.error.ApiErrorCode;
import com.cryptofuturessim.error.AppException;
import com.cryptofuturessim.market.MarketHub;
import com.cryptofuturessim.math.FuturesMath;
import com.cryptofuturessim.math.MathTypes;
import com.cryptofuturessim.math.SymbolSpec;
import com.cryptofuturessim.math.TradingConstants;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Core trading engine orchestrating per-user locking, pre-mutation liquidation settlement,
 * transactional fills/updates, and post-commit {@link EngineNotifier} publication.
 */
@Service
public class TradingEngineService {

    private static final double EPSILON = 1e-9;
    private static final String FALLBACK_ENTRY_BLOCKED_MESSAGE =
            "시뮬레이션 폴백 시세에서는 신규·추가 진입과 포지션 반전을 할 수 없습니다. 보유 포지션 축소·청산만 가능합니다.";
    private static final String FALLBACK_PAST_LIQUIDATION_MESSAGE =
            "시뮬레이션 폴백 시세 기준으로 강제청산 조건을 넘은 포지션은 실시간 시세가 복구된 뒤 정산됩니다.";
    private static final String FALLBACK_MARGIN_REMOVE_MESSAGE =
            "시뮬레이션 폴백 시세에서는 격리 증거금을 제거할 수 없습니다.";

    private final UserRepository userRepository;
    private final PositionRepository positionRepository;
    private final OrderRepository orderRepository;
    private final TradeRepository tradeRepository;
    private final LedgerEntryRepository ledgerEntryRepository;
    private final FundingPaymentRepository fundingPaymentRepository;
    private final UserSymbolPreferenceRepository preferenceRepository;
    private final MarketHub marketHub;
    private final UserLock userLock;
    private final AccountQueryService accountQueryService;
    private final FillExecutor fillExecutor;
    private final LiquidationSettlementService liquidationSettlementService;
    private final TransactionTemplate txTemplate;

    private volatile EngineNotifier notifier;

    public TradingEngineService(
            UserRepository userRepository,
            PositionRepository positionRepository,
            OrderRepository orderRepository,
            TradeRepository tradeRepository,
            LedgerEntryRepository ledgerEntryRepository,
            FundingPaymentRepository fundingPaymentRepository,
            UserSymbolPreferenceRepository preferenceRepository,
            MarketHub marketHub,
            UserLock userLock,
            AccountQueryService accountQueryService,
            FillExecutor fillExecutor,
            LiquidationSettlementService liquidationSettlementService,
            PlatformTransactionManager transactionManager
    ) {
        this.userRepository = userRepository;
        this.positionRepository = positionRepository;
        this.orderRepository = orderRepository;
        this.tradeRepository = tradeRepository;
        this.ledgerEntryRepository = ledgerEntryRepository;
        this.fundingPaymentRepository = fundingPaymentRepository;
        this.preferenceRepository = preferenceRepository;
        this.marketHub = marketHub;
        this.userLock = userLock;
        this.accountQueryService = accountQueryService;
        this.fillExecutor = fillExecutor;
        this.liquidationSettlementService = liquidationSettlementService;
        this.txTemplate = new TransactionTemplate(transactionManager);
    }

    public void setNotifier(EngineNotifier notifier) {
        this.notifier = notifier;
    }

    private record MutationOutcome<T>(
            RuntimeException error,
            T response,
            AccountSnapshotPayload snapshot,
            List<UserEventPayload> events
    ) {
    }

    private record PreferenceTxResult(
            AccountDtos.SymbolPreferenceDto preference,
            UserSnapshotResult updatedSnap,
            boolean mutatedAccount
    ) {
    }

    private record ResetTxResult(UserSnapshotResult snapshot, int resetCount) {
    }

    private record CancelOrderTxResult(OrderEntity order, UserSnapshotResult snap) {
    }

    private record CancelAllTxResult(int canceledCount, UserSnapshotResult snap) {
    }

    private record FillTxResult(
            OrderEntity order,
            FillExecutor.ExecuteFillResult fill,
            UserSnapshotResult updatedSnap
    ) {
    }

    private record TpSlTxResult(
            PositionDtos.EnrichedPositionDto position,
            UserSnapshotResult snap
    ) {
    }

    private record MarginTxResult(
            PositionDtos.EnrichedPositionDto position,
            UserSnapshotResult snap
    ) {
    }

    public AccountSnapshotPayload getAccountSnapshot(String userId) {
        UserSnapshotResult snap = accountQueryService.buildUserSnapshot(userId);
        return toSnapshotPayload(snap);
    }

    public AccountDtos.AccountSummaryDto getAccountSummary(String userId) {
        return accountQueryService.buildUserSnapshot(userId).account();
    }

    public List<PositionDtos.EnrichedPositionDto> getPositions(String userId) {
        return accountQueryService.buildUserSnapshot(userId).positions();
    }

    public List<AccountDtos.SymbolPreferenceDto> getPreferences(String userId) {
        List<UserSymbolPreferenceEntity> rows = preferenceRepository.findByUserId(userId);
        Map<SymbolCode, UserSymbolPreferenceEntity> bySymbol = new EnumMap<>(SymbolCode.class);
        for (UserSymbolPreferenceEntity row : rows) {
            bySymbol.put(row.getSymbol(), row);
        }
        List<AccountDtos.SymbolPreferenceDto> result = new ArrayList<>(SymbolCode.values().length);
        for (SymbolCode symbol : SymbolCode.values()) {
            UserSymbolPreferenceEntity existing = bySymbol.get(symbol);
            result.add(new AccountDtos.SymbolPreferenceDto(
                    symbol,
                    existing != null ? existing.getLeverage() : TradingConstants.DEFAULT_LEVERAGE,
                    existing != null ? existing.getMarginMode() : TradingConstants.DEFAULT_MARGIN_MODE
            ));
        }
        return result;
    }

    public AccountDtos.UpdatePreferenceResponse updatePreferenceWithSnapshot(
            String userId,
            AccountDtos.UpdatePreferenceRequest input
    ) {
        SymbolSpec spec = TradingConstants.spec(input.symbol());
        if (input.leverage() != null
                && (input.leverage() < TradingConstants.MIN_LEVERAGE || input.leverage() > spec.maxLeverage())) {
            throw new AppException(
                    400,
                    ApiErrorCode.VALIDATION_ERROR,
                    "레버리지는 " + TradingConstants.MIN_LEVERAGE + "x ~ " + spec.maxLeverage() + "x 사이여야 합니다."
            );
        }

        MutationOutcome<AccountDtos.UpdatePreferenceResponse> outcome = userLock.withLock(userId, () -> {
            LiquidationSettlementResult preLiq =
                    liquidationSettlementService.settleUserLiquidations(userId, input.symbol());
            try {
                PreferenceTxResult txResult = txTemplate.execute(status -> {
                    PositionEntity existingPos = positionRepository
                            .findByUserIdAndSymbol(userId, input.symbol()).orElse(null);
                    UserSymbolPreferenceEntity currentPref = preferenceRepository
                            .findByUserIdAndSymbol(userId, input.symbol()).orElse(null);
                    List<OrderEntity> openOrders = orderRepository
                            .findByUserIdAndSymbolAndStatus(userId, input.symbol(), OrderStatus.OPEN);

                    MarginMode currentMode = currentPref != null
                            ? currentPref.getMarginMode()
                            : TradingConstants.DEFAULT_MARGIN_MODE;

                    if (existingPos != null
                            && input.marginMode() != null
                            && input.marginMode() != existingPos.getMarginMode()) {
                        throw new AppException(
                                409,
                                ApiErrorCode.POSITION_EXISTS,
                                "보유 중인 포지션이 있을 때는 마진 모드를 변경할 수 없습니다."
                        );
                    }

                    // Binance blocks margin-mode changes while open orders exist: resting
                    // orders keep their original mode and would open a mismatched position.
                    if (input.marginMode() != null
                            && input.marginMode() != currentMode
                            && !openOrders.isEmpty()) {
                        throw new AppException(
                                409,
                                ApiErrorCode.CONFLICT,
                                "미체결 주문이 있을 때는 마진 모드를 변경할 수 없습니다. 주문을 먼저 취소해 주세요."
                        );
                    }

                    int currentLeverage = existingPos != null
                            ? existingPos.getLeverage()
                            : (currentPref != null ? currentPref.getLeverage() : TradingConstants.DEFAULT_LEVERAGE);
                    int nextLeverage = input.leverage() != null ? input.leverage() : currentLeverage;
                    MarginMode nextMarginMode = input.marginMode() != null ? input.marginMode() : currentMode;
                    boolean leverageChanged = nextLeverage != currentLeverage;

                    if (leverageChanged && existingPos != null && !marketHub.isReadyForTrading()) {
                        throw new AppException(
                                503,
                                ApiErrorCode.MARKET_UNAVAILABLE,
                                "실시간 시세 피드가 준비되지 않아 보유 포지션의 레버리지를 변경할 수 없습니다."
                        );
                    }

                    boolean mutatedAccount = false;

                    if (input.leverage() != null && (existingPos != null || !openOrders.isEmpty())) {
                        UserSnapshotResult snap = accountQueryService.buildUserSnapshot(userId);
                        double rawFreeMargin = accountQueryService.computeRawFreeMargin(snap);
                        List<MathTypes.OpenLimitOrderInput> openLimitOrders = openOrders.stream()
                                .filter(o -> o.getType() == OrderType.LIMIT && o.getPrice() != null)
                                .map(o -> new MathTypes.OpenLimitOrderInput(
                                        o.getPrice(), o.getQuantity(), o.isReduceOnly(), o.getLockedMargin()))
                                .toList();

                        MathTypes.LeveragePositionInput posInput = existingPos != null
                                ? new MathTypes.LeveragePositionInput(
                                        input.symbol(),
                                        existingPos.getSide(),
                                        existingPos.getMarginMode(),
                                        existingPos.getLeverage(),
                                        existingPos.getQuantity(),
                                        existingPos.getEntryPrice(),
                                        existingPos.getIsolatedMargin())
                                : null;

                        MathTypes.LeverageAdjustmentPlan plan = FuturesMath.planLeverageAdjustment(
                                new MathTypes.LeverageAdjustmentInput(posInput, openLimitOrders, nextLeverage)
                        );

                        if (plan.isolatedMarginDelta() > 0.0) {
                            double maxAddable = FuturesMath.calculateMaxAddableIsolatedMargin(
                                    new MathTypes.MaxAddableIsolatedMarginInput(
                                            snap.account().availableBalance(),
                                            snap.user().getWalletBalance(),
                                            snap.account().isolatedUsed()
                                    )
                            );
                            if (maxAddable + EPSILON < plan.isolatedMarginDelta()) {
                                throw new AppException(
                                        400,
                                        ApiErrorCode.INSUFFICIENT_MARGIN,
                                        "가용 증거금이 부족해 레버리지를 낮출 수 없습니다."
                                );
                            }
                        }

                        if (plan.totalMarginDelta() > 0.0 && rawFreeMargin + EPSILON < plan.totalMarginDelta()) {
                            throw new AppException(
                                    400,
                                    ApiErrorCode.INSUFFICIENT_MARGIN,
                                    "가용 증거금이 부족해 레버리지를 변경할 수 없습니다."
                            );
                        }

                        if (existingPos != null && leverageChanged) {
                            existingPos.setLeverage(nextLeverage);
                            if (existingPos.getMarginMode() == MarginMode.ISOLATED
                                    && plan.isolatedMarginDelta() > 0.0) {
                                existingPos.setIsolatedMargin(plan.nextIsolatedMargin());
                            }
                            positionRepository.saveAndFlush(existingPos);
                            mutatedAccount = true;
                        }

                        List<OrderEntity> modifiedOrders = new ArrayList<>();
                        for (OrderEntity ord : openOrders) {
                            if (ord.getType() == OrderType.LIMIT && ord.getPrice() != null) {
                                double nextLocked = FuturesMath.calculateOrderLockedMargin(
                                        ord.getPrice(), ord.getQuantity(), nextLeverage, ord.isReduceOnly());
                                if (ord.getLeverage() != nextLeverage
                                        || Math.abs(ord.getLockedMargin() - nextLocked) > EPSILON) {
                                    ord.setLeverage(nextLeverage);
                                    ord.setLockedMargin(nextLocked);
                                    modifiedOrders.add(ord);
                                }
                            } else if (ord.getLeverage() != nextLeverage) {
                                ord.setLeverage(nextLeverage);
                                modifiedOrders.add(ord);
                            }
                        }
                        if (!modifiedOrders.isEmpty()) {
                            orderRepository.saveAllAndFlush(modifiedOrders);
                            mutatedAccount = true;
                        }
                    }

                    UserSymbolPreferenceEntity prefToSave = currentPref != null
                            ? currentPref
                            : new UserSymbolPreferenceEntity();
                    if (currentPref == null) {
                        prefToSave.setId(EngineMapper.nextId());
                        prefToSave.setUserId(userId);
                        prefToSave.setSymbol(input.symbol());
                    }
                    prefToSave.setLeverage(nextLeverage);
                    prefToSave.setMarginMode(nextMarginMode);
                    UserSymbolPreferenceEntity saved = preferenceRepository.saveAndFlush(prefToSave);

                    AccountDtos.SymbolPreferenceDto preference = new AccountDtos.SymbolPreferenceDto(
                            saved.getSymbol(), saved.getLeverage(), saved.getMarginMode());
                    UserSnapshotResult updatedSnap = accountQueryService.buildUserSnapshot(userId);
                    return new PreferenceTxResult(preference, updatedSnap, mutatedAccount);
                });

                PositionDtos.EnrichedPositionDto position = findPosition(txResult.updatedSnap(), input.symbol());
                AccountSnapshotPayload nextSnapshot = txResult.mutatedAccount()
                        ? toSnapshotPayload(txResult.updatedSnap())
                        : preLiq.snapshot();

                return new MutationOutcome<>(
                        null,
                        new AccountDtos.UpdatePreferenceResponse(
                                txResult.preference(),
                                txResult.updatedSnap().account(),
                                position,
                                txResult.updatedSnap().openOrders()
                        ),
                        nextSnapshot,
                        preLiq.events()
                );
            } catch (RuntimeException err) {
                return new MutationOutcome<>(err, null, preLiq.snapshot(), preLiq.events());
            }
        });

        publishOutcome(userId, outcome.snapshot(), outcome.events());
        if (outcome.error() != null) {
            throw outcome.error();
        }
        return outcome.response();
    }

    public AccountDtos.ResetAccountResponse resetAccount(String userId) {
        ResetTxResult result = userLock.withLock(userId, () -> txTemplate.execute(status -> {
            UserEntity user = userRepository.findById(userId)
                    .orElseThrow(() -> new AppException(401, ApiErrorCode.UNAUTHORIZED, "유효하지 않은 사용자 세션입니다."));

            long maxPrevMs = Math.max(
                    user.getLastResetAt() != null ? user.getLastResetAt().toEpochMilli() : 0L,
                    Math.max(
                            tradeRepository.findFirstByUserIdOrderByCreatedAtDescIdDesc(userId)
                                    .map(t -> t.getCreatedAt().toEpochMilli()).orElse(0L),
                            Math.max(
                                    ledgerEntryRepository.findFirstByUserIdOrderByCreatedAtDescIdDesc(userId)
                                            .map(l -> l.getCreatedAt().toEpochMilli()).orElse(0L),
                                    Math.max(
                                            orderRepository.findFirstByUserIdOrderByCreatedAtDescIdDesc(userId)
                                                    .map(o -> o.getCreatedAt().toEpochMilli()).orElse(0L),
                                            fundingPaymentRepository.findFirstByUserIdOrderByCreatedAtDescIdDesc(userId)
                                                    .map(f -> f.getCreatedAt().toEpochMilli()).orElse(0L)
                                    )
                            )
                    )
            );
            Instant resetAt = Instant.ofEpochMilli(
                    Math.max(System.currentTimeMillis(), maxPrevMs > 0L ? maxPrevMs + 1L : 0L));

            // Load-and-save/delete avoids bulk @Modifying(clearAutomatically = true) detaching managed entities
            List<PositionEntity> positions = positionRepository.findByUserIdOrderByOpenedAtAsc(userId);
            if (!positions.isEmpty()) {
                positionRepository.deleteAll(positions);
                positionRepository.flush();
            }

            List<OrderEntity> openOrders = orderRepository.findByUserIdAndStatus(userId, OrderStatus.OPEN);
            if (!openOrders.isEmpty()) {
                for (OrderEntity ord : openOrders) {
                    ord.setStatus(OrderStatus.CANCELED);
                    ord.setLockedMargin(0.0);
                }
                orderRepository.saveAllAndFlush(openOrders);
            }

            double prevWalletBalance = user.getWalletBalance();
            user.setWalletBalance(TradingConstants.INITIAL_BALANCE_USDT);
            user.setInitialBalance(TradingConstants.INITIAL_BALANCE_USDT);
            user.setResetCount(user.getResetCount() + 1);
            user.setLastResetAt(resetAt);
            UserEntity updatedUser = userRepository.saveAndFlush(user);

            LedgerEntryEntity resetEntry = new LedgerEntryEntity();
            resetEntry.setId(EngineMapper.nextId());
            resetEntry.setUserId(userId);
            resetEntry.setType(LedgerType.RESET);
            resetEntry.setAmount(FuturesMath.roundUsdt(TradingConstants.INITIAL_BALANCE_USDT - prevWalletBalance));
            resetEntry.setBalanceAfter(TradingConstants.INITIAL_BALANCE_USDT);
            resetEntry.setSymbol(null);
            resetEntry.setNote("계좌 초기화 (10,000 USDT)");
            resetEntry.setCreatedAt(resetAt);
            ledgerEntryRepository.saveAndFlush(resetEntry);

            UserSnapshotResult snapshot = accountQueryService.buildUserSnapshot(userId);
            return new ResetTxResult(snapshot, updatedUser.getResetCount());
        }));

        publishOutcome(userId, toSnapshotPayload(result.snapshot()), List.of());
        return new AccountDtos.ResetAccountResponse(result.snapshot().account(), result.resetCount());
    }

    public AccountDtos.PortfolioStatsDto getPortfolioStats(String userId) {
        return accountQueryService.queryPortfolioStats(userId);
    }

    public LeaderboardDtos.LeaderboardResponse getLeaderboard(
            LeaderboardSortBy sortBy,
            int limit,
            String currentUserId
    ) {
        return accountQueryService.queryLeaderboard(sortBy, limit, currentUserId);
    }

    public OrderDtos.CreateOrderResponse placeOrder(String userId, OrderDtos.CreateOrderRequest input) {
        if (!marketHub.isReadyForTrading()) {
            throw new AppException(
                    503,
                    ApiErrorCode.MARKET_UNAVAILABLE,
                    "실시간 시세 피드가 준비되지 않아 주문을 처리할 수 없습니다."
            );
        }

        SymbolSpec spec = TradingConstants.spec(input.symbol());
        boolean reduceOnly = Boolean.TRUE.equals(input.reduceOnly());
        Double tp = input.takeProfitPrice();
        Double sl = input.stopLossPrice();

        if (input.leverage() < TradingConstants.MIN_LEVERAGE || input.leverage() > spec.maxLeverage()) {
            throw new AppException(
                    400,
                    ApiErrorCode.INVALID_ORDER,
                    "레버리지는 " + TradingConstants.MIN_LEVERAGE + "x ~ " + spec.maxLeverage() + "x 사이여야 합니다."
            );
        }
        // Negated comparisons so NaN is rejected as well.
        if (!(input.quantity() <= TradingConstants.MAX_ORDER_QUANTITY)
                || (input.price() != null && !(input.price() <= TradingConstants.MAX_ORDER_PRICE))) {
            throw new AppException(
                    400,
                    ApiErrorCode.INVALID_ORDER,
                    "주문 수량 또는 가격이 허용 범위를 초과했습니다."
            );
        }
        if (input.quantity() < spec.minQty()) {
            throw new AppException(
                    400,
                    ApiErrorCode.INVALID_ORDER,
                    "최소 주문 수량은 " + formatNumber(spec.minQty()) + "입니다."
            );
        }
        if (Math.abs(input.quantity() - FuturesMath.roundQuantity(input.symbol(), input.quantity())) > EPSILON) {
            throw new AppException(
                    400,
                    ApiErrorCode.INVALID_ORDER,
                    "주문 수량은 수량 단위(" + formatNumber(spec.stepSize()) + ")에 맞아야 합니다."
            );
        }
        if (input.type() == OrderType.LIMIT) {
            if (input.price() == null) {
                throw new AppException(400, ApiErrorCode.INVALID_ORDER, "지정가 주문에는 가격이 필수입니다.");
            }
            if (Math.abs(input.price() - FuturesMath.roundPrice(input.symbol(), input.price())) > EPSILON) {
                throw new AppException(
                        400,
                        ApiErrorCode.INVALID_ORDER,
                        "주문 가격은 호가 단위(" + formatNumber(spec.tickSize()) + ")에 맞아야 합니다."
                );
            }
        }

        MutationOutcome<OrderDtos.CreateOrderResponse> outcome = userLock.withLock(userId, () -> {
            LiquidationSettlementResult preLiq =
                    liquidationSettlementService.settleUserLiquidations(userId, input.symbol());
            try {
                double markPrice = marketHub.getMarkPrice(input.symbol());
                boolean isMarketable = input.type() == OrderType.MARKET
                        || (input.type() == OrderType.LIMIT
                                && ((input.side() == OrderSide.BUY && input.price() >= markPrice)
                                        || (input.side() == OrderSide.SELL && input.price() <= markPrice)));
                double refPrice = isMarketable ? markPrice : input.price();

                if (!reduceOnly && refPrice * input.quantity() < spec.minNotional()) {
                    throw new AppException(
                            400,
                            ApiErrorCode.INVALID_ORDER,
                            "최소 주문 명목가는 " + formatNumber(spec.minNotional()) + " USDT입니다."
                    );
                }

                UserSnapshotResult snapshot = accountQueryService.buildUserSnapshot(userId);
                PositionEntity existingPos = positionRepository
                        .findByUserIdAndSymbol(userId, input.symbol()).orElse(null);
                PositionSide intendedSide = input.side() == OrderSide.BUY ? PositionSide.LONG : PositionSide.SHORT;

                validateOrderPositionGuards(existingPos, intendedSide, input, reduceOnly, tp, sl, spec,
                        isMarketable, markPrice);

                // SIMULATED_FALLBACK: liquidation, limit fills and TP/SL are paused, so only
                // risk-reducing orders are accepted (no new exposure on simulated prices).
                if (!marketHub.isLiquidationMonitoringActive()) {
                    boolean reducesExisting = existingPos != null
                            && existingPos.getSide() != intendedSide
                            && input.quantity() <= existingPos.getQuantity() + EPSILON;
                    if (!reduceOnly && !reducesExisting) {
                        throw new AppException(503, ApiErrorCode.MARKET_UNAVAILABLE, FALLBACK_ENTRY_BLOCKED_MESSAGE);
                    }
                    if (isMarketable && existingPos != null) {
                        assertClosableDuringFallback(snapshot, existingPos, input.symbol());
                    }
                }

                int effectiveLeverage = (existingPos != null && existingPos.getSide() == intendedSide)
                        ? existingPos.getLeverage()
                        : input.leverage();
                MarginMode effectiveMarginMode = (existingPos != null && existingPos.getSide() == intendedSide)
                        ? existingPos.getMarginMode()
                        : input.marginMode();

                if (!isMarketable) {
                    return executeRestingLimitOrder(userId, input, reduceOnly, tp, sl,
                            effectiveLeverage, effectiveMarginMode, snapshot, preLiq);
                }
                return executeImmediateOrder(userId, input, reduceOnly, tp, sl,
                        effectiveLeverage, effectiveMarginMode, existingPos, intendedSide,
                        markPrice, snapshot, preLiq);
            } catch (RuntimeException err) {
                return new MutationOutcome<>(err, null, preLiq.snapshot(), preLiq.events());
            }
        });

        publishOutcome(userId, outcome.snapshot(), outcome.events());
        if (outcome.error() != null) {
            throw outcome.error();
        }
        return outcome.response();
    }

    /**
     * While trading runs on SIMULATED_FALLBACK prices, liquidation is paused, so a manual
     * close of a position already past its liquidation condition would realize a loss larger
     * than its margin (negative wallet). Such positions are left for the liquidation engine
     * once live prices return.
     */
    private void assertClosableDuringFallback(UserSnapshotResult snapshot, PositionEntity pos, SymbolCode symbol) {
        if (marketHub.isLiquidationMonitoringActive()) {
            return;
        }
        double markPrice = marketHub.getMarkPrice(symbol);
        boolean pastLiquidation = pos.getMarginMode() == MarginMode.ISOLATED
                ? FuturesMath.isIsolatedLiquidated(symbol, pos.getSide(), pos.getEntryPrice(), markPrice,
                        pos.getQuantity(), pos.getIsolatedMargin())
                : snapshot.isCrossLiquidated();
        if (pastLiquidation) {
            throw new AppException(503, ApiErrorCode.MARKET_UNAVAILABLE, FALLBACK_PAST_LIQUIDATION_MESSAGE);
        }
    }

    private void validateOrderPositionGuards(
            PositionEntity existingPos,
            PositionSide intendedSide,
            OrderDtos.CreateOrderRequest input,
            boolean reduceOnly,
            Double tp,
            Double sl,
            SymbolSpec spec,
            boolean isMarketable,
            double markPrice
    ) {
        if (reduceOnly) {
            if (existingPos == null || existingPos.getSide() == intendedSide) {
                throw new AppException(
                        400,
                        ApiErrorCode.INVALID_ORDER,
                        "reduceOnly 주문은 반대 방향의 보유 포지션이 있을 때만 가능합니다."
                );
            }
            if (input.quantity() > existingPos.getQuantity() + EPSILON) {
                throw new AppException(
                        400,
                        ApiErrorCode.INVALID_ORDER,
                        "reduceOnly 주문 수량은 보유 포지션 수량을 초과할 수 없습니다."
                );
            }
            if (tp != null || sl != null) {
                throw new AppException(
                        400,
                        ApiErrorCode.INVALID_ORDER,
                        "reduceOnly 주문에는 TP/SL을 설정할 수 없습니다."
                );
            }
        }

        if (!reduceOnly
                && existingPos != null
                && existingPos.getSide() != intendedSide
                && input.quantity() <= existingPos.getQuantity() + EPSILON
                && (tp != null || sl != null)) {
            throw new AppException(
                    400,
                    ApiErrorCode.INVALID_ORDER,
                    "기존 포지션을 축소하거나 청산하는 주문에는 TP/SL을 설정할 수 없습니다."
            );
        }

        if (tp != null || sl != null) {
            if ((tp != null && Math.abs(tp - FuturesMath.roundPrice(input.symbol(), tp)) > EPSILON)
                    || (sl != null && Math.abs(sl - FuturesMath.roundPrice(input.symbol(), sl)) > EPSILON)) {
                throw new AppException(
                        400,
                        ApiErrorCode.INVALID_TPSL,
                        "TP/SL 가격은 호가 단위(" + formatNumber(spec.tickSize()) + ")에 맞아야 합니다."
                );
            }
            double tpslRef = isMarketable ? FuturesMath.roundPrice(input.symbol(), markPrice) : input.price();
            MathTypes.TpSlValidationResult check = FuturesMath.validateTpSlPrices(intendedSide, tpslRef, tp, sl);
            if (!check.valid()) {
                throw new AppException(400, ApiErrorCode.INVALID_TPSL, check.reason());
            }
        }
    }

    private MutationOutcome<OrderDtos.CreateOrderResponse> executeRestingLimitOrder(
            String userId,
            OrderDtos.CreateOrderRequest input,
            boolean reduceOnly,
            Double tp,
            Double sl,
            int effectiveLeverage,
            MarginMode effectiveMarginMode,
            UserSnapshotResult snapshot,
            LiquidationSettlementResult preLiq
    ) {
        double limitPrice = input.price();
        double lockedMargin = FuturesMath.calculateOrderLockedMargin(
                limitPrice, input.quantity(), effectiveLeverage, reduceOnly);

        // An opposite-side order first closes the existing position, so the ISOLATED cap is applied
        // to the re-opened remainder when it fills, not here.
        PositionSide intendedSide = input.side() == OrderSide.BUY ? PositionSide.LONG : PositionSide.SHORT;
        PositionDtos.EnrichedPositionDto current = findPosition(snapshot, input.symbol());
        double entryCapacity = current != null && current.side() != intendedSide
                ? snapshot.account().availableBalance()
                : FuturesMath.calculateEntryMarginCapacity(
                        effectiveMarginMode,
                        snapshot.account().availableBalance(),
                        snapshot.user().getWalletBalance(),
                        snapshot.account().isolatedUsed()
                );
        if (!reduceOnly && entryCapacity + EPSILON < lockedMargin) {
            throw new AppException(400, ApiErrorCode.INSUFFICIENT_MARGIN, "가용 증거금이 부족합니다.");
        }

        Instant createdAt = EngineMapper.nextPostResetInstant(snapshot.user().getLastResetAt(), null);
        FillTxResult txResult = txTemplate.execute(status -> {
            OrderEntity order = new OrderEntity();
            order.setId(EngineMapper.nextId());
            order.setUserId(userId);
            order.setSymbol(input.symbol());
            order.setSide(input.side());
            order.setType(OrderType.LIMIT);
            order.setMarginMode(effectiveMarginMode);
            order.setLeverage(effectiveLeverage);
            order.setPrice(limitPrice);
            order.setTriggerPrice(null);
            order.setQuantity(input.quantity());
            order.setFilledQuantity(0.0);
            order.setAvgFillPrice(null);
            order.setReduceOnly(reduceOnly);
            order.setLockedMargin(lockedMargin);
            order.setTakeProfitPrice(tp);
            order.setStopLossPrice(sl);
            order.setStatus(OrderStatus.OPEN);
            order.setCreatedAt(createdAt);
            order.setUpdatedAt(createdAt);
            OrderEntity saved = orderRepository.saveAndFlush(order);

            UserSnapshotResult updatedSnap = accountQueryService.buildUserSnapshot(userId);
            return new FillTxResult(saved, null, updatedSnap);
        });

        PositionDtos.EnrichedPositionDto existingEnriched = findPosition(txResult.updatedSnap(), input.symbol());
        return new MutationOutcome<>(
                null,
                new OrderDtos.CreateOrderResponse(
                        EngineMapper.toOrderDto(txResult.order()),
                        existingEnriched,
                        null,
                        txResult.updatedSnap().account()
                ),
                toSnapshotPayload(txResult.updatedSnap()),
                preLiq.events()
        );
    }

    private MutationOutcome<OrderDtos.CreateOrderResponse> executeImmediateOrder(
            String userId,
            OrderDtos.CreateOrderRequest input,
            boolean reduceOnly,
            Double tp,
            Double sl,
            int effectiveLeverage,
            MarginMode effectiveMarginMode,
            PositionEntity existingPos,
            PositionSide intendedSide,
            double markPrice,
            UserSnapshotResult snapshot,
            LiquidationSettlementResult preLiq
    ) {
        double fillPrice = FuturesMath.roundPrice(input.symbol(), markPrice);

        if (!reduceOnly) {
            if (existingPos == null || existingPos.getSide() == intendedSide) {
                double reqMargin = FuturesMath.roundUsdt(
                        FuturesMath.calculateInitialMargin(fillPrice, input.quantity(), effectiveLeverage)
                                + FuturesMath.calculateFee(fillPrice, input.quantity(), FeeRole.TAKER)
                );
                double entryCapacity = FuturesMath.calculateEntryMarginCapacity(
                        effectiveMarginMode,
                        snapshot.account().availableBalance(),
                        snapshot.user().getWalletBalance(),
                        snapshot.account().isolatedUsed()
                );
                if (entryCapacity + EPSILON < reqMargin) {
                    throw new AppException(400, ApiErrorCode.INSUFFICIENT_MARGIN, "가용 증거금이 부족합니다.");
                }
            } else if (input.quantity() > existingPos.getQuantity() + EPSILON) {
                double closeQty = existingPos.getQuantity();
                double remQty = FuturesMath.roundQuantity(input.symbol(), input.quantity() - closeQty);
                double closePnl = FuturesMath.calculateUnrealizedPnl(
                        existingPos.getSide(), existingPos.getEntryPrice(), fillPrice, closeQty);
                double closeFee = FuturesMath.calculateFee(fillPrice, closeQty, FeeRole.TAKER);
                double releasedMargin = existingPos.getMarginMode() == MarginMode.ISOLATED
                        ? existingPos.getIsolatedMargin()
                        : FuturesMath.calculateInitialMargin(
                                existingPos.getEntryPrice(), closeQty, existingPos.getLeverage());
                double rawFreeMargin = accountQueryService.computeRawFreeMargin(snapshot);
                PositionDtos.EnrichedPositionDto existingEnriched = findPosition(snapshot, input.symbol());
                double existingCrossUPnL = (existingPos.getMarginMode() == MarginMode.CROSS && existingEnriched != null)
                        ? existingEnriched.unrealizedPnl()
                        : 0.0;
                double postCloseAvailable = rawFreeMargin + releasedMargin + closePnl - existingCrossUPnL - closeFee;
                double remReq = FuturesMath.roundUsdt(
                        FuturesMath.calculateInitialMargin(fillPrice, remQty, input.leverage())
                                + FuturesMath.calculateFee(fillPrice, remQty, FeeRole.TAKER)
                );
                double postCloseCapacity = FuturesMath.calculateEntryMarginCapacity(
                        effectiveMarginMode,
                        postCloseAvailable,
                        snapshot.user().getWalletBalance() + closePnl - closeFee,
                        snapshot.account().isolatedUsed() - existingPos.getIsolatedMargin()
                );
                if (postCloseCapacity + EPSILON < remReq) {
                    throw new AppException(400, ApiErrorCode.INSUFFICIENT_MARGIN, "가용 증거금이 부족합니다.");
                }
            }
        }

        Instant orderCreatedAt = EngineMapper.nextPostResetInstant(snapshot.user().getLastResetAt(), null);
        FillTxResult txResult = txTemplate.execute(status -> {
            // Persist FILLED before executeFill so cancelMatchingOpenOrders never cancels this order
            OrderEntity order = new OrderEntity();
            order.setId(EngineMapper.nextId());
            order.setUserId(userId);
            order.setSymbol(input.symbol());
            order.setSide(input.side());
            order.setType(input.type());
            order.setMarginMode(effectiveMarginMode);
            order.setLeverage(effectiveLeverage);
            order.setPrice(input.type() == OrderType.LIMIT ? input.price() : null);
            order.setTriggerPrice(null);
            order.setQuantity(input.quantity());
            order.setFilledQuantity(input.quantity());
            order.setAvgFillPrice(fillPrice);
            order.setReduceOnly(reduceOnly);
            order.setLockedMargin(0.0);
            order.setTakeProfitPrice(tp);
            order.setStopLossPrice(sl);
            order.setStatus(OrderStatus.FILLED);
            order.setCreatedAt(orderCreatedAt);
            order.setUpdatedAt(orderCreatedAt);
            order.setFilledAt(orderCreatedAt);
            OrderEntity savedOrder = orderRepository.saveAndFlush(order);

            FillExecutor.ExecuteFillResult fill = fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                    userId,
                    savedOrder.getId(),
                    input.symbol(),
                    input.side(),
                    effectiveMarginMode,
                    effectiveLeverage,
                    input.quantity(),
                    fillPrice,
                    FeeRole.TAKER,
                    reduceOnly,
                    tp,
                    sl
            ));

            UserSnapshotResult updatedSnap = accountQueryService.buildUserSnapshot(userId);
            return new FillTxResult(savedOrder, fill, updatedSnap);
        });

        PositionDtos.EnrichedPositionDto enrichedPos = findPosition(txResult.updatedSnap(), input.symbol());
        UserEventPayload filledEvent = new UserEventPayload(
                UserEventType.ORDER_FILLED,
                "주문 체결 완료",
                input.symbol() + " " + input.side() + " " + formatNumber(input.quantity())
                        + " @ " + formatNumber(fillPrice),
                input.symbol(),
                txResult.fill().realizedPnl() != 0.0 ? txResult.fill().realizedPnl() : null
        );

        List<UserEventPayload> events = new ArrayList<>(preLiq.events().size() + 1);
        events.addAll(preLiq.events());
        events.add(filledEvent);

        return new MutationOutcome<>(
                null,
                new OrderDtos.CreateOrderResponse(
                        EngineMapper.toOrderDto(txResult.order()),
                        enrichedPos,
                        EngineMapper.toTradeDto(txResult.fill().trade()),
                        txResult.updatedSnap().account()
                ),
                toSnapshotPayload(txResult.updatedSnap()),
                events
        );
    }

    public OrderDtos.CancelOrderResponse cancelOrder(String userId, String orderId) {
        CancelOrderTxResult res = userLock.withLock(userId, () -> txTemplate.execute(status -> {
            OrderEntity order = orderRepository.findByIdAndUserId(orderId, userId)
                    .orElseThrow(() -> new AppException(404, ApiErrorCode.NOT_FOUND, "주문을 찾을 수 없습니다."));
            if (order.getStatus() != OrderStatus.OPEN) {
                throw new AppException(
                        400,
                        ApiErrorCode.INVALID_ORDER,
                        "미체결(OPEN) 상태의 주문만 취소할 수 있습니다."
                );
            }
            order.setStatus(OrderStatus.CANCELED);
            order.setLockedMargin(0.0);
            OrderEntity updated = orderRepository.saveAndFlush(order);

            fillExecutor.clearPositionTpSlOnOrderCancel(List.of(updated));
            UserSnapshotResult snap = accountQueryService.buildUserSnapshot(userId);
            return new CancelOrderTxResult(updated, snap);
        }));

        publishOutcome(userId, toSnapshotPayload(res.snap()), List.of());
        return new OrderDtos.CancelOrderResponse(EngineMapper.toOrderDto(res.order()), res.snap().account());
    }

    public OrderDtos.CancelAllOrdersResponse cancelAllOrders(String userId, SymbolCode symbol) {
        CancelAllTxResult res = userLock.withLock(userId, () -> txTemplate.execute(status -> {
            List<OrderEntity> openOrders = symbol != null
                    ? orderRepository.findByUserIdAndSymbolAndStatus(userId, symbol, OrderStatus.OPEN)
                    : orderRepository.findByUserIdAndStatus(userId, OrderStatus.OPEN);

            if (!openOrders.isEmpty()) {
                for (OrderEntity ord : openOrders) {
                    ord.setStatus(OrderStatus.CANCELED);
                    ord.setLockedMargin(0.0);
                }
                orderRepository.saveAllAndFlush(openOrders);
                fillExecutor.clearPositionTpSlOnOrderCancel(openOrders);
            }

            UserSnapshotResult snap = accountQueryService.buildUserSnapshot(userId);
            return new CancelAllTxResult(openOrders.size(), snap);
        }));

        if (res.canceledCount() > 0) {
            publishOutcome(userId, toSnapshotPayload(res.snap()), List.of());
        }
        return new OrderDtos.CancelAllOrdersResponse(res.canceledCount(), res.snap().account());
    }

    public PositionDtos.ClosePositionResponse closePosition(
            String userId,
            SymbolCode symbol,
            Double quantity
    ) {
        if (!marketHub.isReadyForTrading()) {
            throw new AppException(
                    503,
                    ApiErrorCode.MARKET_UNAVAILABLE,
                    "실시간 시세 피드가 준비되지 않아 포지션을 청산할 수 없습니다."
            );
        }

        SymbolSpec spec = TradingConstants.spec(symbol);

        MutationOutcome<PositionDtos.ClosePositionResponse> outcome = userLock.withLock(userId, () -> {
            LiquidationSettlementResult preLiq =
                    liquidationSettlementService.settleUserLiquidations(userId, symbol);
            try {
                PositionEntity pos = positionRepository.findByUserIdAndSymbol(userId, symbol)
                        .orElseThrow(() -> new AppException(404, ApiErrorCode.NOT_FOUND, "청산할 보유 포지션이 없습니다."));

                double closeQty = quantity != null ? quantity : pos.getQuantity();
                if (closeQty <= 0.0) {
                    throw new AppException(400, ApiErrorCode.INVALID_ORDER, "청산 수량은 0보다 커야 합니다.");
                }
                if (Math.abs(closeQty - FuturesMath.roundQuantity(symbol, closeQty)) > EPSILON) {
                    throw new AppException(
                            400,
                            ApiErrorCode.INVALID_ORDER,
                            "청산 수량은 수량 단위(" + formatNumber(spec.stepSize()) + ")에 맞아야 합니다."
                    );
                }
                if (closeQty > pos.getQuantity() + EPSILON) {
                    throw new AppException(
                            400,
                            ApiErrorCode.INVALID_ORDER,
                            "청산 수량이 보유 포지션 수량을 초과할 수 없습니다."
                    );
                }

                if (!marketHub.isLiquidationMonitoringActive()) {
                    assertClosableDuringFallback(accountQueryService.buildUserSnapshot(userId), pos, symbol);
                }

                double fillPrice = FuturesMath.roundPrice(symbol, marketHub.getMarkPrice(symbol));
                OrderSide closeSide = pos.getSide() == PositionSide.LONG ? OrderSide.SELL : OrderSide.BUY;
                PositionSide originalSide = pos.getSide();
                MarginMode originalMode = pos.getMarginMode();
                int originalLeverage = pos.getLeverage();

                FillTxResult txResult = txTemplate.execute(status -> {
                    UserEntity txUser = userRepository.findById(userId).orElse(null);
                    Instant orderCreatedAt = EngineMapper.nextPostResetInstant(
                            txUser != null ? txUser.getLastResetAt() : null, null);

                    OrderEntity order = new OrderEntity();
                    order.setId(EngineMapper.nextId());
                    order.setUserId(userId);
                    order.setSymbol(symbol);
                    order.setSide(closeSide);
                    order.setType(OrderType.MARKET);
                    order.setMarginMode(originalMode);
                    order.setLeverage(originalLeverage);
                    order.setPrice(null);
                    order.setTriggerPrice(null);
                    order.setQuantity(closeQty);
                    order.setFilledQuantity(closeQty);
                    order.setAvgFillPrice(fillPrice);
                    order.setReduceOnly(true);
                    order.setLockedMargin(0.0);
                    order.setTakeProfitPrice(null);
                    order.setStopLossPrice(null);
                    order.setStatus(OrderStatus.FILLED);
                    order.setCreatedAt(orderCreatedAt);
                    order.setUpdatedAt(orderCreatedAt);
                    order.setFilledAt(orderCreatedAt);
                    OrderEntity savedOrder = orderRepository.saveAndFlush(order);

                    FillExecutor.ExecuteFillResult fill = fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                            userId,
                            savedOrder.getId(),
                            symbol,
                            closeSide,
                            originalMode,
                            originalLeverage,
                            closeQty,
                            fillPrice,
                            FeeRole.TAKER,
                            true,
                            null,
                            null
                    ));

                    UserSnapshotResult snap = accountQueryService.buildUserSnapshot(userId);
                    return new FillTxResult(savedOrder, fill, snap);
                });

                PositionDtos.EnrichedPositionDto enrichedPos = findPosition(txResult.updatedSnap(), symbol);
                UserEventPayload closeEvent = new UserEventPayload(
                        UserEventType.ORDER_FILLED,
                        "포지션 청산 완료",
                        symbol + " " + originalSide + " " + formatNumber(closeQty)
                                + " 청산 @ " + formatNumber(fillPrice),
                        symbol,
                        txResult.fill().realizedPnl()
                );

                List<UserEventPayload> events = new ArrayList<>(preLiq.events().size() + 1);
                events.addAll(preLiq.events());
                events.add(closeEvent);

                return new MutationOutcome<>(
                        null,
                        new PositionDtos.ClosePositionResponse(
                                enrichedPos,
                                EngineMapper.toTradeDto(txResult.fill().trade()),
                                txResult.updatedSnap().account()
                        ),
                        toSnapshotPayload(txResult.updatedSnap()),
                        events
                );
            } catch (RuntimeException err) {
                return new MutationOutcome<>(err, null, preLiq.snapshot(), preLiq.events());
            }
        });

        publishOutcome(userId, outcome.snapshot(), outcome.events());
        if (outcome.error() != null) {
            throw outcome.error();
        }
        return outcome.response();
    }

    public PositionDtos.UpdateTpSlResponse updatePositionTpSl(
            String userId,
            SymbolCode symbol,
            PositionDtos.UpdateTpSlRequest input
    ) {
        SymbolSpec spec = TradingConstants.spec(symbol);
        Double tp = input.takeProfitPrice();
        Double sl = input.stopLossPrice();

        if ((tp != null || sl != null) && !marketHub.isReadyForTrading()) {
            throw new AppException(
                    503,
                    ApiErrorCode.MARKET_UNAVAILABLE,
                    "실시간 시세 피드가 준비되지 않아 TP/SL을 설정할 수 없습니다."
            );
        }
        if ((tp != null && Math.abs(tp - FuturesMath.roundPrice(symbol, tp)) > EPSILON)
                || (sl != null && Math.abs(sl - FuturesMath.roundPrice(symbol, sl)) > EPSILON)) {
            throw new AppException(
                    400,
                    ApiErrorCode.INVALID_TPSL,
                    "TP/SL 가격은 호가 단위(" + formatNumber(spec.tickSize()) + ")에 맞아야 합니다."
            );
        }

        MutationOutcome<PositionDtos.UpdateTpSlResponse> outcome = userLock.withLock(userId, () -> {
            LiquidationSettlementResult preLiq =
                    liquidationSettlementService.settleUserLiquidations(userId, symbol);
            try {
                PositionEntity pos = positionRepository.findByUserIdAndSymbol(userId, symbol)
                        .orElseThrow(() -> new AppException(404, ApiErrorCode.NOT_FOUND, "보유 중인 포지션이 없습니다."));

                double markPrice = FuturesMath.roundPrice(symbol, marketHub.getMarkPrice(symbol));
                MathTypes.TpSlValidationResult check = FuturesMath.validateTpSlPrices(
                        pos.getSide(), markPrice, tp, sl);
                if (!check.valid()) {
                    throw new AppException(400, ApiErrorCode.INVALID_TPSL, check.reason());
                }

                TpSlTxResult updated = txTemplate.execute(status -> {
                    UserEntity txUser = userRepository.findById(userId).orElse(null);
                    PositionEntity txPos = positionRepository.findByUserIdAndSymbol(userId, symbol)
                            .orElseThrow(() -> new AppException(404, ApiErrorCode.NOT_FOUND, "포지션을 찾을 수 없습니다."));
                    txPos.setTakeProfitPrice(tp);
                    txPos.setStopLossPrice(sl);
                    positionRepository.saveAndFlush(txPos);

                    fillExecutor.syncTpSlOrders(new FillExecutor.SyncTpSlParams(
                            userId,
                            symbol,
                            txPos.getSide(),
                            txPos.getQuantity(),
                            txPos.getMarginMode(),
                            txPos.getLeverage(),
                            tp,
                            sl,
                            EngineMapper.nextPostResetInstant(
                                    txUser != null ? txUser.getLastResetAt() : null, null)
                    ));

                    UserSnapshotResult snap = accountQueryService.buildUserSnapshot(userId);
                    PositionDtos.EnrichedPositionDto enriched = findPosition(snap, symbol);
                    if (enriched == null) {
                        throw new AppException(404, ApiErrorCode.NOT_FOUND, "포지션을 찾을 수 없습니다.");
                    }
                    return new TpSlTxResult(enriched, snap);
                });

                return new MutationOutcome<>(
                        null,
                        new PositionDtos.UpdateTpSlResponse(updated.position()),
                        toSnapshotPayload(updated.snap()),
                        preLiq.events()
                );
            } catch (RuntimeException err) {
                return new MutationOutcome<>(err, null, preLiq.snapshot(), preLiq.events());
            }
        });

        publishOutcome(userId, outcome.snapshot(), outcome.events());
        if (outcome.error() != null) {
            throw outcome.error();
        }
        return outcome.response();
    }

    public PositionDtos.AdjustPositionMarginResponse adjustPositionMargin(
            String userId,
            SymbolCode symbol,
            PositionDtos.AdjustPositionMarginRequest input
    ) {
        if (!marketHub.isReadyForTrading()) {
            throw new AppException(
                    503,
                    ApiErrorCode.MARKET_UNAVAILABLE,
                    "실시간 시세 피드가 준비되지 않아 격리 증거금을 조정할 수 없습니다."
            );
        }

        double amount = FuturesMath.roundUsdt(input.amount());
        if (!Double.isFinite(amount) || amount <= 0.0) {
            throw new AppException(400, ApiErrorCode.VALIDATION_ERROR, "조정 금액은 0보다 커야 합니다.");
        }

        MutationOutcome<PositionDtos.AdjustPositionMarginResponse> outcome = userLock.withLock(userId, () -> {
            LiquidationSettlementResult preLiq =
                    liquidationSettlementService.settleUserLiquidations(userId, symbol);
            try {
                MarginTxResult updated = txTemplate.execute(status -> {
                    PositionEntity pos = positionRepository.findByUserIdAndSymbol(userId, symbol)
                            .orElseThrow(() -> new AppException(404, ApiErrorCode.NOT_FOUND, "보유 중인 포지션이 없습니다."));
                    if (pos.getMarginMode() != MarginMode.ISOLATED) {
                        throw new AppException(
                                400,
                                ApiErrorCode.INVALID_ORDER,
                                "격리(ISOLATED) 포지션에서만 증거금을 추가하거나 제거할 수 있습니다."
                        );
                    }

                    UserSnapshotResult snap = accountQueryService.buildUserSnapshot(userId);
                    double nextIsoMargin;
                    if (input.action() == MarginAdjustmentAction.ADD) {
                        double maxAddable = FuturesMath.calculateMaxAddableIsolatedMargin(
                                new MathTypes.MaxAddableIsolatedMarginInput(
                                        snap.account().availableBalance(),
                                        snap.user().getWalletBalance(),
                                        snap.account().isolatedUsed()
                                )
                        );
                        if (amount > maxAddable + EPSILON) {
                            throw new AppException(
                                    400,
                                    ApiErrorCode.INSUFFICIENT_MARGIN,
                                    "가용 증거금이 부족해 격리 증거금을 추가할 수 없습니다."
                            );
                        }
                        nextIsoMargin = FuturesMath.roundUsdt(pos.getIsolatedMargin() + amount);
                    } else {
                        if (!marketHub.isLiquidationMonitoringActive()) {
                            throw new AppException(503, ApiErrorCode.MARKET_UNAVAILABLE,
                                    FALLBACK_MARGIN_REMOVE_MESSAGE);
                        }
                        double markPrice = marketHub.getMarkPrice(symbol);
                        double maxRemovable = FuturesMath.calculateMaxRemovableIsolatedMargin(
                                new MathTypes.MaxRemovableIsolatedMarginInput(
                                        symbol,
                                        pos.getSide(),
                                        pos.getEntryPrice(),
                                        markPrice,
                                        pos.getQuantity(),
                                        pos.getLeverage(),
                                        pos.getIsolatedMargin()
                                )
                        );
                        if (amount > maxRemovable + EPSILON) {
                            throw new AppException(
                                    400,
                                    ApiErrorCode.INSUFFICIENT_MARGIN,
                                    "제거 가능한 격리 증거금 한도를 초과했습니다."
                            );
                        }
                        nextIsoMargin = FuturesMath.roundUsdt(pos.getIsolatedMargin() - amount);
                    }

                    pos.setIsolatedMargin(nextIsoMargin);
                    positionRepository.saveAndFlush(pos);

                    UserSnapshotResult updatedSnap = accountQueryService.buildUserSnapshot(userId);
                    PositionDtos.EnrichedPositionDto enriched = findPosition(updatedSnap, symbol);
                    if (enriched == null) {
                        throw new AppException(404, ApiErrorCode.NOT_FOUND, "포지션을 찾을 수 없습니다.");
                    }
                    return new MarginTxResult(enriched, updatedSnap);
                });

                return new MutationOutcome<>(
                        null,
                        new PositionDtos.AdjustPositionMarginResponse(updated.position(), updated.snap().account()),
                        toSnapshotPayload(updated.snap()),
                        preLiq.events()
                );
            } catch (RuntimeException err) {
                return new MutationOutcome<>(err, null, preLiq.snapshot(), preLiq.events());
            }
        });

        publishOutcome(userId, outcome.snapshot(), outcome.events());
        if (outcome.error() != null) {
            throw outcome.error();
        }
        return outcome.response();
    }

    private void publishOutcome(
            String userId,
            AccountSnapshotPayload snapshot,
            List<UserEventPayload> events
    ) {
        EngineNotifier currentNotifier = this.notifier;
        if (currentNotifier == null) {
            return;
        }
        if (snapshot != null) {
            currentNotifier.notifyAccountUpdate(userId, snapshot);
        }
        if (events != null) {
            for (UserEventPayload ev : events) {
                currentNotifier.notifyUserEvent(userId, ev);
            }
        }
    }

    private static AccountSnapshotPayload toSnapshotPayload(UserSnapshotResult snap) {
        return new AccountSnapshotPayload(snap.account(), snap.positions(), snap.openOrders());
    }

    private static PositionDtos.EnrichedPositionDto findPosition(UserSnapshotResult snap, SymbolCode symbol) {
        for (PositionDtos.EnrichedPositionDto pos : snap.positions()) {
            if (pos.symbol() == symbol) {
                return pos;
            }
        }
        return null;
    }

    private static String formatNumber(double value) {
        if (value == 0.0) {
            return "0";
        }
        return BigDecimal.valueOf(value).stripTrailingZeros().toPlainString();
    }
}
