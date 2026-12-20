package com.cryptofuturessim.math;

import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.PositionSide;
import com.cryptofuturessim.domain.enums.SymbolCode;
import java.util.List;
import java.util.Map;

public final class MathTypes {

    private MathTypes() {}

    public record PositionMathInput(
            String id,
            SymbolCode symbol,
            PositionSide side,
            MarginMode marginMode,
            int leverage,
            double quantity,
            double entryPrice,
            double isolatedMargin,
            Double takeProfitPrice,
            Double stopLossPrice
    ) {}

    public record OpenOrderMarginInput(double lockedMargin) {}

    public record AccountMetricsInput(
            double walletBalance,
            double initialBalance,
            double realizedPnl,
            int resetCount,
            List<PositionMathInput> positions,
            List<OpenOrderMarginInput> openOrders,
            Map<SymbolCode, Double> markPrices
    ) {
        public static AccountMetricsInput of(
                double walletBalance,
                List<PositionMathInput> positions,
                List<OpenOrderMarginInput> openOrders,
                Map<SymbolCode, Double> markPrices
        ) {
            return new AccountMetricsInput(
                    walletBalance,
                    TradingConstants.INITIAL_BALANCE_USDT,
                    0.0,
                    0,
                    positions,
                    openOrders,
                    markPrices
            );
        }
    }

    public record AccountSummary(
            double walletBalance,
            double initialBalance,
            double availableBalance,
            double totalEquity,
            double unrealizedPnl,
            double realizedPnl,
            double roiPercent,
            double isolatedUsed,
            double crossInitialMargin,
            double orderLockedMargin,
            double crossEquity,
            double totalCrossMM,
            double marginRatio,
            int resetCount
    ) {}

    public record ComputedPositionMetrics(
            String id,
            SymbolCode symbol,
            double markPrice,
            double notional,
            double initialMargin,
            double maintenanceMargin,
            double unrealizedPnl,
            double roePercent,
            double liquidationPrice,
            double marginRatio
    ) {}

    public record ComputedAccountResult(
            AccountSummary account,
            Map<String, ComputedPositionMetrics> positionMetrics,
            boolean isCrossLiquidated
    ) {}

    public record FundingAllocationInput(
            MarginMode marginMode,
            double fundingFee,
            double walletBalance,
            double availableBalance,
            double isolatedMargin,
            double otherIsolatedUsed
    ) {}

    public record FundingAllocationResult(
            double actualAmount,
            double walletBalanceAfter,
            double isolatedMarginDelta,
            double isolatedMarginAfter
    ) {}

    public record MaxAddableIsolatedMarginInput(
            double availableBalance,
            double walletBalance,
            double isolatedUsed
    ) {}

    public record MaxRemovableIsolatedMarginInput(
            SymbolCode symbol,
            PositionSide side,
            double entryPrice,
            double markPrice,
            double quantity,
            int leverage,
            double isolatedMargin
    ) {}

    public record LeveragePositionInput(
            SymbolCode symbol,
            PositionSide side,
            MarginMode marginMode,
            int leverage,
            double quantity,
            double entryPrice,
            double isolatedMargin
    ) {}

    public record OpenLimitOrderInput(
            double price,
            double quantity,
            boolean reduceOnly,
            double lockedMargin
    ) {}

    public record LeverageAdjustmentInput(
            LeveragePositionInput position,
            List<OpenLimitOrderInput> openLimitOrders,
            int nextLeverage
    ) {}

    public record LeverageAdjustmentPlan(
            double nextIsolatedMargin,
            double isolatedMarginDelta,
            double crossInitialMarginDelta,
            double orderLockedMarginDelta,
            double totalMarginDelta,
            Double estimatedLiquidationPrice
    ) {}

    public enum TpSlTrigger {
        TP,
        SL
    }

    public record TpSlValidationResult(boolean valid, String reason) {
        private static final TpSlValidationResult OK = new TpSlValidationResult(true, null);

        public static TpSlValidationResult ok() {
            return OK;
        }

        public static TpSlValidationResult invalid(String reason) {
            return new TpSlValidationResult(false, reason);
        }
    }
}
