package com.cryptofuturessim.engine;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.cryptofuturessim.domain.entity.FundingPaymentEntity;
import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import com.cryptofuturessim.domain.entity.OrderEntity;
import com.cryptofuturessim.domain.entity.PositionEntity;
import com.cryptofuturessim.domain.entity.TradeEntity;
import com.cryptofuturessim.domain.entity.UserEntity;
import com.cryptofuturessim.domain.enums.FeeRole;
import com.cryptofuturessim.domain.enums.LeaderboardSortBy;
import com.cryptofuturessim.domain.enums.LedgerType;
import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.OrderSide;
import com.cryptofuturessim.domain.enums.OrderStatus;
import com.cryptofuturessim.domain.enums.OrderType;
import com.cryptofuturessim.domain.enums.PositionSide;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.enums.TradeAction;
import com.cryptofuturessim.domain.repository.FundingPaymentRepository;
import com.cryptofuturessim.domain.repository.LedgerEntryRepository;
import com.cryptofuturessim.domain.repository.OrderRepository;
import com.cryptofuturessim.domain.repository.PositionRepository;
import com.cryptofuturessim.domain.repository.TradeRepository;
import com.cryptofuturessim.domain.repository.UserRepository;
import com.cryptofuturessim.domain.repository.UserSymbolPreferenceRepository;
import com.cryptofuturessim.dto.AccountDtos;
import com.cryptofuturessim.dto.LeaderboardDtos;
import com.cryptofuturessim.error.ApiErrorCode;
import com.cryptofuturessim.error.AppException;
import com.cryptofuturessim.market.MarketHub;
import com.cryptofuturessim.math.FuturesMath;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.Cookie;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:fillexecutortest;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "JWT_SECRET=0123456789abcdef",
        "MARKET_MODE=mock",
        "MOCK_AUTO_TICK=false",
        "ENABLE_TEST_CONTROLS=false"
})
@AutoConfigureMockMvc
class FillExecutorIntegrationTest {

    private static final Pattern COOKIE_VALUE_PATTERN = Pattern.compile("cfs_token=([^;]+)");

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private UserLock userLock;

    @Autowired
    private AccountQueryService accountQueryService;

    @Autowired
    private FillExecutor fillExecutor;

    @Autowired
    private MarketHub marketHub;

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

    @BeforeEach
    void cleanDbAndResetPrices() {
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
    }

    private UserEntity createUser(String email, String nickname, double walletBalance, double initialBalance) {
        UserEntity user = new UserEntity();
        user.setId(EngineMapper.nextId());
        user.setEmail(email);
        user.setNickname(nickname);
        user.setPasswordHash("$2a$10$dummy");
        user.setWalletBalance(walletBalance);
        user.setInitialBalance(initialBalance);
        return userRepository.saveAndFlush(user);
    }

    private OrderEntity createOrder(
            String userId,
            SymbolCode symbol,
            OrderSide side,
            OrderType type,
            boolean reduceOnly,
            double lockedMargin,
            Instant createdAt
    ) {
        OrderEntity order = new OrderEntity();
        order.setId(EngineMapper.nextId());
        order.setUserId(userId);
        order.setSymbol(symbol);
        order.setSide(side);
        order.setType(type);
        order.setMarginMode(MarginMode.ISOLATED);
        order.setLeverage(10);
        order.setPrice(type == OrderType.LIMIT ? 90_000.0 : null);
        order.setQuantity(0.1);
        order.setFilledQuantity(0.0);
        order.setReduceOnly(reduceOnly);
        order.setLockedMargin(lockedMargin);
        order.setStatus(OrderStatus.OPEN);
        order.setCreatedAt(createdAt);
        order.setUpdatedAt(createdAt);
        return orderRepository.saveAndFlush(order);
    }

    @Test
    void userLockSerializesTwentyConcurrentThreadsAndCleansUpEntries() throws Exception {
        int threads = 20;
        int iterationsPerThread = 50;
        ExecutorService executor = Executors.newFixedThreadPool(threads);
        CountDownLatch startGate = new CountDownLatch(1);
        AtomicInteger inFlight = new AtomicInteger(0);
        AtomicInteger maxInFlight = new AtomicInteger(0);
        int[] sharedCounter = new int[]{0};

        List<Future<?>> futures = new ArrayList<>();
        for (int i = 0; i < threads; i++) {
            futures.add(executor.submit(() -> {
                startGate.await();
                for (int j = 0; j < iterationsPerThread; j++) {
                    userLock.withLockVoid("same-user", () -> {
                        int active = inFlight.incrementAndGet();
                        maxInFlight.accumulateAndGet(active, Math::max);
                        try {
                            int prev = sharedCounter[0];
                            Thread.yield();
                            sharedCounter[0] = prev + 1;
                        } finally {
                            inFlight.decrementAndGet();
                        }
                    });
                }
                return null;
            }));
        }

        startGate.countDown();
        for (Future<?> f : futures) {
            f.get(10, TimeUnit.SECONDS);
        }
        executor.shutdownNow();

        assertThat(sharedCounter[0]).isEqualTo(threads * iterationsPerThread);
        assertThat(maxInFlight.get()).isEqualTo(1);
        assertThat(userLock.getActiveLockCount()).isEqualTo(0);

        assertThatThrownBy(() -> userLock.withLock("err-user", () -> {
            throw new IllegalStateException("boom");
        })).isInstanceOf(IllegalStateException.class);
        assertThat(userLock.getActiveLockCount()).isEqualTo(0);
    }

