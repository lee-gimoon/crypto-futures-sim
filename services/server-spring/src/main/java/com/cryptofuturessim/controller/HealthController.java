package com.cryptofuturessim.controller;

import com.cryptofuturessim.market.MarketHub;
import com.cryptofuturessim.market.MarketMode;
import java.util.List;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class HealthController {

    private static final List<String> SYMBOLS = List.of("BTCUSDT", "ETHUSDT", "SOLUSDT");

    private final MarketHub marketHub;
    private final long startedAtMs = System.currentTimeMillis();

    public HealthController(MarketHub marketHub) {
        this.marketHub = marketHub;
    }

    public record HealthResponse(
            boolean ok,
            String feedSource,
            long uptimeSec,
            List<String> symbols
    ) {
    }

    @GetMapping("/api/health")
    public HealthResponse health() {
        boolean ok = marketHub.getMode() == MarketMode.LIVE ? marketHub.isReadyForTrading() : true;
        long uptimeSec = Math.max(0L, (System.currentTimeMillis() - startedAtMs) / 1000L);
        return new HealthResponse(ok, marketHub.getFeedSource().name(), uptimeSec, SYMBOLS);
    }
}
