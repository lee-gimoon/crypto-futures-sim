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
import com.cryptofuturessim.math.TradingConstants;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Deque;
import java.util.EnumMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;

public class BinanceFeed implements MarketFeed {

    public static final String BINANCE_REST_BASE = "https://fapi.binance.com";
    public static final String BINANCE_MARKET_WS_BASE = "wss://fstream.binance.com/market/stream?streams=";
    public static final String BINANCE_PUBLIC_WS_BASE = "wss://fstream.binance.com/public/stream?streams=";

    /** {@code @markPrice@1s} and {@code @depth20@100ms} push at least once a second, so 10s of silence means a dead stream. */
    static final long DEFAULT_STALE_TIMEOUT_MS = 10_000L;
    private static final long FUNDING_ROLLOVER_WINDOW_MS = 60_000L;

    public record Options(
            String restBaseUrl,
            String wsBaseUrl,
            String publicWsBaseUrl,
            long restTimeoutMs,
            long wsConnectTimeoutMs,
            long reconnectBaseDelayMs,
            long reconnectMaxDelayMs,
            long staleTimeoutMs
    ) {
        public Options(
                String restBaseUrl,
                String wsBaseUrl,
                String publicWsBaseUrl,
                long restTimeoutMs,
                long wsConnectTimeoutMs,
                long reconnectBaseDelayMs,
                long reconnectMaxDelayMs
        ) {
            this(restBaseUrl, wsBaseUrl, publicWsBaseUrl, restTimeoutMs, wsConnectTimeoutMs,
                    reconnectBaseDelayMs, reconnectMaxDelayMs, DEFAULT_STALE_TIMEOUT_MS);
        }

        public static Options defaults() {
            return new Options(
                    BINANCE_REST_BASE,
                    BINANCE_MARKET_WS_BASE,
                    BINANCE_PUBLIC_WS_BASE,
                    4500L,
                    4500L,
                    1000L,
                    30_000L
            );
        }
    }

    public interface WsHandle {
        void close();
    }

    public interface WsCallbacks {
        void onOpen();

        void onMessage(String text);

        void onError(Throwable error);

        void onClose(String reason);
    }

    public interface BinanceTransport {
        String get(String url, long timeoutMs, AtomicBoolean cancelled) throws Exception;

        WsHandle connectWebSocket(String url, long connectTimeoutMs, WsCallbacks callbacks);
    }

    private final Object stateLock = new Object();
    private final Object timerLock = new Object();
    private final Options options;
    private final BinanceTransport transport;
    private final ObjectMapper objectMapper;

    private final AtomicLong runEpoch = new AtomicLong(0L);
    private final AtomicLong activeWsId = new AtomicLong(0L);
    private final AtomicLong activeDepthWsId = new AtomicLong(0L);
    private final AtomicInteger reconnectAttempt = new AtomicInteger(0);
    private final AtomicInteger depthReconnectAttempt = new AtomicInteger(0);
    private final AtomicReference<AtomicBoolean> bootstrapCancelRef = new AtomicReference<>();
    private final AtomicReference<WsHandle> wsHandleRef = new AtomicReference<>();
    private final AtomicReference<WsHandle> depthWsHandleRef = new AtomicReference<>();

    private ScheduledExecutorService reconnectScheduler;
    private ScheduledFuture<?> reconnectTimer;
    private ScheduledFuture<?> depthReconnectTimer;
    private ScheduledFuture<?> stalenessTimer;

    // Local monotonic receipt times: exchange timestamps would misfire on clock skew.
    private final Map<SymbolCode, Long> lastMarkPriceNanos = new ConcurrentHashMap<>();
    private volatile long lastDepthActivityNanos = 0L;

    private volatile boolean connected = false;
    private volatile boolean stopped = false;
    private volatile boolean bootstrapped = false;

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

    public BinanceFeed(Options options, BinanceTransport transport, ObjectMapper objectMapper) {
        this.options = options != null ? options : Options.defaults();
        this.transport = transport != null ? transport : new HttpClientBinanceTransport(this.options.wsConnectTimeoutMs());
        this.objectMapper = objectMapper != null ? objectMapper : new ObjectMapper();
        initSkeletonCache();
    }

    private void initSkeletonCache() {
        long nowMs = System.currentTimeMillis();
        long nextFunding = MarketEvents.getNextFundingTimeMs(nowMs);
        synchronized (stateLock) {
            for (SymbolCode symbol : SymbolCode.values()) {
                double ref = TradingConstants.spec(symbol).defaultReferencePrice();
                tickers.put(symbol, new MarketTickerDto(
                        symbol, ref, ref, ref, 0.0, 0.0, ref, ref, 0.0, 0.0, 0.0001, nextFunding, nowMs
                ));
                orderbooks.put(symbol, new OrderBookDto(symbol, List.of(), List.of(), nowMs));
                recentTrades.put(symbol, new ArrayDeque<>());
                Map<KlineInterval, List<CandleDto>> symbolKlines = new EnumMap<>(KlineInterval.class);
                for (KlineInterval interval : KlineInterval.values()) {
                    symbolKlines.put(interval, new ArrayList<>());
                }
                klines.put(symbol, symbolKlines);
            }
        }
    }

    public String buildMarketStreamUrl() {
        List<String> streams = new ArrayList<>(SymbolCode.values().length * (3 + KlineInterval.values().length));
        for (SymbolCode symbol : SymbolCode.values()) {
            String lower = symbol.name().toLowerCase(Locale.ROOT);
            streams.add(lower + "@markPrice@1s");
            streams.add(lower + "@miniTicker");
            streams.add(lower + "@aggTrade");
            for (KlineInterval interval : KlineInterval.values()) {
                streams.add(lower + "@kline_" + interval.getWireValue());
            }
        }
        return options.wsBaseUrl() + String.join("/", streams);
    }

