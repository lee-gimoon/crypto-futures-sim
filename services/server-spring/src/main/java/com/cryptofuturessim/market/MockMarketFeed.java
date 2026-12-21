package com.cryptofuturessim.market;

import com.cryptofuturessim.domain.enums.KlineInterval;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.dto.MarketDtos.CandleDto;
import com.cryptofuturessim.dto.MarketDtos.MarketTickerDto;
import com.cryptofuturessim.dto.MarketDtos.MarketTradeDto;
import com.cryptofuturessim.dto.MarketDtos.OrderBookDto;
import com.cryptofuturessim.market.MarketEvents.FeedStatusChangeEvent;
import com.cryptofuturessim.market.MarketEvents.MarketFundingEvent;
import com.cryptofuturessim.market.MarketEvents.MarketKlineEvent;
import com.cryptofuturessim.market.MarketEvents.MarketTickEvent;
import com.cryptofuturessim.math.FuturesMath;
import com.cryptofuturessim.math.SymbolSpec;
import com.cryptofuturessim.math.TradingConstants;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.function.DoubleSupplier;

public class MockMarketFeed implements MarketFeed {

    public record Options(
            long tickIntervalMs,
            boolean autoTick,
            Map<SymbolCode, Double> initialPrices,
            Long seed
    ) {
        public static Options defaults() {
            return new Options(1000L, true, Map.of(), null);
        }
    }

    private record PendingEvents(
            MarketFundingEvent funding,
            MarketTickEvent tick,
            MarketTickerDto ticker,
            OrderBookDto orderbook,
            MarketTradeDto trade,
            List<MarketKlineEvent> klines
    ) {
    }

    private final Object stateLock = new Object();
    private final long tickIntervalMs;
    private boolean autoTick;
    private final DoubleSupplier nextRandom;
    private volatile boolean connected = false;
    private ScheduledExecutorService scheduler;
    private ScheduledFuture<?> tickTask;
    private long tradeSeq = 1L;

    private final Map<SymbolCode, Double> anchorPrices = new EnumMap<>(SymbolCode.class);
    private final Map<SymbolCode, Double> open24h = new EnumMap<>(SymbolCode.class);
    private final Map<SymbolCode, MarketTickerDto> tickers = new EnumMap<>(SymbolCode.class);
    private final Map<SymbolCode, OrderBookDto> orderbooks = new EnumMap<>(SymbolCode.class);
    private final Map<SymbolCode, Deque<MarketTradeDto>> recentTrades = new EnumMap<>(SymbolCode.class);
    private final Map<SymbolCode, Map<KlineInterval, List<CandleDto>>> klines = new EnumMap<>(SymbolCode.class);

    private final CopyOnWriteArrayList<Consumer<MarketTickEvent>> tickListeners = new CopyOnWriteArrayList<>();
    private final CopyOnWriteArrayList<Consumer<MarketTickerDto>> tickerListeners = new CopyOnWriteArrayList<>();
    private final CopyOnWriteArrayList<Consumer<OrderBookDto>> orderBookListeners = new CopyOnWriteArrayList<>();
    private final CopyOnWriteArrayList<Consumer<MarketTradeDto>> tradeListeners = new CopyOnWriteArrayList<>();
    private final CopyOnWriteArrayList<Consumer<MarketKlineEvent>> klineListeners = new CopyOnWriteArrayList<>();
    private final CopyOnWriteArrayList<Consumer<MarketFundingEvent>> fundingListeners = new CopyOnWriteArrayList<>();
    private final CopyOnWriteArrayList<Consumer<FeedStatusChangeEvent>> statusListeners = new CopyOnWriteArrayList<>();

    public MockMarketFeed() {
        this(Options.defaults());
    }

    public MockMarketFeed(Options options) {
        Options resolved = options != null ? options : Options.defaults();
        this.tickIntervalMs = resolved.tickIntervalMs() > 0L ? resolved.tickIntervalMs() : 1000L;
        this.autoTick = resolved.autoTick();
        this.nextRandom = resolved.seed() != null
                ? createSeededRandom(resolved.seed().intValue())
                : () -> ThreadLocalRandom.current().nextDouble();

        Map<SymbolCode, Double> initialPrices = resolveInitialPrices(resolved.initialPrices());
        long nowMs = System.currentTimeMillis();
        long nowSec = nowMs / 1000L;
        long nextFunding = MarketEvents.getNextFundingTimeMs(nowMs);
        synchronized (stateLock) {
            for (SymbolCode symbol : SymbolCode.values()) {
                initializeSymbolCache(symbol, initialPrices.get(symbol), nowMs, nowSec, nextFunding);
            }
        }
    }

