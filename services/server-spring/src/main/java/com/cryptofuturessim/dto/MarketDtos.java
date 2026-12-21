package com.cryptofuturessim.dto;

import com.cryptofuturessim.domain.enums.FeedSource;
import com.cryptofuturessim.domain.enums.KlineInterval;
import com.cryptofuturessim.domain.enums.SymbolCode;
import java.util.List;

public final class MarketDtos {

    private MarketDtos() {
    }

    public record MarketTickerDto(
            SymbolCode symbol,
            double lastPrice,
            double markPrice,
            double indexPrice,
            double priceChange24h,
            double priceChangePercent24h,
            double high24h,
            double low24h,
            double volume24h,
            double quoteVolume24h,
            double fundingRate,
            long nextFundingTime,
            long ts
    ) {
    }

    public record CandleDto(
            long time,
            double open,
            double high,
            double low,
            double close,
            double volume
    ) {
    }

    public record OrderBookDto(
            SymbolCode symbol,
            List<List<Double>> bids,
            List<List<Double>> asks,
            long ts
    ) {
    }

    public record MarketTradeDto(
            String id,
            SymbolCode symbol,
            double price,
            double quantity,
            boolean isBuyerMaker,
            long time
    ) {
    }

    public record MarketSymbolsResponse(
            FeedSource feedSource,
            List<MarketTickerDto> symbols
    ) {
    }

    public record MarketKlinesResponse(
            SymbolCode symbol,
            KlineInterval interval,
            List<CandleDto> candles
    ) {
    }

    public record MarketTradesResponse(
            SymbolCode symbol,
            List<MarketTradeDto> trades
    ) {
    }
}
