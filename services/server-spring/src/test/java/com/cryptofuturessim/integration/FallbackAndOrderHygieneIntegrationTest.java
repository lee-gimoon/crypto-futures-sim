package com.cryptofuturessim.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.spy;

import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import com.cryptofuturessim.domain.entity.OrderEntity;
import com.cryptofuturessim.domain.entity.UserEntity;
import com.cryptofuturessim.domain.enums.LedgerType;
import com.cryptofuturessim.domain.enums.MarginAdjustmentAction;
import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.OrderSide;
import com.cryptofuturessim.domain.enums.OrderStatus;
import com.cryptofuturessim.domain.enums.OrderType;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.repository.FundingPaymentRepository;
import com.cryptofuturessim.domain.repository.LedgerEntryRepository;
import com.cryptofuturessim.domain.repository.OrderRepository;
import com.cryptofuturessim.domain.repository.PositionRepository;
import com.cryptofuturessim.domain.repository.TradeRepository;
import com.cryptofuturessim.domain.repository.UserRepository;
import com.cryptofuturessim.domain.repository.UserSymbolPreferenceRepository;
import com.cryptofuturessim.dto.AccountDtos;
import com.cryptofuturessim.dto.OrderDtos;
import com.cryptofuturessim.dto.PositionDtos;
import com.cryptofuturessim.engine.AccountQueryService;
import com.cryptofuturessim.engine.EngineMapper;
import com.cryptofuturessim.engine.FillExecutor;
import com.cryptofuturessim.engine.LiquidationMonitor;
import com.cryptofuturessim.engine.LiquidationSettlementService;
import com.cryptofuturessim.engine.TradingEngineService;
import com.cryptofuturessim.engine.UserLock;
import com.cryptofuturessim.error.ApiErrorCode;
import com.cryptofuturessim.error.AppException;
import com.cryptofuturessim.market.MarketHub;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * Parity tests for the SIMULATED_FALLBACK risk-reducing-only policy, the margin-mode change
 * guard for open orders, reduceOnly LIMIT auto-shrink and the exact merged entry price
 * (mirrors the matching cases in apps/server/src/__tests__/trading-engine.test.ts).
 */
@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:fallbackhygienetest;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "JWT_SECRET=0123456789abcdef",
        "MARKET_MODE=mock",
        "MOCK_AUTO_TICK=false",
        "APP_ENV=test"
})
class FallbackAndOrderHygieneIntegrationTest {

    @Autowired
    private TradingEngineService tradingEngineService;

    @Autowired
    private MarketHub marketHub;

    @Autowired
    private UserLock userLock;

    @Autowired
    private LiquidationMonitor liquidationMonitor;

    @Autowired
    private AccountQueryService accountQueryService;

    @Autowired
    private FillExecutor fillExecutor;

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

    @BeforeEach
    void setUp() {
        fundingPaymentRepository.deleteAll();
        ledgerEntryRepository.deleteAll();
        tradeRepository.deleteAll();
        orderRepository.deleteAll();
        positionRepository.deleteAll();
        preferenceRepository.deleteAll();
        userRepository.deleteAll();
        resetPrices();
    }

    @AfterEach
    void tearDown() {
        resetPrices();
    }

    private void resetPrices() {
        marketHub.setPrice(SymbolCode.BTCUSDT, 95_000.0);
        marketHub.setPrice(SymbolCode.ETHUSDT, 3_400.0);
        marketHub.setPrice(SymbolCode.SOLUSDT, 210.0);
        liquidationMonitor.waitForPending();
    }

    private UserEntity createUser(String suffix) {
        UserEntity user = new UserEntity();
        user.setId(EngineMapper.nextId());
        user.setEmail("fh-" + suffix + "@test.local");
        user.setNickname("fh_" + suffix);
        user.setPasswordHash("unused-hash");
        user.setWalletBalance(10_000.0);
        user.setInitialBalance(10_000.0);
        UserEntity saved = userRepository.saveAndFlush(user);

        LedgerEntryEntity seed = new LedgerEntryEntity();
        seed.setId(EngineMapper.nextId());
        seed.setUserId(saved.getId());
        seed.setType(LedgerType.INITIAL_SEED);
        seed.setAmount(10_000.0);
        seed.setBalanceAfter(10_000.0);
        seed.setNote("Initial seed");
        ledgerEntryRepository.saveAndFlush(seed);
        return saved;
    }

