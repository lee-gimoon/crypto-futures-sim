package com.cryptofuturessim.controller;

import java.util.List;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class HealthController {

    private static final List<String> SYMBOLS = List.of("BTCUSDT", "ETHUSDT", "SOLUSDT");

    private final long startedAtMs = System.currentTimeMillis();

    public record HealthResponse(
            boolean ok,
            String feedSource,
            long uptimeSec,
            List<String> symbols
    ) {
    }

    @GetMapping("/api/health")
    public HealthResponse health() {
        long uptimeSec = Math.max(0L, (System.currentTimeMillis() - startedAtMs) / 1000L);
        return new HealthResponse(true, "SIMULATED_FALLBACK", uptimeSec, SYMBOLS);
    }
}
