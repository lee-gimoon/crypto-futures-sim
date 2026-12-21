package com.cryptofuturessim.repository;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.cryptofuturessim.config.JacksonConfig;
import com.cryptofuturessim.domain.entity.FundingPaymentEntity;
import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import com.cryptofuturessim.domain.entity.OrderEntity;
import com.cryptofuturessim.domain.entity.PositionEntity;
import com.cryptofuturessim.domain.entity.TradeEntity;
import com.cryptofuturessim.domain.entity.UserEntity;
import com.cryptofuturessim.domain.entity.UserSymbolPreferenceEntity;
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
import com.cryptofuturessim.domain.repository.FundingPaymentRepository;
import com.cryptofuturessim.domain.repository.LeaderboardTradeAggProjection;
import com.cryptofuturessim.domain.repository.LedgerEntryRepository;
import com.cryptofuturessim.domain.repository.OrderRepository;
import com.cryptofuturessim.domain.repository.PositionRepository;
import com.cryptofuturessim.domain.repository.TradeRepository;
import com.cryptofuturessim.domain.repository.UserRepository;
import com.cryptofuturessim.domain.repository.UserSymbolPreferenceRepository;
import com.cryptofuturessim.dto.AccountDtos;
import com.cryptofuturessim.dto.LeaderboardDtos;
import com.cryptofuturessim.dto.MarketDtos;
import com.cryptofuturessim.dto.OrderDtos;
import com.cryptofuturessim.dto.PositionDtos;
import com.cryptofuturessim.dto.WsDtos;
import com.cryptofuturessim.engine.EngineMapper;
import com.cryptofuturessim.math.MathTypes;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityManager;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import jakarta.validation.ValidatorFactory;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.ImportAutoConfiguration;
import org.springframework.boot.autoconfigure.jackson.JacksonAutoConfiguration;
import org.springframework.boot.test.autoconfigure.jdbc.AutoConfigureTestDatabase;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.PageRequest;

@DataJpaTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:repotest;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "spring.jpa.hibernate.ddl-auto=create-drop",
        "JWT_SECRET=valid-test-secret-0123456789abcdef",
        "MARKET_MODE=mock"
})
@AutoConfigureTestDatabase(replace = AutoConfigureTestDatabase.Replace.NONE)
@ImportAutoConfiguration(JacksonAutoConfiguration.class)
@Import({EngineMapper.class, JacksonConfig.class})
class RepositorySchemaTest {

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

    @Autowired
    private EngineMapper engineMapper;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private EntityManager entityManager;

    private UserEntity createUser(String email, String nickname, Instant lastResetAt) {
        UserEntity user = new UserEntity();
        user.setEmail(email);
        user.setNickname(nickname);
        user.setPasswordHash("salt:hash");
        user.setWalletBalance(10_000.0);
        user.setInitialBalance(10_000.0);
        user.setResetCount(lastResetAt != null ? 1 : 0);
        user.setLastResetAt(lastResetAt);
        return userRepository.saveAndFlush(user);
    }

    private PositionEntity createPosition(String userId, SymbolCode symbol) {
        PositionEntity pos = new PositionEntity();
        pos.setUserId(userId);
        pos.setSymbol(symbol);
        pos.setSide(PositionSide.LONG);
        pos.setMarginMode(MarginMode.ISOLATED);
        pos.setLeverage(10);
        pos.setQuantity(0.1);
        pos.setEntryPrice(95_000.0);
        pos.setIsolatedMargin(950.0);
        return positionRepository.saveAndFlush(pos);
    }

    private OrderEntity createOrder(String userId, SymbolCode symbol, OrderType type, OrderStatus status,
            boolean reduceOnly, double lockedMargin, Instant createdAt) {
        OrderEntity order = new OrderEntity();
        order.setUserId(userId);
        order.setSymbol(symbol);
        order.setSide(OrderSide.BUY);
        order.setType(type);
        order.setMarginMode(MarginMode.ISOLATED);
        order.setLeverage(10);
        order.setPrice(type == OrderType.LIMIT ? 90_000.0 : null);
        order.setQuantity(0.1);
        order.setFilledQuantity(0.0);
        order.setReduceOnly(reduceOnly);
        order.setLockedMargin(lockedMargin);
        order.setStatus(status);
        order.setCreatedAt(createdAt);
        order.setUpdatedAt(createdAt);
        return orderRepository.saveAndFlush(order);
    }