    private static OrderDtos.CreateOrderRequest market(
            SymbolCode symbol, OrderSide side, MarginMode mode, double qty, boolean reduceOnly
    ) {
        return new OrderDtos.CreateOrderRequest(symbol, side, OrderType.MARKET, mode, 10, qty, null,
                reduceOnly, null, null);
    }

    private static OrderDtos.CreateOrderRequest limit(
            SymbolCode symbol, OrderSide side, double price, double qty, boolean reduceOnly
    ) {
        return new OrderDtos.CreateOrderRequest(symbol, side, OrderType.LIMIT, MarginMode.ISOLATED, 10, qty,
                price, reduceOnly, null, null);
    }

    private static void assertAppError(Runnable call, int status, ApiErrorCode code) {
        assertThatThrownBy(call::run)
                .isInstanceOf(AppException.class)
                .satisfies(ex -> {
                    AppException appEx = (AppException) ex;
                    assertThat(appEx.getStatusCode()).isEqualTo(status);
                    assertThat(appEx.getCode()).isEqualTo(code);
                });
    }

    @Test
    void acceptsOnlyRiskReducingOrdersWhileLiquidationMonitoringIsPaused() {
        UserEntity user = createUser("fallback");
        String userId = user.getId();
        tradingEngineService.placeOrder(userId,
                market(SymbolCode.BTCUSDT, OrderSide.BUY, MarginMode.ISOLATED, 0.1, false));

        // Engine wired to a hub reporting SIMULATED_FALLBACK (trading ready, liquidation paused).
        MarketHub pausedHub = spy(marketHub);
        doReturn(false).when(pausedHub).isLiquidationMonitoringActive();
        LiquidationSettlementService pausedLiq = new LiquidationSettlementService(
                userRepository, positionRepository, orderRepository, tradeRepository,
                ledgerEntryRepository, pausedHub, accountQueryService, engineMapper, transactionManager);
        TradingEngineService pausedEngine = new TradingEngineService(
                userRepository, positionRepository, orderRepository, tradeRepository, ledgerEntryRepository,
                fundingPaymentRepository, preferenceRepository, pausedHub, userLock, accountQueryService,
                fillExecutor, pausedLiq, transactionManager);

        int blocked = 503;
        ApiErrorCode unavailable = ApiErrorCode.MARKET_UNAVAILABLE;
        assertAppError(() -> pausedEngine.placeOrder(userId,
                market(SymbolCode.BTCUSDT, OrderSide.BUY, MarginMode.ISOLATED, 0.01, false)), blocked, unavailable);
        assertAppError(() -> pausedEngine.placeOrder(userId,
                market(SymbolCode.BTCUSDT, OrderSide.SELL, MarginMode.ISOLATED, 0.2, false)), blocked, unavailable);
        assertAppError(() -> pausedEngine.placeOrder(userId,
                limit(SymbolCode.ETHUSDT, OrderSide.BUY, 3_000.0, 0.1, false)), blocked, unavailable);
        assertAppError(() -> pausedEngine.adjustPositionMargin(userId, SymbolCode.BTCUSDT,
                new PositionDtos.AdjustPositionMarginRequest(MarginAdjustmentAction.REMOVE, 1.0)),
                blocked, unavailable);

        pausedEngine.placeOrder(userId,
                market(SymbolCode.BTCUSDT, OrderSide.SELL, MarginMode.ISOLATED, 0.05, false));
        assertThat(tradingEngineService.getPositions(userId).get(0).quantity()).isCloseTo(0.05, within(1e-9));

        // Past the liquidation condition: left for the liquidation engine (no negative wallet).
        liquidationMonitor.stop();
        try {
            marketHub.setPrice(SymbolCode.BTCUSDT, 80_000.0);
            double walletBefore = tradingEngineService.getAccountSummary(userId).walletBalance();
            assertAppError(() -> pausedEngine.closePosition(userId, SymbolCode.BTCUSDT, null), blocked, unavailable);
            assertAppError(() -> pausedEngine.placeOrder(userId,
                    market(SymbolCode.BTCUSDT, OrderSide.SELL, MarginMode.ISOLATED, 0.05, true)),
                    blocked, unavailable);
            assertThat(tradingEngineService.getAccountSummary(userId).walletBalance()).isEqualTo(walletBefore);
            assertThat(tradingEngineService.getPositions(userId)).hasSize(1);
        } finally {
            marketHub.setPrice(SymbolCode.BTCUSDT, 95_000.0);
            liquidationMonitor.start();
        }
    }

