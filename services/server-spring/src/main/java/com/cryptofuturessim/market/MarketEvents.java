package com.cryptofuturessim.market;

import com.cryptofuturessim.domain.enums.FeedSource;
import com.cryptofuturessim.domain.enums.KlineInterval;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.dto.MarketDtos.CandleDto;

public final class MarketEvents {

    public static final int MAX_ORDERBOOK_LEVELS = 50;
    public static final int MAX_RECENT_TRADES = 100;
    public static final int MAX_KLINES_CACHE = 500;
    public static final long EIGHT_HOURS_MS = 8L * 60L * 60L * 1000L;

    private MarketEvents() {
    }

    public record MarketTickEvent(
            SymbolCode symbol,
            double markPrice,
            double lastPrice,
            double indexPrice,
            long ts
    ) {
    }

    public record MarketKlineEvent(
            SymbolCode symbol,
            KlineInterval interval,
            CandleDto candle
    ) {
    }

    public record MarketFundingEvent(
            SymbolCode symbol,
            long fundingTime,
            double fundingRate,
            double markPrice
    ) {
    }

    public record FeedStatusChangeEvent(
            boolean connected,
            String reason
    ) {
    }

    public record MarketHubStatusChangeEvent(
            FeedSource feedSource,
            String reason
    ) {
    }

    public static long getNextFundingTimeMs() {
        return getNextFundingTimeMs(System.currentTimeMillis());
    }

    public static long getNextFundingTimeMs(long nowMs) {
        return ((nowMs / EIGHT_HOURS_MS) + 1L) * EIGHT_HOURS_MS;
    }
}