    private TradeEntity createTrade(String userId, SymbolCode symbol, TradeAction action,
            double realizedPnl, Instant createdAt) {
        TradeEntity trade = new TradeEntity();
        trade.setUserId(userId);
        trade.setSymbol(symbol);
        trade.setSide(OrderSide.SELL);
        trade.setPositionSide(PositionSide.LONG);
        trade.setAction(action);
        trade.setPrice(95_000.0);
        trade.setQuantity(0.1);
        trade.setNotional(9_500.0);
        trade.setFee(4.75);
        trade.setFeeRole(FeeRole.TAKER);
        trade.setRealizedPnl(realizedPnl);
        trade.setCreatedAt(createdAt);
        return tradeRepository.saveAndFlush(trade);
    }

    private LedgerEntryEntity createLedger(String userId, LedgerType type, double amount,
            double balanceAfter, SymbolCode symbol, Instant createdAt) {
        LedgerEntryEntity entry = new LedgerEntryEntity();
        entry.setUserId(userId);
        entry.setType(type);
        entry.setAmount(amount);
        entry.setBalanceAfter(balanceAfter);
        entry.setSymbol(symbol);
        entry.setNote("test-note");
        entry.setCreatedAt(createdAt);
        return ledgerEntryRepository.saveAndFlush(entry);
    }

    private FundingPaymentEntity createFunding(String userId, SymbolCode symbol,
            Instant fundingTime, Instant createdAt) {
        FundingPaymentEntity payment = new FundingPaymentEntity();
        payment.setUserId(userId);
        payment.setSymbol(symbol);
        payment.setPositionSide(PositionSide.LONG);
        payment.setMarginMode(MarginMode.CROSS);
        payment.setQuantity(0.1);
        payment.setMarkPrice(95_000.0);
        payment.setFundingRate(0.0001);
        payment.setAmount(-0.95);
        payment.setIsolatedMarginDelta(0.0);
        payment.setFundingTime(fundingTime);
        payment.setCreatedAt(createdAt);
        return fundingPaymentRepository.saveAndFlush(payment);
    }

