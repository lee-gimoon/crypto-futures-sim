package com.cryptofuturessim.dto;

import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.OrderSide;
import com.cryptofuturessim.domain.enums.OrderStatus;
import com.cryptofuturessim.domain.enums.OrderType;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.math.TradingConstants;
import com.fasterxml.jackson.annotation.JsonIgnore;
import jakarta.validation.constraints.AssertTrue;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import java.time.Instant;
import java.util.List;

public final class OrderDtos {

    private OrderDtos() {
    }

    public record OrderDto(
            String id,
            SymbolCode symbol,
            OrderSide side,
            OrderType type,
            MarginMode marginMode,
            int leverage,
            Double price,
            Double triggerPrice,
            double quantity,
            double filledQuantity,
            Double avgFillPrice,
            boolean reduceOnly,
            double lockedMargin,
            Double takeProfitPrice,
            Double stopLossPrice,
            OrderStatus status,
            String rejectReason,
            Instant createdAt,
            Instant updatedAt,
            Instant filledAt
    ) {
    }

    public record CreateOrderRequest(
            @NotNull(message = "심볼은 필수입니다.")
            SymbolCode symbol,
            @NotNull(message = "주문 방향은 필수입니다.")
            OrderSide side,
            @NotNull(message = "주문 유형은 필수입니다.")
            OrderType type,
            @NotNull(message = "마진 모드는 필수입니다.")
            MarginMode marginMode,
            @Min(value = TradingConstants.MIN_LEVERAGE, message = "레버리지는 최소 1x 이상이어야 합니다.")
            @Max(value = TradingConstants.MAX_LEVERAGE, message = "레버리지는 최대 100x 이하여야 합니다.")
            int leverage,
            @Positive(message = "수량은 0보다 커야 합니다.")
            @Max(value = TradingConstants.MAX_ORDER_QUANTITY, message = "주문 수량이 허용 범위를 초과했습니다.")
            double quantity,
            @Positive(message = "주문 가격은 0보다 커야 합니다.")
            @Max(value = TradingConstants.MAX_ORDER_PRICE, message = "주문 가격이 허용 범위를 초과했습니다.")
            Double price,
            Boolean reduceOnly,
            @Positive(message = "익절가(TP)는 0보다 커야 합니다.")
            Double takeProfitPrice,
            @Positive(message = "손절가(SL)는 0보다 커야 합니다.")
            Double stopLossPrice
    ) {
        @JsonIgnore
        @AssertTrue(message = "주문 유형은 MARKET 또는 LIMIT이어야 합니다.")
        public boolean isEntryOrderTypeValid() {
            return type == null || type == OrderType.MARKET || type == OrderType.LIMIT;
        }

        @JsonIgnore
        @AssertTrue(message = "지정가 주문에는 주문 가격(price)이 필수입니다.")
        public boolean isLimitPriceValid() {
            return type != OrderType.LIMIT || price != null;
        }
    }

    public record CreateOrderResponse(
            OrderDto order,
            PositionDtos.EnrichedPositionDto position,
            PositionDtos.TradeDto trade,
            AccountDtos.AccountSummaryDto account
    ) {
    }

    public record ListOrdersResponse(List<OrderDto> orders) {
    }

    public record CancelOrderResponse(
            OrderDto order,
            AccountDtos.AccountSummaryDto account
    ) {
    }

    public record CancelAllOrdersResponse(
            int canceledCount,
            AccountDtos.AccountSummaryDto account
    ) {
    }
}
