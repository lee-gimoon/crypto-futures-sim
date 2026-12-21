package com.cryptofuturessim.ws;

import static org.assertj.core.api.Assertions.assertThat;

import com.cryptofuturessim.auth.JwtService;
import com.cryptofuturessim.domain.entity.UserEntity;
import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.OrderSide;
import com.cryptofuturessim.domain.enums.OrderType;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.repository.FundingPaymentRepository;
import com.cryptofuturessim.domain.repository.LedgerEntryRepository;
import com.cryptofuturessim.domain.repository.OrderRepository;
import com.cryptofuturessim.domain.repository.PositionRepository;
import com.cryptofuturessim.domain.repository.TradeRepository;
import com.cryptofuturessim.domain.repository.UserRepository;
import com.cryptofuturessim.domain.repository.UserSymbolPreferenceRepository;
import com.cryptofuturessim.dto.OrderDtos;
import com.cryptofuturessim.engine.FundingMonitor;
import com.cryptofuturessim.engine.LiquidationMonitor;
import com.cryptofuturessim.engine.TradingEngineService;
import com.cryptofuturessim.market.MarketHub;
import com.cryptofuturessim.math.TradingConstants;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.HttpHeaders;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketHttpHeaders;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.client.standard.StandardWebSocketClient;
import org.springframework.web.socket.handler.TextWebSocketHandler;

@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:wstest;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
                "app.port=8080",
                "JWT_SECRET=0123456789abcdef",
                "MARKET_MODE=mock",
                "MOCK_AUTO_TICK=false",
                "ENABLE_TEST_CONTROLS=true",
                "APP_ENV=test"
        }
)
class WebSocketIntegrationTest {

    @LocalServerPort
    private int port;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private JwtService jwtService;

    @Autowired
    private MarketHub marketHub;

    @Autowired
    private TradingEngineService tradingEngineService;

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

