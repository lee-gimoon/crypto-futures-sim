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
import java.util.List;
import java.util.function.Consumer;

public interface MarketFeed {

    String getName();

    void start();

    void stop();

    boolean isConnected();

    MarketTickerDto getTicker(SymbolCode symbol);

    List<MarketTickerDto> getAllTickers();

    OrderBookDto getOrderBook(SymbolCode symbol, int limit);

    List<MarketTradeDto> getRecentTrades(SymbolCode symbol, int limit);

    List<CandleDto> getKlines(SymbolCode symbol, KlineInterval interval, int limit);

    void onTick(Consumer<MarketTickEvent> listener);

    void offTick(Consumer<MarketTickEvent> listener);

    void onTicker(Consumer<MarketTickerDto> listener);

    void offTicker(Consumer<MarketTickerDto> listener);

    void onOrderBook(Consumer<OrderBookDto> listener);

    void offOrderBook(Consumer<OrderBookDto> listener);

    void onTrade(Consumer<MarketTradeDto> listener);

    void offTrade(Consumer<MarketTradeDto> listener);

    void onKline(Consumer<MarketKlineEvent> listener);

    void offKline(Consumer<MarketKlineEvent> listener);

    void onFunding(Consumer<MarketFundingEvent> listener);

    void offFunding(Consumer<MarketFundingEvent> listener);

    void onStatusChange(Consumer<FeedStatusChangeEvent> listener);

    void offStatusChange(Consumer<FeedStatusChangeEvent> listener);

    void removeAllListeners();
}
