package com.cryptofuturessim.domain.enums;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;

public enum LeaderboardSortBy {
    ROI("roi"),
    REALIZED_PNL("realizedPnl"),
    WIN_RATE("winRate");

    private final String wireValue;

    LeaderboardSortBy(String wireValue) {
        this.wireValue = wireValue;
    }

    @JsonValue
    public String getWireValue() {
        return wireValue;
    }

    @JsonCreator
    public static LeaderboardSortBy fromWireValue(String value) {
        if (value != null) {
            for (LeaderboardSortBy sortBy : values()) {
                if (sortBy.wireValue.equals(value)) {
                    return sortBy;
                }
            }
        }
        throw new IllegalArgumentException("Unknown LeaderboardSortBy: " + value);
    }
}
