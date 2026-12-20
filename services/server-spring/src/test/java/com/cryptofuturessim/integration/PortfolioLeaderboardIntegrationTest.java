package com.cryptofuturessim.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.cryptofuturessim.auth.JwtService;
import com.cryptofuturessim.domain.entity.FundingPaymentEntity;
import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import com.cryptofuturessim.domain.entity.OrderEntity;
import com.cryptofuturessim.domain.entity.PositionEntity;
import com.cryptofuturessim.domain.entity.TradeEntity;
import com.cryptofuturessim.domain.entity.UserEntity;
import com.cryptofuturessim.domain.enums.FeeRole;
import com.cryptofuturessim.domain.enums.LedgerType;
import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.OrderSide;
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
import com.cryptofuturessim.engine.EngineMapper;
import com.cryptofuturessim.engine.FundingMonitor;
import com.cryptofuturessim.engine.LiquidationMonitor;
import com.cryptofuturessim.market.MarketHub;
import com.cryptofuturessim.math.FuturesMath;
import com.cryptofuturessim.math.TradingConstants;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.Cookie;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:portfolioleaderboardtest;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "JWT_SECRET=0123456789abcdef",
        "MARKET_MODE=mock",
        "MOCK_AUTO_TICK=false",
        "ENABLE_TEST_CONTROLS=true",
        "APP_ENV=test"
})
@AutoConfigureMockMvc
class PortfolioLeaderboardIntegrationTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private JwtService jwtService;

    @Autowired
    private MarketHub marketHub;

    @Autowired
    private LiquidationMonitor liquidationMonitor;

    @Autowired
    private FundingMonitor fundingMonitor;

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

        resetMarketPrices();
    }

    @AfterEach
    void tearDown() {
        resetMarketPrices();
    }

    private void resetMarketPrices() {
        marketHub.setPrice(SymbolCode.BTCUSDT, 95_000.0);
        marketHub.setPrice(SymbolCode.ETHUSDT, 3_400.0);
        marketHub.setPrice(SymbolCode.SOLUSDT, 210.0);
        marketHub.resetFundingRates(0.0001);
        liquidationMonitor.waitForPending();
        fundingMonitor.waitForPending();
    }

    private UserEntity createUser(String emailPrefix, String nickname, double walletBalance) {
        UserEntity user = new UserEntity();
        user.setId(EngineMapper.nextId());
        user.setEmail(emailPrefix + "@test.local");
        user.setNickname(nickname);
        user.setPasswordHash("unused-hash");
        user.setWalletBalance(walletBalance);
        user.setInitialBalance(TradingConstants.INITIAL_BALANCE_USDT);
        UserEntity saved = userRepository.saveAndFlush(user);

        LedgerEntryEntity seed = new LedgerEntryEntity();
        seed.setId(EngineMapper.nextId());
        seed.setUserId(saved.getId());
        seed.setType(LedgerType.INITIAL_SEED);
        seed.setAmount(TradingConstants.INITIAL_BALANCE_USDT);
        seed.setBalanceAfter(TradingConstants.INITIAL_BALANCE_USDT);
        seed.setNote("초기 시드 지급");
        ledgerEntryRepository.saveAndFlush(seed);
        return saved;
    }

    private TradeEntity saveTrade(
            String userId,
            SymbolCode symbol,
            TradeAction action,
            double realizedPnl,
            Instant createdAt
    ) {
        TradeEntity trade = new TradeEntity();
        trade.setId(EngineMapper.nextId());
        trade.setUserId(userId);
        trade.setSymbol(symbol);
        trade.setSide(action == TradeAction.OPEN ? OrderSide.BUY : OrderSide.SELL);
        trade.setPositionSide(PositionSide.LONG);
        trade.setAction(action);
        trade.setPrice(95_000.0);
        trade.setQuantity(0.01);
        trade.setNotional(950.0);
        trade.setFee(0.475);
        trade.setFeeRole(FeeRole.TAKER);
        trade.setRealizedPnl(realizedPnl);
        trade.setCreatedAt(createdAt);
        return tradeRepository.saveAndFlush(trade);
    }

    private Cookie authCookie(UserEntity user) {
        return new Cookie("cfs_token", jwtService.sign(user.getId()));
    }

    private String bearerHeader(UserEntity user) {
        return "Bearer " + jwtService.sign(user.getId());
    }

    private List<String> nicknamesOf(JsonNode entries) {
        List<String> names = new ArrayList<>();
        for (JsonNode entry : entries) {
            names.add(entry.get("nickname").asText());
        }
        return names;
    }

    @Test
    void leaderboardSupportsSortingTieBreakersLimitAndOptionalAuth() throws Exception {
        Instant base = Instant.parse("2026-01-01T00:00:00Z");

        // Alpha: roi=20%, realized=2000, closing=2, win=1 (50%)
        UserEntity alpha = createUser("alpha", "Alpha", 12_000.0);
        saveTrade(alpha.getId(), SymbolCode.BTCUSDT, TradeAction.CLOSE, 2_000.0, base.plusSeconds(1));
        saveTrade(alpha.getId(), SymbolCode.BTCUSDT, TradeAction.CLOSE, 0.0, base.plusSeconds(2));

        // Bravo: roi=15%, realized=1500, totalTrades=1, closing=1, win=1 (100%)
        UserEntity bravo = createUser("bravo", "Bravo", 11_500.0);
        saveTrade(bravo.getId(), SymbolCode.BTCUSDT, TradeAction.CLOSE, 1_500.0, base.plusSeconds(1));

        // Charlie: roi=15%, realized=1500, totalTrades=2, closing=1, win=1 (100%)
        UserEntity charlie = createUser("charlie", "Charlie", 11_500.0);
        saveTrade(charlie.getId(), SymbolCode.BTCUSDT, TradeAction.OPEN, 0.0, base.plusSeconds(1));
        saveTrade(charlie.getId(), SymbolCode.BTCUSDT, TradeAction.CLOSE, 1_500.0, base.plusSeconds(2));

        // Delta: roi=30%, realized=400 (pre-reset trade AT EXACT lastResetAt must be excluded!), winRate=50%
        Instant deltaResetAt = base.plusSeconds(10);
        UserEntity delta = createUser("delta", "Delta", 13_000.0);
        delta.setResetCount(1);
        delta.setLastResetAt(deltaResetAt);
        userRepository.saveAndFlush(delta);
        saveTrade(delta.getId(), SymbolCode.BTCUSDT, TradeAction.CLOSE, 99_999.0, deltaResetAt);
        saveTrade(delta.getId(), SymbolCode.BTCUSDT, TradeAction.CLOSE, 500.0, deltaResetAt.plusMillis(1));
        saveTrade(delta.getId(), SymbolCode.BTCUSDT, TradeAction.CLOSE, -100.0, deltaResetAt.plusMillis(2));

        // Echo: identical stats to Charlie -> tests nickname ascending tie-breaker
        UserEntity echo = createUser("echo", "Echo", 11_500.0);
        saveTrade(echo.getId(), SymbolCode.BTCUSDT, TradeAction.OPEN, 0.0, base.plusSeconds(1));
        saveTrade(echo.getId(), SymbolCode.BTCUSDT, TradeAction.CLOSE, 1_500.0, base.plusSeconds(2));

        // Foxtrot: open position with uPnL = +500 (BTC 95k -> 100k, qty 0.1) -> totalEquity=10_500, roi=5%
        UserEntity foxtrot = createUser("foxtrot", "Foxtrot", 10_000.0);
        saveTrade(foxtrot.getId(), SymbolCode.BTCUSDT, TradeAction.OPEN, 0.0, base.plusSeconds(1));
        PositionEntity foxPos = new PositionEntity();
        foxPos.setId(EngineMapper.nextId());
        foxPos.setUserId(foxtrot.getId());
        foxPos.setSymbol(SymbolCode.BTCUSDT);
        foxPos.setSide(PositionSide.LONG);
        foxPos.setMarginMode(MarginMode.ISOLATED);
        foxPos.setLeverage(10);
        foxPos.setQuantity(0.1);
        foxPos.setEntryPrice(95_000.0);
        foxPos.setIsolatedMargin(950.0);
        positionRepository.saveAndFlush(foxPos);

        marketHub.setPrice(SymbolCode.BTCUSDT, 100_000.0);
        liquidationMonitor.waitForPending();

        // 1. Unauthenticated default sort (roi): myRank is null and isMe is omitted on every entry
        MvcResult unauthRes = mockMvc.perform(get("/api/leaderboard"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.updatedAt").isString())
                .andExpect(jsonPath("$.myRank").isEmpty())
                .andReturn();
        JsonNode unauthBody = objectMapper.readTree(unauthRes.getResponse().getContentAsString());
        assertThat(unauthBody.get("myRank").isNull()).isTrue();
        assertThat(nicknamesOf(unauthBody.get("entries")))
                .containsExactly("Delta", "Alpha", "Bravo", "Charlie", "Echo", "Foxtrot");
        for (int i = 0; i < unauthBody.get("entries").size(); i++) {
            JsonNode entry = unauthBody.get("entries").get(i);
            assertThat(entry.get("rank").asInt()).isEqualTo(i + 1);
            assertThat(entry.has("isMe")).isFalse();
        }
        JsonNode foxEntry = unauthBody.get("entries").get(5);
        assertThat(foxEntry.get("unrealizedPnl").asDouble()).isCloseTo(500.0, within(1e-6));
        assertThat(foxEntry.get("totalEquity").asDouble()).isCloseTo(10_500.0, within(1e-6));
        assertThat(foxEntry.get("roiPercent").asDouble()).isCloseTo(5.0, within(1e-6));

        // 2. Invalid Bearer token still succeeds as unauthenticated
        MvcResult badTokenRes = mockMvc.perform(get("/api/leaderboard")
                        .header("Authorization", "Bearer invalid.jwt.token"))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode badTokenBody = objectMapper.readTree(badTokenRes.getResponse().getContentAsString());
        assertThat(badTokenBody.get("myRank").isNull()).isTrue();
        for (JsonNode entry : badTokenBody.get("entries")) {
            assertThat(entry.has("isMe")).isFalse();
        }

        // 3. Explicit sortBy=realizedPnl + cookie auth for Delta (verifies exact == lastResetAt exclusion & isMe)
        MvcResult pnlRes = mockMvc.perform(get("/api/leaderboard")
                        .param("sortBy", "realizedPnl")
                        .cookie(authCookie(delta)))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode pnlBody = objectMapper.readTree(pnlRes.getResponse().getContentAsString());
        assertThat(nicknamesOf(pnlBody.get("entries")))
                .containsExactly("Alpha", "Bravo", "Charlie", "Echo", "Delta", "Foxtrot");
        assertThat(pnlBody.get("myRank").get("userId").asText()).isEqualTo(delta.getId());
        assertThat(pnlBody.get("myRank").get("rank").asInt()).isEqualTo(5);
        assertThat(pnlBody.get("myRank").get("realizedPnl").asDouble()).isCloseTo(400.0, within(1e-6));
        assertThat(pnlBody.get("myRank").get("totalTrades").asInt()).isEqualTo(2);
        assertThat(pnlBody.get("myRank").get("resetCount").asInt()).isEqualTo(1);
        assertThat(pnlBody.get("myRank").get("isMe").asBoolean()).isTrue();
        for (JsonNode entry : pnlBody.get("entries")) {
            if (entry.get("userId").asText().equals(delta.getId())) {
                assertThat(entry.get("isMe").asBoolean()).isTrue();
            } else {
                assertThat(entry.has("isMe")).isFalse();
            }
        }

        // 4. sortBy=winRate verifies tie-breakers (winRate -> totalTrades -> roiPercent -> nickname)
        MvcResult winRateRes = mockMvc.perform(get("/api/leaderboard")
                        .param("sortBy", "winRate"))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode winRateBody = objectMapper.readTree(winRateRes.getResponse().getContentAsString());
        assertThat(nicknamesOf(winRateBody.get("entries")))
                .containsExactly("Charlie", "Echo", "Bravo", "Delta", "Alpha", "Foxtrot");

        // 5. limit=2 truncates entries while Bearer-authenticated myRank still reports rank #6
        MvcResult limitRes = mockMvc.perform(get("/api/leaderboard")
                        .param("sortBy", "roi")
                        .param("limit", "2")
                        .header("Authorization", bearerHeader(foxtrot)))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode limitBody = objectMapper.readTree(limitRes.getResponse().getContentAsString());
        assertThat(nicknamesOf(limitBody.get("entries"))).containsExactly("Delta", "Alpha");
        for (JsonNode entry : limitBody.get("entries")) {
            assertThat(entry.has("isMe")).isFalse();
        }
        assertThat(limitBody.get("myRank").get("userId").asText()).isEqualTo(foxtrot.getId());
        assertThat(limitBody.get("myRank").get("rank").asInt()).isEqualTo(6);
        assertThat(limitBody.get("myRank").get("isMe").asBoolean()).isTrue();
    }

    @Test
    void leaderboardRejectsInvalidQueryParameters() throws Exception {
        mockMvc.perform(get("/api/leaderboard").param("sortBy", "invalid"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        mockMvc.perform(get("/api/leaderboard").param("limit", "0"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        mockMvc.perform(get("/api/leaderboard").param("limit", "101"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        mockMvc.perform(get("/api/leaderboard").param("limit", "abc"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));
    }

    @Test
    void portfolioStatsCoversProfitFactorNullAndNonNullMetricsAndEquityCurve() throws Exception {
        mockMvc.perform(get("/api/account/portfolio"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error.code").value("UNAUTHORIZED"));

        UserEntity user = createUser("portfolio", "PortfolioUser", TradingConstants.INITIAL_BALANCE_USDT);
        Cookie cookie = authCookie(user);

        // Open BTCUSDT LONG 0.2 @ 95,000
        double openFee = FuturesMath.calculateFee(95_000.0, 0.2, FeeRole.TAKER);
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
                                  "quantity": 0.2
                                }
                                """))
                .andExpect(status().isCreated());

        // Partial close 0.1 @ 96,000 -> pnl +100 (no losses yet -> profitFactor MUST be null)
        marketHub.setPrice(SymbolCode.BTCUSDT, 96_000.0);
        liquidationMonitor.waitForPending();
        double partialWinFee = FuturesMath.calculateFee(96_000.0, 0.1, FeeRole.TAKER);
        mockMvc.perform(post("/api/positions/BTCUSDT/close")
                        .cookie(cookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"quantity": 0.1}
                                """))
                .andExpect(status().isOk());

        MvcResult winOnlyRes = mockMvc.perform(get("/api/account/portfolio").cookie(cookie))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode winOnly = objectMapper.readTree(winOnlyRes.getResponse().getContentAsString()).get("portfolio");
        assertThat(winOnly.get("totalTrades").asInt()).isEqualTo(2);
        assertThat(winOnly.get("closingTrades").asInt()).isEqualTo(1);
        assertThat(winOnly.get("winCount").asInt()).isEqualTo(1);
        assertThat(winOnly.get("lossCount").asInt()).isEqualTo(0);
        assertThat(winOnly.get("winRate").asDouble()).isCloseTo(100.0, within(1e-6));
        assertThat(winOnly.get("profitFactor").isNull()).isTrue();
        assertThat(winOnly.get("bestTradePnl").asDouble()).isCloseTo(100.0, within(1e-6));
        assertThat(winOnly.get("worstTradePnl").asDouble()).isCloseTo(100.0, within(1e-6));

        // Funding on remaining 0.1 BTCUSDT LONG @ 96,000 with rate +0.001 -> -9.6 USDT
        long fundingMs = System.currentTimeMillis() + 2_000L;
        double expectedFunding = FuturesMath.calculateFundingFee(PositionSide.LONG, 96_000.0, 0.1, 0.001);
        mockMvc.perform(post("/api/test/funding")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "BTCUSDT",
                                  "fundingRate": 0.001,
                                  "markPrice": 96000.0,
                                  "fundingTime": %d
                                }
                                """.formatted(fundingMs)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.settledCount").value(1));

        // Partial close 0.05 @ 95,500 -> pnl +25
        marketHub.setPrice(SymbolCode.BTCUSDT, 95_500.0);
        liquidationMonitor.waitForPending();
        double partialWin2Fee = FuturesMath.calculateFee(95_500.0, 0.05, FeeRole.TAKER);
        mockMvc.perform(post("/api/positions/BTCUSDT/close")
                        .cookie(cookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"quantity": 0.05}
                                """))
                .andExpect(status().isOk());

        // Full close remaining 0.05 @ 94,000 -> pnl -50
        marketHub.setPrice(SymbolCode.BTCUSDT, 94_000.0);
        liquidationMonitor.waitForPending();
        double fullLossFee = FuturesMath.calculateFee(94_000.0, 0.05, FeeRole.TAKER);
        mockMvc.perform(post("/api/positions/BTCUSDT/close").cookie(cookie))
                .andExpect(status().isOk());

        // Open ETHUSDT LONG 1.0 @ 3,400 then drop to 3,300 (uPnL -100) to push totalEquity below peak
        double ethOpenFee = FuturesMath.calculateFee(3_400.0, 1.0, FeeRole.TAKER);
        mockMvc.perform(post("/api/orders")
                        .cookie(cookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "ETHUSDT",
                                  "side": "BUY",
                                  "type": "MARKET",
                                  "marginMode": "ISOLATED",
                                  "leverage": 10,
                                  "quantity": 1.0
                                }
                                """))
                .andExpect(status().isCreated());
        marketHub.setPrice(SymbolCode.ETHUSDT, 3_300.0);
        liquidationMonitor.waitForPending();

        MvcResult mixedRes = mockMvc.perform(get("/api/account/portfolio").cookie(cookie))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode p = objectMapper.readTree(mixedRes.getResponse().getContentAsString()).get("portfolio");

        double expectedFees = FuturesMath.roundUsdt(
                openFee + partialWinFee + partialWin2Fee + fullLossFee + ethOpenFee);
        assertThat(p.get("totalTrades").asInt()).isEqualTo(5);
        assertThat(p.get("closingTrades").asInt()).isEqualTo(3);
        assertThat(p.get("winCount").asInt()).isEqualTo(2);
        assertThat(p.get("lossCount").asInt()).isEqualTo(1);
        assertThat(p.get("winRate").asDouble()).isCloseTo(66.67, within(1e-6));
        assertThat(p.get("profitFactor").asDouble()).isCloseTo(2.5, within(1e-6));
        assertThat(p.get("totalRealizedPnl").asDouble()).isCloseTo(75.0, within(1e-6));
        assertThat(p.get("totalFees").asDouble()).isCloseTo(expectedFees, within(1e-6));
        assertThat(p.get("totalFundingFee").asDouble()).isCloseTo(expectedFunding, within(1e-6));
        assertThat(p.get("bestTradePnl").asDouble()).isCloseTo(100.0, within(1e-6));
        assertThat(p.get("worstTradePnl").asDouble()).isCloseTo(-50.0, within(1e-6));

        // Verify equityCurve starts at initialBalance with 0 cumulative realized PnL and reflects realized PnL entries
        JsonNode curve = p.get("equityCurve");
        assertThat(curve.size()).isEqualTo(10); // initial + 5 fee + 3 realizedPnl + 1 funding
        assertThat(curve.get(0).get("balance").asDouble()).isCloseTo(10_000.0, within(1e-6));
        assertThat(curve.get(0).get("realizedPnlCumulative").asDouble()).isCloseTo(0.0, within(1e-6));
        assertThat(curve.get(curve.size() - 1).get("realizedPnlCumulative").asDouble())
                .isCloseTo(75.0, within(1e-6));

        // Compute expected maxDrawdownPercent from curve + live totalEquity
        double peak = 10_000.0;
        double expectedMaxDd = 0.0;
        for (JsonNode pt : curve) {
            double bal = Math.max(0.0, pt.get("balance").asDouble());
            if (bal > peak) {
                peak = bal;
            } else {
                expectedMaxDd = Math.max(expectedMaxDd, ((peak - bal) / peak) * 100.0);
            }
        }
        double liveEquity = p.get("account").get("totalEquity").asDouble();
        if (liveEquity > peak) {
            peak = liveEquity;
        } else {
            expectedMaxDd = Math.max(expectedMaxDd, ((peak - liveEquity) / peak) * 100.0);
        }
        assertThat(p.get("maxDrawdownPercent").asDouble())
                .isCloseTo(FuturesMath.roundToDecimals(expectedMaxDd, 2), within(1e-6));
        assertThat(p.get("maxDrawdownPercent").asDouble()).isGreaterThan(0.0);
    }

    @Test
    void immediatePostResetMonotonicFilteringAcrossAllSixEndpoints() throws Exception {
        UserEntity trader = createUser("reset-trader", "ResetTrader", TradingConstants.INITIAL_BALANCE_USDT);
        UserEntity peer = createUser("reset-peer", "PeerTrader", TradingConstants.INITIAL_BALANCE_USDT);
        Cookie traderCookie = authCookie(trader);
        Cookie peerCookie = authCookie(peer);

        // Peer opens & closes a trade that must stay intact after trader resets
        mockMvc.perform(post("/api/orders")
                        .cookie(peerCookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "ETHUSDT",
                                  "side": "BUY",
                                  "type": "MARKET",
                                  "marginMode": "ISOLATED",
                                  "leverage": 10,
                                  "quantity": 1.0
                                }
                                """))
                .andExpect(status().isCreated());
        marketHub.setPrice(SymbolCode.ETHUSDT, 3_500.0);
        liquidationMonitor.waitForPending();
        mockMvc.perform(post("/api/positions/ETHUSDT/close").cookie(peerCookie))
                .andExpect(status().isOk());

        // Pre-reset round for trader: BTCUSDT open -> funding -> profitable close -> resting ETH limit
        mockMvc.perform(post("/api/orders")
                        .cookie(traderCookie)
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
                .andExpect(status().isCreated());

        long preFundingMs = System.currentTimeMillis() + 1_000L;
        mockMvc.perform(post("/api/test/funding")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "BTCUSDT",
                                  "fundingRate": 0.001,
                                  "markPrice": 95000.0,
                                  "fundingTime": %d
                                }
                                """.formatted(preFundingMs)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.settledCount").value(1));

        marketHub.setPrice(SymbolCode.BTCUSDT, 97_000.0);
        liquidationMonitor.waitForPending();
        mockMvc.perform(post("/api/positions/BTCUSDT/close").cookie(traderCookie))
                .andExpect(status().isOk());

        mockMvc.perform(post("/api/orders")
                        .cookie(traderCookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "ETHUSDT",
                                  "side": "BUY",
                                  "type": "LIMIT",
                                  "marginMode": "ISOLATED",
                                  "leverage": 10,
                                  "quantity": 0.1,
                                  "price": 3000.0
                                }
                                """))
                .andExpect(status().isCreated());

        int preResetLedgerCount = ledgerEntryRepository
                .findByUserIdOrderByCreatedAtAscIdAsc(trader.getId()).size();

        // Reset account with NO sleep, then IMMEDIATELY perform post-reset order + funding + close + limit
        mockMvc.perform(post("/api/account/reset").cookie(traderCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resetCount").value(1))
                .andExpect(jsonPath("$.account.walletBalance").value(10_000.0))
                .andExpect(jsonPath("$.account.realizedPnl").value(0.0));

        UserEntity afterReset = userRepository.findById(trader.getId()).orElseThrow();
        Instant lastResetAt = afterReset.getLastResetAt();
        assertThat(lastResetAt).isNotNull();

        double postOpenFee = FuturesMath.calculateFee(210.0, 10.0, FeeRole.TAKER);
        mockMvc.perform(post("/api/orders")
                        .cookie(traderCookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "SOLUSDT",
                                  "side": "BUY",
                                  "type": "MARKET",
                                  "marginMode": "ISOLATED",
                                  "leverage": 10,
                                  "quantity": 10.0
                                }
                                """))
                .andExpect(status().isCreated());

        long postFundingMs = Math.max(System.currentTimeMillis() + 2_000L, lastResetAt.toEpochMilli() + 2_000L);
        double expectedPostFunding = FuturesMath.calculateFundingFee(PositionSide.LONG, 210.0, 10.0, -0.0005);
        mockMvc.perform(post("/api/test/funding")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "SOLUSDT",
                                  "fundingRate": -0.0005,
                                  "markPrice": 210.0,
                                  "fundingTime": %d
                                }
                                """.formatted(postFundingMs)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.settledCount").value(1));

        marketHub.setPrice(SymbolCode.SOLUSDT, 200.0);
        liquidationMonitor.waitForPending();
        double postCloseFee = FuturesMath.calculateFee(200.0, 10.0, FeeRole.TAKER);
        mockMvc.perform(post("/api/positions/SOLUSDT/close").cookie(traderCookie))
                .andExpect(status().isOk());

        mockMvc.perform(post("/api/orders")
                        .cookie(traderCookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "BTCUSDT",
                                  "side": "BUY",
                                  "type": "LIMIT",
                                  "marginMode": "ISOLATED",
                                  "leverage": 10,
                                  "quantity": 0.01,
                                  "price": 80000.0
                                }
                                """))
                .andExpect(status().isCreated());

        assertOnlyPostResetAcrossAllSixEndpoints(
                trader.getId(),
                peer.getId(),
                traderCookie,
                lastResetAt,
                preResetLedgerCount,
                FuturesMath.roundUsdt(postOpenFee + postCloseFee),
                expectedPostFunding,
                -100.0
        );
    }

    @Test
    void clockAheadPreResetRecordsStillFilterMonotonicallyAfterReset() throws Exception {
        UserEntity trader = createUser("skew-trader", "SkewTrader", TradingConstants.INITIAL_BALANCE_USDT);
        UserEntity peer = createUser("skew-peer", "SkewPeer", TradingConstants.INITIAL_BALANCE_USDT);
        Cookie traderCookie = authCookie(trader);
        Cookie peerCookie = authCookie(peer);

        // Peer activity remains visible
        mockMvc.perform(post("/api/orders")
                        .cookie(peerCookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "ETHUSDT",
                                  "side": "BUY",
                                  "type": "MARKET",
                                  "marginMode": "ISOLATED",
                                  "leverage": 10,
                                  "quantity": 1.0
                                }
                                """))
                .andExpect(status().isCreated());
        marketHub.setPrice(SymbolCode.ETHUSDT, 3_500.0);
        liquidationMonitor.waitForPending();
        mockMvc.perform(post("/api/positions/ETHUSDT/close").cookie(peerCookie))
                .andExpect(status().isOk());

        // Pre-reset activity for trader
        mockMvc.perform(post("/api/orders")
                        .cookie(traderCookie)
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
                .andExpect(status().isCreated());
        mockMvc.perform(post("/api/test/funding")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "BTCUSDT",
                                  "fundingRate": 0.001,
                                  "markPrice": 95000.0,
                                  "fundingTime": %d
                                }
                                """.formatted(System.currentTimeMillis() + 1_000L)))
                .andExpect(status().isOk());
        marketHub.setPrice(SymbolCode.BTCUSDT, 96_000.0);
        liquidationMonitor.waitForPending();
        mockMvc.perform(post("/api/positions/BTCUSDT/close").cookie(traderCookie))
                .andExpect(status().isOk());

        // Push ALL pre-reset records into the future (+5s) to simulate burst/same-ms rollover past wall clock
        Instant futureSkew = Instant.now().plusSeconds(5);
        List<OrderEntity> preOrders = orderRepository.findAll().stream()
                .filter(o -> o.getUserId().equals(trader.getId()))
                .toList();
        for (OrderEntity ord : preOrders) {
            ord.setCreatedAt(futureSkew);
            ord.setUpdatedAt(futureSkew);
        }
        orderRepository.saveAllAndFlush(preOrders);

        List<TradeEntity> preTrades = tradeRepository.findByUserIdOrderByCreatedAtAscIdAsc(trader.getId());
        for (TradeEntity trade : preTrades) {
            trade.setCreatedAt(futureSkew);
        }
        tradeRepository.saveAllAndFlush(preTrades);

        List<FundingPaymentEntity> preFunding = fundingPaymentRepository
                .findByUserIdOrderByCreatedAtDescIdDesc(
                        trader.getId(), org.springframework.data.domain.PageRequest.of(0, 50));
        for (FundingPaymentEntity fp : preFunding) {
            fp.setCreatedAt(futureSkew);
        }
        fundingPaymentRepository.saveAllAndFlush(preFunding);

        List<LedgerEntryEntity> preLedger = ledgerEntryRepository.findByUserIdOrderByCreatedAtAscIdAsc(trader.getId());
        for (LedgerEntryEntity entry : preLedger) {
            if (entry.getType() != LedgerType.INITIAL_SEED) {
                entry.setCreatedAt(futureSkew);
            }
        }
        ledgerEntryRepository.saveAllAndFlush(preLedger);

        int preResetLedgerCount = preLedger.size();

        // Reset MUST place lastResetAt strictly after futureSkew
        mockMvc.perform(post("/api/account/reset").cookie(traderCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.resetCount").value(1));

        Instant lastResetAt = userRepository.findById(trader.getId()).orElseThrow().getLastResetAt();
        assertThat(lastResetAt).isAfter(futureSkew);

        // Post-reset round immediately while wall clock is STILL behind lastResetAt
        double postOpenFee = FuturesMath.calculateFee(210.0, 10.0, FeeRole.TAKER);
        mockMvc.perform(post("/api/orders")
                        .cookie(traderCookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "SOLUSDT",
                                  "side": "BUY",
                                  "type": "MARKET",
                                  "marginMode": "ISOLATED",
                                  "leverage": 10,
                                  "quantity": 10.0
                                }
                                """))
                .andExpect(status().isCreated());

        long postFundingMs = lastResetAt.toEpochMilli() + 2_000L;
        double expectedPostFunding = FuturesMath.calculateFundingFee(PositionSide.LONG, 210.0, 10.0, -0.0005);
        mockMvc.perform(post("/api/test/funding")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "SOLUSDT",
                                  "fundingRate": -0.0005,
                                  "markPrice": 210.0,
                                  "fundingTime": %d
                                }
                                """.formatted(postFundingMs)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.settledCount").value(1));

        marketHub.setPrice(SymbolCode.SOLUSDT, 200.0);
        liquidationMonitor.waitForPending();
        double postCloseFee = FuturesMath.calculateFee(200.0, 10.0, FeeRole.TAKER);
        mockMvc.perform(post("/api/positions/SOLUSDT/close").cookie(traderCookie))
                .andExpect(status().isOk());

        mockMvc.perform(post("/api/orders")
                        .cookie(traderCookie)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "symbol": "BTCUSDT",
                                  "side": "BUY",
                                  "type": "LIMIT",
                                  "marginMode": "ISOLATED",
                                  "leverage": 10,
                                  "quantity": 0.01,
                                  "price": 80000.0
                                }
                                """))
                .andExpect(status().isCreated());

        assertOnlyPostResetAcrossAllSixEndpoints(
                trader.getId(),
                peer.getId(),
                traderCookie,
                lastResetAt,
                preResetLedgerCount,
                FuturesMath.roundUsdt(postOpenFee + postCloseFee),
                expectedPostFunding,
                -100.0
        );
    }

    private void assertOnlyPostResetAcrossAllSixEndpoints(
            String traderId,
            String peerId,
            Cookie traderCookie,
            Instant lastResetAt,
            int preResetLedgerCount,
            double expectedPostFees,
            double expectedPostFunding,
            double expectedPostPnl
    ) throws Exception {
        // 1. /api/orders (OPEN & HISTORY)
        MvcResult openOrdersRes = mockMvc.perform(get("/api/orders")
                        .param("status", "OPEN")
                        .cookie(traderCookie))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode openOrders = objectMapper.readTree(openOrdersRes.getResponse().getContentAsString()).get("orders");
        assertThat(openOrders.size()).isEqualTo(1);
        assertThat(openOrders.get(0).get("symbol").asText()).isEqualTo("BTCUSDT");
        assertThat(openOrders.get(0).get("type").asText()).isEqualTo("LIMIT");
        assertThat(Instant.parse(openOrders.get(0).get("createdAt").asText())).isAfter(lastResetAt);

        MvcResult historyOrdersRes = mockMvc.perform(get("/api/orders")
                        .param("status", "HISTORY")
                        .cookie(traderCookie))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode historyOrders = objectMapper.readTree(historyOrdersRes.getResponse().getContentAsString()).get("orders");
        assertThat(historyOrders.size()).isEqualTo(2);
        for (JsonNode ord : historyOrders) {
            assertThat(ord.get("symbol").asText()).isEqualTo("SOLUSDT");
            assertThat(ord.get("status").asText()).isEqualTo("FILLED");
            assertThat(Instant.parse(ord.get("createdAt").asText())).isAfter(lastResetAt);
        }

        // 2. /api/trades
        MvcResult tradesRes = mockMvc.perform(get("/api/trades").cookie(traderCookie))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode trades = objectMapper.readTree(tradesRes.getResponse().getContentAsString()).get("trades");
        assertThat(trades.size()).isEqualTo(2);
        for (JsonNode trade : trades) {
            assertThat(trade.get("symbol").asText()).isEqualTo("SOLUSDT");
            assertThat(Instant.parse(trade.get("createdAt").asText())).isAfter(lastResetAt);
        }

        // 3. /api/account/funding
        MvcResult fundingRes = mockMvc.perform(get("/api/account/funding").cookie(traderCookie))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode payments = objectMapper.readTree(fundingRes.getResponse().getContentAsString()).get("payments");
        assertThat(payments.size()).isEqualTo(1);
        assertThat(payments.get(0).get("symbol").asText()).isEqualTo("SOLUSDT");
        assertThat(payments.get(0).get("amount").asDouble()).isCloseTo(expectedPostFunding, within(1e-6));
        assertThat(Instant.parse(payments.get(0).get("createdAt").asText())).isAfter(lastResetAt);

        // 4. /api/account/portfolio
        MvcResult portfolioRes = mockMvc.perform(get("/api/account/portfolio").cookie(traderCookie))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode portfolio = objectMapper.readTree(portfolioRes.getResponse().getContentAsString()).get("portfolio");
        assertThat(portfolio.get("totalTrades").asInt()).isEqualTo(2);
        assertThat(portfolio.get("closingTrades").asInt()).isEqualTo(1);
        assertThat(portfolio.get("winCount").asInt()).isEqualTo(0);
        assertThat(portfolio.get("lossCount").asInt()).isEqualTo(1);
        assertThat(portfolio.get("winRate").asDouble()).isCloseTo(0.0, within(1e-6));
        assertThat(portfolio.get("profitFactor").asDouble()).isCloseTo(0.0, within(1e-6));
        assertThat(portfolio.get("totalRealizedPnl").asDouble()).isCloseTo(expectedPostPnl, within(1e-6));
        assertThat(portfolio.get("totalFees").asDouble()).isCloseTo(expectedPostFees, within(1e-6));
        assertThat(portfolio.get("totalFundingFee").asDouble()).isCloseTo(expectedPostFunding, within(1e-6));
        JsonNode curve = portfolio.get("equityCurve");
        assertThat(Instant.parse(curve.get(0).get("time").asText())).isEqualTo(lastResetAt);
        assertThat(curve.get(0).get("balance").asDouble()).isCloseTo(10_000.0, within(1e-6));
        for (int i = 1; i < curve.size(); i++) {
            assertThat(Instant.parse(curve.get(i).get("time").asText())).isAfter(lastResetAt);
        }

        // 5. /api/leaderboard
        MvcResult lbRes = mockMvc.perform(get("/api/leaderboard").cookie(traderCookie))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode lb = objectMapper.readTree(lbRes.getResponse().getContentAsString());
        JsonNode myRank = lb.get("myRank");
        assertThat(myRank.get("userId").asText()).isEqualTo(traderId);
        assertThat(myRank.get("totalTrades").asInt()).isEqualTo(2);
        assertThat(myRank.get("winRate").asDouble()).isCloseTo(0.0, within(1e-6));
        assertThat(myRank.get("realizedPnl").asDouble()).isCloseTo(expectedPostPnl, within(1e-6));
        assertThat(myRank.get("resetCount").asInt()).isEqualTo(1);
        assertThat(myRank.get("isMe").asBoolean()).isTrue();
        assertThat(lb.get("entries")).anySatisfy(entry -> {
            assertThat(entry.get("userId").asText()).isEqualTo(peerId);
            assertThat(entry.get("realizedPnl").asDouble()).isCloseTo(100.0, within(1e-6));
            assertThat(entry.has("isMe")).isFalse();
        });

        // 6. /api/account/ledger retains INITIAL_SEED, pre-reset entries, RESET, AND post-reset entries
        MvcResult ledgerRes = mockMvc.perform(get("/api/account/ledger").cookie(traderCookie))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode entries = objectMapper.readTree(ledgerRes.getResponse().getContentAsString()).get("entries");
        int postResetLedgerCount = 4; // SOL open fee + SOL funding + SOL close pnl + SOL close fee
        assertThat(entries.size()).isEqualTo(preResetLedgerCount + 1 + postResetLedgerCount);
        assertThat(entries).anySatisfy(e -> assertThat(e.get("type").asText()).isEqualTo("INITIAL_SEED"));
        assertThat(entries).anySatisfy(e -> {
            assertThat(e.get("type").asText()).isEqualTo("RESET");
            assertThat(e.get("balanceAfter").asDouble()).isCloseTo(10_000.0, within(1e-6));
            assertThat(Instant.parse(e.get("createdAt").asText())).isEqualTo(lastResetAt);
        });
        assertThat(entries).anySatisfy(e ->
                assertThat(e.get("symbol").asText()).isEqualTo("BTCUSDT"));
        assertThat(entries).anySatisfy(e ->
                assertThat(e.get("symbol").asText()).isEqualTo("SOLUSDT"));
    }
}
