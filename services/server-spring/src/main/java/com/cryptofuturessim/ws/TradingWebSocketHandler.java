package com.cryptofuturessim.ws;

import com.cryptofuturessim.domain.enums.KlineInterval;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.dto.MarketDtos.MarketTickerDto;
import com.cryptofuturessim.dto.MarketDtos.MarketTradeDto;
import com.cryptofuturessim.dto.MarketDtos.OrderBookDto;
import com.cryptofuturessim.dto.WsDtos.AccountUpdateMessage;
import com.cryptofuturessim.dto.WsDtos.AggTradeMessage;
import com.cryptofuturessim.dto.WsDtos.KlineUpdateMessage;
import com.cryptofuturessim.dto.WsDtos.MarketSnapshotMessage;
import com.cryptofuturessim.dto.WsDtos.OrderBookUpdateMessage;
import com.cryptofuturessim.dto.WsDtos.PingMessage;
import com.cryptofuturessim.dto.WsDtos.PongMessage;
import com.cryptofuturessim.dto.WsDtos.SubscribeMarketMessage;
import com.cryptofuturessim.dto.WsDtos.TickersUpdateMessage;
import com.cryptofuturessim.dto.WsDtos.WsClientMessage;
import com.cryptofuturessim.dto.WsDtos.WsServerMessage;
import com.cryptofuturessim.dto.WsDtos.WsUserEventMessage;
import com.cryptofuturessim.engine.AccountQueryService;
import com.cryptofuturessim.engine.EngineNotifier;
import com.cryptofuturessim.engine.FundingMonitor;
import com.cryptofuturessim.engine.LiquidationMonitor;
import com.cryptofuturessim.engine.TradingEngineService;
import com.cryptofuturessim.engine.UserSnapshotResult;
import com.cryptofuturessim.market.MarketEvents.MarketHubStatusChangeEvent;
import com.cryptofuturessim.market.MarketEvents.MarketKlineEvent;
import com.cryptofuturessim.market.MarketHub;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;
import java.util.function.Predicate;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.ConcurrentWebSocketSessionDecorator;
import org.springframework.web.socket.handler.TextWebSocketHandler;

@Component
public class TradingWebSocketHandler extends TextWebSocketHandler implements EngineNotifier {

    private static final Logger log = LoggerFactory.getLogger(TradingWebSocketHandler.class);
    private static final int SEND_TIME_LIMIT_MS = 5_000;
    private static final int BUFFER_SIZE_LIMIT_BYTES = 256 * 1024;
    private static final int SNAPSHOT_ORDERBOOK_LIMIT = 20;
    private static final int SNAPSHOT_RECENT_TRADES_LIMIT = 50;
    private static final SymbolCode DEFAULT_SYMBOL = SymbolCode.BTCUSDT;
    private static final KlineInterval DEFAULT_INTERVAL = KlineInterval._15M;

    private final MarketHub marketHub;
    private final AccountQueryService accountQueryService;
    private final TradingEngineService tradingEngineService;
    private final LiquidationMonitor liquidationMonitor;
    private final FundingMonitor fundingMonitor;
    private final ObjectMapper objectMapper;

    private final Map<String, ClientState> clientsBySessionId = new ConcurrentHashMap<>();
    private final Map<String, Set<ClientState>> userClients = new ConcurrentHashMap<>();

    private final Consumer<MarketTickerDto> onTicker = ticker -> broadcastTickers();
    private final Consumer<MarketHubStatusChangeEvent> onStatusChange = ev -> broadcastTickers();
    private final Consumer<OrderBookDto> onOrderBook = orderbook ->
            broadcastToMatching(
                    clientsBySessionId.values(),
                    client -> client.symbol == orderbook.symbol(),
                    new OrderBookUpdateMessage(orderbook)
            );
    private final Consumer<MarketTradeDto> onTrade = trade ->
            broadcastToMatching(
                    clientsBySessionId.values(),
                    client -> client.symbol == trade.symbol(),
                    new AggTradeMessage(trade)
            );
    private final Consumer<MarketKlineEvent> onKline = ev ->
            broadcastToMatching(
                    clientsBySessionId.values(),
                    client -> client.symbol == ev.symbol() && client.interval == ev.interval(),
                    new KlineUpdateMessage(ev.symbol(), ev.interval(), ev.candle())
            );

