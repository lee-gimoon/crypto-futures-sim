package com.cryptofuturessim.math;

import com.cryptofuturessim.domain.enums.FeeRole;
import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.PositionSide;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.math.MathTypes.AccountMetricsInput;
import com.cryptofuturessim.math.MathTypes.AccountSummary;
import com.cryptofuturessim.math.MathTypes.ComputedAccountResult;
import com.cryptofuturessim.math.MathTypes.ComputedPositionMetrics;
import com.cryptofuturessim.math.MathTypes.FundingAllocationInput;
import com.cryptofuturessim.math.MathTypes.FundingAllocationResult;
import com.cryptofuturessim.math.MathTypes.LeverageAdjustmentInput;
import com.cryptofuturessim.math.MathTypes.LeverageAdjustmentPlan;
import com.cryptofuturessim.math.MathTypes.LeveragePositionInput;
import com.cryptofuturessim.math.MathTypes.MaxAddableIsolatedMarginInput;
import com.cryptofuturessim.math.MathTypes.MaxRemovableIsolatedMarginInput;
import com.cryptofuturessim.math.MathTypes.OpenLimitOrderInput;
import com.cryptofuturessim.math.MathTypes.OpenOrderMarginInput;
import com.cryptofuturessim.math.MathTypes.PositionMathInput;
import com.cryptofuturessim.math.MathTypes.TpSlTrigger;
import com.cryptofuturessim.math.MathTypes.TpSlValidationResult;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public final class FuturesMath {

    /** Matches JavaScript Number.EPSILON (2^-52) for symmetric halfway rounding parity. */
    private static final double JS_EPSILON = 2.220446049250313e-16;
    private static final double FLOOR_TOLERANCE = 1e-9;

    private FuturesMath() {}

    private static int decimalsFromStep(double step) {
        return Math.max(0, BigDecimal.valueOf(step).stripTrailingZeros().scale());
    }

    public static double roundToDecimals(double value, int decimals) {
        if (!Double.isFinite(value)) {
            return value;
        }
        double factor = Math.pow(10.0, decimals);
        double absRounded = Math.round((Math.abs(value) + JS_EPSILON) * factor) / factor;
        if (absRounded == 0.0) {
            return 0.0;
        }
        return value < 0.0 ? -absRounded : absRounded;
    }

    public static double roundToStep(double value, double step) {
        if (step <= 0.0 || !Double.isFinite(value)) {
            return 0.0;
        }
        int decimals = decimalsFromStep(step);
        return roundToDecimals(Math.round(value / step) * step, decimals);
    }

    public static double floorToStep(double value, double step) {
        if (step <= 0.0 || !Double.isFinite(value) || value <= 0.0) {
            return 0.0;
        }
        int decimals = decimalsFromStep(step);
        return roundToDecimals(Math.floor(value / step + FLOOR_TOLERANCE) * step, decimals);
    }

    public static double roundPrice(SymbolCode symbol, double price) {
        return roundToStep(price, TradingConstants.spec(symbol).tickSize());
    }

    public static double roundQuantity(SymbolCode symbol, double quantity) {
        return roundToStep(quantity, TradingConstants.spec(symbol).stepSize());
    }

    public static double floorQuantity(SymbolCode symbol, double quantity) {
        return floorToStep(quantity, TradingConstants.spec(symbol).stepSize());
    }

    public static double roundUsdt(double value) {
        if (!Double.isFinite(value)) {
            return 0.0;
        }
        return roundToDecimals(value, 6);
    }

    public static double calculateUnrealizedPnl(
            PositionSide side, double entryPrice, double markPrice, double quantity
    ) {
        double diff = side == PositionSide.LONG ? markPrice - entryPrice : entryPrice - markPrice;
        return roundUsdt(diff * quantity);
    }

    public static double calculateInitialMargin(double entryPrice, double quantity, int leverage) {
        if (leverage <= 0) {
            return 0.0;
        }
        return roundUsdt((entryPrice * quantity) / leverage);
    }

    public static double calculateMaintenanceMargin(SymbolCode symbol, double markPrice, double quantity) {
        double mmr = TradingConstants.spec(symbol).mmr();
        return roundUsdt(markPrice * quantity * mmr);
    }

    public static double calculateRoePercent(double unrealizedPnl, double initialMargin) {
        if (initialMargin <= 0.0) {
            return 0.0;
        }
        return roundToDecimals((unrealizedPnl / initialMargin) * 100.0, 2);
    }

    public static double calculateFee(double price, double quantity, FeeRole role) {
        double rate = role == FeeRole.MAKER ? TradingConstants.MAKER_FEE_RATE : TradingConstants.TAKER_FEE_RATE;
        return roundUsdt(price * quantity * rate);
    }

    public static double calculateFundingFee(
            PositionSide side, double markPrice, double quantity, double fundingRate
    ) {
        if (!Double.isFinite(markPrice) || !Double.isFinite(quantity) || !Double.isFinite(fundingRate)
                || markPrice <= 0.0 || quantity <= 0.0 || fundingRate == 0.0) {
            return 0.0;
        }
        double sideSign = side == PositionSide.LONG ? 1.0 : -1.0;
        double raw = roundUsdt(-sideSign * markPrice * quantity * fundingRate);
        return raw == 0.0 ? 0.0 : raw;
    }

    public static FundingAllocationResult allocateFundingPayment(FundingAllocationInput params) {
        double walletBalance = roundUsdt(params.walletBalance());
        double isolatedMargin = roundUsdt(Math.max(0.0, params.isolatedMargin()));
        double otherIsolatedUsed = roundUsdt(Math.max(0.0, params.otherIsolatedUsed()));
        double fundingFee = roundUsdt(params.fundingFee());

        if (fundingFee == 0.0) {
            return new FundingAllocationResult(0.0, walletBalance, 0.0, isolatedMargin);
        }
        if (fundingFee > 0.0) {
            return new FundingAllocationResult(
                    fundingFee, roundUsdt(walletBalance + fundingFee), 0.0, isolatedMargin
            );
        }

        double cost = roundUsdt(-fundingFee);
        if (params.marginMode() == MarginMode.CROSS) {
            // A wallet already below the isolated reserve is left as is; a debit never credits it.
            double floor = Math.min(otherIsolatedUsed, walletBalance);
            double walletBalanceAfter = roundUsdt(Math.max(floor, walletBalance - cost));
            double actualAmount = roundUsdt(walletBalanceAfter - walletBalance);
            return new FundingAllocationResult(
                    actualAmount == 0.0 ? 0.0 : actualAmount, walletBalanceAfter, 0.0, isolatedMargin
            );
        }

        double crossWalletCap = Math.max(0.0, roundUsdt(walletBalance - otherIsolatedUsed - isolatedMargin));
        double usableAvailable = Math.max(
                0.0, roundUsdt(Math.min(Math.max(0.0, params.availableBalance()), crossWalletCap))
        );
        double paidFromAvailable = roundUsdt(Math.min(cost, usableAvailable));
        double shortfall = roundUsdt(cost - paidFromAvailable);
        double paidFromIsolated = shortfall > 0.0 ? roundUsdt(Math.min(shortfall, isolatedMargin)) : 0.0;

        double totalPaid = roundUsdt(paidFromAvailable + paidFromIsolated);
        double actualAmount = totalPaid > 0.0 ? roundUsdt(-totalPaid) : 0.0;
        double isolatedMarginDelta = paidFromIsolated > 0.0 ? roundUsdt(-paidFromIsolated) : 0.0;
        double isolatedMarginAfter = roundUsdt(Math.max(0.0, isolatedMargin - paidFromIsolated));
        double walletBalanceAfter = roundUsdt(walletBalance + actualAmount);

        return new FundingAllocationResult(
                actualAmount, walletBalanceAfter, isolatedMarginDelta, isolatedMarginAfter
        );
    }

    /**
     * Margin that may back a new entry. CROSS can use the whole available balance, which includes
     * unrealized CROSS profit. ISOLATED margin is locked out of the wallet, so it is additionally
     * capped by the realized crossWalletBalance (walletBalance - isolatedUsed). Not clamped at 0:
     * callers compare it directly against the required margin.
     */
    public static double calculateEntryMarginCapacity(
            MarginMode marginMode, double availableBalance, double walletBalance, double isolatedUsed
    ) {
        if (marginMode == MarginMode.CROSS) {
            return availableBalance;
        }
        return Math.min(availableBalance, roundUsdt(walletBalance - isolatedUsed));
    }

    public static double calculateMaxAddableIsolatedMargin(MaxAddableIsolatedMarginInput params) {
        if (!Double.isFinite(params.availableBalance()) || !Double.isFinite(params.walletBalance())
                || !Double.isFinite(params.isolatedUsed())) {
            return 0.0;
        }
        double crossWalletCap = Math.max(0.0, roundUsdt(params.walletBalance() - params.isolatedUsed()));
        double avail = Math.max(0.0, roundUsdt(params.availableBalance()));
        return roundUsdt(Math.min(avail, crossWalletCap));
    }

    public static double calculateMaxRemovableIsolatedMargin(MaxRemovableIsolatedMarginInput params) {
        if (!Double.isFinite(params.entryPrice()) || !Double.isFinite(params.markPrice())
                || !Double.isFinite(params.quantity()) || !Double.isFinite(params.isolatedMargin())
                || params.entryPrice() <= 0.0 || params.markPrice() <= 0.0
                || params.quantity() <= 0.0 || params.leverage() <= 0 || params.isolatedMargin() <= 0.0) {
            return 0.0;
        }
        double requiredIm = calculateInitialMargin(params.entryPrice(), params.quantity(), params.leverage());
        double mm = calculateMaintenanceMargin(params.symbol(), params.markPrice(), params.quantity());
        double floorMargin = Math.max(requiredIm, mm);
        double uPnl = calculateUnrealizedPnl(
                params.side(), params.entryPrice(), params.markPrice(), params.quantity()
        );
        double excessOverFloor = params.isolatedMargin() - floorMargin;
        double equityOverFloor = params.isolatedMargin() + uPnl - floorMargin;
        return roundUsdt(Math.max(0.0, Math.min(excessOverFloor, equityOverFloor)));
    }

    public static LeverageAdjustmentPlan planLeverageAdjustment(LeverageAdjustmentInput params) {
        LeveragePositionInput position = params.position();
        List<OpenLimitOrderInput> openLimitOrders = params.openLimitOrders();
        int nextLeverage = params.nextLeverage();

        double nextIsolatedMargin = 0.0;
        double isolatedMarginDelta = 0.0;
        double crossInitialMarginDelta = 0.0;
        Double estimatedLiquidationPrice = null;

        if (position != null && nextLeverage > 0) {
            double newRequiredIm = calculateInitialMargin(
                    position.entryPrice(), position.quantity(), nextLeverage
            );
            if (position.marginMode() == MarginMode.ISOLATED) {
                isolatedMarginDelta = newRequiredIm > position.isolatedMargin()
                        ? roundUsdt(newRequiredIm - position.isolatedMargin())
                        : 0.0;
                nextIsolatedMargin = roundUsdt(position.isolatedMargin() + isolatedMarginDelta);
                estimatedLiquidationPrice = calculateIsolatedLiquidationPrice(
                        position.symbol(), position.side(), position.entryPrice(),
                        position.quantity(), nextIsolatedMargin
                );
            } else {
                double oldCrossIm = calculateInitialMargin(
                        position.entryPrice(), position.quantity(), position.leverage()
                );
                crossInitialMarginDelta = roundUsdt(newRequiredIm - oldCrossIm);
            }
        }

        double orderLockedMarginDelta = 0.0;
        if (openLimitOrders != null) {
            for (OpenLimitOrderInput ord : openLimitOrders) {
                double nextLocked = calculateOrderLockedMargin(
                        ord.price(), ord.quantity(), nextLeverage, ord.reduceOnly()
                );
                orderLockedMarginDelta = roundUsdt(
                        orderLockedMarginDelta + (nextLocked - ord.lockedMargin())
                );
            }
        }

        double totalMarginDelta = roundUsdt(
                isolatedMarginDelta + crossInitialMarginDelta + orderLockedMarginDelta
        );

        return new LeverageAdjustmentPlan(
                nextIsolatedMargin,
                isolatedMarginDelta,
                crossInitialMarginDelta,
                orderLockedMarginDelta,
                totalMarginDelta,
                estimatedLiquidationPrice
        );
    }

    public static double calculateOrderLockedMargin(
            double price, double quantity, int leverage, boolean reduceOnly
    ) {
        if (reduceOnly) {
            return 0.0;
        }
        double initialMargin = calculateInitialMargin(price, quantity, leverage);
        double estimatedTakerFee = calculateFee(price, quantity, FeeRole.TAKER);
        return roundUsdt(initialMargin + estimatedTakerFee);
    }

    public static double calculateIsolatedLiquidationPrice(
            SymbolCode symbol, PositionSide side, double entryPrice, double quantity, double isolatedMargin
    ) {
        return calculateLiquidationPrice(symbol, side, entryPrice, quantity, isolatedMargin);
    }

    public static double calculateCrossLiquidationPrice(
            SymbolCode symbol, PositionSide side, double entryPrice, double quantity, double extraCrossBuffer
    ) {
        return calculateLiquidationPrice(symbol, side, entryPrice, quantity, extraCrossBuffer);
    }

    private static double calculateLiquidationPrice(
            SymbolCode symbol, PositionSide side, double entryPrice, double quantity, double marginBuffer
    ) {
        if (quantity <= 0.0) {
            return 0.0;
        }
        double mmr = TradingConstants.spec(symbol).mmr();
        double raw = side == PositionSide.LONG
                ? (entryPrice * quantity - marginBuffer) / (quantity * (1.0 - mmr))
                : (entryPrice * quantity + marginBuffer) / (quantity * (1.0 + mmr));
        return roundPrice(symbol, Math.max(0.0, raw));
    }

    public static boolean isIsolatedLiquidated(
            SymbolCode symbol, PositionSide side, double entryPrice,
            double markPrice, double quantity, double isolatedMargin
    ) {
        if (quantity <= 0.0) {
            return false;
        }
        double uPnl = calculateUnrealizedPnl(side, entryPrice, markPrice, quantity);
        double mm = calculateMaintenanceMargin(symbol, markPrice, quantity);
        return isolatedMargin + uPnl <= mm;
    }

    public static boolean isCrossLiquidated(double crossEquity, double totalCrossMM) {
        if (totalCrossMM <= 0.0) {
            return false;
        }
        return crossEquity <= totalCrossMM || crossEquity <= 0.0;
    }

    public static final int ENTRY_PRICE_DECIMALS = 8;

    public static double calculateMergedEntryPrice(
            double oldQty, double oldEntryPrice, double addQty, double addPrice, SymbolCode symbol
    ) {
        double totalQty = oldQty + addQty;
        if (totalQty <= 0.0) {
            return 0.0;
        }
        double weighted = (oldQty * oldEntryPrice + addQty * addPrice) / totalQty;
        // Like Binance, the averaged entry price is not snapped to the tick size
        // (symbol kept for signature parity); 8 decimals only trims IEEE-754 noise.
        return roundToDecimals(weighted, ENTRY_PRICE_DECIMALS);
    }

    public static TpSlTrigger isTpSlTriggered(
            PositionSide side, double markPrice, Double takeProfitPrice, Double stopLossPrice
    ) {
        if (side == PositionSide.LONG) {
            if (takeProfitPrice != null && markPrice >= takeProfitPrice) {
                return TpSlTrigger.TP;
            }
            if (stopLossPrice != null && markPrice <= stopLossPrice) {
                return TpSlTrigger.SL;
            }
        } else {
            if (takeProfitPrice != null && markPrice <= takeProfitPrice) {
                return TpSlTrigger.TP;
            }
            if (stopLossPrice != null && markPrice >= stopLossPrice) {
                return TpSlTrigger.SL;
            }
        }
        return null;
    }

    public static TpSlValidationResult validateTpSlPrices(
            PositionSide side, double referencePrice, Double takeProfitPrice, Double stopLossPrice
    ) {
        if (takeProfitPrice != null) {
            if (side == PositionSide.LONG && takeProfitPrice <= referencePrice) {
                return TpSlValidationResult.invalid("롱 포지션의 익절가(TP)는 기준 가격보다 높아야 합니다.");
            }
            if (side == PositionSide.SHORT && takeProfitPrice >= referencePrice) {
                return TpSlValidationResult.invalid("숏 포지션의 익절가(TP)는 기준 가격보다 낮아야 합니다.");
            }
        }
        if (stopLossPrice != null) {
            if (side == PositionSide.LONG && stopLossPrice >= referencePrice) {
                return TpSlValidationResult.invalid("롱 포지션의 손절가(SL)는 기준 가격보다 낮아야 합니다.");
            }
            if (side == PositionSide.SHORT && stopLossPrice <= referencePrice) {
                return TpSlValidationResult.invalid("숏 포지션의 손절가(SL)는 기준 가격보다 높아야 합니다.");
            }
        }
        return TpSlValidationResult.ok();
    }

    public static double calculateMaxOrderQuantity(
            double availableBalance, double price, int leverage, SymbolCode symbol
    ) {
        return calculateMaxOrderQuantity(availableBalance, price, leverage, symbol, 100.0);
    }

    public static double calculateMaxOrderQuantity(
            double availableBalance, double price, int leverage, SymbolCode symbol, double percent
    ) {
        if (availableBalance <= 0.0 || price <= 0.0 || leverage <= 0 || percent <= 0.0) {
            return 0.0;
        }
        double usable = availableBalance * (Math.min(100.0, percent) / 100.0);
        double costPerUnit = price * (1.0 / leverage + TradingConstants.TAKER_FEE_RATE);
        if (costPerUnit <= 0.0) {
            return 0.0;
        }
        return floorQuantity(symbol, usable / costPerUnit);
    }

    private record BasePositionMetric(
            PositionMathInput pos,
            double markPrice,
            double notional,
            double initialMargin,
            double maintenanceMargin,
            double unrealizedPnl,
            double roePercent
    ) {}

    public static ComputedAccountResult calculateAccountMetrics(AccountMetricsInput params) {
        double walletBalance = params.walletBalance();
        double initialBalance = params.initialBalance();
        double realizedPnl = params.realizedPnl();
        int resetCount = params.resetCount();
        List<PositionMathInput> positions = params.positions() != null ? params.positions() : List.of();
        List<OpenOrderMarginInput> openOrders = params.openOrders() != null ? params.openOrders() : List.of();
        Map<SymbolCode, Double> markPrices = params.markPrices();

        double isolatedUsed = 0.0;
        double crossInitialMargin = 0.0;
        double crossUpnl = 0.0;
        double totalUpnl = 0.0;
        double totalCrossMm = 0.0;
        double totalIsolatedMm = 0.0;
        double totalIsolatedEquity = 0.0;

        List<BasePositionMetric> baseMetrics = new ArrayList<>(positions.size());
        for (PositionMathInput pos : positions) {
            Double maybeMark = markPrices != null ? markPrices.get(pos.symbol()) : null;
            double markPrice = maybeMark != null ? maybeMark : TradingConstants.spec(pos.symbol()).defaultReferencePrice();
            double notional = roundUsdt(markPrice * pos.quantity());
            double initialMargin = pos.marginMode() == MarginMode.ISOLATED
                    ? roundUsdt(pos.isolatedMargin())
                    : calculateInitialMargin(pos.entryPrice(), pos.quantity(), pos.leverage());
            double maintenanceMargin = calculateMaintenanceMargin(pos.symbol(), markPrice, pos.quantity());
            double unrealizedPnl = calculateUnrealizedPnl(pos.side(), pos.entryPrice(), markPrice, pos.quantity());
            double roePercent = calculateRoePercent(unrealizedPnl, initialMargin);

            totalUpnl += unrealizedPnl;
            if (pos.marginMode() == MarginMode.ISOLATED) {
                isolatedUsed += pos.isolatedMargin();
                totalIsolatedMm += maintenanceMargin;
                totalIsolatedEquity += Math.max(0.0, pos.isolatedMargin() + unrealizedPnl);
            } else {
                crossInitialMargin += initialMargin;
                crossUpnl += unrealizedPnl;
                totalCrossMm += maintenanceMargin;
            }
            baseMetrics.add(new BasePositionMetric(
                    pos, markPrice, notional, initialMargin, maintenanceMargin, unrealizedPnl, roePercent
            ));
        }

        double orderLockedRaw = 0.0;
        for (OpenOrderMarginInput order : openOrders) {
            orderLockedRaw += Math.max(0.0, order.lockedMargin());
        }
        double orderLockedMargin = roundUsdt(orderLockedRaw);

        double crossWalletBalance = roundUsdt(walletBalance - isolatedUsed);
        double crossEquity = roundUsdt(crossWalletBalance + crossUpnl);
        boolean crossLiquidated = isCrossLiquidated(crossEquity, totalCrossMm);

        Map<String, ComputedPositionMetrics> positionMetrics = new LinkedHashMap<>();
        for (BasePositionMetric item : baseMetrics) {
            PositionMathInput pos = item.pos();
            double liquidationPrice;
            double marginRatio;
            if (pos.marginMode() == MarginMode.ISOLATED) {
                liquidationPrice = calculateIsolatedLiquidationPrice(
                        pos.symbol(), pos.side(), pos.entryPrice(), pos.quantity(), pos.isolatedMargin()
                );
                double posEquity = pos.isolatedMargin() + item.unrealizedPnl();
                marginRatio = posEquity > 0.0
                        ? roundToDecimals(Math.min(100.0, (item.maintenanceMargin() / posEquity) * 100.0), 2)
                        : 100.0;
            } else {
                double otherCrossUpnl = crossUpnl - item.unrealizedPnl();
                double otherCrossMm = totalCrossMm - item.maintenanceMargin();
                double extraBuffer = crossWalletBalance + otherCrossUpnl - otherCrossMm;
                liquidationPrice = calculateCrossLiquidationPrice(
                        pos.symbol(), pos.side(), pos.entryPrice(), pos.quantity(), extraBuffer
                );
                marginRatio = crossEquity > 0.0
                        ? roundToDecimals(Math.min(100.0, (totalCrossMm / crossEquity) * 100.0), 2)
                        : 100.0;
            }
            positionMetrics.put(pos.id(), new ComputedPositionMetrics(
                    pos.id(), pos.symbol(), item.markPrice(), item.notional(), item.initialMargin(),
                    item.maintenanceMargin(), item.unrealizedPnl(), item.roePercent(), liquidationPrice, marginRatio
            ));
        }

        double totalEquity = roundUsdt(Math.max(0.0, walletBalance + totalUpnl));
        double availableBalance = roundUsdt(Math.max(
                0.0, walletBalance - isolatedUsed - crossInitialMargin - orderLockedMargin + crossUpnl
        ));
        double roiPercent = initialBalance > 0.0
                ? roundToDecimals(((totalEquity - initialBalance) / initialBalance) * 100.0, 2)
                : 0.0;

        double totalMm = totalCrossMm + totalIsolatedMm;
        double effectiveEquity = totalCrossMm > 0.0 ? crossEquity + totalIsolatedEquity : totalEquity;
        double accountMarginRatio = totalMm <= 0.0
                ? 0.0
                : effectiveEquity > 0.0
                        ? roundToDecimals(Math.min(100.0, (totalMm / effectiveEquity) * 100.0), 2)
                        : 100.0;

        AccountSummary account = new AccountSummary(
                roundUsdt(walletBalance),
                roundUsdt(initialBalance),
                availableBalance,
                totalEquity,
                roundUsdt(totalUpnl),
                roundUsdt(realizedPnl),
                roiPercent,
                roundUsdt(isolatedUsed),
                roundUsdt(crossInitialMargin),
                orderLockedMargin,
                crossEquity,
                roundUsdt(totalCrossMm),
                accountMarginRatio,
                resetCount
        );
        return new ComputedAccountResult(account, positionMetrics, crossLiquidated);
    }
}