    public String buildPublicDepthStreamUrl() {
        List<String> streams = new ArrayList<>(SymbolCode.values().length);
        for (SymbolCode symbol : SymbolCode.values()) {
            streams.add(symbol.name().toLowerCase(Locale.ROOT) + "@depth20@100ms");
        }
        return options.publicWsBaseUrl() + String.join("/", streams);
    }

    public static long calculateBackoffDelayMs(int attempt, long baseDelayMs, long maxDelayMs) {
        int clampedAttempt = Math.max(0, Math.min(attempt, 30));
        long factor = 1L << clampedAttempt;
        if (baseDelayMs > 0L && factor > Long.MAX_VALUE / baseDelayMs) {
            return maxDelayMs;
        }
        return Math.min(maxDelayMs, baseDelayMs * factor);
    }

    @Override
    public String getName() {
        return "binance";
    }

    @Override
    public void start() {
        long epoch = runEpoch.incrementAndGet();
        abortActiveBootstrap();
        stopped = false;
        connected = false;
        bootstrapped = false;
        cancelReconnectTimers();
        invalidateAndCloseSockets();

        try {
            bootstrapRest(epoch);
            if (stopped || runEpoch.get() != epoch) {
                throw new IllegalStateException("BinanceFeed stopped");
            }
            connectWebSocket(epoch);
        } catch (RuntimeException ex) {
            handleStartFailure(epoch, ex);
            throw ex;
        } catch (Exception ex) {
            RuntimeException wrapped = new IllegalStateException(
                    ex.getMessage() != null ? ex.getMessage() : "Binance bootstrap failed",
                    ex
            );
            handleStartFailure(epoch, wrapped);
            throw wrapped;
        }
    }

    private void handleStartFailure(long epoch, Exception ex) {
        if (runEpoch.get() != epoch) {
            return;
        }
        String reason = ex.getMessage() != null ? ex.getMessage() : "Binance bootstrap failed";
        connected = false;
        invalidateAndCloseSockets();
        if (!stopped) {
            emitStatusChange(false, reason);
            scheduleReconnect(epoch);
        }
    }

    @Override
    public void stop() {
        runEpoch.incrementAndGet();
        stopped = true;
        connected = false;
        bootstrapped = false;
        abortActiveBootstrap();
        cancelReconnectTimers();
        invalidateAndCloseSockets();
        shutdownScheduler();
    }

    @Override
    public boolean isConnected() {
        return connected;
    }

    public boolean isBootstrapped() {
        return bootstrapped;
    }

    public void emitStatusChange(boolean isConnected, String reason) {
        FeedStatusChangeEvent event = new FeedStatusChangeEvent(isConnected, reason);
        for (Consumer<FeedStatusChangeEvent> listener : statusListeners) {
            listener.accept(event);
        }
    }

    private void abortActiveBootstrap() {
        AtomicBoolean prev = bootstrapCancelRef.getAndSet(null);
        if (prev != null) {
            prev.set(true);
        }
    }

    private void invalidateAndCloseSockets() {
        activeWsId.incrementAndGet();
        activeDepthWsId.incrementAndGet();
        safeClose(wsHandleRef.getAndSet(null));
        safeClose(depthWsHandleRef.getAndSet(null));
    }

    private static void safeClose(WsHandle handle) {
        if (handle == null) {
            return;
        }
        try {
            handle.close();
        } catch (Exception ignored) {
            // Absorb deferred handshake/close errors
        }
    }

    private void cancelReconnectTimers() {
        synchronized (timerLock) {
            if (reconnectTimer != null) {
                reconnectTimer.cancel(false);
                reconnectTimer = null;
            }
            if (depthReconnectTimer != null) {
                depthReconnectTimer.cancel(false);
                depthReconnectTimer = null;
            }
            cancelStalenessTimerLocked();
        }
    }

    private void cancelStalenessTimerLocked() {
        if (stalenessTimer != null) {
            stalenessTimer.cancel(false);
            stalenessTimer = null;
        }
    }

    private void startStalenessWatchdog(long epoch, long wsId) {
        long now = System.nanoTime();
        for (SymbolCode symbol : SymbolCode.values()) {
            lastMarkPriceNanos.put(symbol, now);
        }
        lastDepthActivityNanos = now;
        long intervalMs = Math.max(10L, Math.min(1000L, options.staleTimeoutMs() / 4L));
        synchronized (timerLock) {
            cancelStalenessTimerLocked();
            if (stopped || runEpoch.get() != epoch || activeWsId.get() != wsId) {
                return;
            }
            stalenessTimer = ensureSchedulerLocked().scheduleWithFixedDelay(
                    () -> checkStaleness(epoch, wsId), intervalMs, intervalMs, TimeUnit.MILLISECONDS
            );
        }
    }

    /** Detects half-open sockets that stay open without delivering data. */
    private void checkStaleness(long epoch, long wsId) {
        if (stopped || !connected || runEpoch.get() != epoch || activeWsId.get() != wsId) {
            return;
        }
        long now = System.nanoTime();
        long staleNanos = TimeUnit.MILLISECONDS.toNanos(options.staleTimeoutMs());

        for (SymbolCode symbol : SymbolCode.values()) {
            if (now - lastMarkPriceNanos.getOrDefault(symbol, now) > staleNanos) {
                // Claim the socket first so a concurrent close callback does not disconnect twice
                if (activeWsId.compareAndSet(wsId, wsId + 1L)) {
                    handleDisconnect("Binance mark price stale (" + symbol + ", no update for "
                            + options.staleTimeoutMs() + "ms)");
                }
                return;
            }
        }

        long depthId = activeDepthWsId.get();
        boolean depthReconnectPending;
        synchronized (timerLock) {
            depthReconnectPending = depthReconnectTimer != null;
        }
        if (!depthReconnectPending && now - lastDepthActivityNanos > staleNanos
                && activeDepthWsId.compareAndSet(depthId, depthId + 1L)) {
            safeClose(depthWsHandleRef.getAndSet(null));
            scheduleDepthReconnect(epoch);
        }
    }

    private void shutdownScheduler() {
        synchronized (timerLock) {
            if (reconnectScheduler != null) {
                reconnectScheduler.shutdownNow();
                reconnectScheduler = null;
            }
        }
    }

