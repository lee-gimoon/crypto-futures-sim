package com.cryptofuturessim.market;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.hasSize;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.cryptofuturessim.controller.HealthController;
import com.cryptofuturessim.domain.enums.FeedSource;
import com.cryptofuturessim.domain.enums.KlineInterval;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.dto.MarketDtos.CandleDto;
import com.cryptofuturessim.dto.MarketDtos.MarketTickerDto;
import com.cryptofuturessim.dto.MarketDtos.MarketTradeDto;
import com.cryptofuturessim.dto.MarketDtos.OrderBookDto;
import com.cryptofuturessim.market.MarketEvents.MarketFundingEvent;
import com.cryptofuturessim.market.MarketEvents.MarketHubStatusChangeEvent;
import com.cryptofuturessim.market.MarketEvents.MarketKlineEvent;
import com.cryptofuturessim.market.MarketEvents.MarketTickEvent;
import com.cryptofuturessim.math.FuturesMath;
import com.cryptofuturessim.math.TradingConstants;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:marketfeedtest;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "JWT_SECRET=valid-test-secret-0123456789abcdef",
        "MARKET_MODE=mock",
        "MOCK_AUTO_TICK=false"
})
@AutoConfigureMockMvc
class MarketFeedTest {

    @Autowired
    private MockMvc mockMvc;

    private final ObjectMapper objectMapper = new ObjectMapper();

    @Test
    void mockModeInitializesDataEmitsEventsAndSupportsDeterministicMutators() {
        MarketHub hub = new MarketHub(
                MarketMode.MOCK,
                new MockMarketFeed.Options(1000L, false, Map.of(), 42L),
                BinanceFeed.Options.defaults(),
                null
        );
        try {
            hub.start();

            assertThat(hub.getMode()).isEqualTo(MarketMode.MOCK);
            assertThat(hub.getFeedSource()).isEqualTo(FeedSource.SIMULATED_FALLBACK);
            assertThat(hub.isReadyForTrading()).isTrue();
            assertThat(hub.isLiquidationMonitoringActive()).isTrue();

            assertThat(hub.getKlines(SymbolCode.BTCUSDT, KlineInterval._15M, 300)).hasSize(300);
            OrderBookDto initialBook = hub.getOrderBook(SymbolCode.BTCUSDT, 20);
            assertThat(initialBook.bids()).hasSize(20);
            assertThat(initialBook.asks()).hasSize(20);
            assertThat(hub.getRecentTrades(SymbolCode.BTCUSDT, 50)).hasSize(50);

            List<MarketTickEvent> ticks = new ArrayList<>();
            List<MarketTickerDto> tickers = new ArrayList<>();
            List<OrderBookDto> books = new ArrayList<>();
            List<MarketTradeDto> trades = new ArrayList<>();
            List<MarketKlineEvent> klines = new ArrayList<>();

            Consumer<MarketTickEvent> tickListener = ticks::add;
            hub.onTick(tickListener);
            hub.onTicker(tickers::add);
            hub.onOrderBook(books::add);
            hub.onTrade(trades::add);
            hub.onKline(klines::add);

            hub.setPrice(SymbolCode.BTCUSDT, 96000.0);

            assertThat(hub.getMarkPrice(SymbolCode.BTCUSDT)).isEqualTo(96000.0);
            assertThat(hub.getTicker(SymbolCode.BTCUSDT).lastPrice()).isEqualTo(96000.0);
            assertThat(hub.getOrderBook(SymbolCode.BTCUSDT, 20).bids().getFirst().getFirst()).isLessThan(96000.0);
            assertThat(hub.getOrderBook(SymbolCode.BTCUSDT, 20).asks().getFirst().getFirst()).isGreaterThan(96000.0);
            assertThat(hub.getRecentTrades(SymbolCode.BTCUSDT, 50).getFirst().price()).isEqualTo(96000.0);
            assertThat(hub.getKlines(SymbolCode.BTCUSDT, KlineInterval._15M, 300).getLast().close()).isEqualTo(96000.0);

            assertThat(ticks).hasSize(1);
            assertThat(ticks.getFirst().markPrice()).isEqualTo(96000.0);
            assertThat(tickers).hasSize(1);
            assertThat(books).hasSize(1);
            assertThat(trades).hasSize(1);
            assertThat(klines).hasSize(KlineInterval.values().length);

            hub.offTick(tickListener);
            hub.setPrice(SymbolCode.BTCUSDT, 96100.0);
            assertThat(ticks).hasSize(1);

            hub.setFundingRate(SymbolCode.BTCUSDT, -0.00025);
            assertThat(hub.getTicker(SymbolCode.BTCUSDT).fundingRate()).isEqualTo(-0.00025);

            hub.resetFundingRates(0.0001);
            assertThat(hub.getAllTickers())
                    .extracting(MarketTickerDto::fundingRate)
                    .containsOnly(0.0001);

            Map<SymbolCode, Double> markPrices = hub.getMarkPrices();
            assertThat(markPrices).containsKeys(SymbolCode.BTCUSDT, SymbolCode.ETHUSDT, SymbolCode.SOLUSDT);
            assertThat(markPrices.get(SymbolCode.BTCUSDT)).isEqualTo(96100.0);
        } finally {
            hub.stop();
        }
    }