    private static DoubleSupplier createSeededRandom(int seed) {
        int[] state = new int[]{seed};
        return () -> {
            state[0] = state[0] + 0x6d2b79f5;
            int t = (state[0] ^ (state[0] >>> 15)) * (1 | state[0]);
            t = (t + (t ^ (t >>> 7)) * (61 | t)) ^ t;
            return Integer.toUnsignedLong(t ^ (t >>> 14)) / 4294967296.0;
        };
    }

    private static Map<SymbolCode, Double> resolveInitialPrices(Map<SymbolCode, Double> overrides) {
        Map<SymbolCode, Double> resolved = new EnumMap<>(SymbolCode.class);
        for (SymbolCode sym : SymbolCode.values()) {
            Double candidate = overrides != null ? overrides.get(sym) : null;
            double value = (candidate != null && Double.isFinite(candidate) && candidate > 0.0)
                    ? candidate
                    : TradingConstants.spec(sym).defaultReferencePrice();
            resolved.put(sym, value);
        }
        return resolved;
    }

    private static double defaultVolume24h(SymbolCode symbol) {
        return switch (symbol) {
            case BTCUSDT -> 24_500.0;
            case ETHUSDT -> 185_000.0;
            case SOLUSDT -> 1_420_000.0;
        };
    }

    private void initializeSymbolCache(
            SymbolCode symbol, double rawPrice, long nowMs, long nowSec, long nextFunding
    ) {
        SymbolSpec spec = TradingConstants.spec(symbol);
        double price = Math.max(spec.tickSize(), FuturesMath.roundPrice(symbol, rawPrice));
        double open = Math.max(spec.tickSize(), FuturesMath.roundPrice(symbol, price * 0.992));
        anchorPrices.put(symbol, price);
        open24h.put(symbol, open);

        double change = FuturesMath.roundToDecimals(price - open, spec.priceDecimals());
        double changePct = open > 0.0 ? FuturesMath.roundToDecimals((change / open) * 100.0, 2) : 0.0;
        double vol = defaultVolume24h(symbol);

        tickers.put(symbol, new MarketTickerDto(
                symbol,
                price,
                price,
                price,
                change,
                changePct,
                FuturesMath.roundPrice(symbol, Math.max(price * 1.015, open * 1.01)),
                Math.max(spec.tickSize(), FuturesMath.roundPrice(symbol, Math.min(price * 0.985, open * 0.99))),
                vol,
                vol * price,
                0.0001,
                nextFunding,
                nowMs
        ));
        orderbooks.put(symbol, buildOrderBook(symbol, price, nowMs));
        recentTrades.put(symbol, buildInitialTrades(symbol, price, nowMs));

        Map<KlineInterval, List<CandleDto>> symbolKlines = new EnumMap<>(KlineInterval.class);
        for (KlineInterval interval : KlineInterval.values()) {
            symbolKlines.put(interval, buildInitialKlines(symbol, interval, price, nowSec));
        }
        klines.put(symbol, symbolKlines);
    }

    private OrderBookDto buildOrderBook(SymbolCode symbol, double midPrice, long ts) {
        SymbolSpec spec = TradingConstants.spec(symbol);
        List<List<Double>> bids = new ArrayList<>(20);
        List<List<Double>> asks = new ArrayList<>(20);
        for (int i = 0; i < 20; i++) {
            double bidPrice = Math.max(
                    spec.tickSize(),
                    FuturesMath.roundPrice(symbol, midPrice - (i + 1) * spec.tickSize())
            );
            double askPrice = FuturesMath.roundPrice(symbol, midPrice + (i + 1) * spec.tickSize());
            double bidQty = FuturesMath.roundQuantity(symbol, spec.stepSize() * (8 + ((i * 5) % 19)));
            double askQty = FuturesMath.roundQuantity(symbol, spec.stepSize() * (7 + ((i * 7) % 17)));
            bids.add(List.of(bidPrice, bidQty));
            asks.add(List.of(askPrice, askQty));
        }
        return new OrderBookDto(symbol, List.copyOf(bids), List.copyOf(asks), ts);
    }

