package com.cryptofuturessim.math;

import com.cryptofuturessim.domain.enums.SymbolCode;

public record SymbolSpec(
        SymbolCode symbol,
        String baseAsset,
        String quoteAsset,
        String displayName,
        double tickSize,
        int priceDecimals,
        double stepSize,
        int qtyDecimals,
        double minQty,
        double minNotional,
        int maxLeverage,
        double mmr,
        double defaultReferencePrice
) {}
