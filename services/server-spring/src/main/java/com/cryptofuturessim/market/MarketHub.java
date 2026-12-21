package com.cryptofuturessim.market;

import com.cryptofuturessim.config.AppProperties;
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
import com.cryptofuturessim.math.TradingConstants;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import java.util.Collections;
import java.util.EnumMap;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

@Component
public class MarketHub {

    private final Object transitionLock = new Object();
    private final MarketMode mode;
    private final MockMarketFeed.Options mockOptions;

    private volatile FeedSource feedSource;
    private volatile MarketFeed activeFeed;
    private final BinanceFeed binanceFeed;
    private volatile MockMarketFeed mockFeed;
    private volatile boolean started = false;
    private final Set<MarketFeed> wiredFeeds = Collections.newSetFromMap(new IdentityHashMap<>());
    private boolean binanceStatusWired = false;

    private final CopyOnWriteArrayList<Consumer<MarketTickEvent>> tickListeners = new CopyOnWriteArrayList<>();
    private final CopyOnWriteArrayList<Consumer<MarketTickerDto>> tickerListeners = new CopyOnWriteArrayList<>();
    private final CopyOnWriteArrayList<Consumer<OrderBookDto>> orderBookListeners = new CopyOnWriteArrayList<>();
    private final CopyOnWriteArrayList<Consumer<MarketTradeDto>> tradeListeners = new CopyOnWriteArrayList<>();
    private final CopyOnWriteArrayList<Consumer<MarketKlineEvent>> klineListeners = new CopyOnWriteArrayList<>();
    private final CopyOnWriteArrayList<Consumer<MarketFundingEvent>> fundingListeners = new CopyOnWriteArrayList<>();
    private final CopyOnWriteArrayList<Consumer<MarketHubStatusChangeEvent>> statusListeners = new CopyOnWriteArrayList<>();

    @Autowired
    public MarketHub(AppProperties appProperties, ObjectMapper objectMapper) {
        this(
                MarketMode.fromWireValue(appProperties.getMarketMode()),
                new MockMarketFeed.Options(1000L, appProperties.isMockAutoTick(), Map.of(), null),
                BinanceFeed.Options.defaults(),
                null,
                objectMapper
        );
    }

    public MarketHub(MarketMode mode) {
        this(mode, MockMarketFeed.Options.defaults(), BinanceFeed.Options.defaults(), null, new ObjectMapper());
    }

    public MarketHub(
            MarketMode mode,
            MockMarketFeed.Options mockOptions,
            BinanceFeed.Options binanceOptions,
            BinanceFeed.BinanceTransport transport
    ) {
        this(mode, mockOptions, binanceOptions, transport, new ObjectMapper());
    }

    public MarketHub(MarketMode mode, MockMarketFeed.Options mockOptions, BinanceFeed binanceFeed) {
        this.mode = mode;
        this.mockOptions = mockOptions != null ? mockOptions : MockMarketFeed.Options.defaults();
        if (this.mode == MarketMode.MOCK) {
            this.binanceFeed = null;
            this.mockFeed = new MockMarketFeed(this.mockOptions);
            this.activeFeed = this.mockFeed;
            this.feedSource = FeedSource.SIMULATED_FALLBACK;
        } else {
            this.binanceFeed = binanceFeed != null
                    ? binanceFeed
                    : new BinanceFeed(BinanceFeed.Options.defaults(), null, new ObjectMapper());
            this.activeFeed = this.binanceFeed;
            this.feedSource = FeedSource.CONNECTING;
        }
    }