    @Test
    void executeFillCase1OpenLongIsolatedCreatesPositionTpSlTradeAndFeeLedger() {
        UserEntity user = createUser("open@test.com", "open_user", 10_000.0, 10_000.0);
        String orderId = EngineMapper.nextId();

        // reduceOnly with no position must fail
        assertThatThrownBy(() -> fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                user.getId(), orderId, SymbolCode.BTCUSDT, OrderSide.BUY, MarginMode.ISOLATED,
                10, 0.1, 95_000.0, FeeRole.TAKER, true, null, null
        )))
                .isInstanceOf(AppException.class)
                .satisfies(ex -> {
                    AppException appEx = (AppException) ex;
                    assertThat(appEx.getStatusCode()).isEqualTo(400);
                    assertThat(appEx.getCode()).isEqualTo(ApiErrorCode.INVALID_ORDER);
                });

        FillExecutor.ExecuteFillResult result = fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                user.getId(),
                orderId,
                SymbolCode.BTCUSDT,
                OrderSide.BUY,
                MarginMode.ISOLATED,
                10,
                0.1,
                95_000.04,
                FeeRole.TAKER,
                false,
                100_000.0,
                90_000.0
        ));

        double expectedPrice = FuturesMath.roundPrice(SymbolCode.BTCUSDT, 95_000.04);
        double expectedIm = FuturesMath.calculateInitialMargin(expectedPrice, 0.1, 10);
        double expectedFee = FuturesMath.calculateFee(expectedPrice, 0.1, FeeRole.TAKER);
        double expectedBalance = FuturesMath.roundUsdt(10_000.0 - expectedFee);

        assertThat(result.realizedPnl()).isEqualTo(0.0);
        assertThat(result.position()).isNotNull();
        assertThat(result.position().getSide()).isEqualTo(PositionSide.LONG);
        assertThat(result.position().getMarginMode()).isEqualTo(MarginMode.ISOLATED);
        assertThat(result.position().getLeverage()).isEqualTo(10);
        assertThat(result.position().getQuantity()).isEqualTo(0.1);
        assertThat(result.position().getEntryPrice()).isEqualTo(expectedPrice);
        assertThat(result.position().getIsolatedMargin()).isEqualTo(expectedIm);
        assertThat(result.position().getTakeProfitPrice()).isEqualTo(100_000.0);
        assertThat(result.position().getStopLossPrice()).isEqualTo(90_000.0);

        UserEntity reloadedUser = userRepository.findById(user.getId()).orElseThrow();
        assertThat(reloadedUser.getWalletBalance()).isEqualTo(expectedBalance);

        List<OrderEntity> openOrders = orderRepository.findByUserIdAndStatus(user.getId(), OrderStatus.OPEN);
        assertThat(openOrders).hasSize(2);
        assertThat(openOrders).allSatisfy(ord -> {
            assertThat(ord.getSide()).isEqualTo(OrderSide.SELL);
            assertThat(ord.isReduceOnly()).isTrue();
            assertThat(ord.getQuantity()).isEqualTo(0.1);
            assertThat(ord.getLockedMargin()).isEqualTo(0.0);
            assertThat(ord.getCreatedAt()).isEqualTo(result.trade().getCreatedAt());
        });
        assertThat(openOrders).extracting(OrderEntity::getType)
                .containsExactlyInAnyOrder(OrderType.TAKE_PROFIT_MARKET, OrderType.STOP_MARKET);

        assertThat(result.trade().getAction()).isEqualTo(TradeAction.OPEN);
        assertThat(result.trade().getPositionSide()).isEqualTo(PositionSide.LONG);
        assertThat(result.trade().getFee()).isEqualTo(expectedFee);
        assertThat(result.trade().getFeeRole()).isEqualTo(FeeRole.TAKER);

        List<LedgerEntryEntity> ledgers = ledgerEntryRepository.findByUserIdOrderByCreatedAtAscIdAsc(user.getId());
        assertThat(ledgers).hasSize(1);
        assertThat(ledgers.get(0).getType()).isEqualTo(LedgerType.FEE);
        assertThat(ledgers.get(0).getAmount()).isEqualTo(-expectedFee);
        assertThat(ledgers.get(0).getBalanceAfter()).isEqualTo(expectedBalance);
        assertThat(ledgers.get(0).getNote()).isEqualTo("BTCUSDT LONG 진입 수수료 (TAKER)");
        assertThat(ledgers.get(0).getCreatedAt()).isEqualTo(result.trade().getCreatedAt().plusMillis(1));
    }

    @Test
    void executeFillCase2AddMergesEntryMarginAndReplacesTpSlOrders() {
        UserEntity user = createUser("add@test.com", "add_user", 10_000.0, 10_000.0);
        FillExecutor.ExecuteFillResult openRes = fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                user.getId(), EngineMapper.nextId(), SymbolCode.BTCUSDT, OrderSide.BUY, MarginMode.ISOLATED,
                10, 0.1, 90_000.0, FeeRole.MAKER, false, 100_000.0, 85_000.0
        ));

        // Same-side reduceOnly must fail
        assertThatThrownBy(() -> fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                user.getId(), EngineMapper.nextId(), SymbolCode.BTCUSDT, OrderSide.BUY, MarginMode.ISOLATED,
                10, 0.1, 95_000.0, FeeRole.TAKER, true, null, null
        )))
                .isInstanceOf(AppException.class)
                .satisfies(ex -> assertThat(((AppException) ex).getCode()).isEqualTo(ApiErrorCode.INVALID_ORDER));

        double balanceAfterOpen = userRepository.findById(user.getId()).orElseThrow().getWalletBalance();
        FillExecutor.ExecuteFillResult addRes = fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                user.getId(), EngineMapper.nextId(), SymbolCode.BTCUSDT, OrderSide.BUY, MarginMode.ISOLATED,
                20, 0.2, 93_000.0, FeeRole.TAKER, false, 105_000.0, null
        ));

        double expectedEntry = FuturesMath.calculateMergedEntryPrice(0.1, 90_000.0, 0.2, 93_000.0, SymbolCode.BTCUSDT);
        double expectedIso = FuturesMath.roundUsdt(
                openRes.position().getIsolatedMargin() + FuturesMath.calculateInitialMargin(93_000.0, 0.2, 10)
        );
        double addFee = FuturesMath.calculateFee(93_000.0, 0.2, FeeRole.TAKER);
        double expectedBalance = FuturesMath.roundUsdt(balanceAfterOpen - addFee);

        assertThat(addRes.position()).isNotNull();
        assertThat(addRes.position().getQuantity()).isEqualTo(0.3);
        assertThat(addRes.position().getEntryPrice()).isEqualTo(expectedEntry);
        assertThat(addRes.position().getIsolatedMargin()).isEqualTo(expectedIso);
        assertThat(addRes.position().getLeverage()).isEqualTo(10); // keeps existing position leverage
        assertThat(addRes.position().getTakeProfitPrice()).isEqualTo(105_000.0); // replaced
        assertThat(addRes.position().getStopLossPrice()).isEqualTo(85_000.0); // preserved

        assertThat(addRes.trade().getAction()).isEqualTo(TradeAction.ADD);
        assertThat(addRes.trade().getCreatedAt()).isAfter(openRes.trade().getCreatedAt());

        assertThat(userRepository.findById(user.getId()).orElseThrow().getWalletBalance()).isEqualTo(expectedBalance);

        List<OrderEntity> openTpSl = orderRepository.findByUserIdAndStatus(user.getId(), OrderStatus.OPEN);
        assertThat(openTpSl).hasSize(2);
        assertThat(openTpSl).allSatisfy(ord -> assertThat(ord.getQuantity()).isEqualTo(0.3));
        assertThat(openTpSl.stream().filter(o -> o.getType() == OrderType.TAKE_PROFIT_MARKET).findFirst().orElseThrow()
                .getTriggerPrice()).isEqualTo(105_000.0);
        assertThat(openTpSl.stream().filter(o -> o.getType() == OrderType.STOP_MARKET).findFirst().orElseThrow()
                .getTriggerPrice()).isEqualTo(85_000.0);

        List<OrderEntity> canceled = orderRepository.findByUserIdAndStatus(user.getId(), OrderStatus.CANCELED);
        assertThat(canceled).hasSize(2);
    }

    @Test
    void executeFillCase3PartialCloseSettlesPnlFeeAndUpdatesTpSlQuantity() {
        UserEntity user = createUser("partial@test.com", "partial_user", 10_000.0, 10_000.0);
        FillExecutor.ExecuteFillResult openRes = fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                user.getId(), EngineMapper.nextId(), SymbolCode.BTCUSDT, OrderSide.BUY, MarginMode.ISOLATED,
                10, 0.2, 90_000.0, FeeRole.TAKER, false, 100_000.0, 85_000.0
        ));
        double balanceAfterOpen = userRepository.findById(user.getId()).orElseThrow().getWalletBalance();

        FillExecutor.ExecuteFillResult partialRes = fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                user.getId(), EngineMapper.nextId(), SymbolCode.BTCUSDT, OrderSide.SELL, MarginMode.ISOLATED,
                10, 0.05, 94_000.0, FeeRole.TAKER, true, null, null
        ));

        double expectedPnl = FuturesMath.calculateUnrealizedPnl(PositionSide.LONG, 90_000.0, 94_000.0, 0.05);
        double expectedFee = FuturesMath.calculateFee(94_000.0, 0.05, FeeRole.TAKER);
        double expectedBalAfterPnl = FuturesMath.roundUsdt(balanceAfterOpen + expectedPnl);
        double expectedFinalBal = FuturesMath.roundUsdt(expectedBalAfterPnl - expectedFee);
        double expectedIso = FuturesMath.roundUsdt(openRes.position().getIsolatedMargin() * 0.75);

        assertThat(partialRes.realizedPnl()).isEqualTo(expectedPnl);
        assertThat(partialRes.position()).isNotNull();
        assertThat(partialRes.position().getQuantity()).isEqualTo(0.15);
        assertThat(partialRes.position().getIsolatedMargin()).isEqualTo(expectedIso);
        assertThat(partialRes.trade().getAction()).isEqualTo(TradeAction.PARTIAL_CLOSE);
        assertThat(userRepository.findById(user.getId()).orElseThrow().getWalletBalance()).isEqualTo(expectedFinalBal);

        List<OrderEntity> openOrders = orderRepository.findByUserIdAndStatus(user.getId(), OrderStatus.OPEN);
        assertThat(openOrders).hasSize(2);
        assertThat(openOrders).allSatisfy(ord -> assertThat(ord.getQuantity()).isEqualTo(0.15));

        List<LedgerEntryEntity> ledgers = ledgerEntryRepository.findByUserIdOrderByCreatedAtAscIdAsc(user.getId());
        assertThat(ledgers).hasSize(3); // OPEN fee + PARTIAL_CLOSE pnl + PARTIAL_CLOSE fee
        LedgerEntryEntity pnlEntry = ledgers.get(1);
        LedgerEntryEntity feeEntry = ledgers.get(2);
        assertThat(pnlEntry.getType()).isEqualTo(LedgerType.REALIZED_PNL);
        assertThat(pnlEntry.getAmount()).isEqualTo(expectedPnl);
        assertThat(pnlEntry.getBalanceAfter()).isEqualTo(expectedBalAfterPnl);
        assertThat(pnlEntry.getNote()).isEqualTo("BTCUSDT LONG 부분 청산 손익");
        assertThat(feeEntry.getType()).isEqualTo(LedgerType.FEE);
        assertThat(feeEntry.getAmount()).isEqualTo(-expectedFee);
        assertThat(feeEntry.getBalanceAfter()).isEqualTo(expectedFinalBal);
        assertThat(feeEntry.getNote()).isEqualTo("BTCUSDT 부분 청산 수수료 (TAKER)");
        assertThat(feeEntry.getCreatedAt()).isEqualTo(pnlEntry.getCreatedAt().plusMillis(1));
    }

    @Test
    void executeFillCase4FullCloseDeletesPositionAndCancelsOnlyTpSlAndReduceOnlyOnSymbol() {
        UserEntity user = createUser("close@test.com", "close_user", 10_000.0, 10_000.0);
        fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                user.getId(), EngineMapper.nextId(), SymbolCode.BTCUSDT, OrderSide.BUY, MarginMode.ISOLATED,
                10, 0.1, 90_000.0, FeeRole.TAKER, false, 100_000.0, 85_000.0
        ));
        double balanceAfterOpen = userRepository.findById(user.getId()).orElseThrow().getWalletBalance();

        Instant t = Instant.now();
        OrderEntity btcReduceOnly = createOrder(user.getId(), SymbolCode.BTCUSDT, OrderSide.SELL, OrderType.LIMIT, true, 0.0, t);
        OrderEntity btcEntryLimit = createOrder(user.getId(), SymbolCode.BTCUSDT, OrderSide.BUY, OrderType.LIMIT, false, 900.0, t);
        OrderEntity ethReduceOnly = createOrder(user.getId(), SymbolCode.ETHUSDT, OrderSide.SELL, OrderType.LIMIT, true, 0.0, t);

        // Even with execQty > position.qty, reduceOnly=true must NOT flip
        FillExecutor.ExecuteFillResult closeRes = fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                user.getId(), EngineMapper.nextId(), SymbolCode.BTCUSDT, OrderSide.SELL, MarginMode.ISOLATED,
                10, 0.25, 95_000.0, FeeRole.TAKER, true, null, null
        ));

        double expectedPnl = FuturesMath.calculateUnrealizedPnl(PositionSide.LONG, 90_000.0, 95_000.0, 0.1);
        double expectedFee = FuturesMath.calculateFee(95_000.0, 0.1, FeeRole.TAKER);
        double expectedFinalBal = FuturesMath.roundUsdt(balanceAfterOpen + expectedPnl - expectedFee);

        assertThat(closeRes.position()).isNull();
        assertThat(closeRes.trade().getAction()).isEqualTo(TradeAction.CLOSE);
        assertThat(closeRes.trade().getQuantity()).isEqualTo(0.1);
        assertThat(closeRes.realizedPnl()).isEqualTo(expectedPnl);
        assertThat(positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.BTCUSDT)).isEmpty();
        assertThat(userRepository.findById(user.getId()).orElseThrow().getWalletBalance()).isEqualTo(expectedFinalBal);

        assertThat(orderRepository.findById(btcReduceOnly.getId()).orElseThrow().getStatus()).isEqualTo(OrderStatus.CANCELED);
        assertThat(orderRepository.findById(btcEntryLimit.getId()).orElseThrow().getStatus()).isEqualTo(OrderStatus.OPEN);
        assertThat(orderRepository.findById(ethReduceOnly.getId()).orElseThrow().getStatus()).isEqualTo(OrderStatus.OPEN);

        List<OrderEntity> btcOpenTpSl = orderRepository.findByUserIdAndSymbolAndStatus(
                user.getId(), SymbolCode.BTCUSDT, OrderStatus.OPEN).stream()
                .filter(o -> o.getType() == OrderType.TAKE_PROFIT_MARKET || o.getType() == OrderType.STOP_MARKET)
                .toList();
        assertThat(btcOpenTpSl).isEmpty();
    }

    @Test
    void executeFillCase5FlipClosesOldOpensOppositeWithStrictlyIncreasingTimestamps() {
        UserEntity user = createUser("flip@test.com", "flip_user", 10_000.0, 10_000.0);
        fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                user.getId(), EngineMapper.nextId(), SymbolCode.BTCUSDT, OrderSide.BUY, MarginMode.ISOLATED,
                10, 0.1, 90_000.0, FeeRole.TAKER, false, 100_000.0, 85_000.0
        ));
        double balanceAfterOpen = userRepository.findById(user.getId()).orElseThrow().getWalletBalance();

        FillExecutor.ExecuteFillResult flipRes = fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                user.getId(), EngineMapper.nextId(), SymbolCode.BTCUSDT, OrderSide.SELL, MarginMode.ISOLATED,
                5, 0.25, 92_000.0, FeeRole.TAKER, false, 88_000.0, 96_000.0
        ));

        double closePnl = FuturesMath.calculateUnrealizedPnl(PositionSide.LONG, 90_000.0, 92_000.0, 0.1);
        double closeFee = FuturesMath.calculateFee(92_000.0, 0.1, FeeRole.TAKER);
        double openFee = FuturesMath.calculateFee(92_000.0, 0.15, FeeRole.TAKER);
        double expectedIm = FuturesMath.calculateInitialMargin(92_000.0, 0.15, 5);
        double expectedFinalBal = FuturesMath.roundUsdt(balanceAfterOpen + closePnl - closeFee - openFee);

        assertThat(flipRes.realizedPnl()).isEqualTo(closePnl);
        assertThat(flipRes.position()).isNotNull();
        assertThat(flipRes.position().getSide()).isEqualTo(PositionSide.SHORT);
        assertThat(flipRes.position().getQuantity()).isEqualTo(0.15);
        assertThat(flipRes.position().getLeverage()).isEqualTo(5);
        assertThat(flipRes.position().getIsolatedMargin()).isEqualTo(expectedIm);
        assertThat(flipRes.position().getTakeProfitPrice()).isEqualTo(88_000.0);
        assertThat(flipRes.position().getStopLossPrice()).isEqualTo(96_000.0);
        assertThat(flipRes.trade().getAction()).isEqualTo(TradeAction.OPEN);
        assertThat(flipRes.trade().getPositionSide()).isEqualTo(PositionSide.SHORT);
        assertThat(userRepository.findById(user.getId()).orElseThrow().getWalletBalance()).isEqualTo(expectedFinalBal);

        List<TradeEntity> trades = tradeRepository.findByUserIdOrderByCreatedAtAscIdAsc(user.getId());
        assertThat(trades).hasSize(3);
        TradeEntity closeTrade = trades.get(1);
        TradeEntity openTrade = trades.get(2);
        assertThat(closeTrade.getAction()).isEqualTo(TradeAction.CLOSE);
        assertThat(openTrade.getAction()).isEqualTo(TradeAction.OPEN);
        assertThat(openTrade.getCreatedAt()).isEqualTo(closeTrade.getCreatedAt().plusMillis(2));

        List<LedgerEntryEntity> ledgers = ledgerEntryRepository.findByUserIdOrderByCreatedAtAscIdAsc(user.getId());
        assertThat(ledgers).hasSize(4); // initial open fee, flip close pnl, flip close fee, flip open fee
        assertThat(ledgers.get(3).getNote()).isEqualTo("BTCUSDT SHORT 반전 진입 수수료 (TAKER)");
        assertThat(ledgers.get(3).getCreatedAt()).isEqualTo(closeTrade.getCreatedAt().plusMillis(3));

        List<OrderEntity> openTpSl = orderRepository.findByUserIdAndStatus(user.getId(), OrderStatus.OPEN);
        assertThat(openTpSl).hasSize(2);
        assertThat(openTpSl).allSatisfy(ord -> {
            assertThat(ord.getSide()).isEqualTo(OrderSide.BUY);
            assertThat(ord.getQuantity()).isEqualTo(0.15);
            assertThat(ord.getCreatedAt()).isEqualTo(openTrade.getCreatedAt());
        });
    }

    @Test
    void clearPositionTpSlOnOrderCancelNullsMatchingFieldsAndBumpsUpdatedAt() throws Exception {
        UserEntity user = createUser("clear@test.com", "clear_user", 10_000.0, 10_000.0);
        fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                user.getId(), EngineMapper.nextId(), SymbolCode.BTCUSDT, OrderSide.BUY, MarginMode.ISOLATED,
                10, 0.1, 95_000.0, FeeRole.TAKER, false, 100_000.0, 90_000.0
        ));

        PositionEntity initialPos = positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.BTCUSDT).orElseThrow();
        Instant initialUpdatedAt = initialPos.getUpdatedAt();

        List<OrderEntity> openOrders = orderRepository.findByUserIdAndStatus(user.getId(), OrderStatus.OPEN);
        OrderEntity tpOrder = openOrders.stream().filter(o -> o.getType() == OrderType.TAKE_PROFIT_MARKET).findFirst().orElseThrow();
        OrderEntity slOrder = openOrders.stream().filter(o -> o.getType() == OrderType.STOP_MARKET).findFirst().orElseThrow();

        Thread.sleep(15L);
        fillExecutor.clearPositionTpSlOnOrderCancel(List.of(tpOrder));

        PositionEntity afterTpCancel = positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.BTCUSDT).orElseThrow();
        assertThat(afterTpCancel.getTakeProfitPrice()).isNull();
        assertThat(afterTpCancel.getStopLossPrice()).isEqualTo(90_000.0);
        assertThat(afterTpCancel.getUpdatedAt()).isAfter(initialUpdatedAt);

        Thread.sleep(15L);
        fillExecutor.clearPositionTpSlOnOrderCancel(List.of(slOrder));

        PositionEntity afterSlCancel = positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.BTCUSDT).orElseThrow();
        assertThat(afterSlCancel.getStopLossPrice()).isNull();
        assertThat(afterSlCancel.getUpdatedAt()).isAfter(afterTpCancel.getUpdatedAt());
    }

    @Test
    void accountQueryServiceComputesSnapshotPortfolioStatsAndLeaderboardParity() {
        assertThatThrownBy(() -> accountQueryService.buildUserSnapshot("missing-id"))
                .isInstanceOf(AppException.class)
                .satisfies(ex -> {
                    AppException appEx = (AppException) ex;
                    assertThat(appEx.getStatusCode()).isEqualTo(401);
                    assertThat(appEx.getMessage()).isEqualTo("유효하지 않은 사용자 세션입니다.");
                });
        assertThatThrownBy(() -> accountQueryService.getUserLastResetAt("missing-id"))
                .isInstanceOf(AppException.class);

        // Portfolio stats with profitFactor = null when no losses, equityCurve skips INITIAL_SEED/RESET, maxDrawdown includes totalEquity
        Instant base = Instant.parse("2026-06-01T00:00:00.000Z");
        Instant resetAt = base.plusSeconds(10);
        UserEntity statsUser = createUser("stats@test.com", "stats_user", 11_000.0, 10_000.0);
        statsUser.setCreatedAt(base);
        statsUser.setLastResetAt(resetAt);
        statsUser.setResetCount(1);
        userRepository.saveAndFlush(statsUser);

        // Pre-reset records must be excluded
        TradeEntity oldTrade = new TradeEntity();
        oldTrade.setId(EngineMapper.nextId());
        oldTrade.setUserId(statsUser.getId());
        oldTrade.setSymbol(SymbolCode.BTCUSDT);
        oldTrade.setSide(OrderSide.SELL);
        oldTrade.setPositionSide(PositionSide.LONG);
        oldTrade.setAction(TradeAction.CLOSE);
        oldTrade.setPrice(90_000.0);
        oldTrade.setQuantity(0.1);
        oldTrade.setNotional(9_000.0);
        oldTrade.setFee(5.0);
        oldTrade.setFeeRole(FeeRole.TAKER);
        oldTrade.setRealizedPnl(-500.0);
        oldTrade.setCreatedAt(resetAt.minusSeconds(1));
        tradeRepository.saveAndFlush(oldTrade);

        // Post-reset winning close trade
        TradeEntity winTrade = new TradeEntity();
        winTrade.setId(EngineMapper.nextId());
        winTrade.setUserId(statsUser.getId());
        winTrade.setSymbol(SymbolCode.BTCUSDT);
        winTrade.setSide(OrderSide.SELL);
        winTrade.setPositionSide(PositionSide.LONG);
        winTrade.setAction(TradeAction.CLOSE);
        winTrade.setPrice(95_000.0);
        winTrade.setQuantity(0.1);
        winTrade.setNotional(9_500.0);
        winTrade.setFee(4.75);
        winTrade.setFeeRole(FeeRole.TAKER);
        winTrade.setRealizedPnl(1_000.0);
        winTrade.setCreatedAt(resetAt.plusSeconds(10));
        tradeRepository.saveAndFlush(winTrade);

        // Ledger entries: RESET (skipped), REALIZED_PNL (+1500 peak=11500), FEE (-500 -> balance 11000)
        LedgerEntryEntity resetLedger = new LedgerEntryEntity();
        resetLedger.setId(EngineMapper.nextId());
        resetLedger.setUserId(statsUser.getId());
        resetLedger.setType(LedgerType.RESET);
        resetLedger.setAmount(10_000.0);
        resetLedger.setBalanceAfter(10_000.0);
        resetLedger.setCreatedAt(resetAt.plusSeconds(1));
        ledgerEntryRepository.saveAndFlush(resetLedger);

        LedgerEntryEntity pnlLedger = new LedgerEntryEntity();
        pnlLedger.setId(EngineMapper.nextId());
        pnlLedger.setUserId(statsUser.getId());
        pnlLedger.setType(LedgerType.REALIZED_PNL);
        pnlLedger.setAmount(1_500.0);
        pnlLedger.setBalanceAfter(11_500.0);
        pnlLedger.setSymbol(SymbolCode.BTCUSDT);
        pnlLedger.setCreatedAt(resetAt.plusSeconds(10));
        ledgerEntryRepository.saveAndFlush(pnlLedger);

        LedgerEntryEntity feeLedger = new LedgerEntryEntity();
        feeLedger.setId(EngineMapper.nextId());
        feeLedger.setUserId(statsUser.getId());
        feeLedger.setType(LedgerType.FEE);
        feeLedger.setAmount(-500.0);
        feeLedger.setBalanceAfter(11_000.0);
        feeLedger.setSymbol(SymbolCode.BTCUSDT);
        feeLedger.setCreatedAt(resetAt.plusSeconds(11));
        ledgerEntryRepository.saveAndFlush(feeLedger);

        FundingPaymentEntity funding = new FundingPaymentEntity();
        funding.setId(EngineMapper.nextId());
        funding.setUserId(statsUser.getId());
        funding.setSymbol(SymbolCode.BTCUSDT);
        funding.setPositionSide(PositionSide.LONG);
        funding.setMarginMode(MarginMode.CROSS);
        funding.setQuantity(0.1);
        funding.setMarkPrice(95_000.0);
        funding.setFundingRate(0.0001);
        funding.setAmount(-2.5);
        funding.setIsolatedMarginDelta(0.0);
        funding.setFundingTime(resetAt.plusSeconds(5));
        funding.setCreatedAt(resetAt.plusSeconds(5));
        fundingPaymentRepository.saveAndFlush(funding);

        // Open cross position with negative uPnL to verify maxDrawdown includes totalEquity AND computeRawFreeMargin
        PositionEntity crossPos = new PositionEntity();
        crossPos.setId(EngineMapper.nextId());
        crossPos.setUserId(statsUser.getId());
        crossPos.setSymbol(SymbolCode.BTCUSDT);
        crossPos.setSide(PositionSide.LONG);
        crossPos.setMarginMode(MarginMode.CROSS);
        crossPos.setLeverage(10);
        crossPos.setQuantity(0.1);
        crossPos.setEntryPrice(105_000.0); // mark 95_000 => uPnL = -1_000, totalEquity = 10_000
        crossPos.setIsolatedMargin(0.0);
        positionRepository.saveAndFlush(crossPos);

        UserSnapshotResult snapshot = accountQueryService.buildUserSnapshot(statsUser.getId());
        assertThat(snapshot.account().realizedPnl()).isEqualTo(1_000.0);
        assertThat(snapshot.account().unrealizedPnl()).isEqualTo(-1_000.0);
        assertThat(snapshot.account().totalEquity()).isEqualTo(10_000.0);
        double expectedRawFree = FuturesMath.roundUsdt(11_000.0 - 0.0 - 1_050.0 - 0.0 - 1_000.0);
        assertThat(accountQueryService.computeRawFreeMargin(snapshot)).isEqualTo(expectedRawFree);
        assertThat(accountQueryService.getUserLastResetAt(statsUser.getId())).isEqualTo(resetAt);

        AccountDtos.PortfolioStatsDto stats = accountQueryService.queryPortfolioStats(statsUser.getId());
        assertThat(stats.totalTrades()).isEqualTo(1);
        assertThat(stats.closingTrades()).isEqualTo(1);
        assertThat(stats.winCount()).isEqualTo(1);
        assertThat(stats.lossCount()).isEqualTo(0);
        assertThat(stats.winRate()).isEqualTo(100.0);
        assertThat(stats.profitFactor()).isNull(); // grossLoss == 0
        assertThat(stats.totalRealizedPnl()).isEqualTo(1_000.0);
        assertThat(stats.totalFees()).isEqualTo(4.75);
        assertThat(stats.totalFundingFee()).isEqualTo(-2.5);
        assertThat(stats.bestTradePnl()).isEqualTo(1_000.0);
        assertThat(stats.worstTradePnl()).isEqualTo(1_000.0);
        assertThat(stats.equityCurve()).hasSize(3); // start + REALIZED_PNL + FEE (RESET skipped)
        assertThat(stats.equityCurve().get(0).time()).isEqualTo(resetAt);
        assertThat(stats.equityCurve().get(0).balance()).isEqualTo(10_000.0);
        assertThat(stats.equityCurve().get(1).realizedPnlCumulative()).isEqualTo(1_500.0);
        assertThat(stats.equityCurve().get(2).realizedPnlCumulative()).isEqualTo(1_500.0);
        // peak = 11_500, equity dropped to 10_000 => (1500 / 11500) * 100 = 13.04%
        assertThat(stats.maxDrawdownPercent()).isCloseTo(13.04, within(0.01));

        // Leaderboard tie-breakers & isMe & myRank outside limit
        UserEntity zeta = createUser("z@test.com", "zeta", 10_500.0, 10_000.0);
        UserEntity alpha = createUser("a@test.com", "alpha", 10_500.0, 10_000.0);

        LeaderboardDtos.LeaderboardResponse byRoi = accountQueryService.queryLeaderboard(
                LeaderboardSortBy.ROI, 1, statsUser.getId());
        assertThat(byRoi.entries()).hasSize(1);
        assertThat(byRoi.entries().get(0).nickname()).isEqualTo("alpha"); // tie on roi & equity => nickname asc
        assertThat(byRoi.entries().get(0).isMe()).isNull();
        assertThat(byRoi.myRank()).isNotNull();
        assertThat(byRoi.myRank().userId()).isEqualTo(statsUser.getId());
        assertThat(byRoi.myRank().rank()).isEqualTo(3);
        assertThat(byRoi.myRank().isMe()).isTrue();

        LeaderboardDtos.LeaderboardResponse byRealized = accountQueryService.queryLeaderboard(
                LeaderboardSortBy.REALIZED_PNL, 10, zeta.getId());
        assertThat(byRealized.entries().get(0).nickname()).isEqualTo("stats_user"); // realizedPnl 1000 > 0
        assertThat(byRealized.entries().get(1).nickname()).isEqualTo("alpha");
        assertThat(byRealized.entries().get(2).nickname()).isEqualTo("zeta");
        assertThat(byRealized.entries().get(2).isMe()).isTrue();

        LeaderboardDtos.LeaderboardResponse byWinRate = accountQueryService.queryLeaderboard(
                LeaderboardSortBy.WIN_RATE, 10, alpha.getId());
        assertThat(byWinRate.entries().get(0).nickname()).isEqualTo("stats_user"); // winRate 100% > 0%
    }

    @Test
    void authMeReflectsLiveOpenPositionMetricsViaAccountQueryService() throws Exception {
        MvcResult reg = mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "email": "live@test.com",
                                  "password": "password123",
                                  "nickname": "live_trader"
                                }
                                """))
                .andExpect(status().isCreated())
                .andReturn();

        String setCookie = reg.getResponse().getHeader(HttpHeaders.SET_COOKIE);
        Matcher matcher = COOKIE_VALUE_PATTERN.matcher(setCookie);
        assertThat(matcher.find()).isTrue();
        String token = matcher.group(1);
        String userId = objectMapper.readTree(reg.getResponse().getContentAsString()).path("user").path("id").asText();

        fillExecutor.executeFill(new FillExecutor.ExecuteFillParams(
                userId, EngineMapper.nextId(), SymbolCode.BTCUSDT, OrderSide.BUY, MarginMode.ISOLATED,
                10, 0.1, 95_000.0, FeeRole.TAKER, false, null, null
        ));
        // Move mark price up by $1,000 => +100 USDT unrealized PnL
        marketHub.setPrice(SymbolCode.BTCUSDT, 96_000.0);

        double fee = FuturesMath.calculateFee(95_000.0, 0.1, FeeRole.TAKER);
        double expectedWallet = FuturesMath.roundUsdt(10_000.0 - fee);
        double expectedEquity = FuturesMath.roundUsdt(expectedWallet + 100.0);

        mockMvc.perform(get("/api/auth/me")
                        .cookie(new Cookie("cfs_token", token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.account.walletBalance").value(expectedWallet))
                .andExpect(jsonPath("$.account.isolatedUsed").value(950.0))
                .andExpect(jsonPath("$.account.unrealizedPnl").value(100.0))
                .andExpect(jsonPath("$.account.totalEquity").value(expectedEquity))
                .andExpect(jsonPath("$.account.availableBalance").value(FuturesMath.roundUsdt(expectedWallet - 950.0)));
    }
}
