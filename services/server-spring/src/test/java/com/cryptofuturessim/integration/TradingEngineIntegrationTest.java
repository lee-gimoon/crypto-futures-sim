package com.cryptofuturessim.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.cryptofuturessim.auth.JwtService;
import com.cryptofuturessim.controller.TestControlController;
import com.cryptofuturessim.controller.TestControlsEnabledCondition;
import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import com.cryptofuturessim.domain.entity.OrderEntity;
import com.cryptofuturessim.domain.entity.PositionEntity;
import com.cryptofuturessim.domain.entity.TradeEntity;
import com.cryptofuturessim.domain.entity.UserEntity;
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
import com.cryptofuturessim.engine.AccountQueryService;
import com.cryptofuturessim.engine.EngineMapper;
import com.cryptofuturessim.engine.EngineNotifier;
import com.cryptofuturessim.engine.FillExecutor;
import com.cryptofuturessim.engine.FundingMonitor;
import com.cryptofuturessim.engine.LiquidationMonitor;
import com.cryptofuturessim.engine.LiquidationSettlementService;
import com.cryptofuturessim.engine.TradingEngineService;
import com.cryptofuturessim.engine.UserLock;
import com.cryptofuturessim.error.ApiErrorCode;
import com.cryptofuturessim.error.AppException;
import com.cryptofuturessim.market.MarketHub;
import com.cryptofuturessim.math.FuturesMath;
import com.cryptofuturessim.math.TradingConstants;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.Cookie;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.runner.WebApplicationContextRunner;
import org.springframework.context.annotation.ConditionContext;
import org.springframework.core.type.AnnotatedTypeMetadata;
import org.springframework.http.MediaType;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.PlatformTransactionManager;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:tradingenginetest;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "JWT_SECRET=0123456789abcdef",
        "MARKET_MODE=mock",
        "MOCK_AUTO_TICK=false",
        "ENABLE_TEST_CONTROLS=true",
        "APP_ENV=test"
})
@AutoConfigureMockMvc
class TradingEngineIntegrationTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private TradingEngineService tradingEngineService;

    @Autowired
    private MarketHub marketHub;

    @Autowired
    private UserLock userLock;

    @Autowired
    private LiquidationMonitor liquidationMonitor;

    @Autowired
    private FundingMonitor fundingMonitor;

    @Autowired
    private AccountQueryService accountQueryService;

    @Autowired
    private FillExecutor fillExecutor;

    @Autowired
    private LiquidationSettlementService liquidationSettlementService;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private JwtService jwtService;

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

    private List<CapturedNotification> capturedSnapshots;
    private List<CapturedEvent> capturedEvents;

    private record CapturedNotification(String userId, EngineNotifier.AccountSnapshotPayload payload) {
    }

    private record CapturedEvent(String userId, EngineNotifier.UserEventPayload event) {
    }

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
        marketHub.setPrice(SymbolCode.ETHUSDT, 3_400.0);
        marketHub.setPrice(SymbolCode.SOLUSDT, 210.0);
        marketHub.resetFundingRates(0.0001);
        liquidationMonitor.waitForPending();
        fundingMonitor.waitForPending();

        capturedSnapshots = Collections.synchronizedList(new ArrayList<>());
        capturedEvents = Collections.synchronizedList(new ArrayList<>());
        EngineNotifier recorder = new EngineNotifier() {
            @Override
            public void notifyAccountUpdate(String userId, AccountSnapshotPayload payload) {
                capturedSnapshots.add(new CapturedNotification(userId, payload));
            }

            @Override
            public void notifyUserEvent(String userId, UserEventPayload event) {
                capturedEvents.add(new CapturedEvent(userId, event));
            }
        };
        tradingEngineService.setNotifier(recorder);
        liquidationMonitor.setNotifier(recorder);
        fundingMonitor.setNotifier(recorder);
    }

    @AfterEach
    void tearDown() {
        tradingEngineService.setNotifier(null);
        liquidationMonitor.setNotifier(null);
        fundingMonitor.setNotifier(null);
        marketHub.setPrice(SymbolCode.BTCUSDT, 95_000.0);
        marketHub.setPrice(SymbolCode.ETHUSDT, 3_400.0);
        marketHub.setPrice(SymbolCode.SOLUSDT, 210.0);
        marketHub.resetFundingRates(0.0001);
        liquidationMonitor.waitForPending();
    }

    private UserEntity createUser(String suffix, double walletBalance) {
        UserEntity user = new UserEntity();
        user.setId(EngineMapper.nextId());
        user.setEmail("te-" + suffix + "@test.local");
        user.setNickname("te_" + suffix);
        user.setPasswordHash("unused-hash");
        user.setWalletBalance(walletBalance);
        user.setInitialBalance(walletBalance);
        UserEntity saved = userRepository.saveAndFlush(user);

        LedgerEntryEntity seed = new LedgerEntryEntity();
        seed.setId(EngineMapper.nextId());
        seed.setUserId(saved.getId());
        seed.setType(LedgerType.INITIAL_SEED);
        seed.setAmount(walletBalance);
        seed.setBalanceAfter(walletBalance);
        seed.setNote("Initial seed");
        ledgerEntryRepository.saveAndFlush(seed);
        return saved;
    }

    private Cookie authCookie(UserEntity user) {
        return new Cookie("cfs_token", jwtService.sign(user.getId()));
    }

    @Test
    void ordersFromManyUsersAtOnceAllSucceed() throws Exception {
        int userCount = 60;
        List<String> userIds = new ArrayList<>(userCount);
        for (int i = 0; i < userCount; i++) {
            userIds.add(createUser("burst" + i, TradingConstants.INITIAL_BALANCE_USDT).getId());
        }
        OrderDtos.CreateOrderRequest order = new OrderDtos.CreateOrderRequest(
                SymbolCode.ETHUSDT, OrderSide.BUY, OrderType.MARKET, MarginMode.ISOLATED,
                10, 0.1, null, false, null, null
        );

        CountDownLatch gate = new CountDownLatch(1);
        ExecutorService callers = Executors.newFixedThreadPool(userCount);
        try {
            List<Future<OrderDtos.CreateOrderResponse>> results = new ArrayList<>(userCount);
            for (String userId : userIds) {
                results.add(callers.submit(() -> {
                    gate.await();
                    return tradingEngineService.placeOrder(userId, order);
                }));
            }
            gate.countDown();
            for (Future<OrderDtos.CreateOrderResponse> result : results) {
                assertThat(result.get(30, TimeUnit.SECONDS).order().status()).isEqualTo(OrderStatus.FILLED);
            }
        } finally {
            callers.shutdownNow();
        }
        assertThat(positionRepository.count()).isEqualTo(userCount);
    }

    @Test
    void marketLongShortOneWayAddPartialCloseFlipAndClose() throws Exception {
        UserEntity user = createUser("oneway", TradingConstants.INITIAL_BALANCE_USDT);
        Cookie cookie = authCookie(user);

        // 1. Open MARKET LONG 0.1 BTC @ 95000 (ISOLATED 10x) with TP/SL
        double feeOpen = FuturesMath.calculateFee(95_000.0, 0.1, com.cryptofuturessim.domain.enums.FeeRole.TAKER);
        mockMvc.perform(post("/api/orders")
                        .cookie(cookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "BTCUSDT",
                                  "side": "BUY",
                                  "type": "MARKET",
                                  "marginMode": "ISOLATED",
                                  "leverage": 10,
                                  "quantity": 0.1,
                                  "takeProfitPrice": 99000,
                                  "stopLossPrice": 91000
                                }
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.order.status").value("FILLED"))
                .andExpect(jsonPath("$.trade.action").value("OPEN"))
                .andExpect(jsonPath("$.trade.feeRole").value("TAKER"))
                .andExpect(jsonPath("$.trade.fee").value(feeOpen))
                .andExpect(jsonPath("$.position.side").value("LONG"))
                .andExpect(jsonPath("$.position.isolatedMargin")
                        .value(FuturesMath.calculateInitialMargin(95_000.0, 0.1, 10)))
                .andExpect(jsonPath("$.account.walletBalance")
                        .value(FuturesMath.roundUsdt(10_000.0 - feeOpen)));

        // Open SHORT ETHUSDT CROSS 20x
        double ethFee = FuturesMath.calculateFee(3_400.0, 1.0, com.cryptofuturessim.domain.enums.FeeRole.TAKER);
        mockMvc.perform(post("/api/orders")
                        .cookie(cookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "ETHUSDT",
                                  "side": "SELL",
                                  "type": "MARKET",
                                  "marginMode": "CROSS",
                                  "leverage": 20,
                                  "quantity": 1
                                }
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.position.side").value("SHORT"))
                .andExpect(jsonPath("$.position.marginMode").value("CROSS"))
                .andExpect(jsonPath("$.account.walletBalance")
                        .value(FuturesMath.roundUsdt(10_000.0 - feeOpen - ethFee)));

        // 2. ADD 0.1 BTC @ 97000 -> weighted entry 96000
        marketHub.setPrice(SymbolCode.BTCUSDT, 97_000.0);
        liquidationMonitor.waitForPending();
        mockMvc.perform(post("/api/orders")
                        .cookie(cookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "BTCUSDT",
                                  "side": "BUY",
                                  "type": "MARKET",
                                  "marginMode": "ISOLATED",
                                  "leverage": 10,
                                  "quantity": 0.1
                                }
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.trade.action").value("ADD"))
                .andExpect(jsonPath("$.position.quantity").value(0.2))
                .andExpect(jsonPath("$.position.entryPrice").value(96_000.0));

        // 3. PARTIAL_CLOSE 0.05 @ 98000 -> realizedPnl = 100
        marketHub.setPrice(SymbolCode.BTCUSDT, 98_000.0);
        liquidationMonitor.waitForPending();
        double expectedPartialPnl = FuturesMath.calculateUnrealizedPnl(PositionSide.LONG, 96_000.0, 98_000.0, 0.05);
        mockMvc.perform(post("/api/orders")
                        .cookie(cookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "BTCUSDT",
                                  "side": "SELL",
                                  "type": "MARKET",
                                  "marginMode": "ISOLATED",
                                  "leverage": 10,
                                  "quantity": 0.05
                                }
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.trade.action").value("PARTIAL_CLOSE"))
                .andExpect(jsonPath("$.trade.realizedPnl").value(expectedPartialPnl))
                .andExpect(jsonPath("$.position.quantity").value(0.15));

        // 4. FLIP SELL 0.25 @ 98000 -> closes 0.15 LONG (cancels TP/SL) + opens 0.1 SHORT
        mockMvc.perform(post("/api/orders")
                        .cookie(cookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "BTCUSDT",
                                  "side": "SELL",
                                  "type": "MARKET",
                                  "marginMode": "ISOLATED",
                                  "leverage": 10,
                                  "quantity": 0.25
                                }
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.position.side").value("SHORT"))
                .andExpect(jsonPath("$.position.quantity").value(0.1))
                .andExpect(jsonPath("$.position.entryPrice").value(98_000.0))
                .andExpect(jsonPath("$.position.takeProfitPrice").doesNotExist())
                .andExpect(jsonPath("$.position.stopLossPrice").doesNotExist());

        // 5. FULL_CLOSE remaining 0.1 SHORT via POST /api/positions/{symbol}/close with empty body
        mockMvc.perform(post("/api/positions/BTCUSDT/close")
                        .cookie(cookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.position").doesNotExist())
                .andExpect(jsonPath("$.trade.action").value("CLOSE"));

        // Close ETHUSDT with empty JSON object {}
        mockMvc.perform(post("/api/positions/ETHUSDT/close")
                        .cookie(cookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.position").doesNotExist())
                .andExpect(jsonPath("$.trade.action").value("CLOSE"));

        // Verify GET /api/positions empty & GET /api/trades returns fills
        mockMvc.perform(get("/api/positions").cookie(cookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.positions").isEmpty());
        mockMvc.perform(get("/api/trades").cookie(cookie).param("symbol", "BTCUSDT"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.trades.length()").value(6));

        assertThat(capturedEvents)
                .anySatisfy(e -> assertThat(e.event().eventType()).isEqualTo(UserEventType.ORDER_FILLED));
        assertThat(capturedSnapshots).isNotEmpty();
    }

    @Test
    void restingLimitCancelBulkCancelAndMarketableLimit() throws Exception {
        UserEntity user = createUser("limit", TradingConstants.INITIAL_BALANCE_USDT);
        Cookie cookie = authCookie(user);

        // Resting BUY LIMIT BTCUSDT @ 90000
        double expectedLock = FuturesMath.calculateOrderLockedMargin(90_000.0, 0.1, 10, false);
        MvcResult restingRes = mockMvc.perform(post("/api/orders")
                        .cookie(cookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "BTCUSDT",
                                  "side": "BUY",
                                  "type": "LIMIT",
                                  "marginMode": "ISOLATED",
                                  "leverage": 10,
                                  "quantity": 0.1,
                                  "price": 90000
                                }
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.order.status").value("OPEN"))
                .andExpect(jsonPath("$.order.lockedMargin").value(expectedLock))
                .andExpect(jsonPath("$.trade").doesNotExist())
                .andExpect(jsonPath("$.account.availableBalance")
                        .value(FuturesMath.roundUsdt(10_000.0 - expectedLock)))
                .andReturn();

        String btcOrderId = objectMapper.readTree(restingRes.getResponse().getContentAsString())
                .path("order").path("id").asText();

        // Single cancel restores margin
        mockMvc.perform(delete("/api/orders/" + btcOrderId).cookie(cookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.order.status").value("CANCELED"))
                .andExpect(jsonPath("$.order.lockedMargin").value(0.0))
                .andExpect(jsonPath("$.account.availableBalance").value(10_000.0));

        // Canceling already canceled order -> 400 INVALID_ORDER
        mockMvc.perform(delete("/api/orders/" + btcOrderId).cookie(cookie))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_ORDER"));

        // Place 2 BTC resting limits and 1 ETH resting limit
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"symbol":"BTCUSDT","side":"BUY","type":"LIMIT","marginMode":"ISOLATED","leverage":10,"quantity":0.1,"price":90000}
                        """)).andExpect(status().isCreated());
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"symbol":"BTCUSDT","side":"BUY","type":"LIMIT","marginMode":"ISOLATED","leverage":10,"quantity":0.1,"price":89000}
                        """)).andExpect(status().isCreated());
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"symbol":"ETHUSDT","side":"BUY","type":"LIMIT","marginMode":"ISOLATED","leverage":10,"quantity":1,"price":3000}
                        """)).andExpect(status().isCreated());

        // Bulk cancel BTCUSDT only
        mockMvc.perform(delete("/api/orders").cookie(cookie).param("symbol", "BTCUSDT"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.canceledCount").value(2));

        mockMvc.perform(get("/api/orders").cookie(cookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.orders.length()").value(1))
                .andExpect(jsonPath("$.orders[0].symbol").value("ETHUSDT"));

        // Bulk cancel all remaining
        mockMvc.perform(delete("/api/orders").cookie(cookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.canceledCount").value(1))
                .andExpect(jsonPath("$.account.availableBalance").value(10_000.0));

        // Marketable BUY LIMIT @ 96000 when markPrice is 95000 -> immediate TAKER fill at 95000
        mockMvc.perform(post("/api/orders")
                        .cookie(cookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "BTCUSDT",
                                  "side": "BUY",
                                  "type": "LIMIT",
                                  "marginMode": "ISOLATED",
                                  "leverage": 10,
                                  "quantity": 0.1,
                                  "price": 96000
                                }
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.order.status").value("FILLED"))
                .andExpect(jsonPath("$.order.avgFillPrice").value(95_000.0))
                .andExpect(jsonPath("$.trade.feeRole").value("TAKER"))
                .andExpect(jsonPath("$.position.entryPrice").value(95_000.0));

        // GET /api/orders?status=HISTORY includes canceled + filled orders
        mockMvc.perform(get("/api/orders").cookie(cookie).param("status", "HISTORY"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.orders.length()").value(5));
    }

    @Test
    void orderAndTpSlValidationGuards() throws Exception {
        UserEntity user = createUser("guards", TradingConstants.INITIAL_BALANCE_USDT);
        Cookie cookie = authCookie(user);

        // reduceOnly without position
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","side":"SELL","type":"MARKET","marginMode":"ISOLATED","leverage":10,"quantity":0.1,"reduceOnly":true}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_ORDER"));

        // Invalid tickSize
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","side":"BUY","type":"LIMIT","marginMode":"ISOLATED","leverage":10,"quantity":0.1,"price":94000.05}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_ORDER"));

        // Invalid minQty / stepSize
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","side":"BUY","type":"MARKET","marginMode":"ISOLATED","leverage":10,"quantity":0.0005}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_ORDER"));

        // Invalid minNotional (SOL minQty=0.1, 0.1 * 210 = 21 OK; test ETH @ 100 * 0.01 = 1 < 5)
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"ETHUSDT","side":"BUY","type":"LIMIT","marginMode":"ISOLATED","leverage":10,"quantity":0.01,"price":100}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_ORDER"));

        // Insufficient margin
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","side":"BUY","type":"MARKET","marginMode":"ISOLATED","leverage":1,"quantity":1}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INSUFFICIENT_MARGIN"));

        // Invalid TP/SL tick
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","side":"BUY","type":"MARKET","marginMode":"ISOLATED","leverage":10,"quantity":0.1,"takeProfitPrice":99000.05}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_TPSL"));

        // Invalid TP/SL side (LONG TP below mark)
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","side":"BUY","type":"MARKET","marginMode":"ISOLATED","leverage":10,"quantity":0.1,"takeProfitPrice":90000}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_TPSL"));

        // Open LONG 0.1 BTC @ 95000
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","side":"BUY","type":"MARKET","marginMode":"ISOLATED","leverage":10,"quantity":0.1}
                                """))
                .andExpect(status().isCreated());

        // reduceOnly exceeding qty
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","side":"SELL","type":"MARKET","marginMode":"ISOLATED","leverage":10,"quantity":0.2,"reduceOnly":true}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_ORDER"));

        // reduceOnly with TP/SL
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","side":"SELL","type":"MARKET","marginMode":"ISOLATED","leverage":10,"quantity":0.05,"reduceOnly":true,"takeProfitPrice":90000}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_ORDER"));

        // Non-flip closing order with TP/SL
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","side":"SELL","type":"MARKET","marginMode":"ISOLATED","leverage":10,"quantity":0.1,"takeProfitPrice":90000}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_ORDER"));

        // updatePositionTpSl uses roundPrice(symbol, markPrice): markPrice=95000.04 -> rounds to 95000.0
        marketHub.setPrice(SymbolCode.BTCUSDT, 95_000.04);
        liquidationMonitor.waitForPending();
        mockMvc.perform(patch("/api/positions/BTCUSDT/tpsl").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"takeProfitPrice":95000.0,"stopLossPrice":null}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_TPSL"));

        // Valid TP/SL syncs open TP/SL orders, and canceling TP order clears position.takeProfitPrice
        mockMvc.perform(patch("/api/positions/BTCUSDT/tpsl").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"takeProfitPrice":99000,"stopLossPrice":91000}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.position.takeProfitPrice").value(99_000.0))
                .andExpect(jsonPath("$.position.stopLossPrice").value(91_000.0));

        List<OrderEntity> openOrders = orderRepository.findByUserIdAndSymbolAndStatus(
                user.getId(), SymbolCode.BTCUSDT, OrderStatus.OPEN);
        OrderEntity tpOrder = openOrders.stream()
                .filter(o -> o.getType() == OrderType.TAKE_PROFIT_MARKET)
                .findFirst().orElseThrow();
        mockMvc.perform(delete("/api/orders/" + tpOrder.getId()).cookie(cookie))
                .andExpect(status().isOk());

        PositionEntity afterCancel = positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.BTCUSDT)
                .orElseThrow();
        assertThat(afterCancel.getTakeProfitPrice()).isNull();
        assertThat(afterCancel.getStopLossPrice()).isEqualTo(91_000.0);
    }

    @Test
    void preferenceMarginModeConflictAndLiveLeverageRecalculation() throws Exception {
        UserEntity user = createUser("prefs", TradingConstants.INITIAL_BALANCE_USDT);
        Cookie cookie = authCookie(user);

        // Default preferences for all 3 symbols
        mockMvc.perform(get("/api/account/preferences").cookie(cookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.preferences.length()").value(3));

        // Open LONG 0.1 BTC @ 95000 (ISOLATED 10x -> IM 950)
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","side":"BUY","type":"MARKET","marginMode":"ISOLATED","leverage":10,"quantity":0.1}
                                """))
                .andExpect(status().isCreated());

        // Resting BUY LIMIT 0.1 BTC @ 90000 (10x -> lockedMargin = 900 + 4.5 = 904.5)
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","side":"BUY","type":"LIMIT","marginMode":"ISOLATED","leverage":10,"quantity":0.1,"price":90000}
                                """))
                .andExpect(status().isCreated());

        // Switching marginMode with open position -> 409 POSITION_EXISTS
        mockMvc.perform(patch("/api/account/preferences").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","marginMode":"CROSS"}
                                """))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.error.code").value("POSITION_EXISTS"));

        // Lowering leverage 10x -> 5x recalculates isolatedMargin (950 -> 1900) and order lockedMargin (904.5 -> 1804.5)
        double expectedLocked5x = FuturesMath.calculateOrderLockedMargin(90_000.0, 0.1, 5, false);
        mockMvc.perform(patch("/api/account/preferences").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","leverage":5}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.preference.leverage").value(5))
                .andExpect(jsonPath("$.position.leverage").value(5))
                .andExpect(jsonPath("$.position.isolatedMargin").value(1_900.0))
                .andExpect(jsonPath("$.openOrders[0].leverage").value(5))
                .andExpect(jsonPath("$.openOrders[0].lockedMargin").value(expectedLocked5x))
                .andExpect(jsonPath("$.account.isolatedUsed").value(1_900.0))
                .andExpect(jsonPath("$.account.orderLockedMargin").value(expectedLocked5x));

        // Lowering leverage to 1x requires 9500 + 9004.5 > 10000 -> 400 INSUFFICIENT_MARGIN
        mockMvc.perform(patch("/api/account/preferences").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","leverage":1}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INSUFFICIENT_MARGIN"));
    }

    @Test
    void isolatedMarginAdjustmentAddRemoveAndGuards() throws Exception {
        UserEntity user = createUser("margin", TradingConstants.INITIAL_BALANCE_USDT);
        Cookie cookie = authCookie(user);

        // Open ISOLATED LONG 0.1 BTC @ 95000 (10x -> IM 950)
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","side":"BUY","type":"MARKET","marginMode":"ISOLATED","leverage":10,"quantity":0.1}
                                """))
                .andExpect(status().isCreated());

        // ADD 500 -> isolatedMargin = 1450
        mockMvc.perform(patch("/api/positions/BTCUSDT/margin").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"action":"ADD","amount":500}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.position.isolatedMargin").value(1_450.0))
                .andExpect(jsonPath("$.account.isolatedUsed").value(1_450.0));

        // REMOVE 200 -> isolatedMargin = 1250
        mockMvc.perform(patch("/api/positions/BTCUSDT/margin").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"action":"REMOVE","amount":200}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.position.isolatedMargin").value(1_250.0));

        // REMOVE 500 (exceeds removable 300) -> 400 INSUFFICIENT_MARGIN
        mockMvc.perform(patch("/api/positions/BTCUSDT/margin").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"action":"REMOVE","amount":500}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INSUFFICIENT_MARGIN"));

        // ADD 20000 (exceeds available) -> 400 INSUFFICIENT_MARGIN
        mockMvc.perform(patch("/api/positions/BTCUSDT/margin").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"action":"ADD","amount":20000}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INSUFFICIENT_MARGIN"));

        // CROSS position margin adjust -> 400 INVALID_ORDER
        mockMvc.perform(post("/api/orders").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"ETHUSDT","side":"BUY","type":"MARKET","marginMode":"CROSS","leverage":10,"quantity":1}
                                """))
                .andExpect(status().isCreated());
        mockMvc.perform(patch("/api/positions/ETHUSDT/margin").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"action":"ADD","amount":100}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("INVALID_ORDER"));
    }

    @Test
    void preLiquidationPersistsAndNotifiesEvenWhenMutationThrowsInsufficientMargin() throws Exception {
        UserEntity user = createUser("preliq", 1_000.0);
        Cookie cookie = authCookie(user);

        // Open ISOLATED LONG 0.1 BTC @ 95000 (10x -> IM 950, fee 4.75, wallet = 995.25)
        tradingEngineService.placeOrder(user.getId(), new OrderDtos.CreateOrderRequest(
                SymbolCode.BTCUSDT, OrderSide.BUY, OrderType.MARKET, MarginMode.ISOLATED,
                10, 0.1, null, false, null, null
        ));

        capturedSnapshots.clear();
        capturedEvents.clear();

        // Move price past isolated liquidation WITHOUT running liquidationMonitor
        liquidationMonitor.stop();
        try {
            marketHub.setPrice(SymbolCode.BTCUSDT, 80_000.0);

            // Submit order that fails INSUFFICIENT_MARGIN (1x 1 BTC requires ~80040)
            mockMvc.perform(post("/api/orders")
                            .cookie(cookie)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {
                                      "symbol": "BTCUSDT",
                                      "side": "BUY",
                                      "type": "MARKET",
                                      "marginMode": "ISOLATED",
                                      "leverage": 1,
                                      "quantity": 1
                                    }
                                    """))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.error.code").value("INSUFFICIENT_MARGIN"));

            // Position MUST be liquidated in DB
            assertThat(positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.BTCUSDT)).isEmpty();

            // Notifier MUST have emitted both ACCOUNT_UPDATE and USER_EVENT(LIQUIDATION)
            assertThat(capturedSnapshots)
                    .anySatisfy(s -> {
                        assertThat(s.userId()).isEqualTo(user.getId());
                        assertThat(s.payload().positions()).isEmpty();
                    });
            assertThat(capturedEvents)
                    .anySatisfy(e -> {
                        assertThat(e.userId()).isEqualTo(user.getId());
                        assertThat(e.event().eventType()).isEqualTo(UserEventType.LIQUIDATION);
                    });
        } finally {
            liquidationMonitor.start();
        }
    }

    @Test
    void concurrentOrdersAndCancelsPreserveBalanceAndMarginInvariants() throws Exception {
        UserEntity user = createUser("race", TradingConstants.INITIAL_BALANCE_USDT);
        int threads = 10;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        CountDownLatch ready = new CountDownLatch(threads);
        CountDownLatch start = new CountDownLatch(1);
        AtomicInteger unexpectedErrors = new AtomicInteger(0);
        List<Future<?>> futures = new ArrayList<>();

        try {
            for (int i = 0; i < threads; i++) {
                final int idx = i;
                futures.add(pool.submit(() -> {
                    ready.countDown();
                    try {
                        start.await();
                        if (idx % 2 == 0) {
                            tradingEngineService.placeOrder(user.getId(), new OrderDtos.CreateOrderRequest(
                                    SymbolCode.BTCUSDT, OrderSide.BUY, OrderType.MARKET, MarginMode.ISOLATED,
                                    10, 0.01, null, false, null, null
                            ));
                        } else {
                            OrderDtos.CreateOrderResponse placed = tradingEngineService.placeOrder(
                                    user.getId(),
                                    new OrderDtos.CreateOrderRequest(
                                            SymbolCode.ETHUSDT, OrderSide.BUY, OrderType.LIMIT, MarginMode.ISOLATED,
                                            10, 0.1, 3_000.0, false, null, null
                                    )
                            );
                            tradingEngineService.cancelOrder(user.getId(), placed.order().id());
                        }
                    } catch (AppException ignored) {
                        // Business rejections (if any) are fine; 500/deadlocks are not
                    } catch (Exception ex) {
                        unexpectedErrors.incrementAndGet();
                    }
                }));
            }
            assertThat(ready.await(5, TimeUnit.SECONDS)).isTrue();
            start.countDown();
            for (Future<?> f : futures) {
                f.get(15, TimeUnit.SECONDS);
            }
        } finally {
            pool.shutdownNow();
        }

        assertThat(unexpectedErrors.get()).isZero();
        assertThat(userLock.getActiveLockCount()).isZero();

        UserEntity reloaded = userRepository.findById(user.getId()).orElseThrow();
        List<TradeEntity> trades = tradeRepository.findByUserIdOrderByCreatedAtAscIdAsc(user.getId());
        double expectedWallet = TradingConstants.INITIAL_BALANCE_USDT;
        for (TradeEntity t : trades) {
            expectedWallet = FuturesMath.roundUsdt(expectedWallet + t.getRealizedPnl() - t.getFee());
        }
        assertThat(reloaded.getWalletBalance()).isCloseTo(expectedWallet, within(1e-6));

        List<OrderEntity> openOrders = orderRepository.findByUserIdAndStatus(user.getId(), OrderStatus.OPEN);
        double expectedLocked = FuturesMath.roundUsdt(
                openOrders.stream().mapToDouble(OrderEntity::getLockedMargin).sum());
        AccountDtos.AccountSummaryDto summary = tradingEngineService.getAccountSummary(user.getId());
        assertThat(summary.orderLockedMargin()).isCloseTo(expectedLocked, within(1e-6));
    }

    @Test
    void accountResetPortfolioLedgerFundingAndLeaderboard() throws Exception {
        UserEntity user = createUser("acct", TradingConstants.INITIAL_BALANCE_USDT);
        Cookie cookie = authCookie(user);

        // Open & close a profitable trade
        tradingEngineService.placeOrder(user.getId(), new OrderDtos.CreateOrderRequest(
                SymbolCode.BTCUSDT, OrderSide.BUY, OrderType.MARKET, MarginMode.ISOLATED,
                10, 0.1, null, false, null, null
        ));
        // Settle funding once via test control
        mockMvc.perform(post("/api/test/funding-rate")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","fundingRate":0.001}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.fundingRate").value(0.001));

        mockMvc.perform(post("/api/test/funding")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.settledCount").value(1));

        marketHub.setPrice(SymbolCode.BTCUSDT, 96_000.0);
        liquidationMonitor.waitForPending();
        tradingEngineService.closePosition(user.getId(), SymbolCode.BTCUSDT, null);

        // Place an open limit order before reset
        tradingEngineService.placeOrder(user.getId(), new OrderDtos.CreateOrderRequest(
                SymbolCode.ETHUSDT, OrderSide.BUY, OrderType.LIMIT, MarginMode.ISOLATED,
                10, 0.1, 3_000.0, false, null, null
        ));

        // Check portfolio, funding, leaderboard before reset
        mockMvc.perform(get("/api/account/portfolio").cookie(cookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.portfolio.totalTrades").value(2))
                .andExpect(jsonPath("$.portfolio.closingTrades").value(1))
                .andExpect(jsonPath("$.portfolio.winCount").value(1));
        mockMvc.perform(get("/api/account/funding").cookie(cookie).param("symbol", "BTCUSDT"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.payments.length()").value(1));
        LeaderboardDtos.LeaderboardResponse lb = tradingEngineService.getLeaderboard(
                LeaderboardSortBy.ROI, 10, user.getId());
        assertThat(lb.entries()).hasSize(1);
        assertThat(lb.myRank().isMe()).isTrue();

        // Reset account
        mockMvc.perform(post("/api/account/reset").cookie(cookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resetCount").value(1))
                .andExpect(jsonPath("$.account.walletBalance").value(10_000.0));

        // Trades, orders, funding filtered by lastResetAt -> empty
        mockMvc.perform(get("/api/trades").cookie(cookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.trades").isEmpty());
        mockMvc.perform(get("/api/orders").cookie(cookie).param("status", "HISTORY"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.orders").isEmpty());
        mockMvc.perform(get("/api/account/funding").cookie(cookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.payments").isEmpty());

        // Ledger is NEVER filtered by lastResetAt -> full audit history preserved including RESET
        MvcResult ledgerRes = mockMvc.perform(get("/api/account/ledger").cookie(cookie).param("limit", "50"))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode entries = objectMapper.readTree(ledgerRes.getResponse().getContentAsString()).path("entries");
        assertThat(entries.size()).isGreaterThanOrEqualTo(5);
        assertThat(entries.get(0).path("type").asText()).isEqualTo("RESET");
    }

    @Test
    void marketUnavailableReturns503OnTradingMutations() {
        UserEntity user = createUser("offline", TradingConstants.INITIAL_BALANCE_USDT);
        MarketHub offlineHub = mock(MarketHub.class);
        when(offlineHub.isReadyForTrading()).thenReturn(false);

        TradingEngineService offlineEngine = new TradingEngineService(
                userRepository,
                positionRepository,
                orderRepository,
                tradeRepository,
                ledgerEntryRepository,
                fundingPaymentRepository,
                preferenceRepository,
                offlineHub,
                userLock,
                accountQueryService,
                fillExecutor,
                liquidationSettlementService,
                transactionManager
        );

        assertThatThrownBy(() -> offlineEngine.placeOrder(user.getId(), new OrderDtos.CreateOrderRequest(
                SymbolCode.BTCUSDT, OrderSide.BUY, OrderType.MARKET, MarginMode.ISOLATED,
                10, 0.1, null, false, null, null)))
                .isInstanceOf(AppException.class)
                .satisfies(ex -> {
                    AppException appEx = (AppException) ex;
                    assertThat(appEx.getStatusCode()).isEqualTo(503);
                    assertThat(appEx.getCode()).isEqualTo(ApiErrorCode.MARKET_UNAVAILABLE);
                });

        assertThatThrownBy(() -> offlineEngine.closePosition(user.getId(), SymbolCode.BTCUSDT, null))
                .isInstanceOf(AppException.class)
                .satisfies(ex -> assertThat(((AppException) ex).getStatusCode()).isEqualTo(503));

        assertThatThrownBy(() -> offlineEngine.updatePositionTpSl(
                user.getId(), SymbolCode.BTCUSDT, new PositionDtos.UpdateTpSlRequest(99_000.0, null)))
                .isInstanceOf(AppException.class)
                .satisfies(ex -> assertThat(((AppException) ex).getStatusCode()).isEqualTo(503));

        assertThatThrownBy(() -> offlineEngine.adjustPositionMargin(
                user.getId(), SymbolCode.BTCUSDT,
                new PositionDtos.AdjustPositionMarginRequest(MarginAdjustmentAction.ADD, 100.0)))
                .isInstanceOf(AppException.class)
                .satisfies(ex -> assertThat(((AppException) ex).getStatusCode()).isEqualTo(503));

        // Open a position via online engine, then verify leverage change fails 503 offline
        tradingEngineService.placeOrder(user.getId(), new OrderDtos.CreateOrderRequest(
                SymbolCode.BTCUSDT, OrderSide.BUY, OrderType.MARKET, MarginMode.ISOLATED,
                10, 0.1, null, false, null, null));
        assertThatThrownBy(() -> offlineEngine.updatePreferenceWithSnapshot(
                user.getId(), new AccountDtos.UpdatePreferenceRequest(SymbolCode.BTCUSDT, 5, null)))
                .isInstanceOf(AppException.class)
                .satisfies(ex -> {
                    AppException appEx = (AppException) ex;
                    assertThat(appEx.getStatusCode()).isEqualTo(503);
                    assertThat(appEx.getCode()).isEqualTo(ApiErrorCode.MARKET_UNAVAILABLE);
                });
    }

    @Test
    void testControlEndpointsWorkWhenEnabledAndConditionDisablesOtherwise() throws Exception {
        // Invalid negative price -> 400 VALIDATION_ERROR
        mockMvc.perform(post("/api/test/price")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","price":-100}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        // Set price
        mockMvc.perform(post("/api/test/price")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","price":91234.5}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.symbol").value("BTCUSDT"))
                .andExpect(jsonPath("$.markPrice").value(91_234.5));

        // Reset prices & funding rates
        mockMvc.perform(post("/api/test/funding-rate")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","fundingRate":0.005}
                                """))
                .andExpect(status().isOk());

        mockMvc.perform(post("/api/test/reset-prices"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.prices.BTCUSDT").value(95_000.0))
                .andExpect(jsonPath("$.prices.ETHUSDT").value(3_400.0))
                .andExpect(jsonPath("$.prices.SOLUSDT").value(210.0));
        assertThat(marketHub.getTicker(SymbolCode.BTCUSDT).fundingRate()).isEqualTo(0.0001);

        // Verify TestControlsEnabledCondition directly across all guard combinations
        TestControlsEnabledCondition condition = new TestControlsEnabledCondition();
        AnnotatedTypeMetadata metadata = mock(AnnotatedTypeMetadata.class);

        ConditionContext disabledCtx = mock(ConditionContext.class);
        when(disabledCtx.getEnvironment()).thenReturn(new MockEnvironment()
                .withProperty("app.enable-test-controls", "false")
                .withProperty("app.market-mode", "mock")
                .withProperty("app.app-env", "test"));
        assertThat(condition.matches(disabledCtx, metadata)).isFalse();

        ConditionContext prodCtx = mock(ConditionContext.class);
        when(prodCtx.getEnvironment()).thenReturn(new MockEnvironment()
                .withProperty("app.enable-test-controls", "true")
                .withProperty("app.market-mode", "mock")
                .withProperty("app.app-env", "PRODUCTION"));
        assertThat(condition.matches(prodCtx, metadata)).isFalse();

        ConditionContext liveCtx = mock(ConditionContext.class);
        when(liveCtx.getEnvironment()).thenReturn(new MockEnvironment()
                .withProperty("app.enable-test-controls", "true")
                .withProperty("app.market-mode", "live")
                .withProperty("app.app-env", "test"));
        assertThat(condition.matches(liveCtx, metadata)).isFalse();

        ConditionContext enabledCtx = mock(ConditionContext.class);
        when(enabledCtx.getEnvironment()).thenReturn(new MockEnvironment()
                .withProperty("app.enable-test-controls", "true")
                .withProperty("app.market-mode", "mock")
                .withProperty("app.app-env", "test"));
        assertThat(condition.matches(enabledCtx, metadata)).isTrue();

        // Confirm bean is absent when disabled
        new WebApplicationContextRunner()
                .withBean(MarketHub.class, () -> mock(MarketHub.class))
                .withBean(LiquidationMonitor.class, () -> mock(LiquidationMonitor.class))
                .withBean(FundingMonitor.class, () -> mock(FundingMonitor.class))
                .withUserConfiguration(TestControlController.class)
                .withPropertyValues(
                        "app.enable-test-controls=false",
                        "app.market-mode=mock",
                        "app.app-env=test"
                )
                .run(ctx -> assertThat(ctx).doesNotHaveBean(TestControlController.class));

        // Confirm bean is absent in production even when enabled
        new WebApplicationContextRunner()
                .withBean(MarketHub.class, () -> mock(MarketHub.class))
                .withBean(LiquidationMonitor.class, () -> mock(LiquidationMonitor.class))
                .withBean(FundingMonitor.class, () -> mock(FundingMonitor.class))
                .withUserConfiguration(TestControlController.class)
                .withPropertyValues(
                        "app.enable-test-controls=true",
                        "app.market-mode=mock",
                        "app.app-env=production"
                )
                .run(ctx -> assertThat(ctx).doesNotHaveBean(TestControlController.class));

        // Unregistered endpoint returns 404 NOT_FOUND envelope
        mockMvc.perform(post("/api/test/nonexistent"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.error.code").value("NOT_FOUND"));
    }

    private static OrderDtos.CreateOrderRequest order(
            SymbolCode symbol, OrderSide side, OrderType type, MarginMode mode, int leverage, double quantity, Double price
    ) {
        return new OrderDtos.CreateOrderRequest(
                symbol, side, type, mode, leverage, quantity, price, false, null, null);
    }

    private void assertOrderRejected(UserEntity user, OrderDtos.CreateOrderRequest request, ApiErrorCode code) {
        assertThatThrownBy(() -> tradingEngineService.placeOrder(user.getId(), request))
                .isInstanceOfSatisfying(AppException.class, ex -> assertThat(ex.getCode()).isEqualTo(code));
    }

    /** Wallet 9952.5, available 15202.5: 5250 of the available balance is unrealized CROSS profit. */
    private UserEntity openProfitableCross(String suffix) {
        marketHub.setPrice(SymbolCode.BTCUSDT, 95_000.0);
        liquidationMonitor.waitForPending();
        UserEntity user = createUser(suffix, 10_000.0);
        tradingEngineService.placeOrder(user.getId(), order(
                SymbolCode.BTCUSDT, OrderSide.BUY, OrderType.MARKET, MarginMode.CROSS, 20, 1.0, null));
        marketHub.setPrice(SymbolCode.BTCUSDT, 105_000.0);
        liquidationMonitor.waitForPending();
        assertThat(accountQueryService.buildUserSnapshot(user.getId()).account().availableBalance())
                .isEqualTo(15_202.5);
        return user;
    }

    @Test
    void isolatedEntriesCannotSpendUnrealizedCrossProfit() {
        UserEntity user = openProfitableCross("isocap");
        assertOrderRejected(user, order(SymbolCode.ETHUSDT, OrderSide.BUY, OrderType.MARKET,
                MarginMode.ISOLATED, 1, 4.0, null), ApiErrorCode.INSUFFICIENT_MARGIN);
        assertOrderRejected(user, order(SymbolCode.ETHUSDT, OrderSide.BUY, OrderType.LIMIT,
                MarginMode.ISOLATED, 1, 4.0, 3_300.0), ApiErrorCode.INSUFFICIENT_MARGIN);
        OrderDtos.CreateOrderResponse ok = tradingEngineService.placeOrder(user.getId(), order(
                SymbolCode.ETHUSDT, OrderSide.BUY, OrderType.MARKET, MarginMode.ISOLATED, 1, 1.0, null));
        assertThat(ok.position().isolatedMargin()).isEqualTo(3_400.0);

        // Flip: the re-opened remainder obeys the same cap
        assertOrderRejected(user, order(SymbolCode.ETHUSDT, OrderSide.SELL, OrderType.MARKET,
                MarginMode.ISOLATED, 1, 4.0, null), ApiErrorCode.INSUFFICIENT_MARGIN);
        OrderDtos.CreateOrderResponse flipped = tradingEngineService.placeOrder(user.getId(), order(
                SymbolCode.ETHUSDT, OrderSide.SELL, OrderType.MARKET, MarginMode.ISOLATED, 1, 3.0, null));
        assertThat(flipped.position().quantity()).isEqualTo(2.0);

        UserEntity crossUser = openProfitableCross("crosscap");
        assertThat(tradingEngineService.placeOrder(crossUser.getId(), order(
                SymbolCode.ETHUSDT, OrderSide.BUY, OrderType.MARKET, MarginMode.CROSS, 1, 4.0, null
        )).order().status()).isEqualTo(OrderStatus.FILLED);
    }

    @Test
    void isolatedCapIsRecheckedWhenRestingLimitOrdersFill() {
        UserEntity user = openProfitableCross("isolimit");
        String first = tradingEngineService.placeOrder(user.getId(), order(SymbolCode.ETHUSDT, OrderSide.BUY,
                OrderType.LIMIT, MarginMode.ISOLATED, 1, 2.0, 3_300.0)).order().id();
        String second = tradingEngineService.placeOrder(user.getId(), order(SymbolCode.SOLUSDT, OrderSide.BUY,
                OrderType.LIMIT, MarginMode.ISOLATED, 1, 30.0, 200.0)).order().id();
        marketHub.setPrice(SymbolCode.ETHUSDT, 3_300.0);
        liquidationMonitor.waitForPending();
        marketHub.setPrice(SymbolCode.SOLUSDT, 200.0);
        liquidationMonitor.waitForPending();
        assertThat(orderRepository.findById(first).orElseThrow().getStatus()).isEqualTo(OrderStatus.FILLED);
        assertThat(orderRepository.findById(second).orElseThrow().getStatus()).isEqualTo(OrderStatus.REJECTED);
    }

    @Test
    void rejectsOrderInputLargeEnoughToOverflowMarginMath() throws Exception {
        UserEntity user = createUser("overflow", 10_000.0);
        for (double quantity : new double[] {2e303, Double.POSITIVE_INFINITY, Double.NaN}) {
            assertOrderRejected(user, order(SymbolCode.BTCUSDT, OrderSide.BUY, OrderType.MARKET,
                    MarginMode.ISOLATED, 10, quantity, null), ApiErrorCode.INVALID_ORDER);
        }
        assertOrderRejected(user, order(SymbolCode.BTCUSDT, OrderSide.SELL, OrderType.LIMIT,
                MarginMode.ISOLATED, 10, 1.0, 1e300), ApiErrorCode.INVALID_ORDER);
        assertOrderRejected(user, order(SymbolCode.BTCUSDT, OrderSide.BUY, OrderType.MARKET,
                MarginMode.ISOLATED, 10, 1_000_000_000.0, null), ApiErrorCode.INSUFFICIENT_MARGIN);

        mockMvc.perform(post("/api/orders")
                        .cookie(authCookie(user))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"symbol":"BTCUSDT","side":"BUY","type":"MARKET","marginMode":"ISOLATED",
                                 "leverage":10,"quantity":2e303}
                                """))
                .andExpect(status().isBadRequest());
        assertThat(positionRepository.findByUserIdAndSymbol(user.getId(), SymbolCode.BTCUSDT)).isEmpty();
    }
}