    @Test
    void mockMarketFeedHardensInvalidPricesAndAnchorsSimulationDrift() {
        Map<SymbolCode, Double> invalidInitial = new EnumMap<>(SymbolCode.class);
        invalidInitial.put(SymbolCode.BTCUSDT, 0.0);
        invalidInitial.put(SymbolCode.ETHUSDT, -5.0);
        invalidInitial.put(SymbolCode.SOLUSDT, Double.NaN);

        MockMarketFeed mock = new MockMarketFeed(new MockMarketFeed.Options(1000L, false, invalidInitial, 42L));
        assertThat(mock.getTicker(SymbolCode.BTCUSDT).markPrice())
                .isEqualTo(TradingConstants.spec(SymbolCode.BTCUSDT).defaultReferencePrice());
        assertThat(mock.getTicker(SymbolCode.ETHUSDT).markPrice())
                .isEqualTo(TradingConstants.spec(SymbolCode.ETHUSDT).defaultReferencePrice());
        assertThat(mock.getTicker(SymbolCode.SOLUSDT).markPrice())
                .isEqualTo(TradingConstants.spec(SymbolCode.SOLUSDT).defaultReferencePrice());

        MockMarketFeed subTick = new MockMarketFeed(
                new MockMarketFeed.Options(1000L, false, Map.of(SymbolCode.BTCUSDT, 0.01), 42L)
        );
        assertThat(subTick.getTicker(SymbolCode.BTCUSDT).markPrice())
                .isGreaterThanOrEqualTo(TradingConstants.spec(SymbolCode.BTCUSDT).tickSize());

        mock.seedPrices(Map.of(SymbolCode.BTCUSDT, 62000.0, SymbolCode.ETHUSDT, -10.0, SymbolCode.SOLUSDT, 220.0));
        assertThat(mock.getTicker(SymbolCode.BTCUSDT).markPrice()).isEqualTo(62000.0);
        assertThat(mock.getTicker(SymbolCode.ETHUSDT).markPrice())
                .isEqualTo(TradingConstants.spec(SymbolCode.ETHUSDT).defaultReferencePrice());
        assertThat(mock.getTicker(SymbolCode.SOLUSDT).markPrice()).isEqualTo(220.0);

        for (KlineInterval interval : KlineInterval.values()) {
            List<CandleDto> candles = mock.getKlines(SymbolCode.BTCUSDT, interval, 300);
            assertThat(candles).hasSize(300);
            assertThat(candles).allSatisfy(c -> {
                assertThat(c.low()).isGreaterThan(58000.0);
                assertThat(c.high()).isLessThan(65000.0);
            });
        }

        // setPrice updates current price without overwriting 62000 anchor; drift stays bounded
        mock.setPrice(SymbolCode.BTCUSDT, 500000.0);
        mock.stepSimulation();
        double afterOneTick = mock.getTicker(SymbolCode.BTCUSDT).markPrice();
        assertThat(afterOneTick).isGreaterThan(450000.0);
        assertThat(afterOneTick).isLessThan(500000.0);

        assertThatThrownBy(() -> mock.setPrice(SymbolCode.BTCUSDT, 0.0))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Invalid price");
        assertThatThrownBy(() -> mock.setPrice(SymbolCode.BTCUSDT, -1.0))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Invalid price");
        assertThatThrownBy(() -> mock.setPrice(SymbolCode.BTCUSDT, Double.NaN))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Invalid price");
    }

    @Test
    void autoModeFallsBackWithSeededPricesThenRecoversToBinanceLive() throws Exception {
        FakeBinanceTransport transport = new FakeBinanceTransport(62000.0);
        transport.failRest.set(false);
        transport.failMarketWs.set(false);

        BinanceFeed.Options binanceOpts = new BinanceFeed.Options(
                "https://fapi.binance.com",
                BinanceFeed.BINANCE_MARKET_WS_BASE,
                BinanceFeed.BINANCE_PUBLIC_WS_BASE,
                200L,
                200L,
                40L,
                200L
        );
        MarketHub hub = new MarketHub(
                MarketMode.AUTO,
                new MockMarketFeed.Options(1000L, false, Map.of(), 42L),
                binanceOpts,
                transport
        );
        List<MarketHubStatusChangeEvent> statuses = new CopyOnWriteArrayList<>();
        hub.onStatusChange(statuses::add);

        try {
            assertThat(hub.getMode()).isEqualTo(MarketMode.AUTO);
            assertThat(hub.getFeedSource()).isEqualTo(FeedSource.CONNECTING);
            assertThat(hub.isReadyForTrading()).isFalse();
            assertThat(hub.isLiquidationMonitoringActive()).isFalse();

            // First connect succeeds -> BINANCE_LIVE
            hub.start();
            assertThat(hub.getFeedSource()).isEqualTo(FeedSource.BINANCE_LIVE);
            assertThat(hub.isReadyForTrading()).isTrue();
            assertThat(hub.isLiquidationMonitoringActive()).isTrue();
            assertThat(hub.getMarkPrice(SymbolCode.BTCUSDT)).isEqualTo(62000.0);

            // Disconnect live WS and fail immediate reconnect -> SIMULATED_FALLBACK seeded at 62000
            transport.failMarketWs.set(true);
            transport.dropMarketWs("simulated drop");

            waitUntil(() -> hub.getFeedSource() == FeedSource.SIMULATED_FALLBACK, 1500L);
            assertThat(hub.isReadyForTrading()).isTrue();
            assertThat(hub.isLiquidationMonitoringActive()).isFalse();
            assertThat(hub.getMarkPrice(SymbolCode.BTCUSDT)).isEqualTo(62000.0);
            assertThat(hub.getKlines(SymbolCode.BTCUSDT, KlineInterval._1M, 300)).hasSize(300);

            // Restore Binance WS -> scheduled reconnect switches back to BINANCE_LIVE
            transport.failMarketWs.set(false);
            waitUntil(() -> hub.getFeedSource() == FeedSource.BINANCE_LIVE, 2000L);
            assertThat(hub.isReadyForTrading()).isTrue();
            assertThat(hub.isLiquidationMonitoringActive()).isTrue();
            assertThat(statuses)
                    .extracting(MarketHubStatusChangeEvent::feedSource)
                    .contains(FeedSource.BINANCE_LIVE, FeedSource.SIMULATED_FALLBACK);

            // Also verify startup REST failure enters SIMULATED_FALLBACK and /api/health stays ok:true
            transport.failRest.set(true);
            MarketHub startupFailHub = new MarketHub(
                    MarketMode.AUTO,
                    new MockMarketFeed.Options(1000L, false, Map.of(), 42L),
                    binanceOpts,
                    transport
            );
            try {
                startupFailHub.start();
                assertThat(startupFailHub.getFeedSource()).isEqualTo(FeedSource.SIMULATED_FALLBACK);
                assertThat(startupFailHub.isReadyForTrading()).isTrue();
                assertThat(startupFailHub.isLiquidationMonitoringActive()).isFalse();

                MockMvc autoHealthMvc = MockMvcBuilders
                        .standaloneSetup(new HealthController(startupFailHub))
                        .build();
                autoHealthMvc.perform(get("/api/health"))
                        .andExpect(status().isOk())
                        .andExpect(jsonPath("$.ok").value(true))
                        .andExpect(jsonPath("$.feedSource").value("SIMULATED_FALLBACK"));
            } finally {
                startupFailHub.stop();
            }
        } finally {
            hub.stop();
        }
    }

