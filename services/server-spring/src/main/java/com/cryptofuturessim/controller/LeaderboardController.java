package com.cryptofuturessim.controller;

import com.cryptofuturessim.domain.enums.LeaderboardSortBy;
import com.cryptofuturessim.dto.LeaderboardDtos;
import com.cryptofuturessim.engine.TradingEngineService;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/leaderboard")
@Validated
public class LeaderboardController {

    private final TradingEngineService tradingEngineService;

    public LeaderboardController(TradingEngineService tradingEngineService) {
        this.tradingEngineService = tradingEngineService;
    }

    @GetMapping
    public LeaderboardDtos.LeaderboardResponse leaderboard(
            Authentication authentication,
            @RequestParam(defaultValue = "roi") LeaderboardSortBy sortBy,
            @RequestParam(defaultValue = "50") @Min(1) @Max(100) int limit
    ) {
        return tradingEngineService.getLeaderboard(sortBy, limit, extractOptionalUserId(authentication));
    }

    private static String extractOptionalUserId(Authentication authentication) {
        if (authentication != null
                && authentication.isAuthenticated()
                && !(authentication instanceof AnonymousAuthenticationToken)
                && authentication.getPrincipal() instanceof String userId
                && !userId.isBlank()) {
            return userId;
        }
        return null;
    }
}