    @Test
    void blocksMarginModeChangeWhileOpenOrdersExist() {
        UserEntity user = createUser("mode");
        String userId = user.getId();
        OrderDtos.CreateOrderResponse resting = tradingEngineService.placeOrder(userId,
                limit(SymbolCode.BTCUSDT, OrderSide.BUY, 90_000.0, 0.01, false));

        assertAppError(() -> tradingEngineService.updatePreferenceWithSnapshot(userId,
                new AccountDtos.UpdatePreferenceRequest(SymbolCode.BTCUSDT, null, MarginMode.CROSS)),
                409, ApiErrorCode.CONFLICT);
        tradingEngineService.updatePreferenceWithSnapshot(userId,
                new AccountDtos.UpdatePreferenceRequest(SymbolCode.BTCUSDT, 5, null));
        tradingEngineService.updatePreferenceWithSnapshot(userId,
                new AccountDtos.UpdatePreferenceRequest(SymbolCode.ETHUSDT, null, MarginMode.CROSS));

        tradingEngineService.cancelOrder(userId, resting.order().id());
        AccountDtos.UpdatePreferenceResponse updated = tradingEngineService.updatePreferenceWithSnapshot(userId,
                new AccountDtos.UpdatePreferenceRequest(SymbolCode.BTCUSDT, null, MarginMode.CROSS));
        assertThat(updated.preference().marginMode()).isEqualTo(MarginMode.CROSS);
    }

    @Test
    void shrinksRestingReduceOnlyLimitToRemainingPositionAfterPartialClose() {
        UserEntity user = createUser("shrink");
        String userId = user.getId();
        tradingEngineService.placeOrder(userId,
                market(SymbolCode.BTCUSDT, OrderSide.BUY, MarginMode.ISOLATED, 0.1, false));
        OrderDtos.CreateOrderResponse resting = tradingEngineService.placeOrder(userId,
                limit(SymbolCode.BTCUSDT, OrderSide.SELL, 100_000.0, 0.1, true));

        tradingEngineService.closePosition(userId, SymbolCode.BTCUSDT, 0.04);
        OrderEntity shrunk = orderRepository.findById(resting.order().id()).orElseThrow();
        assertThat(shrunk.getStatus()).isEqualTo(OrderStatus.OPEN);
        assertThat(shrunk.getQuantity()).isCloseTo(0.06, within(1e-9));

        marketHub.setPrice(SymbolCode.BTCUSDT, 100_000.0);
        liquidationMonitor.processTick(SymbolCode.BTCUSDT);
        liquidationMonitor.waitForPending();
        OrderEntity filled = orderRepository.findById(resting.order().id()).orElseThrow();
        assertThat(filled.getStatus()).isEqualTo(OrderStatus.FILLED);
        assertThat(filled.getFilledQuantity()).isCloseTo(filled.getQuantity(), within(1e-9));
        assertThat(tradingEngineService.getPositions(userId)).isEmpty();
    }

    @Test
    void keepsExactWeightedAverageEntryPriceWhenAddingToPosition() {
        UserEntity user = createUser("merge");
        String userId = user.getId();
        tradingEngineService.placeOrder(userId,
                market(SymbolCode.BTCUSDT, OrderSide.BUY, MarginMode.CROSS, 0.001, false));
        marketHub.setPrice(SymbolCode.BTCUSDT, 95_000.2);
        liquidationMonitor.waitForPending();
        tradingEngineService.placeOrder(userId,
                market(SymbolCode.BTCUSDT, OrderSide.BUY, MarginMode.CROSS, 0.002, false));

        List<PositionDtos.EnrichedPositionDto> positions = tradingEngineService.getPositions(userId);
        // (95000 * 0.001 + 95000.2 * 0.002) / 0.003 = 95000.1333..., not snapped to the 0.1 tick
        assertThat(positions.get(0).entryPrice()).isCloseTo(95_000.13333333, within(1e-8));
    }
}