        marketHub.setPrice(SymbolCode.BTCUSDT, 95_000.0);
        marketHub.setPrice(SymbolCode.ETHUSDT, 3_400.0);
        marketHub.setPrice(SymbolCode.SOLUSDT, 210.0);
        marketHub.resetFundingRates(0.0001);
        liquidationMonitor.waitForPending();
        fundingMonitor.waitForPending();
    }

    @Test
    void unauthenticatedConnectReceivesInitialMarketSnapshot() throws Exception {
        TestWsClient client = connect(new WebSocketHttpHeaders());
        try {
            JsonNode snapshot = client.awaitMessage(msg -> "MARKET_SNAPSHOT".equals(msg.path("type").asText()), 5);
            assertThat(snapshot).isNotNull();
            assertThat(snapshot.path("feedSource").asText()).isEqualTo("SIMULATED_FALLBACK");
            assertThat(snapshot.path("tickers")).hasSize(3);
            assertThat(snapshot.path("orderbook").path("symbol").asText()).isEqualTo("BTCUSDT");
            assertThat(snapshot.path("orderbook").path("bids")).hasSize(20);
            assertThat(snapshot.path("orderbook").path("asks")).hasSize(20);
            assertThat(snapshot.path("recentTrades")).hasSize(50);
            assertThat(client.transportErrors).isEmpty();
        } finally {
            client.close();
        }
    }

    @Test
    void pingReturnsPongAndMalformedMessagesAreIgnoredWithoutClosing() throws Exception {
        TestWsClient client = connect(new WebSocketHttpHeaders());
        try {
            assertThat(client.awaitMessage(msg -> "MARKET_SNAPSHOT".equals(msg.path("type").asText()), 5)).isNotNull();

            long before = System.currentTimeMillis();
            client.send("{\"type\":\"PING\"}");
            JsonNode pong = client.awaitMessage(msg -> "PONG".equals(msg.path("type").asText()), 5);
            assertThat(pong).isNotNull();
            assertThat(pong.path("ts").asLong()).isGreaterThanOrEqualTo(before);

            client.send("{not valid json");
            client.send("{\"type\":\"UNKNOWN_TYPE\"}");
            client.send("{\"type\":\"SUBSCRIBE_MARKET\",\"symbol\":\"INVALID\",\"interval\":\"1h\"}");
            client.send("{\"type\":\"SUBSCRIBE_MARKET\",\"symbol\":\"ETHUSDT\"}");

            client.send("{\"type\":\"PING\"}");
            JsonNode pongAfterMalformed = client.awaitMessage(msg -> "PONG".equals(msg.path("type").asText()), 5);
            assertThat(pongAfterMalformed).isNotNull();
            assertThat(client.session.isOpen()).isTrue();
            assertThat(client.transportErrors).isEmpty();
        } finally {
            client.close();
        }
    }

    @Test
    void subscribeMarketUpdatesFiltersAndDeliversMatchingUpdatesOnly() throws Exception {
        TestWsClient client = connect(new WebSocketHttpHeaders());
        try {
            assertThat(client.awaitMessage(msg -> "MARKET_SNAPSHOT".equals(msg.path("type").asText()), 5)).isNotNull();

            client.send("{\"type\":\"SUBSCRIBE_MARKET\",\"symbol\":\"ETHUSDT\",\"interval\":\"1h\"}");
            JsonNode ethSnapshot = client.awaitMessage(
                    msg -> "MARKET_SNAPSHOT".equals(msg.path("type").asText())
                            && "ETHUSDT".equals(msg.path("orderbook").path("symbol").asText()),
                    5
            );
            assertThat(ethSnapshot).isNotNull();
            assertThat(ethSnapshot.path("orderbook").path("symbol").asText()).isEqualTo("ETHUSDT");

            client.clearMessages();
            marketHub.setPrice(SymbolCode.SOLUSDT, 215.0);
            marketHub.setPrice(SymbolCode.ETHUSDT, 3_450.0);

            JsonNode tickers = client.awaitMessage(
                    msg -> "TICKERS_UPDATE".equals(msg.path("type").asText()), 5);
            JsonNode ethBook = client.awaitMessage(
                    msg -> "ORDERBOOK_UPDATE".equals(msg.path("type").asText())
                            && "ETHUSDT".equals(msg.path("orderbook").path("symbol").asText()), 5);
            JsonNode ethTrade = client.awaitMessage(
                    msg -> "AGG_TRADE".equals(msg.path("type").asText())
                            && "ETHUSDT".equals(msg.path("trade").path("symbol").asText()), 5);
            JsonNode ethKline = client.awaitMessage(
                    msg -> "KLINE_UPDATE".equals(msg.path("type").asText())
                            && "ETHUSDT".equals(msg.path("symbol").asText())
                            && "1h".equals(msg.path("interval").asText()), 5);

            assertThat(tickers).isNotNull();
            assertThat(ethBook).isNotNull();
            assertThat(ethTrade).isNotNull();
            assertThat(ethKline).isNotNull();

            // Send PING as barrier so all preceding SOLUSDT broadcasts have been flushed
            client.send("{\"type\":\"PING\"}");
            assertThat(client.awaitMessage(msg -> "PONG".equals(msg.path("type").asText()), 5)).isNotNull();

            assertThat(client.allReceived).noneMatch(msg ->
                    ("ORDERBOOK_UPDATE".equals(msg.path("type").asText())
                            && "SOLUSDT".equals(msg.path("orderbook").path("symbol").asText()))
                            || ("AGG_TRADE".equals(msg.path("type").asText())
                            && "SOLUSDT".equals(msg.path("trade").path("symbol").asText()))
                            || ("KLINE_UPDATE".equals(msg.path("type").asText())
                            && "SOLUSDT".equals(msg.path("symbol").asText()))
            );
            assertThat(client.allReceived).noneMatch(msg ->
                    "KLINE_UPDATE".equals(msg.path("type").asText())
                            && !"1h".equals(msg.path("interval").asText())
            );
        } finally {
            client.close();
        }
    }

    @Test
    void cookieAndBearerAuthDeliverAccountUpdateAndEngineEvents() throws Exception {
        UserEntity user = createUser("ws-cookie@test.com", "WsCookieUser");
        String token = jwtService.sign(user.getId());

        WebSocketHttpHeaders cookieHeaders = new WebSocketHttpHeaders();
        cookieHeaders.add(HttpHeaders.COOKIE, JwtService.AUTH_COOKIE_NAME + "=" + token);
        TestWsClient cookieClient = connect(cookieHeaders);

        WebSocketHttpHeaders bearerHeaders = new WebSocketHttpHeaders();
        bearerHeaders.setBearerAuth(token);
        TestWsClient bearerClient = connect(bearerHeaders);

        try {
            JsonNode cookieInitialAccount = cookieClient.awaitMessage(
                    msg -> "ACCOUNT_UPDATE".equals(msg.path("type").asText()), 5);
            JsonNode bearerInitialAccount = bearerClient.awaitMessage(
                    msg -> "ACCOUNT_UPDATE".equals(msg.path("type").asText()), 5);
            assertThat(cookieInitialAccount).isNotNull();
            assertThat(cookieInitialAccount.path("account").path("walletBalance").asDouble())
                    .isEqualTo(TradingConstants.INITIAL_BALANCE_USDT);
            assertThat(bearerInitialAccount).isNotNull();
            assertThat(bearerInitialAccount.path("account").path("walletBalance").asDouble())
                    .isEqualTo(TradingConstants.INITIAL_BALANCE_USDT);

            // Market open order -> ACCOUNT_UPDATE + USER_EVENT(ORDER_FILLED) without pnl field
            tradingEngineService.placeOrder(user.getId(), new OrderDtos.CreateOrderRequest(
                    SymbolCode.BTCUSDT,
                    OrderSide.BUY,
                    OrderType.MARKET,
                    MarginMode.ISOLATED,
                    10,
                    0.01,
                    null,
                    false,
                    null,
                    null
            ));

            JsonNode orderAccountUpdate = cookieClient.awaitMessage(
                    msg -> "ACCOUNT_UPDATE".equals(msg.path("type").asText())
                            && msg.path("positions").size() == 1,
                    5
            );
            JsonNode orderEvent = cookieClient.awaitMessage(
                    msg -> "USER_EVENT".equals(msg.path("type").asText())
                            && "ORDER_FILLED".equals(msg.path("eventType").asText()),
                    5
            );
            assertThat(orderAccountUpdate).isNotNull();
            assertThat(orderEvent).isNotNull();
            assertThat(orderEvent.path("symbol").asText()).isEqualTo("BTCUSDT");
            assertThat(orderEvent.has("pnl")).isFalse();
            assertThat(orderEvent.path("ts").asLong()).isGreaterThan(0L);

            // Verify FundingMonitor notifier wiring delivers USER_EVENT(FUNDING_SETTLED)
            fundingMonitor.settleFundingNow(new FundingMonitor.SettleFundingNowOptions(
                    SymbolCode.BTCUSDT, 0.0005, 95_000.0, System.currentTimeMillis()
            ));
            JsonNode fundingEvent = cookieClient.awaitMessage(
                    msg -> "USER_EVENT".equals(msg.path("type").asText())
                            && "FUNDING_SETTLED".equals(msg.path("eventType").asText()),
                    5
            );
            assertThat(fundingEvent).isNotNull();

            // Verify LiquidationMonitor notifier wiring delivers USER_EVENT(ORDER_FILLED) for resting LIMIT fill
            tradingEngineService.placeOrder(user.getId(), new OrderDtos.CreateOrderRequest(
                    SymbolCode.BTCUSDT,
                    OrderSide.BUY,
                    OrderType.LIMIT,
                    MarginMode.ISOLATED,
                    10,
                    0.01,
                    94_000.0,
                    false,
                    null,
                    null
            ));
            marketHub.setPrice(SymbolCode.BTCUSDT, 93_900.0);
            liquidationMonitor.waitForPending();

            JsonNode limitFillEvent = cookieClient.awaitMessage(
                    msg -> "USER_EVENT".equals(msg.path("type").asText())
                            && "ORDER_FILLED".equals(msg.path("eventType").asText())
                            && msg.path("message").asText().contains("Maker"),
                    5
            );
            assertThat(limitFillEvent).isNotNull();
            assertThat(cookieClient.transportErrors).isEmpty();
            assertThat(bearerClient.transportErrors).isEmpty();
        } finally {
            cookieClient.close();
            bearerClient.close();
        }
    }

    @Test
    void concurrentTicksAndOrdersDoNotBreakWebSocketSession() throws Exception {
        UserEntity user = createUser("ws-burst@test.com", "WsBurstUser");
        String token = jwtService.sign(user.getId());

        WebSocketHttpHeaders headers = new WebSocketHttpHeaders();
        headers.add(HttpHeaders.COOKIE, JwtService.AUTH_COOKIE_NAME + "=" + token);
        TestWsClient client = connect(headers);

        try {
            assertThat(client.awaitMessage(msg -> "MARKET_SNAPSHOT".equals(msg.path("type").asText()), 5)).isNotNull();
            assertThat(client.awaitMessage(msg -> "ACCOUNT_UPDATE".equals(msg.path("type").asText()), 5)).isNotNull();

            ExecutorService pool = Executors.newFixedThreadPool(4);
            CountDownLatch startLatch = new CountDownLatch(1);
            List<Future<?>> futures = new ArrayList<>();
            List<Throwable> serverSideErrors = Collections.synchronizedList(new ArrayList<>());

            futures.add(pool.submit(() -> {
                awaitQuietly(startLatch);
                try {
                    for (int i = 0; i < 20; i++) {
                        marketHub.setPrice(SymbolCode.BTCUSDT, 95_000.0 + (i % 5) * 10.0);
                    }
                } catch (Throwable t) {
                    serverSideErrors.add(t);
                }
            }));

            for (int i = 0; i < 5; i++) {
                futures.add(pool.submit(() -> {
                    awaitQuietly(startLatch);
                    try {
                        tradingEngineService.placeOrder(user.getId(), new OrderDtos.CreateOrderRequest(
                                SymbolCode.BTCUSDT,
                                OrderSide.BUY,
                                OrderType.MARKET,
                                MarginMode.CROSS,
                                10,
                                0.002,
                                null,
                                false,
                                null,
                                null
                        ));
                    } catch (Throwable t) {
                        serverSideErrors.add(t);
                    }
                }));
            }

            startLatch.countDown();
            for (Future<?> f : futures) {
                f.get(15, TimeUnit.SECONDS);
            }
            pool.shutdown();
            liquidationMonitor.waitForPending();

            assertThat(serverSideErrors).isEmpty();

            int filledEvents = 0;
            long deadline = System.currentTimeMillis() + 5_000;
            while (filledEvents < 5 && System.currentTimeMillis() < deadline) {
                JsonNode msg = client.queue.poll(deadline - System.currentTimeMillis(), TimeUnit.MILLISECONDS);
                if (msg == null) {
                    break;
                }
                if ("USER_EVENT".equals(msg.path("type").asText())
                        && "ORDER_FILLED".equals(msg.path("eventType").asText())) {
                    filledEvents++;
                }
            }
            assertThat(filledEvents).isEqualTo(5);

            client.send("{\"type\":\"PING\"}");
            JsonNode pong = client.awaitMessage(msg -> "PONG".equals(msg.path("type").asText()), 5);
            assertThat(pong).isNotNull();
            assertThat(client.session.isOpen()).isTrue();
            assertThat(client.transportErrors).isEmpty();
        } finally {
            client.close();
        }
    }

    private UserEntity createUser(String email, String nickname) {
        UserEntity user = new UserEntity();
        user.setId(UUID.randomUUID().toString());
        user.setEmail(email);
        user.setPasswordHash("unused-hash");
        user.setNickname(nickname);
        user.setWalletBalance(TradingConstants.INITIAL_BALANCE_USDT);
        user.setInitialBalance(TradingConstants.INITIAL_BALANCE_USDT);
        user.setResetCount(0);
        user.setCreatedAt(Instant.now());
        user.setUpdatedAt(Instant.now());
        return userRepository.saveAndFlush(user);
    }

    private TestWsClient connect(WebSocketHttpHeaders headers) throws Exception {
        BlockingQueue<JsonNode> queue = new LinkedBlockingQueue<>();
        List<JsonNode> allReceived = new CopyOnWriteArrayList<>();
        List<Throwable> transportErrors = new CopyOnWriteArrayList<>();
        StandardWebSocketClient wsClient = new StandardWebSocketClient();

        CompletableFuture<WebSocketSession> future = wsClient.execute(
                new TextWebSocketHandler() {
                    @Override
                    protected void handleTextMessage(WebSocketSession session, TextMessage message) throws Exception {
                        JsonNode node = objectMapper.readTree(message.getPayload());
                        allReceived.add(node);
                        queue.offer(node);
                    }

                    @Override
                    public void handleTransportError(WebSocketSession session, Throwable exception) {
                        transportErrors.add(exception);
                    }

                    @Override
                    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
                        // no-op
                    }
                },
                headers,
                URI.create("ws://localhost:" + port + "/ws")
        );
        WebSocketSession session = future.get(5, TimeUnit.SECONDS);
        return new TestWsClient(session, queue, allReceived, transportErrors);
    }

    private static void awaitQuietly(CountDownLatch latch) {
        try {
            latch.await(5, TimeUnit.SECONDS);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        }
    }

    private static final class TestWsClient {
        final WebSocketSession session;
        final BlockingQueue<JsonNode> queue;
        final List<JsonNode> allReceived;
        final List<Throwable> transportErrors;

        TestWsClient(
                WebSocketSession session,
                BlockingQueue<JsonNode> queue,
                List<JsonNode> allReceived,
                List<Throwable> transportErrors
        ) {
            this.session = session;
            this.queue = queue;
            this.allReceived = allReceived;
            this.transportErrors = transportErrors;
        }

        void send(String text) throws Exception {
            session.sendMessage(new TextMessage(text));
        }

        void clearMessages() {
            queue.clear();
            allReceived.clear();
        }

        JsonNode awaitMessage(Predicate<JsonNode> predicate, long timeoutSeconds) throws InterruptedException {
            long deadline = System.currentTimeMillis() + TimeUnit.SECONDS.toMillis(timeoutSeconds);
            while (System.currentTimeMillis() < deadline) {
                long remaining = deadline - System.currentTimeMillis();
                if (remaining <= 0) {
                    break;
                }
                JsonNode msg = queue.poll(remaining, TimeUnit.MILLISECONDS);
                if (msg != null && predicate.test(msg)) {
                    return msg;
                }
            }
            return null;
        }

        void close() throws Exception {
            if (session.isOpen()) {
                session.close();
            }
        }
    }
}
