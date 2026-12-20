package com.cryptofuturessim.dto;

import com.cryptofuturessim.domain.enums.FeeRole;
import com.cryptofuturessim.domain.enums.MarginAdjustmentAction;
import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.OrderSide;
import com.cryptofuturessim.domain.enums.PositionSide;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.enums.TradeAction;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import java.time.Instant;
import java.util.List;

public final class PositionDtos {

    private PositionDtos() {
    }

    public record EnrichedPositionDto(
            String id,
            SymbolCode symbol,
            PositionSide side,
            MarginMode marginMode,
            int leverage,
            double quantity,
            double entryPrice,
            double markPrice,
            double notional,
            double initialMargin,
            double isolatedMargin,
            double maintenanceMargin,
            double unrealizedPnl,
            double roePercent,
            double liquidationPrice,
            double marginRatio,
            Double takeProfitPrice,
            Double stopLossPrice,
            Instant openedAt,
            Instant updatedAt
    ) {
    }

    public record TradeDto(
            String id,
            String orderId,
            SymbolCode symbol,
            OrderSide side,
            PositionSide positionSide,
            TradeAction action,
            double price,
            double quantity,
            double notional,
            double fee,
            FeeRole feeRole,
            double realizedPnl,
            Instant createdAt
    ) {
    }

    public record ListPositionsResponse(List<EnrichedPositionDto> positions) {
    }

    public record ClosePositionRequest(
            @Positive(message = "청산 수량은 0보다 커야 합니다.")
            Double quantity
    ) {
    }

    public record ClosePositionResponse(
            EnrichedPositionDto position,
            TradeDto trade,
            AccountDtos.AccountSummaryDto account
    ) {
    }

    public record UpdateTpSlRequest(
            @Positive(message = "익절가(TP)는 0보다 커야 합니다.")
            Double takeProfitPrice,
            @Positive(message = "손절가(SL)는 0보다 커야 합니다.")
            Double stopLossPrice
    ) {
    }

    public record UpdateTpSlResponse(EnrichedPositionDto position) {
    }

    public record AdjustPositionMarginRequest(
            @NotNull(message = "증거금 조정 유형은 필수입니다.")
            MarginAdjustmentAction action,
            @Positive(message = "조정 금액은 0보다 커야 합니다.")
            double amount
    ) {
    }

    public record AdjustPositionMarginResponse(
            EnrichedPositionDto position,
            AccountDtos.AccountSummaryDto account
    ) {
    }

    public record ListTradesResponse(List<TradeDto> trades) {
    }
}