    private MarketHub(
            MarketMode mode,
            MockMarketFeed.Options mockOptions,
            BinanceFeed.Options binanceOptions,
            BinanceFeed.BinanceTransport transport,
            ObjectMapper objectMapper
    ) {
        this.mode = mode;
        this.mockOptions = mockOptions != null ? mockOptions : MockMarketFeed.Options.defaults();
        if (this.mode == MarketMode.MOCK) {
            this.binanceFeed = null;
            this.mockFeed = new MockMarketFeed(this.mockOptions);
            this.activeFeed = this.mockFeed;
            this.feedSource = FeedSource.SIMULATED_FALLBACK;
        } else {
            this.binanceFeed = new BinanceFeed(binanceOptions, transport, objectMapper);
            this.activeFeed = this.binanceFeed;
            this.feedSource = FeedSource.CONNECTING;
        }
    }

    @PostConstruct
    public void init() {
        start();
    }

    @PreDestroy
    public void destroy() {
        stop();
    }

    private void wireFeedEvents(MarketFeed feed) {
        synchronized (transitionLock) {
            if (!wiredFeeds.add(feed)) {
                return;
            }
        }
        feed.onTick(payload -> {
            if (activeFeed == feed && Double.isFinite(payload.markPrice()) && payload.markPrice() > 0.0) {
                for (Consumer<MarketTickEvent> listener : tickListeners) {
                    listener.accept(payload);
                }
            }
        });
        feed.onTicker(payload -> {
            if (activeFeed == feed) {
                for (Consumer<MarketTickerDto> listener : tickerListeners) {
                    listener.accept(payload);
                }
            }
        });
        feed.onOrderBook(payload -> {
            if (activeFeed == feed) {
                for (Consumer<OrderBookDto> listener : orderBookListeners) {
                    listener.accept(payload);
                }
            }
        });
        feed.onTrade(payload -> {
            if (activeFeed == feed) {
                for (Consumer<MarketTradeDto> listener : tradeListeners) {
                    listener.accept(payload);
                }
            }
        });
        feed.onKline(payload -> {
            if (activeFeed == feed) {
                for (Consumer<MarketKlineEvent> listener : klineListeners) {
                    listener.accept(payload);
                }
            }
        });
        feed.onFunding(payload -> {
            if (activeFeed == feed) {
                for (Consumer<MarketFundingEvent> listener : fundingListeners) {
                    listener.accept(payload);
                }
            }
        });
    }

    private MockMarketFeed ensureMockFeed() {
        MockMarketFeed created;
        synchronized (transitionLock) {
            if (mockFeed != null) {
                return mockFeed;
            }
            created = new MockMarketFeed(mockOptions);
            mockFeed = created;
        }
        wireFeedEvents(created);
        return created;
    }

    private void updateLiveFeedSource(FeedSource next, String reason) {
        List<MarketTickerDto> tickersToEmit = null;
        synchronized (transitionLock) {
            if (feedSource == next) {
                return;
            }
            feedSource = next;
            if (next == FeedSource.BINANCE_LIVE && binanceFeed != null) {
                tickersToEmit = binanceFeed.getAllTickers();
            }
        }
        emitStatusChange(next, reason);
        if (tickersToEmit != null) {
            emitTickers(tickersToEmit);
        }
    }

    private void activateFallback(String reason) {
        synchronized (transitionLock) {
            if (feedSource == FeedSource.SIMULATED_FALLBACK
                    && mockFeed != null
                    && activeFeed == mockFeed
                    && mockFeed.isConnected()) {
                return;
            }
        }

        MockMarketFeed mock = ensureMockFeed();
        if (binanceFeed != null) {
            Map<SymbolCode, Double> prices = new EnumMap<>(SymbolCode.class);
            boolean bootstrapped = binanceFeed.isBootstrapped();
            Map<SymbolCode, Double> overrides = mockOptions.initialPrices();
            for (MarketTickerDto ticker : binanceFeed.getAllTickers()) {
                double defaultRef = TradingConstants.spec(ticker.symbol()).defaultReferencePrice();
                boolean hasOverride = overrides != null && overrides.get(ticker.symbol()) != null;
                if (bootstrapped || ticker.markPrice() != defaultRef || !hasOverride) {
                    prices.put(ticker.symbol(), ticker.markPrice());
                }
            }
            mock.seedPrices(prices);
        }

        mock.start();

        boolean changed;
        List<MarketTickerDto> tickersToEmit = null;
        synchronized (transitionLock) {
            if (!started || (binanceFeed != null && binanceFeed.isConnected() && binanceFeed.isBootstrapped())) {
                mock.stop();
                return;
            }
            changed = feedSource != FeedSource.SIMULATED_FALLBACK || activeFeed != mock;
            activeFeed = mock;
            feedSource = FeedSource.SIMULATED_FALLBACK;
            if (changed) {
                tickersToEmit = mock.getAllTickers();
            }
        }
        if (changed) {
            emitStatusChange(FeedSource.SIMULATED_FALLBACK, reason);
            emitTickers(tickersToEmit);
        }
    }

