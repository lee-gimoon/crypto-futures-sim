package com.cryptofuturessim.domain.enums;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;

public enum KlineInterval {
    _1M("1m", 60),
    _5M("5m", 300),
    _15M("15m", 900),
    _1H("1h", 3600),
    _4H("4h", 14400),
    _1D("1d", 86400);

    private final String wireValue;
    private final int seconds;

    KlineInterval(String wireValue, int seconds) {
        this.wireValue = wireValue;
        this.seconds = seconds;
    }

    @JsonValue
    public String getWireValue() {
        return wireValue;
    }

    public int getSeconds() {
        return seconds;
    }

    @JsonCreator
    public static KlineInterval fromWireValue(String value) {
        if (value != null) {
            for (KlineInterval interval : values()) {
                if (interval.wireValue.equals(value)) {
                    return interval;
                }
            }
        }
        throw new IllegalArgumentException("Unknown KlineInterval: " + value);
    }
}
