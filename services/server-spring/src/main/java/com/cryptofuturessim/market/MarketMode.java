package com.cryptofuturessim.market;

public enum MarketMode {
    AUTO("auto"),
    LIVE("live"),
    MOCK("mock");

    private final String wireValue;

    MarketMode(String wireValue) {
        this.wireValue = wireValue;
    }

    public String getWireValue() {
        return wireValue;
    }

    public static MarketMode fromWireValue(String value) {
        if (value != null) {
            for (MarketMode mode : values()) {
                if (mode.wireValue.equals(value)) {
                    return mode;
                }
            }
        }
        throw new IllegalArgumentException("Unknown MarketMode: " + value);
    }
}