    @Test
    void liveModeReportsDisconnectedReadinessAndHealthOkFalse() throws Exception {
        FakeBinanceTransport transport = new FakeBinanceTransport(62000.0);
        transport.failRest.set(true);

        BinanceFeed.Options binanceOpts = new BinanceFeed.Options(
                "https://fapi.binance.com",
                BinanceFeed.BINANCE_MARKET_WS_BASE,
                BinanceFeed.BINANCE_PUBLIC_WS_BASE,
                200L,
                200L,
                1000L,
                30_000L
        );
        BinanceFeed binanceFeed = new BinanceFeed(binanceOpts, transport, objectMapper);
        MarketHub hub = new MarketHub(MarketMode.LIVE, new MockMarketFeed.Options(1000L, false, Map.of(), 42L), binanceFeed);
        MockMvc liveHealthMvc = MockMvcBuilders
                .standaloneSetup(new HealthController(hub))
                .build();

        try {
            assertThat(hub.getMode()).isEqualTo(MarketMode.LIVE);
            assertThat(hub.getFeedSource()).isEqualTo(FeedSource.CONNECTING);
            assertThat(hub.isReadyForTrading()).isFalse();
            assertThat(hub.isLiquidationMonitoringActive()).isFalse();

            hub.start();
            assertThat(hub.getFeedSource()).isEqualTo(FeedSource.DISCONNECTED);
            assertThat(hub.isReadyForTrading()).isFalse();
            assertThat(hub.isLiquidationMonitoringActive()).isFalse();

            // connected=true without bootstrapped=true must NOT mark live ready
            binanceFeed.emitStatusChange(true, null);
            assertThat(hub.getFeedSource()).isEqualTo(FeedSource.DISCONNECTED);
            assertThat(hub.isReadyForTrading()).isFalse();
            assertThat(hub.isLiquidationMonitoringActive()).isFalse();

            liveHealthMvc.perform(get("/api/health"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.ok").value(false))
                    .andExpect(jsonPath("$.feedSource").value("DISCONNECTED"))
                    .andExpect(jsonPath("$.symbols", contains("BTCUSDT", "ETHUSDT", "SOLUSDT")));

            // Recovering REST + WS transitions to BINANCE_LIVE and ok:true
            transport.failRest.set(false);
            transport.failMarketWs.set(false);
            binanceFeed.start();
            assertThat(hub.getFeedSource()).isEqualTo(FeedSource.BINANCE_LIVE);
            assertThat(hub.isReadyForTrading()).isTrue();
            assertThat(hub.isLiquidationMonitoringActive()).isTrue();

            liveHealthMvc.perform(get("/api/health"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.ok").value(true))
                    .andExpect(jsonPath("$.feedSource").value("BINANCE_LIVE"));

            // Disconnect returns to DISCONNECTED and ok:false
            transport.failMarketWs.set(true);
            transport.dropMarketWs("lost connection");
            waitUntil(() -> hub.getFeedSource() == FeedSource.DISCONNECTED, 1500L);
            assertThat(hub.isReadyForTrading()).isFalse();
            assertThat(hub.isLiquidationMonitoringActive()).isFalse();

            liveHealthMvc.perform(get("/api/health"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.ok").value(false))
                    .andExpect(jsonPath("$.feedSource").value("DISCONNECTED"));
        } finally {
            hub.stop();
        }
    }

    @Test
    void binanceFeedBuildsDualStreamUrlsAndComputesExponentialBackoff() {
        BinanceFeed feed = new BinanceFeed(BinanceFeed.Options.defaults(), null, objectMapper);

        String marketUrl = feed.buildMarketStreamUrl();
        assertThat(marketUrl).startsWith("wss://fstream.binance.com/market/stream?streams=");
        String marketStreamsRaw = marketUrl.substring("wss://fstream.binance.com/market/stream?streams=".length());
        String[] marketStreams = marketStreamsRaw.split("/");
        assertThat(marketStreams).hasSize(27);
        assertThat(marketUrl).doesNotContain("@depth20");
        for (SymbolCode symbol : SymbolCode.values()) {
            String lower = symbol.name().toLowerCase();
            assertThat(marketStreams).contains(
                    lower + "@markPrice@1s",
                    lower + "@miniTicker",
                    lower + "@aggTrade"
            );
            for (KlineInterval interval : KlineInterval.values()) {
                assertThat(marketStreams).contains(lower + "@kline_" + interval.getWireValue());
            }
        }

        String publicUrl = feed.buildPublicDepthStreamUrl();
        assertThat(publicUrl).startsWith("wss://fstream.binance.com/public/stream?streams=");
        String publicStreamsRaw = publicUrl.substring("wss://fstream.binance.com/public/stream?streams=".length());
        String[] publicStreams = publicStreamsRaw.split("/");
        assertThat(publicStreams).containsExactly(
                "btcusdt@depth20@100ms",
                "ethusdt@depth20@100ms",
                "solusdt@depth20@100ms"
        );
        assertThat(publicUrl).doesNotContain("@markPrice");

        assertThat(BinanceFeed.calculateBackoffDelayMs(0, 1000L, 30_000L)).isEqualTo(1000L);
        assertThat(BinanceFeed.calculateBackoffDelayMs(1, 1000L, 30_000L)).isEqualTo(2000L);
        assertThat(BinanceFeed.calculateBackoffDelayMs(2, 1000L, 30_000L)).isEqualTo(4000L);
        assertThat(BinanceFeed.calculateBackoffDelayMs(3, 1000L, 30_000L)).isEqualTo(8000L);
        assertThat(BinanceFeed.calculateBackoffDelayMs(4, 1000L, 30_000L)).isEqualTo(16000L);
        assertThat(BinanceFeed.calculateBackoffDelayMs(5, 1000L, 30_000L)).isEqualTo(30000L);
        assertThat(BinanceFeed.calculateBackoffDelayMs(10, 1000L, 30_000L)).isEqualTo(30000L);
    }

    @Test
    void binanceFeedValidatesWsPayloadsPreservesZeroNegativeValuesAndPreventsFalseLiquidation() {
        BinanceFeed feed = new BinanceFeed(BinanceFeed.Options.defaults(), null, objectMapper);
        List<MarketTickEvent> ticks = new ArrayList<>();
        feed.onTick(ticks::add);

        feed.handleWsMessage("""
                {"stream":"btcusdt@depth20@100ms","data":{"e":"depthUpdate","s":"BTCUSDT","E":1700000000000,"b":[["94990","1.5"]],"a":[["95010","2.0"]]}}
                """);
        assertThat(feed.getOrderBook(SymbolCode.BTCUSDT, 20).bids()).isEqualTo(List.of(List.of(94990.0, 1.5)));

        List<String> invalidJsonValues = List.of("null", "\"\"", "\"   \"", "\"0\"", "0", "\"-50\"", "-1", "false", "true", "[]", "[95000]", "\"abc\"");
        for (String bad : invalidJsonValues) {
            feed.handleWsMessage("""
                    {"stream":"btcusdt@markPrice@1s","data":{"e":"markPriceUpdate","s":"BTCUSDT","p":%s,"P":%s,"r":%s,"T":%s,"E":%s}}
                    """.formatted(bad, bad, bad, bad, bad));
            assertThat(feed.getTicker(SymbolCode.BTCUSDT).markPrice()).isEqualTo(95000.0);
        }
        assertThat(ticks).isEmpty();
        assertThat(FuturesMath.isIsolatedLiquidated(
                SymbolCode.BTCUSDT,
                com.cryptofuturessim.domain.enums.PositionSide.LONG,
                95000.0,
                feed.getTicker(SymbolCode.BTCUSDT).markPrice(),
                0.1,
                950.0
        )).isFalse();

        // Malformed depth must not clobber existing orderbook
        feed.handleWsMessage("""
                {"stream":"btcusdt@depth20@100ms","data":{"e":"depthUpdate","s":"BTCUSDT","E":1700000001000,"b":[["0","1"],[null,"2"]],"a":[["","1"]]}}
                """);
        assertThat(feed.getOrderBook(SymbolCode.BTCUSDT, 20).bids()).isEqualTo(List.of(List.of(94990.0, 1.5)));

        // Legitimate 0 and negative funding rate, 24h changes, and volume
        feed.handleWsMessage("""
                {"stream":"btcusdt@markPrice@1s","data":{"e":"markPriceUpdate","s":"BTCUSDT","p":"95000","P":"95000","r":"0","T":1700003600000,"E":1700000000000}}
                """);
        assertThat(feed.getTicker(SymbolCode.BTCUSDT).fundingRate()).isEqualTo(0.0);

        feed.handleWsMessage("""
                {"stream":"btcusdt@markPrice@1s","data":{"e":"markPriceUpdate","s":"BTCUSDT","p":"95000","P":"95000","r":"-0.00025","T":1700003600000,"E":1700000000000}}
                """);
        assertThat(feed.getTicker(SymbolCode.BTCUSDT).fundingRate()).isEqualTo(-0.00025);

        feed.handleWsMessage("""
                {"stream":"btcusdt@ticker","data":{"e":"24hrTicker","s":"BTCUSDT","c":"94000","o":"95000","p":"-1000","P":"-1.05","h":"95500","l":"93500","v":"0","q":"0","E":1700000000000}}
                """);
        MarketTickerDto ticker = feed.getTicker(SymbolCode.BTCUSDT);
        assertThat(ticker.priceChange24h()).isEqualTo(-1000.0);
        assertThat(ticker.priceChangePercent24h()).isEqualTo(-1.05);
        assertThat(ticker.volume24h()).isEqualTo(0.0);
        assertThat(ticker.quoteVolume24h()).isEqualTo(0.0);

        feed.handleWsMessage("""
                {"stream":"btcusdt@kline_1m","data":{"e":"kline","s":"BTCUSDT","k":{"i":"1m","t":1700000000000,"o":"95000","h":"95100","l":"94900","c":"95050","v":"0"}}}
                """);
        assertThat(feed.getKlines(SymbolCode.BTCUSDT, KlineInterval._1M, 10))
                .containsExactly(new CandleDto(1700000000L, 95000.0, 95100.0, 94900.0, 95050.0, 0.0));
    }

    @Test
    void binanceFeedEmitsFundingEventAndRecoversDepthWsIndependently() throws Exception {
        FakeBinanceTransport transport = new FakeBinanceTransport(62000.0);
        BinanceFeed.Options binanceOpts = new BinanceFeed.Options(
                "https://fapi.binance.com",
                BinanceFeed.BINANCE_MARKET_WS_BASE,
                BinanceFeed.BINANCE_PUBLIC_WS_BASE,
                200L,
                200L,
                40L,
                200L
        );
        BinanceFeed feed = new BinanceFeed(binanceOpts, transport, objectMapper);
        List<MarketFundingEvent> fundingEvents = new CopyOnWriteArrayList<>();
        feed.onFunding(fundingEvents::add);

        try {
            feed.start();
            assertThat(feed.isConnected()).isTrue();
            assertThat(feed.isBootstrapped()).isTrue();
            assertThat(transport.publicConnectCount.get()).isEqualTo(1);

            long prevNextFunding = feed.getTicker(SymbolCode.BTCUSDT).nextFundingTime();
            feed.handleWsMessage("""
                    {"stream":"btcusdt@markPrice@1s","data":{"e":"markPriceUpdate","s":"BTCUSDT","p":"62100","P":"62090","r":"0.0002","T":%d,"E":%d}}
                    """.formatted(prevNextFunding + 28_800_000L, prevNextFunding + 5_000L));
            assertThat(fundingEvents).hasSize(1);
            assertThat(fundingEvents.getFirst().fundingTime()).isEqualTo(prevNextFunding);

            // Drop depth socket only -> primary stays connected and depth reconnects
            transport.dropPublicWs("depth lost");
            assertThat(feed.isConnected()).isTrue();
            waitUntil(() -> transport.publicConnectCount.get() >= 2, 1500L);
            assertThat(feed.isConnected()).isTrue();
        } finally {
            feed.stop();
        }
    }

    @Test
    void marketControllerServesValidQueriesAndRejectsInvalidParamsWith400ValidationError() throws Exception {
        mockMvc.perform(get("/api/market/symbols"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.feedSource").value("SIMULATED_FALLBACK"))
                .andExpect(jsonPath("$.symbols", hasSize(3)))
                .andExpect(jsonPath("$.symbols[0].symbol").value("BTCUSDT"))
                .andExpect(jsonPath("$.symbols[1].symbol").value("ETHUSDT"))
                .andExpect(jsonPath("$.symbols[2].symbol").value("SOLUSDT"));

        mockMvc.perform(get("/api/market/klines")
                        .param("symbol", "BTCUSDT")
                        .param("interval", "15m")
                        .param("limit", "300"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.symbol").value("BTCUSDT"))
                .andExpect(jsonPath("$.interval").value("15m"))
                .andExpect(jsonPath("$.candles", hasSize(300)));

        // Defaults: interval=15m, limit=300
        mockMvc.perform(get("/api/market/klines").param("symbol", "ETHUSDT"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.symbol").value("ETHUSDT"))
                .andExpect(jsonPath("$.interval").value("15m"))
                .andExpect(jsonPath("$.candles", hasSize(300)));

        mockMvc.perform(get("/api/market/orderbook")
                        .param("symbol", "BTCUSDT")
                        .param("limit", "20"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.symbol").value("BTCUSDT"))
                .andExpect(jsonPath("$.bids", hasSize(20)))
                .andExpect(jsonPath("$.asks", hasSize(20)));

        mockMvc.perform(get("/api/market/trades")
                        .param("symbol", "SOLUSDT")
                        .param("limit", "50"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.symbol").value("SOLUSDT"))
                .andExpect(jsonPath("$.trades", hasSize(50)));

        // Invalid queries -> 400 VALIDATION_ERROR
        mockMvc.perform(get("/api/market/klines").param("symbol", "DOGEUSDT"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        mockMvc.perform(get("/api/market/klines"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        mockMvc.perform(get("/api/market/klines")
                        .param("symbol", "BTCUSDT")
                        .param("interval", "2m"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        mockMvc.perform(get("/api/market/klines")
                        .param("symbol", "BTCUSDT")
                        .param("limit", "9"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        mockMvc.perform(get("/api/market/klines")
                        .param("symbol", "BTCUSDT")
                        .param("limit", "501"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        mockMvc.perform(get("/api/market/orderbook")
                        .param("symbol", "BTCUSDT")
                        .param("limit", "4"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        mockMvc.perform(get("/api/market/orderbook")
                        .param("symbol", "BTCUSDT")
                        .param("limit", "51"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        mockMvc.perform(get("/api/market/trades")
                        .param("symbol", "BTCUSDT")
                        .param("limit", "0"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        mockMvc.perform(get("/api/market/trades")
                        .param("symbol", "BTCUSDT")
                        .param("limit", "101"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));

        mockMvc.perform(get("/api/market/trades")
                        .param("symbol", "BTCUSDT")
                        .param("limit", "abc"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error.code").value("VALIDATION_ERROR"));
    }

    @Test
    void binanceFeedHandshakeTimeoutIgnoresLateOnOpenAndClosesSocketHandles() {
        FakeBinanceTransport restHelper = new FakeBinanceTransport(62000.0);
        AtomicBoolean marketWsClosed = new AtomicBoolean(false);
        AtomicInteger publicConnectCount = new AtomicInteger(0);
        AtomicReference<BinanceFeed.WsCallbacks> capturedMarketCallbacks = new AtomicReference<>();

        BinanceFeed.BinanceTransport hangingTransport = new BinanceFeed.BinanceTransport() {
            @Override
            public String get(String url, long timeoutMs, AtomicBoolean cancelled) throws Exception {
                return restHelper.get(url, timeoutMs, cancelled);
            }

            @Override
            public BinanceFeed.WsHandle connectWebSocket(
                    String url, long connectTimeoutMs, BinanceFeed.WsCallbacks callbacks
            ) {
                if (url.contains("/public/stream")) {
                    publicConnectCount.incrementAndGet();
                    return () -> {};
                }
                capturedMarketCallbacks.set(callbacks);
                return () -> marketWsClosed.set(true);
            }
        };

        BinanceFeed.Options opts = new BinanceFeed.Options(
                "https://fapi.binance.com",
                BinanceFeed.BINANCE_MARKET_WS_BASE,
                BinanceFeed.BINANCE_PUBLIC_WS_BASE,
                200L,
                60L,
                60_000L,
                60_000L
        );
        BinanceFeed feed = new BinanceFeed(opts, hangingTransport, objectMapper);
        List<MarketEvents.FeedStatusChangeEvent> statuses = new CopyOnWriteArrayList<>();
        feed.onStatusChange(statuses::add);

        try {
            assertThatThrownBy(feed::start)
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("timeout");

            assertThat(marketWsClosed.get()).isTrue();
            assertThat(feed.isConnected()).isFalse();
            assertThat(publicConnectCount.get()).isZero();
            assertThat(statuses)
                    .noneMatch(MarketEvents.FeedStatusChangeEvent::connected);

            // Simulate a late onOpen firing right after timeout teardown
            assertThat(capturedMarketCallbacks.get()).isNotNull();
            capturedMarketCallbacks.get().onOpen();

            assertThat(feed.isConnected()).isFalse();
            assertThat(publicConnectCount.get()).isZero();
            assertThat(statuses)
                    .noneMatch(MarketEvents.FeedStatusChangeEvent::connected);
        } finally {
            feed.stop();
        }
    }

    @Test
    void marketHubStartStopStartDoesNotDuplicateListeners() {
        MarketHub hub = new MarketHub(
                MarketMode.MOCK,
                new MockMarketFeed.Options(1000L, false, Map.of(), 42L),
                BinanceFeed.Options.defaults(),
                null
        );
        try {
            hub.start();
            hub.stop();
            hub.start();

            AtomicInteger tickCount = new AtomicInteger();
            AtomicInteger tickerCount = new AtomicInteger();
            hub.onTick(e -> tickCount.incrementAndGet());
            hub.onTicker(e -> tickerCount.incrementAndGet());

            hub.setPrice(SymbolCode.BTCUSDT, 96000.0);
            assertThat(tickCount.get()).isEqualTo(1);
            assertThat(tickerCount.get()).isEqualTo(1);
        } finally {
            hub.stop();
        }
    }

    private static BinanceFeed.Options fastOptions(long staleTimeoutMs) {
        return new BinanceFeed.Options(
                "https://fapi.binance.com",
                BinanceFeed.BINANCE_MARKET_WS_BASE,
                BinanceFeed.BINANCE_PUBLIC_WS_BASE,
                200L,
                200L,
                200L,
                400L,
                staleTimeoutMs
        );
    }

    private static void sendMark(FakeBinanceTransport transport, SymbolCode symbol, String extra) {
        BinanceFeed.WsCallbacks cb = transport.activeMarketCallbacks.get();
        if (cb != null) {
            cb.onMessage("""
                    {"stream":"%s@markPrice@1s","data":{"e":"markPriceUpdate","s":"%s","p":"62000","E":%d%s}}
                    """.formatted(symbol.name().toLowerCase(), symbol, System.currentTimeMillis(), extra));
        }
    }

    @Test
    void silentMarketStreamIsDroppedAndPricesResyncOnReconnect() throws Exception {
        FakeBinanceTransport transport = new FakeBinanceTransport(62000.0);
        MarketHub hub = new MarketHub(
                MarketMode.LIVE, new MockMarketFeed.Options(1000L, false, Map.of(), 42L), fastOptions(400L), transport
        );
        List<MarketHubStatusChangeEvent> disconnects = new CopyOnWriteArrayList<>();
        hub.onStatusChange(ev -> {
            if (ev.feedSource() == FeedSource.DISCONNECTED) {
                disconnects.add(ev);
            }
        });
        try {
            hub.start();
            for (int i = 0; i < 18; i++) {
                for (SymbolCode symbol : SymbolCode.values()) {
                    sendMark(transport, symbol, "");
                }
                Thread.sleep(50L);
            }
            assertThat(disconnects).isEmpty();
            assertThat(hub.isReadyForTrading()).isTrue();

            // BTC goes silent while the socket stays open and other symbols keep updating
            transport.btcPrice = 58000.0;
            long deadline = System.currentTimeMillis() + 2000L;
            while (disconnects.isEmpty() && System.currentTimeMillis() < deadline) {
                sendMark(transport, SymbolCode.ETHUSDT, "");
                sendMark(transport, SymbolCode.SOLUSDT, "");
                Thread.sleep(20L);
            }
            assertThat(disconnects).hasSize(1);
            assertThat(disconnects.getFirst().reason()).contains("BTCUSDT");
            assertThat(hub.isReadyForTrading()).isFalse();
            assertThat(hub.isLiquidationMonitoringActive()).isFalse();

            waitUntil(() -> hub.getFeedSource() == FeedSource.BINANCE_LIVE, 2000L);
            assertThat(hub.getMarkPrice(SymbolCode.BTCUSDT)).isEqualTo(58000.0);
        } finally {
            hub.stop();
        }
    }

    @Test
    void silentDepthStreamReconnectsOnlyTheDepthSocket() throws Exception {
        FakeBinanceTransport transport = new FakeBinanceTransport(62000.0);
        BinanceFeed feed = new BinanceFeed(fastOptions(300L), transport, objectMapper);
        List<MarketEvents.FeedStatusChangeEvent> statuses = new CopyOnWriteArrayList<>();
        feed.onStatusChange(statuses::add);
        try {
            feed.start();
            long deadline = System.currentTimeMillis() + 3000L;
            while (transport.publicConnectCount.get() < 2 && System.currentTimeMillis() < deadline) {
                for (SymbolCode symbol : SymbolCode.values()) {
                    sendMark(transport, symbol, "");
                }
                Thread.sleep(20L);
            }
            assertThat(transport.publicConnectCount.get()).isEqualTo(2);
            assertThat(statuses).allMatch(MarketEvents.FeedStatusChangeEvent::connected);
        } finally {
            feed.stop();
        }
    }

    @Test
    void reconnectReplacesCandlesAndStillEmitsFundingThatRolledOverOffline() throws Exception {
        FakeBinanceTransport transport = new FakeBinanceTransport(62000.0);
        long fundingTime = System.currentTimeMillis() + 100L;
        long nextSlot = fundingTime + 28_800_000L;
        transport.nextFundingOverride = fundingTime;
        transport.fundingRate = "0.002";
        transport.candleTimeMs = 1_700_000_000_000L;
        BinanceFeed feed = new BinanceFeed(fastOptions(10_000L), transport, objectMapper);
        List<MarketFundingEvent> fundingEvents = new CopyOnWriteArrayList<>();
        feed.onFunding(fundingEvents::add);
        try {
            feed.start();
            assertThat(feed.getKlines(SymbolCode.BTCUSDT, KlineInterval._5M, 300)).hasSize(1);

            transport.nextFundingOverride = nextSlot;
            transport.fundingRate = "0.0001";
            transport.candleTimeMs = 1_700_003_600_000L;
            transport.failingKlineInterval = "5m";
            transport.dropMarketWs("gap");
            assertThat(feed.isConnected()).isFalse();
            waitUntil(feed::isConnected, 2000L);

            assertThat(feed.getKlines(SymbolCode.BTCUSDT, KlineInterval._1M, 300))
                    .extracting(CandleDto::time)
                    .containsExactly(1_700_003_600L);
            assertThat(feed.getKlines(SymbolCode.BTCUSDT, KlineInterval._5M, 300)).isEmpty();

            String rolled = ",\"r\":\"0.0001\",\"T\":" + nextSlot;
            sendMark(transport, SymbolCode.BTCUSDT, rolled);
            sendMark(transport, SymbolCode.BTCUSDT, rolled);
            assertThat(fundingEvents).hasSize(1);
            assertThat(fundingEvents.getFirst().fundingTime()).isEqualTo(fundingTime);
            assertThat(fundingEvents.getFirst().fundingRate()).isEqualTo(0.002);
        } finally {
            feed.stop();
        }
    }

    private static void waitUntil(java.util.function.BooleanSupplier condition, long timeoutMs)
            throws InterruptedException {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (!condition.getAsBoolean()) {
            if (System.currentTimeMillis() > deadline) {
                throw new AssertionError("Timed out waiting for condition after " + timeoutMs + "ms");
            }
            Thread.sleep(10L);
        }
    }

    private static final class FakeBinanceTransport implements BinanceFeed.BinanceTransport {

        final AtomicBoolean failRest = new AtomicBoolean(false);
        final AtomicBoolean failMarketWs = new AtomicBoolean(false);
        final AtomicBoolean failPublicWs = new AtomicBoolean(false);
        final AtomicInteger publicConnectCount = new AtomicInteger();
        final AtomicReference<BinanceFeed.WsCallbacks> activeMarketCallbacks = new AtomicReference<>();
        final AtomicReference<BinanceFeed.WsCallbacks> activePublicCallbacks = new AtomicReference<>();
        volatile double btcPrice;
        volatile long nextFundingOverride = 0L;
        volatile String fundingRate = "0.0001";
        volatile long candleTimeMs = 0L;
        volatile String failingKlineInterval = null;

        FakeBinanceTransport(double btcPrice) {
            this.btcPrice = btcPrice;
        }

        @Override
        public String get(String url, long timeoutMs, AtomicBoolean cancelled) throws Exception {
            if (cancelled.get()) {
                throw new IllegalStateException("Cancelled");
            }
            if (failRest.get()) {
                throw new IllegalStateException("Binance REST failed with status 500");
            }
            long now = System.currentTimeMillis();
            double ethPrice = 2400.0;
            double solPrice = 140.0;
            if (url.contains("/fapi/v1/ticker/24hr")) {
                return """
                        [
                          {"symbol":"BTCUSDT","lastPrice":"%.1f","priceChange":"120","priceChangePercent":"0.19","highPrice":"%.1f","lowPrice":"%.1f","volume":"1000","quoteVolume":"%.1f","closeTime":%d},
                          {"symbol":"ETHUSDT","lastPrice":"%.1f","priceChange":"10","priceChangePercent":"0.42","highPrice":"%.1f","lowPrice":"%.1f","volume":"5000","quoteVolume":"%.1f","closeTime":%d},
                          {"symbol":"SOLUSDT","lastPrice":"%.1f","priceChange":"1","priceChangePercent":"0.72","highPrice":"%.1f","lowPrice":"%.1f","volume":"20000","quoteVolume":"%.1f","closeTime":%d}
                        ]
                        """.formatted(
                        btcPrice, btcPrice + 300, btcPrice - 300, btcPrice * 1000, now,
                        ethPrice, ethPrice + 20, ethPrice - 20, ethPrice * 5000, now,
                        solPrice, solPrice + 3, solPrice - 3, solPrice * 20000, now
                );
            }
            if (url.contains("/fapi/v1/premiumIndex")) {
                long nextFunding = nextFundingOverride > 0L
                        ? nextFundingOverride
                        : MarketEvents.getNextFundingTimeMs(now);
                return """
                        [
                          {"symbol":"BTCUSDT","markPrice":"%.1f","indexPrice":"%.1f","lastFundingRate":"%s","nextFundingTime":%d,"time":%d},
                          {"symbol":"ETHUSDT","markPrice":"%.1f","indexPrice":"%.1f","lastFundingRate":"%s","nextFundingTime":%d,"time":%d},
                          {"symbol":"SOLUSDT","markPrice":"%.1f","indexPrice":"%.1f","lastFundingRate":"%s","nextFundingTime":%d,"time":%d}
                        ]
                        """.formatted(
                        btcPrice, btcPrice, fundingRate, nextFunding, now,
                        ethPrice, ethPrice, fundingRate, nextFunding, now,
                        solPrice, solPrice, fundingRate, nextFunding, now
                );
            }
            if (url.contains("/fapi/v1/depth")) {
                double sym = url.contains("ETHUSDT") ? ethPrice : url.contains("SOLUSDT") ? solPrice : btcPrice;
                return """
                        {"E":%d,"bids":[["%.1f","1"]],"asks":[["%.1f","1"]]}
                        """.formatted(now, sym - 1, sym + 1);
            }
            if (url.contains("/fapi/v1/trades")) {
                double sym = url.contains("ETHUSDT") ? ethPrice : url.contains("SOLUSDT") ? solPrice : btcPrice;
                return """
                        [{"id":1,"price":"%.1f","qty":"0.5","isBuyerMaker":false,"time":%d}]
                        """.formatted(sym, now);
            }
            if (url.contains("/fapi/v1/klines")) {
                if (failingKlineInterval != null && url.contains("interval=" + failingKlineInterval + "&")) {
                    throw new IllegalStateException("klines failed");
                }
                double sym = url.contains("ETHUSDT") ? ethPrice : url.contains("SOLUSDT") ? solPrice : btcPrice;
                return """
                        [[%d,"%.1f","%.1f","%.1f","%.1f","10"]]
                        """.formatted(candleTimeMs > 0L ? candleTimeMs : now - 60_000L, sym, sym + 10, sym - 10, sym);
            }
            return "[]";
        }

        @Override
        public BinanceFeed.WsHandle connectWebSocket(String url, long connectTimeoutMs, BinanceFeed.WsCallbacks callbacks) {
            boolean isPublic = url.contains("/public/stream");
            if (isPublic) {
                publicConnectCount.incrementAndGet();
                if (failPublicWs.get()) {
                    callbacks.onError(new IllegalStateException("Public WS handshake failed"));
                    return () -> {};
                }
                activePublicCallbacks.set(callbacks);
                callbacks.onOpen();
                return () -> activePublicCallbacks.compareAndSet(callbacks, null);
            }
            if (failMarketWs.get()) {
                callbacks.onError(new IllegalStateException("Market WS handshake failed"));
                return () -> {};
            }
            activeMarketCallbacks.set(callbacks);
            callbacks.onOpen();
            return () -> activeMarketCallbacks.compareAndSet(callbacks, null);
        }

        void dropMarketWs(String reason) {
            BinanceFeed.WsCallbacks cb = activeMarketCallbacks.getAndSet(null);
            if (cb != null) {
                cb.onClose(reason);
            }
        }

        void dropPublicWs(String reason) {
            BinanceFeed.WsCallbacks cb = activePublicCallbacks.getAndSet(null);
            if (cb != null) {
                cb.onClose(reason);
            }
        }
    }
}