    private Deque<MarketTradeDto> buildInitialTrades(SymbolCode symbol, double basePrice, long nowMs) {
        SymbolSpec spec = TradingConstants.spec(symbol);
        Deque<MarketTradeDto> trades = new ArrayDeque<>(50);
        for (int i = 0; i < 50; i++) {
            double offset = ((i % 5) - 2) * spec.tickSize();
            double price = Math.max(spec.tickSize(), FuturesMath.roundPrice(symbol, basePrice + offset));
            double qty = FuturesMath.roundQuantity(symbol, spec.stepSize() * (3 + (i % 11) * 2));
            trades.addLast(new MarketTradeDto(
                    "mock-" + symbol.name() + "-" + (tradeSeq++),
                    symbol,
                    price,
                    qty,
                    i % 2 == 0,
                    nowMs - i * 1500L
            ));
        }
        return trades;
    }

    private List<CandleDto> buildInitialKlines(
            SymbolCode symbol, KlineInterval interval, double currentPrice, long nowSec
    ) {
        SymbolSpec spec = TradingConstants.spec(symbol);
        long sec = interval.getSeconds();
        long currentBucket = (nowSec / sec) * sec;
        int total = 300;
        List<CandleDto> candles = new ArrayList<>(total);
        double prevClose = FuturesMath.roundPrice(symbol, currentPrice * 0.985);

        for (int idx = total - 1; idx >= 0; idx--) {
            long time = currentBucket - idx * sec;
            double wave = Math.sin(idx * 0.23) * 0.004 + Math.cos(idx * 0.11) * 0.0025;
            double open = prevClose;
            double targetClose = idx == 0
                    ? currentPrice
                    : Math.max(
                            spec.tickSize(),
                            FuturesMath.roundPrice(symbol, currentPrice * (0.992 + wave + (total - idx) * 0.000025))
                    );
            double spread = Math.max(spec.tickSize(), currentPrice * 0.002);
            double high = FuturesMath.roundPrice(symbol, Math.max(open, targetClose) + spread * 0.6);
            double low = Math.max(
                    spec.tickSize(),
                    FuturesMath.roundPrice(symbol, Math.min(open, targetClose) - spread * 0.6)
            );
            double volume = FuturesMath.roundToDecimals(120 + ((idx * 37) % 240), 2);
            candles.add(new CandleDto(time, open, high, low, targetClose, volume));
            prevClose = targetClose;
        }
        return candles;
    }

    @Override
    public String getName() {
        return "mock";
    }

    @Override
    public void start() {
        boolean shouldEmit = false;
        synchronized (stateLock) {
            if (connected) {
                return;
            }
            connected = true;
            shouldEmit = true;
            if (autoTick && tickTask == null) {
                startTimerLocked();
            }
        }
        if (shouldEmit) {
            emitStatusChange(true, null);
        }
    }

    @Override
    public void stop() {
        boolean shouldEmit;
        synchronized (stateLock) {
            stopTimerLocked();
            shouldEmit = connected;
            connected = false;
        }
        if (shouldEmit) {
            emitStatusChange(false, "stopped");
        }
    }

    @Override
    public boolean isConnected() {
        return connected;
    }

    public void setAutoTick(boolean enabled) {
        synchronized (stateLock) {
            this.autoTick = enabled;
            if (enabled && connected && tickTask == null) {
                startTimerLocked();
            } else if (!enabled) {
                stopTimerLocked();
            }
        }
    }

    private void startTimerLocked() {
        if (scheduler == null || scheduler.isShutdown()) {
            scheduler = Executors.newSingleThreadScheduledExecutor(r -> {
                Thread t = new Thread(r, "mock-market-tick");
                t.setDaemon(true);
                return t;
            });
        }
        tickTask = scheduler.scheduleAtFixedRate(
                this::stepSimulation,
                tickIntervalMs,
                tickIntervalMs,
                TimeUnit.MILLISECONDS
        );
    }

    private void stopTimerLocked() {
        if (tickTask != null) {
            tickTask.cancel(false);
            tickTask = null;
        }
        if (scheduler != null) {
            scheduler.shutdownNow();
            scheduler = null;
        }
    }

