package com.cryptofuturessim.engine;

import static org.assertj.core.api.Assertions.assertThat;

import com.cryptofuturessim.domain.entity.FundingPaymentEntity;
import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import com.cryptofuturessim.domain.entity.OrderEntity;
import com.cryptofuturessim.domain.entity.PositionEntity;
import com.cryptofuturessim.domain.entity.TradeEntity;
import com.cryptofuturessim.domain.entity.UserEntity;
import com.cryptofuturessim.domain.enums.FeeRole;
import com.cryptofuturessim.domain.enums.FeedSource;
import com.cryptofuturessim.domain.enums.LedgerType;
import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.OrderSide;
import com.cryptofuturessim.domain.enums.OrderStatus;
import com.cryptofuturessim.domain.enums.OrderType;
import com.cryptofuturessim.domain.enums.PositionSide;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.enums.TradeAction;
import com.cryptofuturessim.domain.enums.UserEventType;
import com.cryptofuturessim.domain.repository.FundingPaymentRepository;
import com.cryptofuturessim.domain.repository.LedgerEntryRepository;
import com.cryptofuturessim.domain.repository.OrderRepository;
import com.cryptofuturessim.domain.repository.PositionRepository;
import com.cryptofuturessim.domain.repository.TradeRepository;
import com.cryptofuturessim.domain.repository.UserRepository;
import com.cryptofuturessim.domain.repository.UserSymbolPreferenceRepository;
import com.cryptofuturessim.market.BinanceFeed;
import com.cryptofuturessim.market.MarketEvents;
import com.cryptofuturessim.market.MarketHub;
import com.cryptofuturessim.market.MarketMode;
import com.cryptofuturessim.market.MockMarketFeed;
import com.cryptofuturessim.math.FuturesMath;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import java.util.function.Supplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.PlatformTransactionManager;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:liqfundingtest;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "JWT_SECRET=0123456789abcdef",
        "MARKET_MODE=mock",
        "MOCK_AUTO_TICK=false",
        "ENABLE_TEST_CONTROLS=false"
})
class LiquidationFundingIntegrationTest {

    @Autowired
    private UserLock userLock;

    @Autowired
    private AccountQueryService accountQueryService;

    @Autowired
    private FillExecutor fillExecutor;

    @Autowired
    private LiquidationSettlementService liquidationSettlementService;

    @Autowired
    private FundingSettlementService fundingSettlementService;

    @Autowired
    private LiquidationMonitor liquidationMonitor;

    @Autowired
    private FundingMonitor fundingMonitor;

    @Autowired
    private MarketHub marketHub;

    @Autowired
    private EngineMapper engineMapper;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private UserSymbolPreferenceRepository preferenceRepository;

    @Autowired
    private PositionRepository positionRepository;

    @Autowired
    private OrderRepository orderRepository;

    @Autowired
    private TradeRepository tradeRepository;

    @Autowired
    private LedgerEntryRepository ledgerEntryRepository;

    @Autowired
    private FundingPaymentRepository fundingPaymentRepository;

    private List<EngineNotifier.AccountSnapshotPayload> capturedSnapshots;
    private List<EngineNotifier.UserEventPayload> capturedEvents;

    @BeforeEach
    void setUp() {
        fundingPaymentRepository.deleteAll();
        ledgerEntryRepository.deleteAll();
        tradeRepository.deleteAll();
        orderRepository.deleteAll();
        positionRepository.deleteAll();
        preferenceRepository.deleteAll();
        userRepository.deleteAll();

        marketHub.setPrice(SymbolCode.BTCUSDT, 95_000.0);
        marketHub.setPrice(SymbolCode.ETHUSDT, 3_200.0);
        marketHub.setPrice(SymbolCode.SOLUSDT, 180.0);
        marketHub.resetFundingRates(0.0);
        liquidationMonitor.waitForPending();

        capturedSnapshots = Collections.synchronizedList(new ArrayList<>());
        capturedEvents = Collections.synchronizedList(new ArrayList<>());
        EngineNotifier recorder = new EngineNotifier() {
            @Override
            public void notifyAccountUpdate(String userId, AccountSnapshotPayload payload) {
                capturedSnapshots.add(payload);
            }

            @Override
            public void notifyUserEvent(String userId, UserEventPayload event) {
                capturedEvents.add(event);
            }
        };
        liquidationMonitor.setNotifier(recorder);
        fundingMonitor.setNotifier(recorder);
    }

    @AfterEach
    void tearDown() {
        liquidationMonitor.waitForPending();
        fundingMonitor.waitForPending();
        liquidationMonitor.setNotifier(null);
        fundingMonitor.setNotifier(null);
        liquidationMonitor.start();
    }

    private UserEntity createUser(String email, String nickname, double walletBalance) {
        UserEntity user = new UserEntity();
        user.setId(EngineMapper.nextId());
        user.setEmail(email);
        user.setNickname(nickname);
        user.setPasswordHash("dummy");
        user.setWalletBalance(walletBalance);
        user.setInitialBalance(10_000.0);
        return userRepository.saveAndFlush(user);
    }

    private PositionEntity createPosition(
            String userId,
            SymbolCode symbol,
            PositionSide side,
            MarginMode marginMode,
            int leverage,
            double quantity,
            double entryPrice,
            double isolatedMargin,
            Double tp,
            Double sl,
            Instant openedAt
    ) {
        PositionEntity pos = new PositionEntity();
        pos.setId(EngineMapper.nextId());
        pos.setUserId(userId);
        pos.setSymbol(symbol);
        pos.setSide(side);
        pos.setMarginMode(marginMode);
        pos.setLeverage(leverage);
        pos.setQuantity(quantity);
        pos.setEntryPrice(entryPrice);
        pos.setIsolatedMargin(isolatedMargin);
        pos.setTakeProfitPrice(tp);
        pos.setStopLossPrice(sl);
        pos.setOpenedAt(openedAt);
        pos.setUpdatedAt(openedAt);
        return positionRepository.saveAndFlush(pos);
    }

