package com.cryptofuturessim.dto;

import com.cryptofuturessim.domain.enums.LedgerType;
import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.PositionSide;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.math.MathTypes;
import com.cryptofuturessim.math.TradingConstants;
import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonInclude;
import jakarta.validation.constraints.AssertTrue;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import java.time.Instant;
import java.util.List;

public final class AccountDtos {

    private AccountDtos() {
    }

    public record AccountSummaryDto(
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
    ) {
        public static AccountSummaryDto from(MathTypes.AccountSummary summary) {
            return new AccountSummaryDto(
                    summary.walletBalance(),
                    summary.initialBalance(),
                    summary.availableBalance(),
                    summary.totalEquity(),
                    summary.unrealizedPnl(),
                    summary.realizedPnl(),
                    summary.roiPercent(),
                    summary.isolatedUsed(),
                    summary.crossInitialMargin(),
                    summary.orderLockedMargin(),
                    summary.crossEquity(),
                    summary.totalCrossMM(),
                    summary.marginRatio(),
                    summary.resetCount()
            );
        }
    }

    public record SymbolPreferenceDto(
            SymbolCode symbol,
            int leverage,
            MarginMode marginMode
    ) {
    }

    public record LedgerEntryDto(
            String id,
            LedgerType type,
            double amount,
            double balanceAfter,
            SymbolCode symbol,
            String note,
            Instant createdAt
    ) {
    }

    public record FundingPaymentDto(
            String id,
            SymbolCode symbol,
            PositionSide positionSide,
            MarginMode marginMode,
            double quantity,
            double markPrice,
            double fundingRate,
            double amount,
            double isolatedMarginDelta,
            Instant fundingTime,
            Instant createdAt
    ) {
    }

    public record EquityPointDto(
            Instant time,
            double balance,
            double realizedPnlCumulative
    ) {
    }

    public record PortfolioStatsDto(
            AccountSummaryDto account,
            int totalTrades,
            int closingTrades,
            int winCount,
            int lossCount,
            double winRate,
            Double profitFactor,
            double totalRealizedPnl,
            double totalFees,
            double totalFundingFee,
            double bestTradePnl,
            double worstTradePnl,
            double maxDrawdownPercent,
            List<EquityPointDto> equityCurve
    ) {
    }

    public record AccountSummaryResponse(AccountSummaryDto account) {
    }

    public record PreferencesResponse(List<SymbolPreferenceDto> preferences) {
    }

    public record UpdatePreferenceRequest(
            @NotNull(message = "심볼은 필수입니다.")
            SymbolCode symbol,
            @Min(value = TradingConstants.MIN_LEVERAGE, message = "레버리지는 최소 1x 이상이어야 합니다.")
            @Max(value = TradingConstants.MAX_LEVERAGE, message = "레버리지는 최대 100x 이하여야 합니다.")
            Integer leverage,
            MarginMode marginMode
    ) {
        @JsonIgnore
        @AssertTrue(message = "변경할 레버리지 또는 마진 모드를 입력해 주세요.")
        public boolean isAtLeastOneFieldPresent() {
            return leverage != null || marginMode != null;
        }
    }

    public record UpdatePreferenceResponse(
            SymbolPreferenceDto preference,
            @JsonInclude(JsonInclude.Include.NON_NULL)
            AccountSummaryDto account,
            @JsonInclude(JsonInclude.Include.NON_NULL)
            PositionDtos.EnrichedPositionDto position,
            @JsonInclude(JsonInclude.Include.NON_NULL)
            List<OrderDtos.OrderDto> openOrders
    ) {
    }

    public record ResetAccountResponse(
            AccountSummaryDto account,
            int resetCount
    ) {
    }

    public record PortfolioResponse(PortfolioStatsDto portfolio) {
    }

    public record LedgerResponse(List<LedgerEntryDto> entries) {
    }

    public record ListFundingPaymentsResponse(List<FundingPaymentDto> payments) {
    }
}
