package com.cryptofuturessim.math;

import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.SymbolCode;
import java.util.Collections;
import java.util.EnumMap;
import java.util.Map;

public final class TradingConstants {

    public static final double INITIAL_BALANCE_USDT = 10_000.0;
    public static final double MAKER_FEE_RATE = 0.0002;
    public static final double TAKER_FEE_RATE = 0.0005;
    /**
     * Sanity ceilings for order input, mirrored from packages/shared constants.ts. They keep
     * price * quantity finite: roundUsdt() maps non-finite values to 0, so an overflowing order
     * would otherwise be accepted with zero margin and fee.
     */
    public static final long MAX_ORDER_QUANTITY = 1_000_000_000L;
    public static final long MAX_ORDER_PRICE = 1_000_000_000L;
    public static final int MIN_LEVERAGE = 1;
    public static final int MAX_LEVERAGE = 100;
    public static final int DEFAULT_LEVERAGE = 10;
    public static final MarginMode DEFAULT_MARGIN_MODE = MarginMode.ISOLATED;

    public static final Map<SymbolCode, SymbolSpec> SYMBOL_SPECS;

    static {
        EnumMap<SymbolCode, SymbolSpec> map = new EnumMap<>(SymbolCode.class);
        map.put(SymbolCode.BTCUSDT, new SymbolSpec(
                SymbolCode.BTCUSDT, "BTC", "USDT", "Bitcoin",
                0.1, 1, 0.001, 3, 0.001, 5.0, 100, 0.004, 95_000.0
        ));
        map.put(SymbolCode.ETHUSDT, new SymbolSpec(
                SymbolCode.ETHUSDT, "ETH", "USDT", "Ethereum",
                0.01, 2, 0.01, 2, 0.01, 5.0, 100, 0.005, 3_400.0
        ));
        map.put(SymbolCode.SOLUSDT, new SymbolSpec(
                SymbolCode.SOLUSDT, "SOL", "USDT", "Solana",
                0.01, 2, 0.1, 1, 0.1, 5.0, 100, 0.005, 210.0
        ));
        SYMBOL_SPECS = Collections.unmodifiableMap(map);
    }

    private TradingConstants() {}

    public static SymbolSpec spec(SymbolCode symbol) {
        if (symbol == null) {
            throw new IllegalArgumentException("SymbolCode must not be null");
        }
        SymbolSpec spec = SYMBOL_SPECS.get(symbol);
        if (spec == null) {
            throw new IllegalArgumentException("Unsupported symbol: " + symbol);
        }
        return spec;
    }
}