    public void seedPrices(Map<SymbolCode, Double> prices) {
        if (prices == null) {
            return;
        }
        long nowMs = System.currentTimeMillis();
        long nowSec = nowMs / 1000L;
        long nextFunding = MarketEvents.getNextFundingTimeMs(nowMs);
        synchronized (stateLock) {
            for (SymbolCode symbol : SymbolCode.values()) {
                Double next = prices.get(symbol);
                if (next != null && Double.isFinite(next) && next > 0.0) {
                    initializeSymbolCache(symbol, next, nowMs, nowSec, nextFunding);
                }
            }
        }
    }

    public void setPrice(SymbolCode symbol, double price) {
        if (!Double.isFinite(price) || price <= 0.0) {
            throw new IllegalArgumentException("Invalid price for " + symbol + ": " + price);
        }
        PendingEvents pending = applyPriceUpdate(symbol, price, true);
        emitEvents(pending);
    }

    public void setFundingRate(SymbolCode symbol, double fundingRate) {
        if (!Double.isFinite(fundingRate)) {
            throw new IllegalArgumentException("Invalid fundingRate for " + symbol + ": " + fundingRate);
        }
        double normalized = fundingRate == 0.0 ? 0.0 : fundingRate;
        MarketTickerDto updated;
        synchronized (stateLock) {
            MarketTickerDto prev = tickers.get(symbol);
            updated = new MarketTickerDto(
                    prev.symbol(), prev.lastPrice(), prev.markPrice(), prev.indexPrice(),
                    prev.priceChange24h(), prev.priceChangePercent24h(), prev.high24h(), prev.low24h(),
                    prev.volume24h(), prev.quoteVolume24h(), normalized, prev.nextFundingTime(),
                    System.currentTimeMillis()
            );
            tickers.put(symbol, updated);
        }
        emitTicker(updated);
    }

    public void resetFundingRates(double defaultRate) {
        for (SymbolCode symbol : SymbolCode.values()) {
            setFundingRate(symbol, defaultRate);
        }
    }

    void stepSimulation() {
        List<PendingEvents> batch = new ArrayList<>(SymbolCode.values().length);
        synchronized (stateLock) {
            for (SymbolCode symbol : SymbolCode.values()) {
                double current = tickers.get(symbol).markPrice();
                double ref = anchorPrices.get(symbol);
                double drift = (ref - current) / ref;
                double boundedDrift = Math.max(-0.05, Math.min(0.05, drift * 0.03));
                double shock = (nextRandom.getAsDouble() - 0.5) * 0.0014;
                double nextRaw = current * (1.0 + shock + boundedDrift);
                batch.add(applyPriceUpdateLocked(symbol, nextRaw, true));
            }
        }
        for (PendingEvents pending : batch) {
            emitEvents(pending);
        }
    }

    private PendingEvents applyPriceUpdate(SymbolCode symbol, double rawPrice, boolean emitTrade) {
        synchronized (stateLock) {
            return applyPriceUpdateLocked(symbol, rawPrice, emitTrade);
        }
    }