    private void activateLive() {
        BinanceFeed binance = this.binanceFeed;
        if (binance == null) {
            return;
        }
        if (!started || !binance.isConnected() || !binance.isBootstrapped()) {
            return;
        }
        MockMarketFeed mockToStop;
        synchronized (transitionLock) {
            mockToStop = this.mockFeed;
        }
        if (mockToStop != null) {
            mockToStop.stop();
        }
        if (!started) {
            return;
        }
        if (!binance.isConnected() || !binance.isBootstrapped()) {
            activateFallback("Binance disconnected during switch");
            return;
        }

        boolean changed;
        boolean disconnectedDuringSwitch = false;
        List<MarketTickerDto> tickersToEmit = null;
        synchronized (transitionLock) {
            if (!started) {
                return;
            }
            if (!binance.isConnected() || !binance.isBootstrapped()) {
                disconnectedDuringSwitch = true;
                changed = false;
            } else {
                changed = feedSource != FeedSource.BINANCE_LIVE || activeFeed != binance;
                activeFeed = binance;
                feedSource = FeedSource.BINANCE_LIVE;
                if (changed) {
                    tickersToEmit = binance.getAllTickers();
                }
            }
        }
        if (disconnectedDuringSwitch) {
            activateFallback("Binance disconnected during switch");
            return;
        }
        if (changed) {
            emitStatusChange(FeedSource.BINANCE_LIVE, null);
            emitTickers(tickersToEmit);
        }
    }

    public void start() {
        synchronized (transitionLock) {
            if (started) {
                return;
            }
            started = true;
        }

        if (mode == MarketMode.MOCK) {
            MockMarketFeed mock = ensureMockFeed();
            wireFeedEvents(mock);
            mock.start();
            synchronized (transitionLock) {
                activeFeed = mock;
                feedSource = FeedSource.SIMULATED_FALLBACK;
            }
            return;
        }

        BinanceFeed binance = this.binanceFeed;
        synchronized (transitionLock) {
            activeFeed = binance;
            feedSource = FeedSource.CONNECTING;
        }
        wireFeedEvents(binance);

        boolean shouldWireStatus;
        synchronized (transitionLock) {
            shouldWireStatus = !binanceStatusWired;
            binanceStatusWired = true;
        }
        if (shouldWireStatus) {
            if (mode == MarketMode.AUTO) {
                binance.onStatusChange(ev -> {
                    if (!started) {
                        return;
                    }
                    if (!ev.connected() && activeFeed != mockFeed) {
                        activateFallback(ev.reason());
                    } else if (ev.connected() && binance.isBootstrapped()
                            && (activeFeed != binance || feedSource != FeedSource.BINANCE_LIVE)) {
                        activateLive();
                    }
                });
            } else {
                binance.onStatusChange(ev -> {
                    if (!started) {
                        return;
                    }
                    if (ev.connected() && binance.isConnected() && binance.isBootstrapped()) {
                        synchronized (transitionLock) {
                            activeFeed = binance;
                        }
                        updateLiveFeedSource(FeedSource.BINANCE_LIVE, null);
                    } else if (!ev.connected()) {
                        updateLiveFeedSource(FeedSource.DISCONNECTED, ev.reason());
                    }
                });
            }
        }

        try {
            binance.start();
            if (!started) {
                return;
            }
            if (binance.isConnected() && binance.isBootstrapped()) {
                if (mode == MarketMode.AUTO) {
                    activateLive();
                } else {
                    synchronized (transitionLock) {
                        activeFeed = binance;
                    }
                    updateLiveFeedSource(FeedSource.BINANCE_LIVE, null);
                }
            } else if (mode == MarketMode.AUTO) {
                activateFallback("Binance feed did not report connected");
            } else {
                updateLiveFeedSource(FeedSource.DISCONNECTED, "Binance feed is not ready");
            }
        } catch (Exception ex) {
            if (!started) {
                return;
            }
            String reason = ex.getMessage() != null ? ex.getMessage() : "Binance unavailable";
            if (mode == MarketMode.AUTO) {
                activateFallback(reason);
            } else {
                updateLiveFeedSource(FeedSource.DISCONNECTED, reason);
            }
        }
    }