    public TradingWebSocketHandler(
            MarketHub marketHub,
            AccountQueryService accountQueryService,
            TradingEngineService tradingEngineService,
            LiquidationMonitor liquidationMonitor,
            FundingMonitor fundingMonitor,
            ObjectMapper objectMapper
    ) {
        this.marketHub = marketHub;
        this.accountQueryService = accountQueryService;
        this.tradingEngineService = tradingEngineService;
        this.liquidationMonitor = liquidationMonitor;
        this.fundingMonitor = fundingMonitor;
        this.objectMapper = objectMapper;
    }

    @PostConstruct
    public void init() {
        marketHub.onTicker(onTicker);
        marketHub.onStatusChange(onStatusChange);
        marketHub.onOrderBook(onOrderBook);
        marketHub.onTrade(onTrade);
        marketHub.onKline(onKline);
        tradingEngineService.setNotifier(this);
        liquidationMonitor.setNotifier(this);
        fundingMonitor.setNotifier(this);
    }

    @PreDestroy
    public void destroy() {
        marketHub.offTicker(onTicker);
        marketHub.offStatusChange(onStatusChange);
        marketHub.offOrderBook(onOrderBook);
        marketHub.offTrade(onTrade);
        marketHub.offKline(onKline);
        tradingEngineService.setNotifier(null);
        liquidationMonitor.setNotifier(null);
        fundingMonitor.setNotifier(null);

        for (ClientState client : List.copyOf(clientsBySessionId.values())) {
            try {
                if (client.session.isOpen()) {
                    client.session.close();
                }
            } catch (IOException | RuntimeException ignored) {
                // Ignore close errors during shutdown
            }
        }
        clientsBySessionId.clear();
        userClients.clear();
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) {
        Object attr = session.getAttributes().get(WsAuthHandshakeInterceptor.USER_ID_ATTRIBUTE);
        String userId = attr instanceof String s && !s.isBlank() ? s : null;
        WebSocketSession safeSession = new ConcurrentWebSocketSessionDecorator(
                session, SEND_TIME_LIMIT_MS, BUFFER_SIZE_LIMIT_BYTES
        );
        ClientState client = new ClientState(safeSession, userId, DEFAULT_SYMBOL, DEFAULT_INTERVAL);

        clientsBySessionId.put(session.getId(), client);
        if (userId != null) {
            userClients.compute(userId, (uid, existing) -> {
                Set<ClientState> set = existing != null ? existing : ConcurrentHashMap.newKeySet();
                set.add(client);
                return set;
            });
        }

        sendSnapshot(client);

        if (userId != null) {
            try {
                UserSnapshotResult snapshot = accountQueryService.buildUserSnapshot(userId);
                if (client.session.isOpen()) {
                    sendMessage(client, new AccountUpdateMessage(
                            snapshot.account(),
                            snapshot.positions(),
                            snapshot.openOrders()
                    ));
                }
            } catch (RuntimeException ex) {
                log.debug("[WebSocket] Ignoring initial account snapshot error for user {}: {}",
                        userId, ex.getMessage());
            }
        }
    }

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) {
        ClientState client = clientsBySessionId.get(session.getId());
        if (client == null) {
            return;
        }

        WsClientMessage parsed;
        try {
            parsed = objectMapper.readValue(message.getPayload(), WsClientMessage.class);
        } catch (JsonProcessingException | IllegalArgumentException ex) {
            return;
        }

        if (parsed instanceof PingMessage) {
            sendMessage(client, new PongMessage(System.currentTimeMillis()));
            return;
        }

        if (parsed instanceof SubscribeMarketMessage sub) {
            if (sub.symbol() == null || sub.interval() == null) {
                return;
            }
            client.symbol = sub.symbol();
            client.interval = sub.interval();
            sendSnapshot(client);
        }
    }

    @Override
    public void handleTransportError(WebSocketSession session, Throwable exception) {
        log.debug("[WebSocket] Transport error for session {}: {}", session.getId(), exception.getMessage());
        removeClient(session.getId());
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        removeClient(session.getId());
    }

    @Override
    public void notifyAccountUpdate(String userId, AccountSnapshotPayload payload) {
        Set<ClientState> targets = userClients.get(userId);
        if (targets == null || targets.isEmpty()) {
            return;
        }
        String raw = serialize(new AccountUpdateMessage(
                payload.account(),
                payload.positions(),
                payload.openOrders()
        ));
        if (raw == null) {
            return;
        }
        for (ClientState client : List.copyOf(targets)) {
            sendRaw(client, raw);
        }
    }

    @Override
    public void notifyUserEvent(String userId, UserEventPayload event) {
        Set<ClientState> targets = userClients.get(userId);
        if (targets == null || targets.isEmpty()) {
            return;
        }
        String raw = serialize(new WsUserEventMessage(
                event.eventType(),
                event.title(),
                event.message(),
                event.symbol(),
                event.pnl(),
                System.currentTimeMillis()
        ));
        if (raw == null) {
            return;
        }
        for (ClientState client : List.copyOf(targets)) {
            sendRaw(client, raw);
        }
    }

    private void removeClient(String sessionId) {
        ClientState client = clientsBySessionId.remove(sessionId);
        if (client == null) {
            return;
        }
        if (client.userId != null) {
            userClients.computeIfPresent(client.userId, (uid, set) -> {
                set.remove(client);
                return set.isEmpty() ? null : set;
            });
        }
    }

    private void sendSnapshot(ClientState client) {
        SymbolCode symbol = client.symbol;
        sendMessage(client, new MarketSnapshotMessage(
                marketHub.getFeedSource(),
                marketHub.getAllTickers(),
                marketHub.getOrderBook(symbol, SNAPSHOT_ORDERBOOK_LIMIT),
                marketHub.getRecentTrades(symbol, SNAPSHOT_RECENT_TRADES_LIMIT)
        ));
    }

    private void broadcastTickers() {
        if (clientsBySessionId.isEmpty()) {
            return;
        }
        String raw = serialize(new TickersUpdateMessage(
                marketHub.getFeedSource(),
                marketHub.getAllTickers()
        ));
        if (raw == null) {
            return;
        }
        for (ClientState client : List.copyOf(clientsBySessionId.values())) {
            sendRaw(client, raw);
        }
    }

    private void broadcastToMatching(
            Collection<ClientState> candidates,
            Predicate<ClientState> matcher,
            WsServerMessage message
    ) {
        if (candidates.isEmpty()) {
            return;
        }
        String raw = null;
        for (ClientState client : List.copyOf(candidates)) {
            if (!matcher.test(client)) {
                continue;
            }
            if (raw == null) {
                raw = serialize(message);
                if (raw == null) {
                    return;
                }
            }
            sendRaw(client, raw);
        }
    }

    private void sendMessage(ClientState client, WsServerMessage message) {
        if (!client.session.isOpen()) {
            return;
        }
        String raw = serialize(message);
        if (raw != null) {
            sendRaw(client, raw);
        }
    }

    private void sendRaw(ClientState client, String raw) {
        if (!client.session.isOpen()) {
            removeClient(client.session.getId());
            return;
        }
        try {
            client.session.sendMessage(new TextMessage(raw));
        } catch (IOException | RuntimeException ex) {
            log.debug("[WebSocket] Send failed for session {}: {}", client.session.getId(), ex.getMessage());
            removeClient(client.session.getId());
            try {
                if (client.session.isOpen()) {
                    client.session.close();
                }
            } catch (IOException | RuntimeException ignored) {
                // Ignore close errors after send failure
            }
        }
    }

    private String serialize(WsServerMessage message) {
        try {
            return objectMapper.writeValueAsString(message);
        } catch (JsonProcessingException ex) {
            log.error("[WebSocket] Failed to serialize message {}", message.getClass().getSimpleName(), ex);
            return null;
        }
    }

    private static final class ClientState {
        final WebSocketSession session;
        final String userId;
        volatile SymbolCode symbol;
        volatile KlineInterval interval;

        ClientState(WebSocketSession session, String userId, SymbolCode symbol, KlineInterval interval) {
            this.session = session;
            this.userId = userId;
            this.symbol = symbol;
            this.interval = interval;
        }
    }
}