    private OrderEntity createOrder(
            String userId,
            SymbolCode symbol,
            OrderSide side,
            OrderType type,
            MarginMode marginMode,
            int leverage,
            Double price,
            Double triggerPrice,
            double quantity,
            boolean reduceOnly,
            double lockedMargin,
            Double tp,
            Double sl
    ) {
        OrderEntity order = new OrderEntity();
        order.setId(EngineMapper.nextId());
        order.setUserId(userId);
        order.setSymbol(symbol);
        order.setSide(side);
        order.setType(type);
        order.setMarginMode(marginMode);
        order.setLeverage(leverage);
        order.setPrice(price);
        order.setTriggerPrice(triggerPrice);
        order.setQuantity(quantity);
        order.setFilledQuantity(0.0);
        order.setReduceOnly(reduceOnly);
        order.setLockedMargin(lockedMargin);
        order.setTakeProfitPrice(tp);
        order.setStopLossPrice(sl);
        order.setStatus(OrderStatus.OPEN);
        return orderRepository.saveAndFlush(order);
    }

    @Test
    void pass1IsolatedWithoutCrossProtectsOtherIsolatedMarginAndMarksOrdersLiquidated() {
        liquidationMonitor.stop();
        UserEntity user = createUser("iso1@test.com", "iso1", 1_500.0);
        Instant t0 = Instant.parse("2026-06-01T00:00:00Z");

        // Healthy ETH isolated position reserving 1000.0
        createPosition(user.getId(), SymbolCode.ETHUSDT, PositionSide.LONG, MarginMode.ISOLATED,
                3, 0.93, 3_200.0, 1_000.0, 4_000.0, 2_500.0, t0);
        OrderEntity ethTp = createOrder(user.getId(), SymbolCode.ETHUSDT, OrderSide.SELL,
                OrderType.TAKE_PROFIT_MARKET, MarginMode.ISOLATED, 3, null, 4_000.0, 0.93, true, 0.0, 4_000.0, null);

        // Underwater BTC isolated position (loss 950.0, wallet 1500 - 950 = 550 < 1000 -> clamped to 1000.0!)
        createPosition(user.getId(), SymbolCode.BTCUSDT, PositionSide.LONG, MarginMode.ISOLATED,
                10, 0.1, 95_000.0, 950.0, 105_000.0, 86_000.0, t0.plusSeconds(1));
        OrderEntity btcTp = createOrder(user.getId(), SymbolCode.BTCUSDT, OrderSide.SELL,
                OrderType.TAKE_PROFIT_MARKET, MarginMode.ISOLATED, 10, null, 105_000.0, 0.1, true, 0.0, 105_000.0, null);
        OrderEntity btcSl = createOrder(user.getId(), SymbolCode.BTCUSDT, OrderSide.SELL,
                OrderType.STOP_MARKET, MarginMode.ISOLATED, 10, null, 86_000.0, 0.1, true, 0.0, null, 86_000.0);
        OrderEntity btcReduce = createOrder(user.getId(), SymbolCode.BTCUSDT, OrderSide.SELL,
                OrderType.LIMIT, MarginMode.ISOLATED, 10, 99_000.0, null, 0.05, true, 0.0, null, null);
        OrderEntity btcEntry = createOrder(user.getId(), SymbolCode.BTCUSDT, OrderSide.BUY,
                OrderType.LIMIT, MarginMode.ISOLATED, 10, 80_000.0, null, 0.01, false, 80.0, null, null);

        // Drop BTC mark so isolated equity (950 + (85000-95000)*0.1 = -50) <= MM (34)
        marketHub.setPrice(SymbolCode.BTCUSDT, 85_000.0);

        LiquidationSettlementService.LiquidationSettlementResult res = userLock.withLock(
                user.getId(),
                () -> liquidationSettlementService.settleUserLiquidations(user.getId(), SymbolCode.BTCUSDT)
        );

        assertThat(res.mutated()).isTrue();
        assertThat(res.snapshot()).isNotNull();
        assertThat(res.events()).hasSize(1);
        assertThat(res.events().get(0).eventType()).isEqualTo(UserEventType.LIQUIDATION);
        assertThat(res.events().get(0).title()).isEqualTo("격리 포지션 강제청산");
        assertThat(res.events().get(0).message()).isEqualTo("BTCUSDT LONG 포지션이 강제청산되었습니다.");
        assertThat(res.events().get(0).pnl()).isEqualTo(-500.0);

        UserEntity reloaded = userRepository.findById(user.getId()).orElseThrow();
        assertThat(reloaded.getWalletBalance()).isEqualTo(1_000.0);
        assertThat(positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.BTCUSDT)).isEmpty();
        assertThat(positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.ETHUSDT)).isPresent();

        assertThat(orderRepository.findById(btcTp.getId()).orElseThrow().getStatus()).isEqualTo(OrderStatus.LIQUIDATED);
        assertThat(orderRepository.findById(btcSl.getId()).orElseThrow().getStatus()).isEqualTo(OrderStatus.LIQUIDATED);
        assertThat(orderRepository.findById(btcReduce.getId()).orElseThrow().getStatus()).isEqualTo(OrderStatus.LIQUIDATED);
        assertThat(orderRepository.findById(btcEntry.getId()).orElseThrow().getStatus()).isEqualTo(OrderStatus.OPEN);
        assertThat(orderRepository.findById(ethTp.getId()).orElseThrow().getStatus()).isEqualTo(OrderStatus.OPEN);

        List<TradeEntity> trades = tradeRepository.findByUserIdOrderByCreatedAtAscIdAsc(user.getId());
        assertThat(trades).hasSize(1);
        TradeEntity liqTrade = trades.get(0);
        assertThat(liqTrade.getAction()).isEqualTo(TradeAction.LIQUIDATION);
        assertThat(liqTrade.getSide()).isEqualTo(OrderSide.SELL);
        assertThat(liqTrade.getPositionSide()).isEqualTo(PositionSide.LONG);
        assertThat(liqTrade.getFee()).isEqualTo(0.0);
        assertThat(liqTrade.getFeeRole()).isEqualTo(FeeRole.LIQUIDATION);
        assertThat(liqTrade.getPrice()).isEqualTo(85_000.0);
        assertThat(liqTrade.getRealizedPnl()).isEqualTo(-500.0);

        List<LedgerEntryEntity> ledgers = ledgerEntryRepository.findByUserIdOrderByCreatedAtAscIdAsc(user.getId());
        assertThat(ledgers).hasSize(1);
        assertThat(ledgers.get(0).getType()).isEqualTo(LedgerType.LIQUIDATION);
        assertThat(ledgers.get(0).getAmount()).isEqualTo(liqTrade.getRealizedPnl());
        assertThat(ledgers.get(0).getBalanceAfter()).isEqualTo(1_000.0);
        assertThat(ledgers.get(0).getNote()).isEqualTo("BTCUSDT 격리(ISOLATED) 포지션 강제청산");
    }

    @Test
    void pass1IsolatedWithCrossPositionDeductsFullLossWithoutClampingToOtherIsolated() {
        liquidationMonitor.stop();
        UserEntity user = createUser("isocross@test.com", "isocross", 2_000.0);
        Instant t0 = Instant.parse("2026-06-01T00:00:00Z");

        // Healthy isolated SOL position (1000) + healthy cross ETH position
        createPosition(user.getId(), SymbolCode.SOLUSDT, PositionSide.LONG, MarginMode.ISOLATED,
                5, 10.0, 180.0, 1_000.0, null, null, t0);
        createPosition(user.getId(), SymbolCode.ETHUSDT, PositionSide.LONG, MarginMode.CROSS,
                5, 0.1, 3_200.0, 0.0, null, null, t0.plusSeconds(1));
        // Underwater isolated BTC position (loss 1200 -> 2000 - 1200 = 800 < 1000, but hasCrossPositions=true)
        createPosition(user.getId(), SymbolCode.BTCUSDT, PositionSide.LONG, MarginMode.ISOLATED,
                10, 0.1, 95_000.0, 1_200.0, null, null, t0.plusSeconds(2));

        marketHub.setPrice(SymbolCode.BTCUSDT, 82_000.0);

        LiquidationSettlementService.LiquidationSettlementResult res = userLock.withLock(
                user.getId(),
                () -> liquidationSettlementService.settleUserLiquidations(user.getId(), SymbolCode.BTCUSDT)
        );

        assertThat(res.mutated()).isTrue();
        // BTC isolated deducted full 1200 (balance 800 < 1000), which then makes crossEquity = 800 - 1000 = -200 <= 0 -> Pass 2 triggers and clamps to 1000!
        UserEntity reloaded = userRepository.findById(user.getId()).orElseThrow();
        assertThat(reloaded.getWalletBalance()).isEqualTo(1_000.0);
        assertThat(positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.SOLUSDT)).isPresent();
        assertThat(positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.BTCUSDT)).isEmpty();
        assertThat(positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.ETHUSDT)).isEmpty();

        List<TradeEntity> trades = tradeRepository.findByUserIdOrderByCreatedAtAscIdAsc(user.getId());
        assertThat(trades).hasSize(2);
        assertThat(trades.get(0).getSymbol()).isEqualTo(SymbolCode.BTCUSDT);
        assertThat(trades.get(0).getRealizedPnl()).isEqualTo(-1_200.0);
        assertThat(trades.get(1).getSymbol()).isEqualTo(SymbolCode.ETHUSDT);
        assertThat(trades.get(1).getRealizedPnl()).isEqualTo(200.0); // clamped from 800 -> 1000 so delta = +200

        List<LedgerEntryEntity> ledgers = ledgerEntryRepository.findByUserIdOrderByCreatedAtAscIdAsc(user.getId());
        assertThat(ledgers).hasSize(2);
        assertThat(ledgers.get(0).getAmount()).isEqualTo(-1_200.0);
        assertThat(ledgers.get(0).getBalanceAfter()).isEqualTo(800.0);
        assertThat(ledgers.get(1).getAmount()).isEqualTo(200.0);
        assertThat(ledgers.get(1).getBalanceAfter()).isEqualTo(1_000.0);
    }

    @Test
    void pass2CrossClampDistributesOffsetProportionallySoSumOfTradesEqualsLedgerAmount() {
        liquidationMonitor.stop();
        // wallet = 2500, isolatedUsed = 1000 -> cross wallet = 1500
        UserEntity user = createUser("crossclamp@test.com", "crossclamp", 2_500.0);
        Instant t0 = Instant.parse("2026-06-01T00:00:00Z");

        // Healthy ISOLATED SOL position (1000 margin)
        createPosition(user.getId(), SymbolCode.SOLUSDT, PositionSide.LONG, MarginMode.ISOLATED,
                5, 10.0, 180.0, 1_000.0, null, null, t0);

        // Two losing CROSS positions with non-terminating loss ratio:
        // BTC: qty 0.3, entry 95000 -> mark 90000 => pnl = -1500.0
        // ETH: qty 0.7, entry 3200 -> mark 2200 => pnl = -700.0
        // Total cross pnl = -2200.0; rawBalance = 2500 - 2200 = 300; clampedBalance = 1000; ledgerDelta = -1500.0
        // clampOffset = -1500 - (-2200) = +700.0
        // BTC adj = -1500 + roundUsdt(700 * (1500 / 2200)) = -1500 + 477.272727 = -1022.727273
        // ETH adj = roundUsdt(-1500 - (-1022.727273)) = -477.272727
        createPosition(user.getId(), SymbolCode.BTCUSDT, PositionSide.LONG, MarginMode.CROSS,
                20, 0.3, 95_000.0, 0.0, null, null, t0.plusSeconds(1));
        createPosition(user.getId(), SymbolCode.ETHUSDT, PositionSide.LONG, MarginMode.CROSS,
                20, 0.7, 3_200.0, 0.0, null, null, t0.plusSeconds(2));

        // Open orders to verify selective cancellation
        OrderEntity solNonReduce = createOrder(user.getId(), SymbolCode.SOLUSDT, OrderSide.BUY,
                OrderType.LIMIT, MarginMode.ISOLATED, 5, 150.0, null, 1.0, false, 30.0, null, null);
        OrderEntity solReduce = createOrder(user.getId(), SymbolCode.SOLUSDT, OrderSide.SELL,
                OrderType.LIMIT, MarginMode.ISOLATED, 5, 220.0, null, 5.0, true, 0.0, null, null);
        OrderEntity btcReduce = createOrder(user.getId(), SymbolCode.BTCUSDT, OrderSide.SELL,
                OrderType.LIMIT, MarginMode.CROSS, 20, 99_000.0, null, 0.1, true, 0.0, null, null);

        marketHub.setPrice(SymbolCode.BTCUSDT, 90_000.0);
        marketHub.setPrice(SymbolCode.ETHUSDT, 2_200.0);

        LiquidationSettlementService.LiquidationSettlementResult res = userLock.withLock(
                user.getId(),
                () -> liquidationSettlementService.settleUserLiquidations(user.getId(), SymbolCode.ETHUSDT)
        );

        assertThat(res.mutated()).isTrue();
        UserEntity reloaded = userRepository.findById(user.getId()).orElseThrow();
        assertThat(reloaded.getWalletBalance()).isEqualTo(1_000.0);
        assertThat(positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.SOLUSDT)).isPresent();
        assertThat(positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.BTCUSDT)).isEmpty();
        assertThat(positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.ETHUSDT)).isEmpty();

        assertThat(orderRepository.findById(solNonReduce.getId()).orElseThrow().getStatus()).isEqualTo(OrderStatus.CANCELED);
        assertThat(orderRepository.findById(solReduce.getId()).orElseThrow().getStatus()).isEqualTo(OrderStatus.OPEN);
        assertThat(orderRepository.findById(btcReduce.getId()).orElseThrow().getStatus()).isEqualTo(OrderStatus.CANCELED);

        List<TradeEntity> trades = tradeRepository.findByUserIdOrderByCreatedAtAscIdAsc(user.getId());
        assertThat(trades).hasSize(2);
        double sumRealizedPnl = FuturesMath.roundUsdt(
                trades.stream().mapToDouble(TradeEntity::getRealizedPnl).sum()
        );
        List<LedgerEntryEntity> ledgers = ledgerEntryRepository.findByUserIdOrderByCreatedAtAscIdAsc(user.getId());
        assertThat(ledgers).hasSize(1);
        LedgerEntryEntity crossLedger = ledgers.get(0);
        assertThat(crossLedger.getType()).isEqualTo(LedgerType.LIQUIDATION);
        assertThat(crossLedger.getSymbol()).isEqualTo(SymbolCode.ETHUSDT);
        assertThat(crossLedger.getAmount()).isEqualTo(-1_500.0);
        assertThat(crossLedger.getBalanceAfter()).isEqualTo(1_000.0);
        assertThat(crossLedger.getNote()).isEqualTo("교차(CROSS) 포지션 일괄 강제청산");
        assertThat(sumRealizedPnl).isEqualTo(crossLedger.getAmount());
        assertThat(trades.get(0).getRealizedPnl()).isEqualTo(-1_022.727273);
        assertThat(trades.get(1).getRealizedPnl()).isEqualTo(-477.272727);
        assertThat(trades).allSatisfy(t -> {
            assertThat(t.getAction()).isEqualTo(TradeAction.LIQUIDATION);
            assertThat(t.getFee()).isEqualTo(0.0);
            assertThat(t.getFeeRole()).isEqualTo(FeeRole.LIQUIDATION);
        });
        assertThat(res.events()).hasSize(2);
        assertThat(res.events()).allSatisfy(ev -> {
            assertThat(ev.eventType()).isEqualTo(UserEventType.LIQUIDATION);
            assertThat(ev.title()).isEqualTo("교차 포지션 강제청산");
        });
    }

    @Test
    void restingLimitFillsAtLimitPriceMakerCancelsOrphanReduceOnlyAndRejectsInsufficientMargin() {
        // 1. Resting BUY limit fills at limitPrice (90000.0) when mark drops to 89900.0, with Maker fee 0.02%
        UserEntity fillUser = createUser("limfill@test.com", "limfill", 10_000.0);
        double locked = FuturesMath.calculateOrderLockedMargin(90_000.0, 0.1, 10, false);
        OrderEntity buyLimit = createOrder(fillUser.getId(), SymbolCode.BTCUSDT, OrderSide.BUY,
                OrderType.LIMIT, MarginMode.ISOLATED, 10, 90_000.0, null, 0.1, false, locked, 100_000.0, 85_000.0);

        // 2. Orphan reduceOnly limit cancels cleanly
        OrderEntity orphanReduce = createOrder(fillUser.getId(), SymbolCode.ETHUSDT, OrderSide.SELL,
                OrderType.LIMIT, MarginMode.ISOLATED, 10, 3_100.0, null, 0.5, true, 0.0, null, null);

        // 3. Insufficient margin limit gets REJECTED with exact Korean reason
        UserEntity poorUser = createUser("limpoor@test.com", "limpoor", 100.0);
        OrderEntity poorLimit = createOrder(poorUser.getId(), SymbolCode.BTCUSDT, OrderSide.BUY,
                OrderType.LIMIT, MarginMode.ISOLATED, 10, 90_000.0, null, 0.1, false, 0.0, null, null);

        marketHub.setPrice(SymbolCode.BTCUSDT, 89_900.0);
        marketHub.setPrice(SymbolCode.ETHUSDT, 3_200.0);

        liquidationMonitor.processTick(SymbolCode.BTCUSDT);
        liquidationMonitor.processTick(SymbolCode.ETHUSDT);

        OrderEntity filledOrder = orderRepository.findById(buyLimit.getId()).orElseThrow();
        assertThat(filledOrder.getStatus()).isEqualTo(OrderStatus.FILLED);
        assertThat(filledOrder.getFilledQuantity()).isEqualTo(0.1);
        assertThat(filledOrder.getAvgFillPrice()).isEqualTo(90_000.0);
        assertThat(filledOrder.getLockedMargin()).isEqualTo(0.0);
        assertThat(filledOrder.getFilledAt()).isNotNull();

        double expectedMakerFee = FuturesMath.calculateFee(90_000.0, 0.1, FeeRole.MAKER);
        assertThat(expectedMakerFee).isEqualTo(1.8);
        assertThat(userRepository.findById(fillUser.getId()).orElseThrow().getWalletBalance())
                .isEqualTo(FuturesMath.roundUsdt(10_000.0 - expectedMakerFee));

        TradeEntity fillTrade = tradeRepository.findByUserIdOrderByCreatedAtAscIdAsc(fillUser.getId()).get(0);
        assertThat(fillTrade.getFeeRole()).isEqualTo(FeeRole.MAKER);
        assertThat(fillTrade.getFee()).isEqualTo(expectedMakerFee);
        assertThat(fillTrade.getPrice()).isEqualTo(90_000.0);

        // Attached TP/SL orders created, just-filled order NOT canceled
        List<OrderEntity> openOrders = orderRepository.findByUserIdAndSymbolAndStatus(
                fillUser.getId(), SymbolCode.BTCUSDT, OrderStatus.OPEN);
        assertThat(openOrders).extracting(OrderEntity::getType)
                .containsExactlyInAnyOrder(OrderType.TAKE_PROFIT_MARKET, OrderType.STOP_MARKET);

        // Orphan reduceOnly canceled
        OrderEntity canceledOrphan = orderRepository.findById(orphanReduce.getId()).orElseThrow();
        assertThat(canceledOrphan.getStatus()).isEqualTo(OrderStatus.CANCELED);
        assertThat(canceledOrphan.getLockedMargin()).isEqualTo(0.0);

        // Insufficient margin rejected
        OrderEntity rejectedOrder = orderRepository.findById(poorLimit.getId()).orElseThrow();
        assertThat(rejectedOrder.getStatus()).isEqualTo(OrderStatus.REJECTED);
        assertThat(rejectedOrder.getLockedMargin()).isEqualTo(0.0);
        assertThat(rejectedOrder.getRejectReason()).isEqualTo("가용 증거금 부족으로 지정가 주문이 거절되었습니다.");

        assertThat(capturedEvents).anySatisfy(ev -> {
            assertThat(ev.eventType()).isEqualTo(UserEventType.ORDER_FILLED);
            assertThat(ev.title()).isEqualTo("지정가 주문 체결");
            assertThat(ev.message()).isEqualTo("BTCUSDT BUY 0.1 @ 90000 (Maker)");
        });
    }

    @Test
    void tpSlTriggersClosePositionCancelSiblingsAndEmitEventsForLongAndShort() {
        // LONG TP trigger
        UserEntity longTpUser = createUser("longtp@test.com", "longtp", 10_000.0);
        fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                longTpUser.getId(), EngineMapper.nextId(), SymbolCode.BTCUSDT, OrderSide.BUY, MarginMode.ISOLATED,
                10, 0.1, 95_000.0, FeeRole.TAKER, false, 100_000.0, 90_000.0
        ));
        OrderEntity longReduce = createOrder(longTpUser.getId(), SymbolCode.BTCUSDT, OrderSide.SELL,
                OrderType.LIMIT, MarginMode.ISOLATED, 10, 102_000.0, null, 0.1, true, 0.0, null, null);
        double balBeforeLongTp = userRepository.findById(longTpUser.getId()).orElseThrow().getWalletBalance();

        marketHub.setPrice(SymbolCode.BTCUSDT, 100_050.0);
        liquidationMonitor.processTick(SymbolCode.BTCUSDT);

        assertThat(positionRepository.findByUserIdAndSymbol(longTpUser.getId(), SymbolCode.BTCUSDT)).isEmpty();
        List<OrderEntity> longOrders = orderRepository.findByUserIdAndStatus(longTpUser.getId(), OrderStatus.OPEN);
        assertThat(longOrders).isEmpty();
        assertThat(orderRepository.findById(longReduce.getId()).orElseThrow().getStatus()).isEqualTo(OrderStatus.CANCELED);
        OrderEntity triggeredTp = orderRepository.findByUserIdAndStatus(longTpUser.getId(), OrderStatus.TRIGGERED).get(0);
        assertThat(triggeredTp.getType()).isEqualTo(OrderType.TAKE_PROFIT_MARKET);
        assertThat(triggeredTp.getAvgFillPrice()).isEqualTo(100_050.0);

        double longPnl = FuturesMath.calculateUnrealizedPnl(PositionSide.LONG, 95_000.0, 100_050.0, 0.1);
        double longFee = FuturesMath.calculateFee(100_050.0, 0.1, FeeRole.TAKER);
        assertThat(userRepository.findById(longTpUser.getId()).orElseThrow().getWalletBalance())
                .isEqualTo(FuturesMath.roundUsdt(balBeforeLongTp + longPnl - longFee));

        assertThat(capturedEvents).anySatisfy(ev -> {
            assertThat(ev.eventType()).isEqualTo(UserEventType.TPSL_TRIGGERED);
            assertThat(ev.title()).isEqualTo("익절(TP) 트리거 체결");
            assertThat(ev.message()).isEqualTo("BTCUSDT LONG TP @ 100050");
            assertThat(ev.pnl()).isEqualTo(longPnl);
        });

        // SHORT SL trigger
        capturedEvents.clear();
        UserEntity shortSlUser = createUser("shortsl@test.com", "shortsl", 10_000.0);
        fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                shortSlUser.getId(), EngineMapper.nextId(), SymbolCode.ETHUSDT, OrderSide.SELL, MarginMode.ISOLATED,
                10, 1.0, 3_200.0, FeeRole.TAKER, false, 3_000.0, 3_300.0
        ));

        marketHub.setPrice(SymbolCode.ETHUSDT, 3_310.0);
        liquidationMonitor.processTick(SymbolCode.ETHUSDT);

        assertThat(positionRepository.findByUserIdAndSymbol(shortSlUser.getId(), SymbolCode.ETHUSDT)).isEmpty();
        OrderEntity triggeredSl = orderRepository.findByUserIdAndStatus(shortSlUser.getId(), OrderStatus.TRIGGERED).get(0);
        assertThat(triggeredSl.getType()).isEqualTo(OrderType.STOP_MARKET);
        assertThat(orderRepository.findByUserIdAndStatus(shortSlUser.getId(), OrderStatus.CANCELED))
                .extracting(OrderEntity::getType)
                .containsExactly(OrderType.TAKE_PROFIT_MARKET);
        assertThat(capturedEvents).anySatisfy(ev -> {
            assertThat(ev.eventType()).isEqualTo(UserEventType.TPSL_TRIGGERED);
            assertThat(ev.title()).isEqualTo("손절(SL) 트리거 체결");
            assertThat(ev.message()).isEqualTo("ETHUSDT SHORT SL @ 3310");
        });

        // LONG SL trigger
        capturedEvents.clear();
        UserEntity longSlUser = createUser("longsl@test.com", "longsl", 10_000.0);
        fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                longSlUser.getId(), EngineMapper.nextId(), SymbolCode.SOLUSDT, OrderSide.BUY, MarginMode.ISOLATED,
                5, 10.0, 180.0, FeeRole.TAKER, false, 200.0, 170.0
        ));
        marketHub.setPrice(SymbolCode.SOLUSDT, 169.5);
        liquidationMonitor.processTick(SymbolCode.SOLUSDT);
        assertThat(positionRepository.findByUserIdAndSymbol(longSlUser.getId(), SymbolCode.SOLUSDT)).isEmpty();
        assertThat(orderRepository.findByUserIdAndStatus(longSlUser.getId(), OrderStatus.TRIGGERED).get(0).getType())
                .isEqualTo(OrderType.STOP_MARKET);

        // SHORT TP trigger
        capturedEvents.clear();
        UserEntity shortTpUser = createUser("shorttp@test.com", "shorttp", 10_000.0);
        fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                shortTpUser.getId(), EngineMapper.nextId(), SymbolCode.SOLUSDT, OrderSide.SELL, MarginMode.ISOLATED,
                5, 10.0, 180.0, FeeRole.TAKER, false, 160.0, 195.0
        ));
        marketHub.setPrice(SymbolCode.SOLUSDT, 159.5);
        liquidationMonitor.processTick(SymbolCode.SOLUSDT);
        assertThat(positionRepository.findByUserIdAndSymbol(shortTpUser.getId(), SymbolCode.SOLUSDT)).isEmpty();
        assertThat(orderRepository.findByUserIdAndStatus(shortTpUser.getId(), OrderStatus.TRIGGERED).get(0).getType())
                .isEqualTo(OrderType.TAKE_PROFIT_MARKET);
    }

    @Test
    void fundingSettlementOrdersCreditsBeforeCrossBeforeIsolatedIsIdempotentAndTriggersImmediateLiquidation() {
        UserEntity user = createUser("fund@test.com", "fund_user", 1_050.0);
        Instant openedAt = Instant.parse("2026-06-01T00:00:00Z");
        Instant fundingTime = Instant.parse("2026-06-01T08:00:00Z");

        // 1. BTC ISOLATED LONG (debit): notional 95_000 * 0.1 = 9_500, rate 0.05 => rawFee = -475.0
        //    isolatedMargin = 950.0 (MM = 38.0).Wait: debit shortfall drains isolatedMargin to < 38 -> immediate liq!
        //    Actually let's make BTC isolatedMargin = 450.0 (still above MM = 38? wait 9500*0.004=38),
        //    cross ETH initialMargin = 320.0, available starts small!
        //    Let's compute with fundingRate = 0.06:
        //    - SOL ISOLATED SHORT (credit): notional 180 * 10 = 1800, rate 0.06 => +108.0
        //    - ETH CROSS LONG (debit): notional 3200 * 1.0 = 3200, rate 0.06 => -192.0
        //    - BTC ISOLATED LONG (debit): notional 95000 * 0.1 = 9500, rate 0.06 => -570.0
        //    wallet = 1050.0; isolatedUsed = 450 + 180 = 630.0
        //    Step 1 (SOL credit +108): wallet -> 1158.0
        //    Step 2 (ETH cross debit -192): wallet -> 966.0 (otherIsolatedUsed = 630, so full -192 paid!)
        //    Step 3 (BTC isolated debit -570): available = max(0, 966 - 630 - 320) = 16.0;
        //            paidFromAvailable = 16.0, shortfall = 554.0 -> drains entire isolatedMargin 450.0!
        //            actualAmount = -466.0, isolatedMarginDelta = -450.0, isolatedMarginAfter = 0.0 <= MM(38)!
        //            wallet -> 500.0 -> immediately triggers BTC ISOLATED liquidation!
        createPosition(user.getId(), SymbolCode.BTCUSDT, PositionSide.LONG, MarginMode.ISOLATED,
                20, 0.1, 95_000.0, 450.0, null, null, openedAt);
        createPosition(user.getId(), SymbolCode.ETHUSDT, PositionSide.LONG, MarginMode.CROSS,
                10, 1.0, 3_200.0, 0.0, null, null, openedAt.plusSeconds(1));
        createPosition(user.getId(), SymbolCode.SOLUSDT, PositionSide.SHORT, MarginMode.ISOLATED,
                10, 10.0, 180.0, 180.0, null, null, openedAt.plusSeconds(2));

        // Position opened AFTER fundingTime must be skipped (none here, test separately on another user)
        UserEntity lateUser = createUser("late@test.com", "late_user", 10_000.0);
        createPosition(lateUser.getId(), SymbolCode.BTCUSDT, PositionSide.LONG, MarginMode.ISOLATED,
                10, 0.1, 95_000.0, 950.0, null, null, fundingTime.plusSeconds(1));

        marketHub.setFundingRate(SymbolCode.BTCUSDT, 0.06);
        marketHub.setFundingRate(SymbolCode.ETHUSDT, 0.06);
        marketHub.setFundingRate(SymbolCode.SOLUSDT, 0.06);

        FundingMonitor.FundingBatchResult batch = fundingMonitor.settleFundingNow(
                new FundingMonitor.SettleFundingNowOptions(null, 0.06, null, fundingTime.toEpochMilli())
        );

        assertThat(batch.settledCount()).isEqualTo(3);
        assertThat(batch.liquidatedCount()).isEqualTo(1);
        assertThat(batch.fundingTime()).isEqualTo(fundingTime);
        assertThat(batch.payments()).extracting(p -> p.symbol())
                .containsExactly(SymbolCode.SOLUSDT, SymbolCode.ETHUSDT, SymbolCode.BTCUSDT);

        assertThat(batch.payments().get(0).amount()).isEqualTo(108.0);
        assertThat(batch.payments().get(1).amount()).isEqualTo(-192.0);
        assertThat(batch.payments().get(2).amount()).isEqualTo(-466.0);
        assertThat(batch.payments().get(2).isolatedMarginDelta()).isEqualTo(-450.0);

        // BTC isolated liquidated immediately after funding
        assertThat(positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.BTCUSDT)).isEmpty();
        assertThat(positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.SOLUSDT)).isPresent();
        assertThat(positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.ETHUSDT)).isPresent();

        // Late user untouched
        assertThat(fundingPaymentRepository.findByUserIdAndSymbolAndFundingTime(
                lateUser.getId(), SymbolCode.BTCUSDT, fundingTime)).isEmpty();

        List<LedgerEntryEntity> ledgers = ledgerEntryRepository.findByUserIdOrderByCreatedAtAscIdAsc(user.getId());
        assertThat(ledgers.get(2).getType()).isEqualTo(LedgerType.FUNDING_FEE);
        assertThat(ledgers.get(2).getNote()).contains(" · 격리 증거금 차감");
        assertThat(ledgers.get(3).getType()).isEqualTo(LedgerType.LIQUIDATION);

        assertThat(capturedEvents).extracting(EngineNotifier.UserEventPayload::eventType)
                .containsExactly(
                        UserEventType.FUNDING_SETTLED,
                        UserEventType.FUNDING_SETTLED,
                        UserEventType.FUNDING_SETTLED,
                        UserEventType.LIQUIDATION
                );
        assertThat(capturedEvents.get(0).title()).isEqualTo("펀딩비 수취 완료");
        assertThat(capturedEvents.get(1).title()).isEqualTo("펀딩비 정산 완료");
        assertThat(capturedEvents.get(2).message()).contains(" · 격리 증거금 차감");

        // Repeating the exact same fundingTime is 100% idempotent
        FundingMonitor.FundingBatchResult repeat = fundingMonitor.settleFundingNow(
                new FundingMonitor.SettleFundingNowOptions(null, 0.06, null, fundingTime.toEpochMilli())
        );
        assertThat(repeat.settledCount()).isEqualTo(0);
        assertThat(repeat.liquidatedCount()).isEqualTo(0);
        assertThat(fundingPaymentRepository.count()).isEqualTo(3);
    }

    /** Fails whichever user is locked first, {@code failures} times. */
    private static final class FlakyUserLock extends UserLock {
        final AtomicInteger failuresLeft;
        volatile String brokenUserId;

        FlakyUserLock(int failures) {
            this.failuresLeft = new AtomicInteger(failures);
        }

        @Override
        public <T> T withLock(String userId, Supplier<T> action) {
            if (brokenUserId == null) {
                brokenUserId = userId;
            }
            if (userId.equals(brokenUserId) && failuresLeft.getAndUpdate(n -> Math.max(0, n - 1)) > 0) {
                throw new IllegalStateException("boom");
            }
            return super.withLock(userId, action);
        }
    }

    /** Mock-mode hub that lets a test fire a funding rollover event directly. */
    private static final class FundingEventHub extends MarketHub {
        private volatile Consumer<MarketEvents.MarketFundingEvent> listener;

        FundingEventHub() {
            super(MarketMode.MOCK);
        }

        @Override
        public void onFunding(Consumer<MarketEvents.MarketFundingEvent> listener) {
            this.listener = listener;
        }

        void emitFunding(long fundingTime) {
            listener.accept(new MarketEvents.MarketFundingEvent(
                    SymbolCode.BTCUSDT, fundingTime, 0.001, 95_000.0));
        }
    }

    private void createThreeBtcLongs(MarginMode marginMode, double isolatedMargin, Instant openedAt) {
        for (String name : List.of("a", "b", "c")) {
            UserEntity user = createUser("isolate_" + name + "@test.com", "isolate_" + name, 10_000.0);
            createPosition(user.getId(), SymbolCode.BTCUSDT, PositionSide.LONG, marginMode,
                    20, 0.1, 95_000.0, isolatedMargin, null, null, openedAt);
        }
    }

    @Test
    void liquidationOfOtherUsersContinuesWhenOneUserFails() {
        createThreeBtcLongs(MarginMode.ISOLATED, 475.0, Instant.parse("2026-06-01T00:00:00Z"));
        FlakyUserLock flakyLock = new FlakyUserLock(1);
        LiquidationMonitor monitor = new LiquidationMonitor(
                orderRepository, positionRepository, userRepository, tradeRepository,
                ledgerEntryRepository, marketHub, flakyLock, accountQueryService, fillExecutor,
                liquidationSettlementService, engineMapper, transactionManager
        );
        liquidationMonitor.stop();
        try {
            marketHub.setPrice(SymbolCode.BTCUSDT, 80_000.0);
            monitor.start();
            monitor.processTick(SymbolCode.BTCUSDT);
            assertThat(positionRepository.findAll())
                    .extracting(PositionEntity::getUserId)
                    .containsExactly(flakyLock.brokenUserId);

            // The failed user recovers on the next tick
            monitor.processTick(SymbolCode.BTCUSDT);
            assertThat(positionRepository.count()).isZero();
        } finally {
            monitor.stop();
            liquidationMonitor.start();
        }
    }

    @Test
    void scheduledFundingSettlesOthersAndRetriesTheFailedUser() throws Exception {
        long fundingTime = System.currentTimeMillis() - 1_000L;
        createThreeBtcLongs(MarginMode.CROSS, 0.0, Instant.ofEpochMilli(fundingTime - 10_000L));
        FundingEventHub hub = new FundingEventHub();
        FundingMonitor monitor = new FundingMonitor(
                positionRepository, hub, new FlakyUserLock(2), fundingSettlementService, 20L, 20L
        );
        monitor.start();
        try {
            hub.emitFunding(fundingTime);
            monitor.waitForPending();
            assertThat(fundingPaymentRepository.findAll())
                    .extracting(FundingPaymentEntity::getUserId)
                    .doesNotHaveDuplicates()
                    .hasSize(3);
            assertThat(userRepository.findAll())
                    .extracting(UserEntity::getWalletBalance)
                    .containsOnly(9_990.5);
        } finally {
            monitor.stop();
        }
    }

    @Test
    void fundingMonitorStopsPromptlyWhileRetryIsPending() throws Exception {
        long fundingTime = System.currentTimeMillis() - 1_000L;
        createThreeBtcLongs(MarginMode.CROSS, 0.0, Instant.ofEpochMilli(fundingTime - 10_000L));
        FundingEventHub hub = new FundingEventHub();
        FundingMonitor monitor = new FundingMonitor(
                positionRepository, hub, new FlakyUserLock(Integer.MAX_VALUE),
                fundingSettlementService, 1_000L, 60_000L
        );
        monitor.start();
        hub.emitFunding(fundingTime);
        long deadline = System.currentTimeMillis() + 3_000L;
        while (fundingPaymentRepository.count() < 2 && System.currentTimeMillis() < deadline) {
            Thread.sleep(10L);
        }
        Thread.sleep(50L);

        long stopStart = System.nanoTime();
        monitor.stop();
        assertThat(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - stopStart)).isLessThan(2_000L);
        assertThat(fundingPaymentRepository.count()).isEqualTo(2);
    }

    @Test
    void autoFallbackPauseStopsLiquidationFillsAndTpSlEvaluation() {
        BinanceFeed.BinanceTransport failingTransport = new BinanceFeed.BinanceTransport() {
            @Override
            public String get(String url, long timeoutMs, java.util.concurrent.atomic.AtomicBoolean cancelled) {
                throw new RuntimeException("offline");
            }

            @Override
            public BinanceFeed.WsHandle connectWebSocket(
                    String url,
                    long connectTimeoutMs,
                    BinanceFeed.WsCallbacks callbacks
            ) {
                throw new RuntimeException("offline");
            }
        };

        MarketHub autoHub = new MarketHub(
                MarketMode.AUTO,
                new MockMarketFeed.Options(1000L, false, Map.of(SymbolCode.BTCUSDT, 85_000.0), null),
                BinanceFeed.Options.defaults(),
                failingTransport
        );
        autoHub.start();
        try {
            assertThat(autoHub.getFeedSource()).isEqualTo(FeedSource.SIMULATED_FALLBACK);
            assertThat(autoHub.isLiquidationMonitoringActive()).isFalse();

            LiquidationSettlementService autoLiq = new LiquidationSettlementService(
                    userRepository, positionRepository, orderRepository, tradeRepository,
                    ledgerEntryRepository, autoHub, accountQueryService, engineMapper, transactionManager
            );
            LiquidationMonitor autoMonitor = new LiquidationMonitor(
                    orderRepository, positionRepository, userRepository, tradeRepository,
                    ledgerEntryRepository, autoHub, userLock, accountQueryService, fillExecutor,
                    autoLiq, engineMapper, transactionManager
            );
            autoMonitor.start();
            try {
                UserEntity user = createUser("autopaused@test.com", "autopaused", 10_000.0);
                // Underwater isolated position with triggered SL
                createPosition(user.getId(), SymbolCode.BTCUSDT, PositionSide.LONG, MarginMode.ISOLATED,
                        10, 0.1, 95_000.0, 950.0, 100_000.0, 90_000.0, Instant.parse("2026-06-01T00:00:00Z"));
                // Crossed resting BUY limit (mark 85_000 <= 90_000)
                OrderEntity limit = createOrder(user.getId(), SymbolCode.BTCUSDT, OrderSide.BUY,
                        OrderType.LIMIT, MarginMode.ISOLATED, 10, 90_000.0, null, 0.05, false, 450.0, null, null);

                autoMonitor.processTick(SymbolCode.BTCUSDT);
                LiquidationSettlementService.LiquidationSettlementResult liqRes = userLock.withLock(
                        user.getId(),
                        () -> autoLiq.settleUserLiquidations(user.getId(), SymbolCode.BTCUSDT)
                );

                assertThat(liqRes.mutated()).isFalse();
                assertThat(positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.BTCUSDT)).isPresent();
                assertThat(orderRepository.findById(limit.getId()).orElseThrow().getStatus()).isEqualTo(OrderStatus.OPEN);
                assertThat(tradeRepository.findByUserIdOrderByCreatedAtAscIdAsc(user.getId())).isEmpty();
            } finally {
                autoMonitor.stop();
            }
        } finally {
            autoHub.stop();
        }
    }

    @Test
    void liquidationMonitorStopRacingWithScheduleTickCompletesWithoutDeadlock() throws Exception {
        UserEntity user = createUser("race@test.com", "race_user", 10_000.0);
        createOrder(user.getId(), SymbolCode.BTCUSDT, OrderSide.BUY,
                OrderType.LIMIT, MarginMode.ISOLATED, 10, 50_000.0, null, 0.01, false, 50.0, null, null);

        LiquidationMonitor raceMonitor = new LiquidationMonitor(
                orderRepository, positionRepository, userRepository, tradeRepository,
                ledgerEntryRepository, marketHub, userLock, accountQueryService, fillExecutor,
                liquidationSettlementService, engineMapper, transactionManager
        );
        ExecutorService callers = Executors.newFixedThreadPool(4);
        try {
            long startAllNanos = System.nanoTime();
            for (int round = 0; round < 15; round++) {
                raceMonitor.start();
                CountDownLatch gate = new CountDownLatch(1);
                List<Future<List<CompletableFuture<Void>>>> callerResults = new ArrayList<>();
                for (int t = 0; t < 4; t++) {
                    callerResults.add(callers.submit(() -> {
                        gate.await();
                        List<CompletableFuture<Void>> futures = new ArrayList<>(5);
                        for (int i = 0; i < 5; i++) {
                            futures.add(raceMonitor.scheduleTick(SymbolCode.BTCUSDT));
                        }
                        return futures;
                    }));
                }

                gate.countDown();
                Thread.yield();
                long stopStartNanos = System.nanoTime();
                raceMonitor.stop();
                long stopElapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - stopStartNanos);
                assertThat(stopElapsedMs).isLessThan(2_000L);

                for (Future<List<CompletableFuture<Void>>> callerFuture : callerResults) {
                    List<CompletableFuture<Void>> tickFutures = callerFuture.get(2, TimeUnit.SECONDS);
                    for (CompletableFuture<Void> tickFuture : tickFutures) {
                        tickFuture.get(2, TimeUnit.SECONDS);
                    }
                }
            }
            long totalElapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startAllNanos);
            assertThat(totalElapsedMs).isLessThan(5_000L);

            // Calling scheduleTick after stop() must cleanly no-op without recreating an executor or throwing
            CompletableFuture<Void> afterStop = raceMonitor.scheduleTick(SymbolCode.BTCUSDT);
            assertThat(afterStop.isDone()).isTrue();
            assertThat(afterStop.isCompletedExceptionally()).isFalse();

            // Restart still works cleanly
            raceMonitor.start();
            raceMonitor.processTick(SymbolCode.BTCUSDT);
        } finally {
            raceMonitor.stop();
            callers.shutdownNow();
        }
    }
}