    public void stop() {
        BinanceFeed binance;
        MockMarketFeed mock;
        synchronized (transitionLock) {
            started = false;
            if (mode == MarketMode.LIVE) {
                feedSource = FeedSource.DISCONNECTED;
            } else if (mode == MarketMode.AUTO && binanceFeed != null) {
                activeFeed = binanceFeed;
                feedSource = FeedSource.CONNECTING;
            }
            binance = binanceFeed;
            mock = mockFeed;
        }
        if (binance != null) {
            binance.stop();
        }
        if (mock != null) {
            mock.stop();
        }
        removeAllListeners();
    }

    public MarketMode getMode() {
        return mode;
    }

    public FeedSource getFeedSource() {
        return feedSource;
    }

    public boolean isReadyForTrading() {
        if (mode == MarketMode.MOCK) {
            return true;
        }
        if (!started) {
            return false;
        }
        if (mode == MarketMode.AUTO) {
            if (feedSource == FeedSource.SIMULATED_FALLBACK) {
                return mockFeed != null && mockFeed.isConnected();
            }
            if (feedSource == FeedSource.BINANCE_LIVE) {
                return binanceFeed != null && binanceFeed.isConnected() && binanceFeed.isBootstrapped();
            }
            return false;
        }
        return feedSource == FeedSource.BINANCE_LIVE
                && binanceFeed != null && binanceFeed.isConnected() && binanceFeed.isBootstrapped();
    }

    public boolean isLiquidationMonitoringActive() {
        if (mode == MarketMode.MOCK) {
            return true;
        }
        return started && feedSource == FeedSource.BINANCE_LIVE
                && binanceFeed != null && binanceFeed.isConnected() && binanceFeed.isBootstrapped();
    }

    public MockMarketFeed getMockFeed() {
        return mockFeed;
    }

    public double getMarkPrice(SymbolCode symbol) {
        return activeFeed.getTicker(symbol).markPrice();
    }

    public Map<SymbolCode, Double> getMarkPrices() {
        Map<SymbolCode, Double> prices = new EnumMap<>(SymbolCode.class);
        MarketFeed current = activeFeed;
        for (SymbolCode symbol : SymbolCode.values()) {
            prices.put(symbol, current.getTicker(symbol).markPrice());
        }
        return prices;
    }

    public MarketTickerDto getTicker(SymbolCode symbol) {
        return activeFeed.getTicker(symbol);
    }

    public List<MarketTickerDto> getAllTickers() {
        return activeFeed.getAllTickers();
    }

    public OrderBookDto getOrderBook(SymbolCode symbol, int limit) {
        return activeFeed.getOrderBook(symbol, limit);
    }

    public List<MarketTradeDto> getRecentTrades(SymbolCode symbol, int limit) {
        return activeFeed.getRecentTrades(symbol, limit);
    }

