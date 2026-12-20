package com.cryptofuturessim.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.Instant;
import java.util.List;

public final class LeaderboardDtos {

    private LeaderboardDtos() {
    }

    public record LeaderboardEntryDto(
            int rank,
            String userId,
            String nickname,
            double totalEquity,
            double walletBalance,
            double unrealizedPnl,
            double realizedPnl,
            double roiPercent,
            double winRate,
            int totalTrades,
            int resetCount,
            @JsonInclude(JsonInclude.Include.NON_NULL)
            Boolean isMe
    ) {
    }

    public record LeaderboardResponse(
            Instant updatedAt,
            List<LeaderboardEntryDto> entries,
            LeaderboardEntryDto myRank
    ) {
    }
}
