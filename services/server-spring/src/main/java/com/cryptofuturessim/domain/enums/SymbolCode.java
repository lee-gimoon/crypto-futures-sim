package com.cryptofuturessim.domain.enums;

public enum SymbolCode {
    BTCUSDT,
    ETHUSDT,
    SOLUSDT;

    public static SymbolCode fromString(String value) {
        if (value == null) {
            throw new IllegalArgumentException("SymbolCode must not be null");
        }
        return SymbolCode.valueOf(value);
    }
}
