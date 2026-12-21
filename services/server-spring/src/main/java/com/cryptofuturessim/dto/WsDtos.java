package com.cryptofuturessim.dto;

import com.cryptofuturessim.domain.enums.FeedSource;
import com.cryptofuturessim.domain.enums.KlineInterval;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.enums.UserEventType;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonSubTypes;
import com.fasterxml.jackson.annotation.JsonTypeInfo;
import java.util.List;

public final class WsDtos {

    private WsDtos() {
    }

    @JsonTypeInfo(use = JsonTypeInfo.Id.NAME, include = JsonTypeInfo.As.PROPERTY, property = "type")
    @JsonSubTypes({
            @JsonSubTypes.Type(value = SubscribeMarketMessage.class, name = "SUBSCRIBE_MARKET"),
            @JsonSubTypes.Type(value = PingMessage.class, name = "PING")
    })
    public sealed interface WsClientMessage permits SubscribeMarketMessage, PingMessage {
    }

    public record SubscribeMarketMessage(
            SymbolCode symbol,
            KlineInterval interval
    ) implements WsClientMessage {
    }

    public record PingMessage() implements WsClientMessage {
    }

    @JsonTypeInfo(use = JsonTypeInfo.Id.NAME, include = JsonTypeInfo.As.PROPERTY, property = "type")
    @JsonSubTypes({
            @JsonSubTypes.Type(value = MarketSnapshotMessage.class, name = "MARKET_SNAPSHOT"),
            @JsonSubTypes.Type(value = TickersUpdateMessage.class, name = "TICKERS_UPDATE"),
            @JsonSubTypes.Type(value = OrderBookUpdateMessage.class, name = "ORDERBOOK_UPDATE"),
            @JsonSubTypes.Type(value = AggTradeMessage.class, name = "AGG_TRADE"),
            @JsonSubTypes.Type(value = KlineUpdateMessage.class, name = "KLINE_UPDATE"),
            @JsonSubTypes.Type(value = AccountUpdateMessage.class, name = "ACCOUNT_UPDATE"),
            @JsonSubTypes.Type(value = WsUserEventMessage.class, name = "USER_EVENT"),
            @JsonSubTypes.Type(value = PongMessage.class, name = "PONG")
    })
    public sealed interface WsServerMessage permits
            MarketSnapshotMessage,
            TickersUpdateMessage,
            OrderBookUpdateMessage,
            AggTradeMessage,
            KlineUpdateMessage,
            AccountUpdateMessage,
            WsUserEventMessage,
            PongMessage {
    }

    public record MarketSnapshotMessage(
            FeedSource feedSource,
            List<MarketDtos.MarketTickerDto> tickers,
            MarketDtos.OrderBookDto orderbook,
            List<MarketDtos.MarketTradeDto> recentTrades
    ) implements WsServerMessage {
    }

    public record TickersUpdateMessage(
            FeedSource feedSource,
            List<MarketDtos.MarketTickerDto> tickers
    ) implements WsServerMessage {
    }

    public record OrderBookUpdateMessage(
            MarketDtos.OrderBookDto orderbook
    ) implements WsServerMessage {
    }

    public record AggTradeMessage(
            MarketDtos.MarketTradeDto trade
    ) implements WsServerMessage {
    }

    public record KlineUpdateMessage(
            SymbolCode symbol,
            KlineInterval interval,
            MarketDtos.CandleDto candle
    ) implements WsServerMessage {
    }

    public record AccountUpdateMessage(
            AccountDtos.AccountSummaryDto account,
            List<PositionDtos.EnrichedPositionDto> positions,
            List<OrderDtos.OrderDto> openOrders
    ) implements WsServerMessage {
    }

    public record WsUserEventMessage(
            UserEventType eventType,
            String title,
            String message,
            SymbolCode symbol,
            @JsonInclude(JsonInclude.Include.NON_NULL)
            Double pnl,
            long ts
    ) implements WsServerMessage {
    }

    public record PongMessage(long ts) implements WsServerMessage {
    }
}