    private ScheduledExecutorService ensureSchedulerLocked() {
        if (reconnectScheduler == null || reconnectScheduler.isShutdown()) {
            reconnectScheduler = Executors.newSingleThreadScheduledExecutor(r -> {
                Thread t = new Thread(r, "binance-reconnect");
                t.setDaemon(true);
                return t;
            });
        }
        return reconnectScheduler;
    }

    void bootstrapRest(long epoch) throws Exception {
        if (stopped || runEpoch.get() != epoch) {
            return;
        }
        abortActiveBootstrap();
        AtomicBoolean cancelled = new AtomicBoolean(false);
        bootstrapCancelRef.set(cancelled);

        try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
            CompletableFuture<JsonNode> tickersFuture = CompletableFuture.supplyAsync(
                    () -> fetchJsonUnchecked("/fapi/v1/ticker/24hr", cancelled), executor
            );
            CompletableFuture<JsonNode> premiumFuture = CompletableFuture.supplyAsync(
                    () -> fetchJsonUnchecked("/fapi/v1/premiumIndex", cancelled), executor
            );
            JsonNode tickers24hRaw = tickersFuture.join();
            JsonNode premiumRaw = premiumFuture.join();
            if (stopped || runEpoch.get() != epoch || cancelled.get()) {
                return;
            }

            synchronized (stateLock) {
                applyRestTickers(tickers24hRaw);
                applyRestPremiumIndex(premiumRaw);
            }

            List<CompletableFuture<Void>> symbolTasks = new ArrayList<>(SymbolCode.values().length);
            for (SymbolCode symbol : SymbolCode.values()) {
                symbolTasks.add(CompletableFuture.runAsync(() -> {
                    JsonNode depthRaw = fetchJsonUnchecked(
                            "/fapi/v1/depth?symbol=" + symbol.name() + "&limit=20", cancelled
                    );
                    JsonNode tradesRaw = fetchJsonUnchecked(
                            "/fapi/v1/trades?symbol=" + symbol.name() + "&limit=50", cancelled
                    );
                    if (stopped || runEpoch.get() != epoch || cancelled.get()) {
                        return;
                    }
                    synchronized (stateLock) {
                        applyRestDepth(symbol, depthRaw);
                        applyRestTrades(symbol, tradesRaw);
                    }
                }, executor));
            }
            CompletableFuture.allOf(symbolTasks.toArray(CompletableFuture[]::new)).join();
            if (stopped || runEpoch.get() != epoch || cancelled.get()) {
                return;
            }

            List<CompletableFuture<Void>> klineTasks = new ArrayList<>();
            for (SymbolCode symbol : SymbolCode.values()) {
                for (KlineInterval interval : KlineInterval.values()) {
                    klineTasks.add(CompletableFuture.runAsync(() -> {
                        try {
                            JsonNode raw = fetchJson(
                                    "/fapi/v1/klines?symbol=" + symbol.name()
                                            + "&interval=" + interval.getWireValue() + "&limit=300",
                                    cancelled
                            );
                            if (stopped || runEpoch.get() != epoch || cancelled.get()) {
                                return;
                            }
                            List<CandleDto> candles = parseRestKlines(raw);
                            if (!candles.isEmpty()) {
                                synchronized (stateLock) {
                                    List<CandleDto> trimmed = candles.size() > MarketEvents.MAX_KLINES_CACHE
                                            ? candles.subList(candles.size() - MarketEvents.MAX_KLINES_CACHE, candles.size())
                                            : candles;
                                    klines.get(symbol).put(interval, new ArrayList<>(trimmed));
                                }
                            }
                        } catch (Exception ignored) {
                            if (stopped || runEpoch.get() != epoch || cancelled.get()) {
                                return;
                            }
                            // Drop pre-disconnect candles instead of appending live ones after a gap;
                            // an empty interval is fetched on demand later.
                            synchronized (stateLock) {
                                klines.get(symbol).put(interval, new ArrayList<>());
                            }
                        }
                    }, executor));
                }
            }
            CompletableFuture.allOf(klineTasks.toArray(CompletableFuture[]::new)).join();
            if (stopped || runEpoch.get() != epoch || cancelled.get()) {
                return;
            }

            bootstrapped = true;
            if (connected) {
                emitStatusChange(true, null);
            }
        } catch (java.util.concurrent.CompletionException ex) {
            Throwable cause = ex.getCause();
            if (cause instanceof Exception e) {
                throw e;
            }
            throw ex;
        } finally {
            bootstrapCancelRef.compareAndSet(cancelled, null);
        }
    }

    private JsonNode fetchJsonUnchecked(String path, AtomicBoolean cancelled) {
        try {
            return fetchJson(path, cancelled);
        } catch (Exception ex) {
            throw new java.util.concurrent.CompletionException(ex);
        }
    }

    private JsonNode fetchJson(String path, AtomicBoolean cancelled) throws Exception {
        String body = transport.get(options.restBaseUrl() + path, options.restTimeoutMs(), cancelled);
        return objectMapper.readTree(body);
    }

    public List<CandleDto> fetchKlines(SymbolCode symbol, KlineInterval interval, int limit) {
        int clamped = Math.max(10, Math.min(MarketEvents.MAX_KLINES_CACHE, limit));
        try {
            String path = "/fapi/v1/klines?symbol=" + symbol.name()
                    + "&interval=" + interval.getWireValue() + "&limit=" + clamped;
            JsonNode raw = fetchJson(path, new AtomicBoolean(false));
            List<CandleDto> candles = parseRestKlines(raw);
            if (!candles.isEmpty()) {
                synchronized (stateLock) {
                    klines.get(symbol).put(interval, new ArrayList<>(candles));
                }
                int from = Math.max(0, candles.size() - clamped);
                return List.copyOf(candles.subList(from, candles.size()));
            }
        } catch (Exception ignored) {
            // Fall back to cached klines
        }
        return getKlines(symbol, interval, clamped);
    }

    private void connectWebSocket(long epoch) {
        if (stopped || runEpoch.get() != epoch) {
            throw new IllegalStateException("BinanceFeed stopped");
        }
        long myId = activeWsId.incrementAndGet();
        safeClose(wsHandleRef.getAndSet(null));

        AtomicBoolean settled = new AtomicBoolean(false);
        CompletableFuture<Void> ready = new CompletableFuture<>();
        WsCallbacks callbacks = new WsCallbacks() {
            @Override
            public void onOpen() {
                if (stopped || runEpoch.get() != epoch || activeWsId.get() != myId) {
                    if (settled.compareAndSet(false, true)) {
                        ready.completeExceptionally(new IllegalStateException("BinanceFeed stopped"));
                    }
                    return;
                }
                if (!settled.compareAndSet(false, true)) {
                    return;
                }
                if (stopped || runEpoch.get() != epoch || activeWsId.get() != myId) {
                    ready.completeExceptionally(new IllegalStateException("BinanceFeed stopped"));
                    return;
                }
                startStalenessWatchdog(epoch, myId);
                boolean wasConnected = connected;
                connected = true;
                if (!wasConnected) {
                    emitStatusChange(true, null);
                }
                connectDepthWebSocket(epoch);
                ready.complete(null);
            }

            @Override
            public void onMessage(String text) {
                if (stopped || runEpoch.get() != epoch || activeWsId.get() != myId) {
                    return;
                }
                handleWsMessage(text);
            }

            @Override
            public void onError(Throwable error) {
                String message = error != null && error.getMessage() != null
                        ? error.getMessage()
                        : "Binance WebSocket error";
                if (settled.compareAndSet(false, true)) {
                    safeClose(wsHandleRef.getAndSet(null));
                    ready.completeExceptionally(new IllegalStateException(message, error));
                    return;
                }
                if (stopped || runEpoch.get() != epoch || activeWsId.get() != myId) {
                    return;
                }
                handleDisconnect(message);
            }

            @Override
            public void onClose(String reason) {
                if (settled.compareAndSet(false, true)) {
                    safeClose(wsHandleRef.getAndSet(null));
                    ready.completeExceptionally(new IllegalStateException("Binance WebSocket closed during handshake"));
                    return;
                }
                if (stopped || runEpoch.get() != epoch || activeWsId.get() != myId) {
                    return;
                }
                handleDisconnect(reason != null ? reason : "WebSocket closed");
            }
        };

        WsHandle handle = transport.connectWebSocket(buildMarketStreamUrl(), options.wsConnectTimeoutMs(), callbacks);
        if (stopped || runEpoch.get() != epoch || activeWsId.get() != myId || ready.isCompletedExceptionally()) {
            safeClose(handle);
        } else {
            wsHandleRef.set(handle);
            if (stopped || runEpoch.get() != epoch || activeWsId.get() != myId) {
                wsHandleRef.compareAndSet(handle, null);
                safeClose(handle);
            }
        }

        try {
            ready.get(options.wsConnectTimeoutMs(), TimeUnit.MILLISECONDS);
        } catch (TimeoutException ex) {
            settled.set(true);
            activeWsId.compareAndSet(myId, myId + 1L);
            safeClose(wsHandleRef.getAndSet(null));
            throw new IllegalStateException("Binance WebSocket connection timeout", ex);
        } catch (InterruptedException ex) {
            settled.set(true);
            activeWsId.compareAndSet(myId, myId + 1L);
            safeClose(wsHandleRef.getAndSet(null));
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Binance WebSocket connection interrupted", ex);
        } catch (java.util.concurrent.ExecutionException ex) {
            Throwable cause = ex.getCause();
            if (cause instanceof RuntimeException re) {
                throw re;
            }
            throw new IllegalStateException(cause != null ? cause.getMessage() : "Binance WebSocket error", cause);
        }
    }

    private void connectDepthWebSocket(long epoch) {
        if (stopped || runEpoch.get() != epoch || !connected) {
            return;
        }
        lastDepthActivityNanos = System.nanoTime();
        long myId = activeDepthWsId.incrementAndGet();
        safeClose(depthWsHandleRef.getAndSet(null));

        WsCallbacks callbacks = new WsCallbacks() {
            @Override
            public void onOpen() {
                if (stopped || runEpoch.get() != epoch || activeDepthWsId.get() != myId) {
                    return;
                }
                depthReconnectAttempt.set(0);
            }

            @Override
            public void onMessage(String text) {
                if (stopped || runEpoch.get() != epoch || activeDepthWsId.get() != myId) {
                    return;
                }
                handleWsMessage(text);
            }

            @Override
            public void onError(Throwable error) {
                handleDepthClose(epoch, myId);
            }

            @Override
            public void onClose(String reason) {
                handleDepthClose(epoch, myId);
            }
        };

        WsHandle handle = transport.connectWebSocket(
                buildPublicDepthStreamUrl(), options.wsConnectTimeoutMs(), callbacks
        );
        if (stopped || runEpoch.get() != epoch || activeDepthWsId.get() != myId || !connected) {
            safeClose(handle);
        } else {
            depthWsHandleRef.set(handle);
            if (stopped || runEpoch.get() != epoch || activeDepthWsId.get() != myId || !connected) {
                depthWsHandleRef.compareAndSet(handle, null);
                safeClose(handle);
            }
        }
    }

    private void handleDepthClose(long epoch, long myId) {
        if (activeDepthWsId.get() != myId) {
            return;
        }
        safeClose(depthWsHandleRef.getAndSet(null));
        if (!stopped && runEpoch.get() == epoch && connected) {
            scheduleDepthReconnect(epoch);
        }
    }

    private void handleDisconnect(String reason) {
        long epoch = runEpoch.get();
        activeWsId.incrementAndGet();
        activeDepthWsId.incrementAndGet();
        safeClose(wsHandleRef.getAndSet(null));
        safeClose(depthWsHandleRef.getAndSet(null));
        synchronized (timerLock) {
            if (depthReconnectTimer != null) {
                depthReconnectTimer.cancel(false);
                depthReconnectTimer = null;
            }
            cancelStalenessTimerLocked();
        }
        boolean wasConnected = connected;
        connected = false;
        if (wasConnected) {
            emitStatusChange(false, reason);
        }
        if (!stopped) {
            scheduleReconnect(epoch);
        }
    }

    private void scheduleReconnect(long epoch) {
        if (stopped || runEpoch.get() != epoch) {
            return;
        }
        synchronized (timerLock) {
            if (stopped || runEpoch.get() != epoch || (reconnectTimer != null && !reconnectTimer.isDone())) {
                return;
            }
            int attempt = reconnectAttempt.getAndIncrement();
            long delayMs = calculateBackoffDelayMs(attempt, options.reconnectBaseDelayMs(), options.reconnectMaxDelayMs());
            ScheduledExecutorService scheduler = ensureSchedulerLocked();
            reconnectTimer = scheduler.schedule(() -> {
                synchronized (timerLock) {
                    reconnectTimer = null;
                }
                if (stopped || runEpoch.get() != epoch) {
                    return;
                }
                try {
                    // Always resync over REST: cached prices and candles are outdated after a gap.
                    bootstrapRest(epoch);
                    if (stopped || runEpoch.get() != epoch) {
                        return;
                    }
                    connectWebSocket(epoch);
                } catch (Exception ignored) {
                    if (!stopped && runEpoch.get() == epoch) {
                        scheduleReconnect(epoch);
                    }
                }
            }, delayMs, TimeUnit.MILLISECONDS);
        }
    }

    private void scheduleDepthReconnect(long epoch) {
        if (stopped || runEpoch.get() != epoch) {
            return;
        }
        synchronized (timerLock) {
            if (stopped || runEpoch.get() != epoch
                    || (depthReconnectTimer != null && !depthReconnectTimer.isDone())) {
                return;
            }
            int attempt = depthReconnectAttempt.getAndIncrement();
            long delayMs = calculateBackoffDelayMs(attempt, options.reconnectBaseDelayMs(), options.reconnectMaxDelayMs());
            ScheduledExecutorService scheduler = ensureSchedulerLocked();
            depthReconnectTimer = scheduler.schedule(() -> {
                synchronized (timerLock) {
                    depthReconnectTimer = null;
                }
                if (!stopped && runEpoch.get() == epoch && connected) {
                    connectDepthWebSocket(epoch);
                }
            }, delayMs, TimeUnit.MILLISECONDS);
        }
    }

    void handleWsMessage(String raw) {
        JsonNode parsed;
        try {
            parsed = objectMapper.readTree(raw);
        } catch (Exception ignored) {
            return;
        }
        if (parsed == null || !parsed.isObject()) {
            return;
        }
        String stream = parsed.has("stream") && parsed.get("stream").isTextual()
                ? parsed.get("stream").asText()
                : "";
        JsonNode data = parsed.has("data") && parsed.get("data").isObject() ? parsed.get("data") : parsed;

        String streamSym = stream.contains("@")
                ? stream.substring(0, stream.indexOf('@')).toUpperCase(Locale.ROOT)
                : "";
        String dataSym = data.has("s") && data.get("s").isTextual()
                ? data.get("s").asText().toUpperCase(Locale.ROOT)
                : "";
        SymbolCode symbol = parseSymbol(streamSym);
        if (symbol == null) {
            symbol = parseSymbol(dataSym);
        }
        if (symbol == null) {
            return;
        }

        String eventType = data.has("e") && data.get("e").isTextual() ? data.get("e").asText() : "";
        if ("markPriceUpdate".equals(eventType) || stream.contains("@markPrice")) {
            handleMarkPriceUpdate(symbol, data);
        } else if ("24hrMiniTicker".equals(eventType) || "24hrTicker".equals(eventType)
                || stream.contains("@miniTicker") || stream.contains("@ticker")) {
            handleTickerUpdate(symbol, eventType, data);
        } else if ("depthUpdate".equals(eventType) || stream.contains("@depth20")) {
            handleDepthUpdate(symbol, data);
        } else if ("aggTrade".equals(eventType) || stream.contains("@aggTrade")) {
            handleAggTrade(symbol, data);
        } else if ("kline".equals(eventType) || stream.contains("@kline_")) {
            handleKlineUpdate(symbol, data);
        }
    }

    private void handleMarkPriceUpdate(SymbolCode symbol, JsonNode data) {
        Double markPrice = parsePositive(data.get("p"));
        if (markPrice == null) {
            return;
        }
        lastMarkPriceNanos.put(symbol, System.nanoTime());
        // Reset the backoff on real data, so a socket that opens but stays silent keeps backing off.
        reconnectAttempt.set(0);
        MarketFundingEvent fundingEvent = null;
        MarketTickEvent tickEvent;
        MarketTickerDto updated;
        synchronized (stateLock) {
            MarketTickerDto ticker = tickers.get(symbol);
            long prevNextFunding = ticker.nextFundingTime();
            double prevFundingRate = ticker.fundingRate();
            double indexPrice = toPositive(data.get("P"), ticker.indexPrice());
            double fundingRate = toFinite(data.get("r"), ticker.fundingRate());
            long nextFunding = (long) toPositive(data.get("T"), ticker.nextFundingTime());
            long ts = (long) toPositive(data.get("E"), System.currentTimeMillis());

            updated = new MarketTickerDto(
                    symbol, ticker.lastPrice(), markPrice, indexPrice,
                    ticker.priceChange24h(), ticker.priceChangePercent24h(),
                    ticker.high24h(), ticker.low24h(), ticker.volume24h(), ticker.quoteVolume24h(),
                    fundingRate, nextFunding, ts
            );
            tickers.put(symbol, updated);
            if (bootstrapped && prevNextFunding > 0L && nextFunding > prevNextFunding
                    && Math.abs(ts - prevNextFunding) <= FUNDING_ROLLOVER_WINDOW_MS) {
                fundingEvent = new MarketFundingEvent(symbol, prevNextFunding, prevFundingRate, markPrice);
            }
            tickEvent = new MarketTickEvent(symbol, markPrice, updated.lastPrice(), indexPrice, ts);
        }
        if (fundingEvent != null) {
            for (Consumer<MarketFundingEvent> listener : fundingListeners) {
                listener.accept(fundingEvent);
            }
        }
        for (Consumer<MarketTickEvent> listener : tickListeners) {
            listener.accept(tickEvent);
        }
        for (Consumer<MarketTickerDto> listener : tickerListeners) {
            listener.accept(updated);
        }
    }

    private void handleTickerUpdate(SymbolCode symbol, String eventType, JsonNode data) {
        Double close = parsePositive(data.get("c"));
        if (close == null) {
            return;
        }
        MarketTickerDto updated;
        synchronized (stateLock) {
            MarketTickerDto ticker = tickers.get(symbol);
            double open = toPositive(data.get("o"), close);
            double computedChange = close - open;
            double computedPct = open > 0.0 ? (computedChange / open) * 100.0 : 0.0;
            double priceChange = "24hrTicker".equals(eventType) && data.has("p")
                    ? toFinite(data.get("p"), computedChange)
                    : computedChange;
            double priceChangePct = "24hrTicker".equals(eventType) && data.has("P")
                    ? toFinite(data.get("P"), computedPct)
                    : computedPct;
            long ts = (long) toPositive(data.get("E"), System.currentTimeMillis());

            updated = new MarketTickerDto(
                    symbol, close, ticker.markPrice(), ticker.indexPrice(),
                    priceChange, priceChangePct,
                    toPositive(data.get("h"), ticker.high24h()),
                    toPositive(data.get("l"), ticker.low24h()),
                    toNonNegative(data.get("v"), ticker.volume24h()),
                    toNonNegative(data.get("q"), ticker.quoteVolume24h()),
                    ticker.fundingRate(), ticker.nextFundingTime(), ts
            );
            tickers.put(symbol, updated);
        }
        for (Consumer<MarketTickerDto> listener : tickerListeners) {
            listener.accept(updated);
        }
    }

    private void handleDepthUpdate(SymbolCode symbol, JsonNode data) {
        JsonNode rawBids = data.has("b") ? data.get("b") : data.get("bids");
        JsonNode rawAsks = data.has("a") ? data.get("a") : data.get("asks");
        List<List<Double>> bids = parseOrderBookLevels(rawBids, 20);
        List<List<Double>> asks = parseOrderBookLevels(rawAsks, 20);
        if (bids.isEmpty() && asks.isEmpty()) {
            return;
        }
        lastDepthActivityNanos = System.nanoTime();
        long ts = (long) pickPositive(data.get("E"), data.get("T"), System.currentTimeMillis());
        OrderBookDto book = new OrderBookDto(symbol, bids, asks, ts);
        synchronized (stateLock) {
            orderbooks.put(symbol, book);
        }
        for (Consumer<OrderBookDto> listener : orderBookListeners) {
            listener.accept(book);
        }
    }

    private void handleAggTrade(SymbolCode symbol, JsonNode data) {
        Double price = parsePositive(data.get("p"));
        Double quantity = parsePositive(data.get("q"));
        if (price == null || quantity == null) {
            return;
        }
        long time = (long) pickPositive(data.get("T"), data.get("E"), System.currentTimeMillis());
        String tradeId = extractNonBlankId(data.get("a"), symbol.name() + "-" + time);
        boolean isBuyerMaker = data.has("m") && data.get("m").asBoolean(false);
        MarketTradeDto trade = new MarketTradeDto(tradeId, symbol, price, quantity, isBuyerMaker, time);
        synchronized (stateLock) {
            Deque<MarketTradeDto> arr = recentTrades.get(symbol);
            arr.addFirst(trade);
            while (arr.size() > MarketEvents.MAX_RECENT_TRADES) {
                arr.removeLast();
            }
            MarketTickerDto ticker = tickers.get(symbol);
            tickers.put(symbol, new MarketTickerDto(
                    symbol, price, ticker.markPrice(), ticker.indexPrice(),
                    ticker.priceChange24h(), ticker.priceChangePercent24h(),
                    ticker.high24h(), ticker.low24h(), ticker.volume24h(), ticker.quoteVolume24h(),
                    ticker.fundingRate(), ticker.nextFundingTime(), time
            ));
        }
        for (Consumer<MarketTradeDto> listener : tradeListeners) {
            listener.accept(trade);
        }
    }

    private void handleKlineUpdate(SymbolCode symbol, JsonNode data) {
        JsonNode k = data.get("k");
        if (k == null || !k.isObject()) {
            return;
        }
        KlineInterval interval = parseInterval(k.has("i") && k.get("i").isTextual() ? k.get("i").asText() : null);
        if (interval == null) {
            return;
        }
        Double openTimeMs = parsePositive(k.get("t"));
        Double open = parsePositive(k.get("o"));
        Double high = parsePositive(k.get("h"));
        Double low = parsePositive(k.get("l"));
        Double close = parsePositive(k.get("c"));
        Double volume = parseNonNegative(k.get("v"));
        if (openTimeMs == null || open == null || high == null || low == null || close == null || volume == null) {
            return;
        }
        long time = (long) Math.floor(openTimeMs / 1000.0);
        if (time <= 0L) {
            return;
        }
        CandleDto candle = new CandleDto(time, open, high, low, close, volume);
        synchronized (stateLock) {
            List<CandleDto> arr = klines.get(symbol).get(interval);
            CandleDto last = arr.isEmpty() ? null : arr.getLast();
            if (last != null && last.time() == candle.time()) {
                arr.set(arr.size() - 1, candle);
            } else if (last == null || candle.time() > last.time()) {
                arr.add(candle);
                if (arr.size() > MarketEvents.MAX_KLINES_CACHE) {
                    arr.removeFirst();
                }
            }
        }
        MarketKlineEvent event = new MarketKlineEvent(symbol, interval, candle);
        for (Consumer<MarketKlineEvent> listener : klineListeners) {
            listener.accept(event);
        }
    }

    private void applyRestTickers(JsonNode raw) {
        if (raw == null || !raw.isArray()) {
            return;
        }
        for (JsonNode item : raw) {
            if (!item.isObject()) {
                continue;
            }
            SymbolCode sym = parseSymbol(item.has("symbol") && item.get("symbol").isTextual()
                    ? item.get("symbol").asText() : null);
            if (sym == null) {
                continue;
            }
            MarketTickerDto t = tickers.get(sym);
            tickers.put(sym, new MarketTickerDto(
                    sym,
                    toPositive(item.get("lastPrice"), t.lastPrice()),
                    t.markPrice(),
                    t.indexPrice(),
                    toFinite(item.get("priceChange"), t.priceChange24h()),
                    toFinite(item.get("priceChangePercent"), t.priceChangePercent24h()),
                    toPositive(item.get("highPrice"), t.high24h()),
                    toPositive(item.get("lowPrice"), t.low24h()),
                    toNonNegative(item.get("volume"), t.volume24h()),
                    toNonNegative(item.get("quoteVolume"), t.quoteVolume24h()),
                    t.fundingRate(),
                    t.nextFundingTime(),
                    (long) toPositive(item.get("closeTime"), System.currentTimeMillis())
            ));
        }
    }

    private void applyRestPremiumIndex(JsonNode raw) {
        if (raw == null || !raw.isArray()) {
            return;
        }
        for (JsonNode item : raw) {
            if (!item.isObject()) {
                continue;
            }
            SymbolCode sym = parseSymbol(item.has("symbol") && item.get("symbol").isTextual()
                    ? item.get("symbol").asText() : null);
            if (sym == null) {
                continue;
            }
            MarketTickerDto t = tickers.get(sym);
            long ts = (long) toPositive(item.get("time"), System.currentTimeMillis());
            long nextFunding = (long) toPositive(item.get("nextFundingTime"), t.nextFundingTime());
            // A funding slot that rolled over while we were disconnected is kept as-is so
            // the first live markPrice update still emits its funding event.
            boolean rolledOverWhileOffline = bootstrapped
                    && t.nextFundingTime() > 0L
                    && nextFunding > t.nextFundingTime()
                    && Math.abs(ts - t.nextFundingTime()) <= FUNDING_ROLLOVER_WINDOW_MS;
            tickers.put(sym, new MarketTickerDto(
                    sym,
                    t.lastPrice(),
                    toPositive(item.get("markPrice"), t.markPrice()),
                    toPositive(item.get("indexPrice"), t.indexPrice()),
                    t.priceChange24h(),
                    t.priceChangePercent24h(),
                    t.high24h(),
                    t.low24h(),
                    t.volume24h(),
                    t.quoteVolume24h(),
                    rolledOverWhileOffline
                            ? t.fundingRate()
                            : toFinite(item.get("lastFundingRate"), t.fundingRate()),
                    rolledOverWhileOffline ? t.nextFundingTime() : nextFunding,
                    ts
            ));
        }
    }

    private void applyRestDepth(SymbolCode symbol, JsonNode raw) {
        if (raw == null || !raw.isObject()) {
            return;
        }
        List<List<Double>> bids = parseOrderBookLevels(raw.get("bids"), 20);
        List<List<Double>> asks = parseOrderBookLevels(raw.get("asks"), 20);
        if (!bids.isEmpty() || !asks.isEmpty()) {
            long ts = (long) pickPositive(raw.get("E"), raw.get("T"), System.currentTimeMillis());
            orderbooks.put(symbol, new OrderBookDto(symbol, bids, asks, ts));
        }
    }

    private void applyRestTrades(SymbolCode symbol, JsonNode raw) {
        if (raw == null || !raw.isArray()) {
            return;
        }
        List<MarketTradeDto> parsed = new ArrayList<>();
        for (JsonNode item : raw) {
            if (!item.isObject()) {
                continue;
            }
            Double price = parsePositive(item.get("price"));
            Double qty = parsePositive(item.get("qty"));
            Double time = parsePositive(item.get("time"));
            if (price == null || qty == null || time == null) {
                continue;
            }
            long timeMs = time.longValue();
            String id = extractNonBlankId(item.get("id"), symbol.name() + "-" + timeMs);
            boolean isBuyerMaker = item.has("isBuyerMaker") && item.get("isBuyerMaker").asBoolean(false);
            parsed.add(new MarketTradeDto(id, symbol, price, qty, isBuyerMaker, timeMs));
        }
        parsed.sort(Comparator.comparingLong(MarketTradeDto::time).reversed());
        Deque<MarketTradeDto> deque = recentTrades.get(symbol);
        deque.clear();
        int cap = Math.min(MarketEvents.MAX_RECENT_TRADES, parsed.size());
        for (int i = 0; i < cap; i++) {
            deque.addLast(parsed.get(i));
        }
    }

    private static List<List<Double>> parseOrderBookLevels(JsonNode raw, int limit) {
        if (raw == null || !raw.isArray()) {
            return List.of();
        }
        List<List<Double>> result = new ArrayList<>();
        for (JsonNode item : raw) {
            if (!item.isArray() || item.size() < 2) {
                continue;
            }
            Double price = parsePositive(item.get(0));
            Double qty = parsePositive(item.get(1));
            if (price != null && qty != null) {
                result.add(List.of(price, qty));
                if (result.size() >= limit) {
                    break;
                }
            }
        }
        return List.copyOf(result);
    }

    private static List<CandleDto> parseRestKlines(JsonNode raw) {
        if (raw == null || !raw.isArray()) {
            return List.of();
        }
        List<CandleDto> candles = new ArrayList<>();
        for (JsonNode row : raw) {
            if (!row.isArray() || row.size() < 6) {
                continue;
            }
            Double openTimeMs = parsePositive(row.get(0));
            Double open = parsePositive(row.get(1));
            Double high = parsePositive(row.get(2));
            Double low = parsePositive(row.get(3));
            Double close = parsePositive(row.get(4));
            Double volume = parseNonNegative(row.get(5));
            if (openTimeMs == null || open == null || high == null || low == null || close == null || volume == null) {
                continue;
            }
            long time = (long) Math.floor(openTimeMs / 1000.0);
            if (time <= 0L) {
                continue;
            }
            candles.add(new CandleDto(time, open, high, low, close, volume));
        }
        return candles;
    }

    private static Double parseStrictFinite(JsonNode node) {
        if (node == null || node.isNull() || node.isBoolean() || node.isArray() || node.isObject()) {
            return null;
        }
        double value;
        if (node.isNumber()) {
            value = node.doubleValue();
        } else if (node.isTextual()) {
            String trimmed = node.asText().trim();
            if (trimmed.isEmpty()) {
                return null;
            }
            try {
                value = Double.parseDouble(trimmed);
            } catch (NumberFormatException ignored) {
                return null;
            }
        } else {
            return null;
        }
        if (!Double.isFinite(value)) {
            return null;
        }
        return value == 0.0 ? 0.0 : value;
    }

    private static Double parsePositive(JsonNode node) {
        Double v = parseStrictFinite(node);
        return (v != null && v > 0.0) ? v : null;
    }

    private static Double parseNonNegative(JsonNode node) {
        Double v = parseStrictFinite(node);
        return (v != null && v >= 0.0) ? v : null;
    }

    private static double toFinite(JsonNode node, double fallback) {
        Double v = parseStrictFinite(node);
        return v != null ? v : fallback;
    }

    private static double toPositive(JsonNode node, double fallback) {
        Double v = parsePositive(node);
        return v != null ? v : fallback;
    }

    private static double toNonNegative(JsonNode node, double fallback) {
        Double v = parseNonNegative(node);
        return v != null ? v : fallback;
    }

    private static double pickPositive(JsonNode primary, JsonNode secondary, double fallback) {
        Double p = parsePositive(primary);
        if (p != null) {
            return p;
        }
        Double s = parsePositive(secondary);
        return s != null ? s : fallback;
    }

    private static String extractNonBlankId(JsonNode node, String fallback) {
        if (node == null || node.isNull() || node.isArray() || node.isObject() || node.isBoolean()) {
            return fallback;
        }
        String text = node.asText().trim();
        return text.isEmpty() ? fallback : text;
    }

    private static SymbolCode parseSymbol(String raw) {
        if (raw == null || raw.isEmpty()) {
            return null;
        }
        for (SymbolCode symbol : SymbolCode.values()) {
            if (symbol.name().equals(raw)) {
                return symbol;
            }
        }
        return null;
    }

    private static KlineInterval parseInterval(String raw) {
        if (raw == null || raw.isEmpty()) {
            return null;
        }
        for (KlineInterval interval : KlineInterval.values()) {
            if (interval.getWireValue().equals(raw)) {
                return interval;
            }
        }
        return null;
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

    private static final class HttpClientBinanceTransport implements BinanceTransport {

        private final HttpClient httpClient;

        HttpClientBinanceTransport(long connectTimeoutMs) {
            this.httpClient = HttpClient.newBuilder()
                    .connectTimeout(Duration.ofMillis(Math.max(100L, connectTimeoutMs)))
                    .build();
        }

        @Override
        public String get(String url, long timeoutMs, AtomicBoolean cancelled) throws Exception {
            if (cancelled.get()) {
                throw new IllegalStateException("Binance REST request cancelled");
            }
            HttpRequest request = HttpRequest.newBuilder(URI.create(url))
                    .timeout(Duration.ofMillis(Math.max(100L, timeoutMs)))
                    .GET()
                    .build();
            HttpResponse<String> response = httpClient.send(request, HttpResponse.BodyHandlers.ofString());
            if (cancelled.get()) {
                throw new IllegalStateException("Binance REST request cancelled");
            }
            if (response.statusCode() < 200 || response.statusCode() >= 300) {
                throw new IllegalStateException("Binance REST " + url + " failed with status " + response.statusCode());
            }
            return response.body();
        }

        @Override
        public WsHandle connectWebSocket(String url, long connectTimeoutMs, WsCallbacks callbacks) {
            AtomicBoolean closed = new AtomicBoolean(false);
            WebSocket.Listener listener = new WebSocket.Listener() {
                private final StringBuilder buffer = new StringBuilder();

                @Override
                public void onOpen(WebSocket webSocket) {
                    if (closed.get()) {
                        webSocket.abort();
                        return;
                    }
                    webSocket.request(1);
                    callbacks.onOpen();
                }

                @Override
                public CompletionStage<?> onText(WebSocket webSocket, CharSequence data, boolean last) {
                    buffer.append(data);
                    if (last) {
                        String message = buffer.toString();
                        buffer.setLength(0);
                        callbacks.onMessage(message);
                    }
                    webSocket.request(1);
                    return null;
                }

                @Override
                public void onError(WebSocket webSocket, Throwable error) {
                    callbacks.onError(error);
                }

                @Override
                public CompletionStage<?> onClose(WebSocket webSocket, int statusCode, String reason) {
                    callbacks.onClose(reason != null && !reason.isBlank() ? reason : "WebSocket closed");
                    return null;
                }
            };

            CompletableFuture<WebSocket> future = httpClient.newWebSocketBuilder()
                    .connectTimeout(Duration.ofMillis(Math.max(100L, connectTimeoutMs)))
                    .buildAsync(URI.create(url), listener);
            future.whenComplete((ws, err) -> {
                if (err != null) {
                    callbacks.onError(err);
                } else if (closed.get() && ws != null) {
                    ws.abort();
                }
            });

            return () -> {
                closed.set(true);
                if (!future.isDone()) {
                    future.cancel(true);
                }
                WebSocket ws = future.getNow(null);
                if (ws != null) {
                    ws.abort();
                }
            };
        }
    }
}
