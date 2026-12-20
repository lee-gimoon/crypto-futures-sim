package com.cryptofuturessim.controller;

import com.cryptofuturessim.domain.enums.KlineInterval;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.dto.MarketDtos.CandleDto;
import com.cryptofuturessim.dto.MarketDtos.MarketKlinesResponse;
import com.cryptofuturessim.dto.MarketDtos.MarketSymbolsResponse;
import com.cryptofuturessim.dto.MarketDtos.MarketTradesResponse;
import com.cryptofuturessim.dto.MarketDtos.OrderBookDto;
import com.cryptofuturessim.market.MarketHub;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import java.util.List;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/market")
@Validated
public class MarketController {

    private final MarketHub marketHub;

    public MarketController(MarketHub marketHub) {
        this.marketHub = marketHub;
    }

    @GetMapping("/symbols")
    public MarketSymbolsResponse symbols() {
        return new MarketSymbolsResponse(marketHub.getFeedSource(), marketHub.getAllTickers());
    }

    @GetMapping("/klines")
    public MarketKlinesResponse klines(
            @RequestParam SymbolCode symbol,
            @RequestParam(defaultValue = "15m") KlineInterval interval,
            @RequestParam(defaultValue = "300") @Min(10) @Max(500) int limit
    ) {
        List<CandleDto> candles = marketHub.getKlines(symbol, interval, limit);
        return new MarketKlinesResponse(symbol, interval, candles);
    }

    @GetMapping("/orderbook")
    public OrderBookDto orderbook(
            @RequestParam SymbolCode symbol,
            @RequestParam(defaultValue = "20") @Min(5) @Max(50) int limit
    ) {
        return marketHub.getOrderBook(symbol, limit);
    }

    @GetMapping("/trades")
    public MarketTradesResponse trades(
            @RequestParam SymbolCode symbol,
            @RequestParam(defaultValue = "50") @Min(1) @Max(100) int limit
    ) {
        return new MarketTradesResponse(symbol, marketHub.getRecentTrades(symbol, limit));
    }
}