    private PendingEvents applyPriceUpdateLocked(SymbolCode symbol, double rawPrice, boolean emitTrade) {
        SymbolSpec spec = TradingConstants.spec(symbol);
        double normalized = Math.max(spec.tickSize(), FuturesMath.roundPrice(symbol, rawPrice));
        long nowMs = System.currentTimeMillis();
        long nowSec = nowMs / 1000L;

        MarketTickerDto prevTicker = tickers.get(symbol);
        double open = open24h.get(symbol);
        double priceChange24h = FuturesMath.roundToDecimals(normalized - open, spec.priceDecimals());
        double priceChangePercent24h = open > 0.0
                ? FuturesMath.roundToDecimals((priceChange24h / open) * 100.0, 2)
                : 0.0;
        double tradeQty = FuturesMath.roundQuantity(symbol, spec.stepSize() * (2 + (tradeSeq % 9) * 2));
        long nextFundingTime = MarketEvents.getNextFundingTimeMs(nowMs);

        MarketTickerDto nextTicker = new MarketTickerDto(
                symbol,
                normalized,
                normalized,
                normalized,
                priceChange24h,
                priceChangePercent24h,
                Math.max(prevTicker.high24h(), normalized),
                Math.min(prevTicker.low24h(), normalized),
                FuturesMath.roundToDecimals(prevTicker.volume24h() + tradeQty, spec.qtyDecimals()),
                FuturesMath.roundToDecimals(prevTicker.quoteVolume24h() + tradeQty * normalized, 2),
                prevTicker.fundingRate(),
                nextFundingTime,
                nowMs
        );
        tickers.put(symbol, nextTicker);

        OrderBookDto nextBook = buildOrderBook(symbol, normalized, nowMs);
        orderbooks.put(symbol, nextBook);

        MarketTradeDto createdTrade = null;
        if (emitTrade) {
            createdTrade = new MarketTradeDto(
                    "mock-" + symbol.name() + "-" + (tradeSeq++),
                    symbol,
                    normalized,
                    tradeQty,
                    normalized < prevTicker.lastPrice(),
                    nowMs
            );
            Deque<MarketTradeDto> trades = recentTrades.get(symbol);
            trades.addFirst(createdTrade);
            while (trades.size() > MarketEvents.MAX_RECENT_TRADES) {
                trades.removeLast();
            }
        }

        List<MarketKlineEvent> klineEvents = new ArrayList<>(KlineInterval.values().length);
        Map<KlineInterval, List<CandleDto>> symbolKlines = klines.get(symbol);
        for (KlineInterval interval : KlineInterval.values()) {
            long sec = interval.getSeconds();
            long bucket = (nowSec / sec) * sec;
            List<CandleDto> arr = symbolKlines.get(interval);
            CandleDto last = arr.isEmpty() ? null : arr.getLast();
            CandleDto nextCandle;
            if (last != null && last.time() == bucket) {
                nextCandle = new CandleDto(
                        bucket,
                        last.open(),
                        Math.max(last.high(), normalized),
                        Math.min(last.low(), normalized),
                        normalized,
                        FuturesMath.roundToDecimals(last.volume() + tradeQty, 4)
                );
                arr.set(arr.size() - 1, nextCandle);
            } else {
                double openPrice = last != null ? last.close() : normalized;
                nextCandle = new CandleDto(
                        bucket,
                        openPrice,
                        Math.max(openPrice, normalized),
                        Math.min(openPrice, normalized),
                        normalized,
                        tradeQty
                );
                arr.add(nextCandle);
                if (arr.size() > MarketEvents.MAX_KLINES_CACHE) {
                    arr.removeFirst();
                }
            }
            klineEvents.add(new MarketKlineEvent(symbol, interval, nextCandle));
        }

        MarketFundingEvent fundingEvent = null;
        if (prevTicker.nextFundingTime() > 0L
                && nextFundingTime > prevTicker.nextFundingTime()
                && Math.abs(nowMs - prevTicker.nextFundingTime()) <= 60_000L) {
            fundingEvent = new MarketFundingEvent(
                    symbol, prevTicker.nextFundingTime(), prevTicker.fundingRate(), normalized
            );
        }
        MarketTickEvent tickEvent = new MarketTickEvent(symbol, normalized, normalized, normalized, nowMs);
        return new PendingEvents(fundingEvent, tickEvent, nextTicker, nextBook, createdTrade, klineEvents);
    }

    private void emitEvents(PendingEvents pending) {
        if (pending.funding() != null) {
            for (Consumer<MarketFundingEvent> listener : fundingListeners) {
                listener.accept(pending.funding());
            }
        }
        for (Consumer<MarketTickEvent> listener : tickListeners) {
            listener.accept(pending.tick());
        }
        emitTicker(pending.ticker());
        for (Consumer<OrderBookDto> listener : orderBookListeners) {
            listener.accept(pending.orderbook());
        }
        if (pending.trade() != null) {
            for (Consumer<MarketTradeDto> listener : tradeListeners) {
                listener.accept(pending.trade());
            }
        }
        for (MarketKlineEvent klineEvent : pending.klines()) {
            for (Consumer<MarketKlineEvent> listener : klineListeners) {
                listener.accept(klineEvent);
            }
        }
    }

    private void emitTicker(MarketTickerDto ticker) {
        for (Consumer<MarketTickerDto> listener : tickerListeners) {
            listener.accept(ticker);
        }
    }