    @Test
    void enforcesUniqueConstraintOnUserEmail() {
        createUser("dup@example.com", "user_one", null);

        assertThatThrownBy(() -> createUser("dup@example.com", "user_two", null))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void enforcesUniqueConstraintOnUserNickname() {
        createUser("one@example.com", "dup_nick", null);

        assertThatThrownBy(() -> createUser("two@example.com", "dup_nick", null))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void enforcesUniqueConstraintOnUserSymbolPreference() {
        UserEntity user = createUser("pref@example.com", "pref_user", null);

        UserSymbolPreferenceEntity first = new UserSymbolPreferenceEntity();
        first.setUserId(user.getId());
        first.setSymbol(SymbolCode.BTCUSDT);
        first.setLeverage(10);
        first.setMarginMode(MarginMode.ISOLATED);
        preferenceRepository.saveAndFlush(first);

        UserSymbolPreferenceEntity second = new UserSymbolPreferenceEntity();
        second.setUserId(user.getId());
        second.setSymbol(SymbolCode.BTCUSDT);
        second.setLeverage(20);
        second.setMarginMode(MarginMode.CROSS);

        assertThatThrownBy(() -> preferenceRepository.saveAndFlush(second))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void enforcesUniqueConstraintOnPositionUserAndSymbol() {
        UserEntity user = createUser("pos@example.com", "pos_user", null);
        createPosition(user.getId(), SymbolCode.BTCUSDT);

        assertThatThrownBy(() -> createPosition(user.getId(), SymbolCode.BTCUSDT))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void enforcesUniqueConstraintOnFundingPaymentUserSymbolAndTime() {
        UserEntity user = createUser("fund@example.com", "fund_user", null);
        Instant fundingTime = Instant.parse("2026-05-01T08:00:00.000Z");
        createFunding(user.getId(), SymbolCode.BTCUSDT, fundingTime, fundingTime);

        assertThatThrownBy(() -> createFunding(user.getId(), SymbolCode.BTCUSDT, fundingTime, fundingTime.plusSeconds(1)))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void cascadesDeleteFromUserToAllSixChildTables() {
        UserEntity user = createUser("cascade@example.com", "cascade_user", null);
        String userId = user.getId();
        Instant now = Instant.parse("2026-05-01T10:00:00.000Z");

        UserSymbolPreferenceEntity pref = new UserSymbolPreferenceEntity();
        pref.setUserId(userId);
        pref.setSymbol(SymbolCode.BTCUSDT);
        preferenceRepository.saveAndFlush(pref);
        createPosition(userId, SymbolCode.BTCUSDT);
        createOrder(userId, SymbolCode.BTCUSDT, OrderType.LIMIT, OrderStatus.OPEN, false, 100.0, now);
        createTrade(userId, SymbolCode.BTCUSDT, TradeAction.OPEN, 0.0, now);
        createLedger(userId, LedgerType.INITIAL_SEED, 10_000.0, 10_000.0, null, now);
        createFunding(userId, SymbolCode.BTCUSDT, now, now);

        entityManager.flush();
        entityManager.clear();

        userRepository.deleteById(userId);
        entityManager.flush();
        entityManager.clear();

        assertThat(userRepository.findById(userId)).isEmpty();
        assertThat(preferenceRepository.findByUserId(userId)).isEmpty();
        assertThat(positionRepository.findByUserIdOrderByOpenedAtAsc(userId)).isEmpty();
        assertThat(orderRepository.findByUserIdAndStatus(userId, OrderStatus.OPEN)).isEmpty();
        assertThat(tradeRepository.findByUserIdOrderByCreatedAtAscIdAsc(userId)).isEmpty();
        assertThat(ledgerEntryRepository.findByUserIdOrderByCreatedAtAscIdAsc(userId)).isEmpty();
        assertThat(fundingPaymentRepository.findByUserIdOrderByCreatedAtDescIdDesc(userId, PageRequest.of(0, 10)))
                .isEmpty();
    }

    @Test
    void aggregatesLeaderboardTradesRespectingLastResetAtStrictly() {
        Instant resetAt = Instant.parse("2026-05-01T12:00:00.000Z");
        UserEntity resetUser = createUser("reset@example.com", "reset_user", resetAt);
        UserEntity freshUser = createUser("fresh@example.com", "fresh_user", null);
        UserEntity emptyUser = createUser("empty@example.com", "empty_user", null);

        // Pre-reset and equal-to-reset trades must be excluded
        createTrade(resetUser.getId(), SymbolCode.BTCUSDT, TradeAction.CLOSE, 500.0, resetAt.minusSeconds(10));
        createTrade(resetUser.getId(), SymbolCode.BTCUSDT, TradeAction.CLOSE, 250.0, resetAt);
        // Post-reset trades must be included
        createTrade(resetUser.getId(), SymbolCode.BTCUSDT, TradeAction.OPEN, 0.0, resetAt.plusMillis(10));
        createTrade(resetUser.getId(), SymbolCode.BTCUSDT, TradeAction.PARTIAL_CLOSE, 120.5, resetAt.plusSeconds(1));
        createTrade(resetUser.getId(), SymbolCode.BTCUSDT, TradeAction.CLOSE, -20.5, resetAt.plusSeconds(2));
        createTrade(resetUser.getId(), SymbolCode.ETHUSDT, TradeAction.LIQUIDATION, 50.0, resetAt.plusSeconds(3));

        // User without lastResetAt includes everything
        createTrade(freshUser.getId(), SymbolCode.SOLUSDT, TradeAction.CLOSE, 30.0, resetAt.minusSeconds(60));

        List<LeaderboardTradeAggProjection> rows = tradeRepository.aggregateLeaderboardTrades();
        Map<String, LeaderboardTradeAggProjection> byUser = rows.stream()
                .collect(Collectors.toMap(LeaderboardTradeAggProjection::getUserId, Function.identity()));

        assertThat(byUser).containsKeys(resetUser.getId(), freshUser.getId(), emptyUser.getId());

        LeaderboardTradeAggProjection resetAgg = byUser.get(resetUser.getId());
        assertThat(resetAgg.getRealizedPnl()).isEqualTo(150.0);
        assertThat(resetAgg.getTotalTrades()).isEqualTo(4L);
        assertThat(resetAgg.getClosingTrades()).isEqualTo(3L);
        assertThat(resetAgg.getWinCount()).isEqualTo(2L);

        LeaderboardTradeAggProjection freshAgg = byUser.get(freshUser.getId());
        assertThat(freshAgg.getRealizedPnl()).isEqualTo(30.0);
        assertThat(freshAgg.getTotalTrades()).isEqualTo(1L);
        assertThat(freshAgg.getClosingTrades()).isEqualTo(1L);
        assertThat(freshAgg.getWinCount()).isEqualTo(1L);

        LeaderboardTradeAggProjection emptyAgg = byUser.get(emptyUser.getId());
        assertThat(emptyAgg.getRealizedPnl()).isEqualTo(0.0);
        assertThat(emptyAgg.getTotalTrades()).isEqualTo(0L);
        assertThat(emptyAgg.getClosingTrades()).isEqualTo(0L);
        assertThat(emptyAgg.getWinCount()).isEqualTo(0L);
    }

    @Test
    void computesNextMonotonicTxBaseMsStrictlyAboveAllLatestTimestamps() {
        Instant futureBase = Instant.now().plusSeconds(3600);
        Instant lastResetAt = futureBase.plusSeconds(10);
        Instant tradeAt = futureBase.plusSeconds(20);
        Instant ledgerAt = futureBase.plusSeconds(50);
        Instant fundingAt = futureBase.plusSeconds(30);

        UserEntity user = createUser("mono@example.com", "mono_user", lastResetAt);
        createTrade(user.getId(), SymbolCode.BTCUSDT, TradeAction.OPEN, 0.0, tradeAt);
        createLedger(user.getId(), LedgerType.FEE, -1.0, 9_999.0, SymbolCode.BTCUSDT, ledgerAt);
        createFunding(user.getId(), SymbolCode.BTCUSDT, fundingAt, fundingAt);

        long baseMs = engineMapper.nextMonotonicTxBaseMs(user.getId(), lastResetAt);

        assertThat(baseMs).isGreaterThan(lastResetAt.toEpochMilli());
        assertThat(baseMs).isGreaterThan(tradeAt.toEpochMilli());
        assertThat(baseMs).isGreaterThan(ledgerAt.toEpochMilli());
        assertThat(baseMs).isGreaterThan(fundingAt.toEpochMilli());
        assertThat(baseMs).isEqualTo(ledgerAt.toEpochMilli() + 1L);

        Instant postReset = EngineMapper.nextPostResetInstant(ledgerAt, ledgerAt.toEpochMilli() + 500L);
        assertThat(postReset.toEpochMilli()).isEqualTo(ledgerAt.toEpochMilli() + 500L);
        assertThat(EngineMapper.nextId()).isNotBlank().isNotEqualTo(EngineMapper.nextId());
    }

    @Test
    void supportsRepositoryOrderingDistinctAndBulkUpdates() {
        UserEntity user = createUser("ops@example.com", "ops_user", null);
        String userId = user.getId();
        Instant t1 = Instant.parse("2026-05-01T01:00:00.000Z");
        Instant t2 = Instant.parse("2026-05-01T02:00:00.000Z");

        createPosition(userId, SymbolCode.BTCUSDT);
        OrderEntity limit = createOrder(userId, SymbolCode.BTCUSDT, OrderType.LIMIT, OrderStatus.OPEN, false, 100.0, t1);
        OrderEntity tp = createOrder(userId, SymbolCode.BTCUSDT, OrderType.TAKE_PROFIT_MARKET, OrderStatus.OPEN, true, 0.0, t2);
        createOrder(userId, SymbolCode.ETHUSDT, OrderType.LIMIT, OrderStatus.FILLED, false, 0.0, t2);

        assertThat(positionRepository.findDistinctUserIdsBySymbol(SymbolCode.BTCUSDT)).containsExactly(userId);
        assertThat(orderRepository.findDistinctUserIdsBySymbolAndStatusAndType(
                SymbolCode.BTCUSDT, OrderStatus.OPEN, OrderType.LIMIT)).containsExactly(userId);
        assertThat(orderRepository.findByUserIdAndStatus(userId, OrderStatus.OPEN)).hasSize(2);

        int canceled = orderRepository.cancelOpenTpSlOrders(userId, SymbolCode.BTCUSDT, Instant.now());
        assertThat(canceled).isEqualTo(1);
        assertThat(orderRepository.findById(tp.getId()).orElseThrow().getStatus()).isEqualTo(OrderStatus.CANCELED);
        assertThat(orderRepository.findById(limit.getId()).orElseThrow().getStatus()).isEqualTo(OrderStatus.OPEN);

        List<OrderEntity> latestOne = orderRepository.findByUserIdAndStatusOrderByCreatedAtDescIdDesc(
                userId, OrderStatus.OPEN, PageRequest.of(0, 1));
        assertThat(latestOne).hasSize(1);
        assertThat(latestOne.get(0).getId()).isEqualTo(limit.getId());
    }

    @Test
    void serializesDtosMatchingSharedApiContract() throws Exception {
        // OrderBookDto bids/asks serialize as [[price, quantity], ...]
        MarketDtos.OrderBookDto book = new MarketDtos.OrderBookDto(
                SymbolCode.BTCUSDT,
                List.of(List.of(95_000.5, 1.25)),
                List.of(List.of(95_001.0, 0.75)),
                1714560000000L
        );
        JsonNode bookNode = objectMapper.readTree(objectMapper.writeValueAsString(book));
        assertThat(bookNode.get("bids").isArray()).isTrue();
        assertThat(bookNode.get("bids").get(0).isArray()).isTrue();
        assertThat(bookNode.get("bids").get(0).get(0).asDouble()).isEqualTo(95_000.5);
        assertThat(bookNode.get("bids").get(0).get(1).asDouble()).isEqualTo(1.25);
        assertThat(bookNode.get("asks").get(0).get(0).asDouble()).isEqualTo(95_001.0);

        // LeaderboardEntryDto omits isMe when null, includes when non-null
        LeaderboardDtos.LeaderboardEntryDto withoutMe = new LeaderboardDtos.LeaderboardEntryDto(
                1, "u1", "alice", 10_500.0, 10_500.0, 0.0, 500.0, 5.0, 100.0, 2, 0, null);
        JsonNode withoutMeNode = objectMapper.readTree(objectMapper.writeValueAsString(withoutMe));
        assertThat(withoutMeNode.has("isMe")).isFalse();

        LeaderboardDtos.LeaderboardEntryDto withMe = new LeaderboardDtos.LeaderboardEntryDto(
                1, "u1", "alice", 10_500.0, 10_500.0, 0.0, 500.0, 5.0, 100.0, 2, 0, true);
        JsonNode withMeNode = objectMapper.readTree(objectMapper.writeValueAsString(withMe));
        assertThat(withMeNode.get("isMe").asBoolean()).isTrue();

        // UpdatePreferenceResponse omits optional fields when null
        AccountDtos.UpdatePreferenceResponse prefResp = new AccountDtos.UpdatePreferenceResponse(
                new AccountDtos.SymbolPreferenceDto(SymbolCode.BTCUSDT, 10, MarginMode.ISOLATED),
                null,
                null,
                null
        );
        JsonNode prefNode = objectMapper.readTree(objectMapper.writeValueAsString(prefResp));
        assertThat(prefNode.has("account")).isFalse();
        assertThat(prefNode.has("position")).isFalse();
        assertThat(prefNode.has("openOrders")).isFalse();

        // WsUserEventMessage omits pnl when null and sets type discriminator
        WsDtos.WsUserEventMessage wsNoPnl = new WsDtos.WsUserEventMessage(
                UserEventType.ORDER_FILLED, "title", "msg", SymbolCode.BTCUSDT, null, 1714560000000L);
        JsonNode wsNoPnlNode = objectMapper.readTree(objectMapper.writeValueAsString(wsNoPnl));
        assertThat(wsNoPnlNode.get("type").asText()).isEqualTo("USER_EVENT");
        assertThat(wsNoPnlNode.has("pnl")).isFalse();

        WsDtos.WsUserEventMessage wsWithPnl = new WsDtos.WsUserEventMessage(
                UserEventType.LIQUIDATION, "title", "msg", SymbolCode.BTCUSDT, -123.45, 1714560000000L);
        JsonNode wsWithPnlNode = objectMapper.readTree(objectMapper.writeValueAsString(wsWithPnl));
        assertThat(wsWithPnlNode.get("pnl").asDouble()).isEqualTo(-123.45);

        // AccountSummaryDto preserves exact totalCrossMM field name
        AccountDtos.AccountSummaryDto summaryDto = AccountDtos.AccountSummaryDto.from(new MathTypes.AccountSummary(
                10_000, 10_000, 9_000, 10_000, 0, 0, 0, 1_000, 0, 0, 9_000, 42.5, 0.47, 0
        ));
        JsonNode summaryNode = objectMapper.readTree(objectMapper.writeValueAsString(summaryDto));
        assertThat(summaryNode.get("totalCrossMM").asDouble()).isEqualTo(42.5);

        // Instant serializes as UTC ISO-8601 string and explicit null is preserved
        Instant createdAt = Instant.parse("2026-05-01T12:34:56.789Z");
        UserEntity user = new UserEntity();
        user.setId("u1");
        user.setEmail("a@b.com");
        user.setNickname("alice");
        user.setResetCount(0);
        user.setLastResetAt(null);
        user.setCreatedAt(createdAt);

        JsonNode userNode = objectMapper.readTree(objectMapper.writeValueAsString(EngineMapper.toUserDto(user)));
        assertThat(userNode.get("createdAt").isTextual()).isTrue();
        assertThat(userNode.get("createdAt").asText()).isEqualTo("2026-05-01T12:34:56.789Z");
        assertThat(userNode.has("lastResetAt")).isTrue();
        assertThat(userNode.get("lastResetAt").isNull()).isTrue();

        // Check EngineMapper static mappers for Position, Order, Trade, Ledger, FundingPayment
        PositionEntity pos = new PositionEntity();
        pos.setId("p1");
        pos.setUserId("u1");
        pos.setSymbol(SymbolCode.BTCUSDT);
        pos.setSide(PositionSide.LONG);
        pos.setMarginMode(MarginMode.ISOLATED);
        pos.setLeverage(10);
        pos.setQuantity(0.1);
        pos.setEntryPrice(95_000.0);
        pos.setIsolatedMargin(950.0);
        pos.setOpenedAt(createdAt);
        pos.setUpdatedAt(createdAt);

        MathTypes.PositionMathInput mathInput = EngineMapper.toPositionMathInput(pos);
        assertThat(mathInput.symbol()).isEqualTo(SymbolCode.BTCUSDT);
        MathTypes.ComputedPositionMetrics metrics = new MathTypes.ComputedPositionMetrics(
                "p1", SymbolCode.BTCUSDT, 96_000.0, 9_600.0, 950.0, 38.4, 100.0, 10.52, 86_000.0, 4.04);
        PositionDtos.EnrichedPositionDto enriched = EngineMapper.toEnrichedPositionDto(pos, metrics);
        assertThat(enriched.markPrice()).isEqualTo(96_000.0);
        assertThat(enriched.takeProfitPrice()).isNull();

        OrderEntity order = new OrderEntity();
        order.setId("o1");
        order.setSymbol(SymbolCode.BTCUSDT);
        order.setSide(OrderSide.BUY);
        order.setType(OrderType.LIMIT);
        order.setMarginMode(MarginMode.ISOLATED);
        order.setLeverage(10);
        order.setPrice(94_000.0);
        order.setQuantity(0.1);
        order.setStatus(OrderStatus.OPEN);
        order.setCreatedAt(createdAt);
        order.setUpdatedAt(createdAt);
        OrderDtos.OrderDto orderDto = EngineMapper.toOrderDto(order);
        JsonNode orderNode = objectMapper.readTree(objectMapper.writeValueAsString(orderDto));
        assertThat(orderNode.has("filledAt")).isTrue();
        assertThat(orderNode.get("filledAt").isNull()).isTrue();
        assertThat(orderNode.get("createdAt").asText()).isEqualTo("2026-05-01T12:34:56.789Z");

        TradeEntity trade = new TradeEntity();
        trade.setId("t1");
        trade.setSymbol(SymbolCode.BTCUSDT);
        trade.setSide(OrderSide.BUY);
        trade.setPositionSide(PositionSide.LONG);
        trade.setAction(TradeAction.OPEN);
        trade.setPrice(95_000.0);
        trade.setQuantity(0.1);
        trade.setNotional(9_500.0);
        trade.setFee(4.75);
        trade.setFeeRole(FeeRole.TAKER);
        trade.setRealizedPnl(0.0);
        trade.setCreatedAt(createdAt);
        assertThat(EngineMapper.toTradeDto(trade).feeRole()).isEqualTo(FeeRole.TAKER);

        LedgerEntryEntity ledger = new LedgerEntryEntity();
        ledger.setId("l1");
        ledger.setType(LedgerType.INITIAL_SEED);
        ledger.setAmount(10_000.0);
        ledger.setBalanceAfter(10_000.0);
        ledger.setCreatedAt(createdAt);
        assertThat(EngineMapper.toLedgerDto(ledger).symbol()).isNull();

        FundingPaymentEntity funding = new FundingPaymentEntity();
        funding.setId("f1");
        funding.setSymbol(SymbolCode.BTCUSDT);
        funding.setPositionSide(PositionSide.LONG);
        funding.setMarginMode(MarginMode.CROSS);
        funding.setQuantity(0.1);
        funding.setMarkPrice(95_000.0);
        funding.setFundingRate(0.0001);
        funding.setAmount(-0.95);
        funding.setIsolatedMarginDelta(0.0);
        funding.setFundingTime(createdAt);
        funding.setCreatedAt(createdAt);
        assertThat(EngineMapper.toFundingPaymentDto(funding).fundingTime()).isEqualTo(createdAt);
    }

    @Test
    void validatesCreateOrderAndUpdatePreferenceRequestConstraintsAndOmitsHelperGettersFromJson() throws Exception {
        try (ValidatorFactory factory = Validation.buildDefaultValidatorFactory()) {
            Validator validator = factory.getValidator();

            // CreateOrderRequest rejects non-entry order types
            for (OrderType nonEntryType : List.of(OrderType.TAKE_PROFIT_MARKET, OrderType.STOP_MARKET)) {
                OrderDtos.CreateOrderRequest req = new OrderDtos.CreateOrderRequest(
                        SymbolCode.BTCUSDT, OrderSide.BUY, nonEntryType,
                        MarginMode.ISOLATED, 10, 0.1, 95_000.0, false, null, null);
                Set<ConstraintViolation<OrderDtos.CreateOrderRequest>> violations = validator.validate(req);
                assertThat(violations)
                        .extracting(ConstraintViolation::getMessage)
                        .contains("주문 유형은 MARKET 또는 LIMIT이어야 합니다.");
            }

            // CreateOrderRequest requires price when type == LIMIT
            OrderDtos.CreateOrderRequest limitMissingPrice = new OrderDtos.CreateOrderRequest(
                    SymbolCode.BTCUSDT, OrderSide.BUY, OrderType.LIMIT,
                    MarginMode.ISOLATED, 10, 0.1, null, false, null, null);
            assertThat(validator.validate(limitMissingPrice))
                    .extracting(ConstraintViolation::getMessage)
                    .containsExactly("지정가 주문에는 주문 가격(price)이 필수입니다.");

            // CreateOrderRequest allows MARKET without price and LIMIT with positive price
            OrderDtos.CreateOrderRequest validMarket = new OrderDtos.CreateOrderRequest(
                    SymbolCode.BTCUSDT, OrderSide.BUY, OrderType.MARKET,
                    MarginMode.ISOLATED, 10, 0.1, null, false, null, null);
            OrderDtos.CreateOrderRequest validLimit = new OrderDtos.CreateOrderRequest(
                    SymbolCode.BTCUSDT, OrderSide.BUY, OrderType.LIMIT,
                    MarginMode.ISOLATED, 10, 0.1, 95_000.0, false, null, null);
            assertThat(validator.validate(validMarket)).isEmpty();
            assertThat(validator.validate(validLimit)).isEmpty();

            // UpdatePreferenceRequest requires leverage or marginMode
            AccountDtos.UpdatePreferenceRequest emptyPref = new AccountDtos.UpdatePreferenceRequest(
                    SymbolCode.BTCUSDT, null, null);
            assertThat(validator.validate(emptyPref))
                    .extracting(ConstraintViolation::getMessage)
                    .containsExactly("변경할 레버리지 또는 마진 모드를 입력해 주세요.");

            assertThat(validator.validate(new AccountDtos.UpdatePreferenceRequest(
                    SymbolCode.BTCUSDT, 20, null))).isEmpty();
            assertThat(validator.validate(new AccountDtos.UpdatePreferenceRequest(
                    SymbolCode.BTCUSDT, null, MarginMode.CROSS))).isEmpty();

            // @JsonIgnore prevents @AssertTrue helper getters from leaking into JSON
            JsonNode orderReqJson = objectMapper.readTree(objectMapper.writeValueAsString(validLimit));
            assertThat(orderReqJson.has("entryOrderTypeValid")).isFalse();
            assertThat(orderReqJson.has("limitPriceValid")).isFalse();

            JsonNode prefReqJson = objectMapper.readTree(objectMapper.writeValueAsString(
                    new AccountDtos.UpdatePreferenceRequest(SymbolCode.BTCUSDT, 20, MarginMode.ISOLATED)));
            assertThat(prefReqJson.has("atLeastOneFieldPresent")).isFalse();
        }
    }
}
