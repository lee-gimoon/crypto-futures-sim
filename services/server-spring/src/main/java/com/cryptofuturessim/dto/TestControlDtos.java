package com.cryptofuturessim.dto;

import com.cryptofuturessim.domain.enums.SymbolCode;
import jakarta.validation.constraints.DecimalMax;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import java.time.Instant;
import java.util.List;
import java.util.Map;

public final class TestControlDtos {

    private TestControlDtos() {
    }

    public record SetPriceRequest(
            @NotNull(message = "심볼은 필수입니다.")
            SymbolCode symbol,
            @Positive(message = "가격은 0보다 커야 합니다.")
            double price
    ) {
    }

    public record SetPriceResponse(
            boolean ok,
            SymbolCode symbol,
            double markPrice
    ) {
    }

    public record ResetPricesResponse(
            boolean ok,
            Map<SymbolCode, Double> prices
    ) {
    }

    public record SetFundingRateRequest(
            @NotNull(message = "심볼은 필수입니다.")
            SymbolCode symbol,
            @DecimalMin(value = "-1.0", message = "펀딩비는 -1 이상이어야 합니다.")
            @DecimalMax(value = "1.0", message = "펀딩비는 1 이하여야 합니다.")
            double fundingRate
    ) {
    }

    public record SetFundingRateResponse(
            boolean ok,
            SymbolCode symbol,
            double fundingRate
    ) {
    }

    public record TriggerFundingRequest(
            SymbolCode symbol,
            @DecimalMin(value = "-1.0", message = "펀딩비는 -1 이상이어야 합니다.")
            @DecimalMax(value = "1.0", message = "펀딩비는 1 이하여야 합니다.")
            Double fundingRate,
            @Positive(message = "마크 가격은 0보다 커야 합니다.")
            Double markPrice,
            @Positive(message = "펀딩 시각은 양수여야 합니다.")
            Long fundingTime
    ) {
    }

    public record TriggerFundingResponse(
            boolean ok,
            int settledCount,
            int liquidatedCount,
            Instant fundingTime,
            List<AccountDtos.FundingPaymentDto> payments
    ) {
    }
}