    private void emitStatusChange(boolean isConnected, String reason) {
        FeedStatusChangeEvent event = new FeedStatusChangeEvent(isConnected, reason);
        for (Consumer<FeedStatusChangeEvent> listener : statusListeners) {
            listener.accept(event);
        }
    }

    @Override
    public MarketTickerDto getTicker(SymbolCode symbol) {
        synchronized (stateLock) {
            return tickers.get(symbol);
        }
    }

    @Override
    public List<MarketTickerDto> getAllTickers() {
        synchronized (stateLock) {
            List<MarketTickerDto> result = new ArrayList<>(SymbolCode.values().length);
            for (SymbolCode symbol : SymbolCode.values()) {
                result.add(tickers.get(symbol));
            }
            return List.copyOf(result);
        }
    }

    @Override
    public OrderBookDto getOrderBook(SymbolCode symbol, int limit) {
        int clamped = Math.max(1, Math.min(MarketEvents.MAX_ORDERBOOK_LEVELS, limit));
        synchronized (stateLock) {
            OrderBookDto book = orderbooks.get(symbol);
            int bidEnd = Math.min(clamped, book.bids().size());
            int askEnd = Math.min(clamped, book.asks().size());
            return new OrderBookDto(
                    book.symbol(),
                    List.copyOf(book.bids().subList(0, bidEnd)),
                    List.copyOf(book.asks().subList(0, askEnd)),
                    book.ts()
            );
        }
    }

    @Override
    public List<MarketTradeDto> getRecentTrades(SymbolCode symbol, int limit) {
        int clamped = Math.max(1, Math.min(MarketEvents.MAX_RECENT_TRADES, limit));
        synchronized (stateLock) {
            Deque<MarketTradeDto> deque = recentTrades.get(symbol);
            List<MarketTradeDto> result = new ArrayList<>(Math.min(clamped, deque.size()));
            int count = 0;
            for (MarketTradeDto trade : deque) {
                if (count++ >= clamped) {
                    break;
                }
                result.add(trade);
            }
            return List.copyOf(result);
        }
    }

    @Override
    public List<CandleDto> getKlines(SymbolCode symbol, KlineInterval interval, int limit) {
        int clamped = Math.max(1, Math.min(MarketEvents.MAX_KLINES_CACHE, limit));
        synchronized (stateLock) {
            List<CandleDto> arr = klines.get(symbol).get(interval);
            int from = Math.max(0, arr.size() - clamped);
            return List.copyOf(arr.subList(from, arr.size()));
        }
    }

    @Override
    public void onTick(Consumer<MarketTickEvent> listener) {
        tickListeners.addIfAbsent(listener);
    }

    @Override
    public void offTick(Consumer<MarketTickEvent> listener) {
        tickListeners.remove(listener);
    }

    @Override
    public void onTicker(Consumer<MarketTickerDto> listener) {
        tickerListeners.addIfAbsent(listener);
    }

    @Override
    public void offTicker(Consumer<MarketTickerDto> listener) {
        tickerListeners.remove(listener);
    }

    @Override
    public void onOrderBook(Consumer<OrderBookDto> listener) {
        orderBookListeners.addIfAbsent(listener);
    }

    @Override
    public void offOrderBook(Consumer<OrderBookDto> listener) {
        orderBookListeners.remove(listener);
    }

    @Override
    public void onTrade(Consumer<MarketTradeDto> listener) {
        tradeListeners.addIfAbsent(listener);
    }

    @Override
    public void offTrade(Consumer<MarketTradeDto> listener) {
        tradeListeners.remove(listener);
    }

    @Override
    public void onKline(Consumer<MarketKlineEvent> listener) {
        klineListeners.addIfAbsent(listener);
    }

    @Override
    public void offKline(Consumer<MarketKlineEvent> listener) {
        klineListeners.remove(listener);
    }

    @Override
    public void onFunding(Consumer<MarketFundingEvent> listener) {
        fundingListeners.addIfAbsent(listener);
    }

    @Override
    public void offFunding(Consumer<MarketFundingEvent> listener) {
        fundingListeners.remove(listener);
    }

    @Override
    public void onStatusChange(Consumer<FeedStatusChangeEvent> listener) {
        statusListeners.addIfAbsent(listener);
    }

    @Override
    public void offStatusChange(Consumer<FeedStatusChangeEvent> listener) {
        statusListeners.remove(listener);
    }

    @Override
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