    public List<CandleDto> getKlines(SymbolCode symbol, KlineInterval interval, int limit) {
        MarketFeed current = activeFeed;
        if (binanceFeed != null && current == binanceFeed) {
            List<CandleDto> cached = binanceFeed.getKlines(symbol, interval, limit);
            if (cached.size() >= limit) {
                return cached;
            }
            return binanceFeed.fetchKlines(symbol, interval, limit);
        }
        return current.getKlines(symbol, interval, limit);
    }

    public void setPrice(SymbolCode symbol, double price) {
        MockMarketFeed mock = this.mockFeed;
        if (mock == null || activeFeed != mock) {
            throw new IllegalStateException("setPrice is only available when MockMarketFeed is active");
        }
        mock.setPrice(symbol, price);
    }

    public void setFundingRate(SymbolCode symbol, double fundingRate) {
        MockMarketFeed mock = this.mockFeed;
        if (mock == null || activeFeed != mock) {
            throw new IllegalStateException("setFundingRate is only available when MockMarketFeed is active");
        }
        mock.setFundingRate(symbol, fundingRate);
    }

    public void resetFundingRates(double defaultRate) {
        MockMarketFeed mock = this.mockFeed;
        if (mock == null || activeFeed != mock) {
            throw new IllegalStateException("resetFundingRates is only available when MockMarketFeed is active");
        }
        mock.resetFundingRates(defaultRate);
    }

    private void emitStatusChange(FeedSource next, String reason) {
        MarketHubStatusChangeEvent event = new MarketHubStatusChangeEvent(next, reason);
        for (Consumer<MarketHubStatusChangeEvent> listener : statusListeners) {
            listener.accept(event);
        }
    }

    private void emitTickers(List<MarketTickerDto> tickers) {
        for (MarketTickerDto ticker : tickers) {
            for (Consumer<MarketTickerDto> listener : tickerListeners) {
                listener.accept(ticker);
            }
        }
    }

    public void onTick(Consumer<MarketTickEvent> listener) {
        tickListeners.addIfAbsent(listener);
    }

    public void offTick(Consumer<MarketTickEvent> listener) {
        tickListeners.remove(listener);
    }

    public void onTicker(Consumer<MarketTickerDto> listener) {
        tickerListeners.addIfAbsent(listener);
    }

    public void offTicker(Consumer<MarketTickerDto> listener) {
        tickerListeners.remove(listener);
    }

    public void onOrderBook(Consumer<OrderBookDto> listener) {
        orderBookListeners.addIfAbsent(listener);
    }

    public void offOrderBook(Consumer<OrderBookDto> listener) {
        orderBookListeners.remove(listener);
    }

    public void onTrade(Consumer<MarketTradeDto> listener) {
        tradeListeners.addIfAbsent(listener);
    }

    public void offTrade(Consumer<MarketTradeDto> listener) {
        tradeListeners.remove(listener);
    }

    public void onKline(Consumer<MarketKlineEvent> listener) {
        klineListeners.addIfAbsent(listener);
    }

    public void offKline(Consumer<MarketKlineEvent> listener) {
        klineListeners.remove(listener);
    }

    public void onFunding(Consumer<MarketFundingEvent> listener) {
        fundingListeners.addIfAbsent(listener);
    }

    public void offFunding(Consumer<MarketFundingEvent> listener) {
        fundingListeners.remove(listener);
    }

    public void onStatusChange(Consumer<MarketHubStatusChangeEvent> listener) {
        statusListeners.addIfAbsent(listener);
    }

    public void offStatusChange(Consumer<MarketHubStatusChangeEvent> listener) {
        statusListeners.remove(listener);
    }

    public void removeAllListeners() {
        tickListeners.clear();
        tickerListeners.clear();
        orderBookListeners.clear();
        tradeListeners.clear();
        klineListeners.clear();
        fundingListeners.clear();
        statusListeners.clear();
    }
}
