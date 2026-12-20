package com.cryptofuturessim.controller;

import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.dto.TestControlDtos;
import com.cryptofuturessim.engine.FundingMonitor;
import com.cryptofuturessim.engine.LiquidationMonitor;
import com.cryptofuturessim.market.MarketHub;
import com.cryptofuturessim.math.TradingConstants;
import jakarta.validation.Valid;
import org.springframework.context.annotation.Conditional;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/test")
@Conditional(TestControlsEnabledCondition.class)
public class TestControlController {

    private static final double DEFAULT_MOCK_FUNDING_RATE = 0.0001;

    private final MarketHub marketHub;
    private final LiquidationMonitor liquidationMonitor;
    private final FundingMonitor fundingMonitor;

    public TestControlController(
            MarketHub marketHub,
            LiquidationMonitor liquidationMonitor,
            FundingMonitor fundingMonitor
    ) {
        this.marketHub = marketHub;
        this.liquidationMonitor = liquidationMonitor;
        this.fundingMonitor = fundingMonitor;
    }

    @PostMapping("/price")
    public TestControlDtos.SetPriceResponse setPrice(@Valid @RequestBody TestControlDtos.SetPriceRequest body) {
        marketHub.setPrice(body.symbol(), body.price());
        liquidationMonitor.waitForPending();
        return new TestControlDtos.SetPriceResponse(true, body.symbol(), marketHub.getMarkPrice(body.symbol()));
    }

    @PostMapping("/reset-prices")
    public TestControlDtos.ResetPricesResponse resetPrices() {
        for (SymbolCode symbol : SymbolCode.values()) {
            marketHub.setPrice(symbol, TradingConstants.spec(symbol).defaultReferencePrice());
        }
        marketHub.resetFundingRates(DEFAULT_MOCK_FUNDING_RATE);
        liquidationMonitor.waitForPending();
        return new TestControlDtos.ResetPricesResponse(true, marketHub.getMarkPrices());
    }

    @PostMapping("/funding-rate")
    public TestControlDtos.SetFundingRateResponse setFundingRate(
            @Valid @RequestBody TestControlDtos.SetFundingRateRequest body
    ) {
        marketHub.setFundingRate(body.symbol(), body.fundingRate());
        return new TestControlDtos.SetFundingRateResponse(
                true,
                body.symbol(),
                marketHub.getTicker(body.symbol()).fundingRate()
        );
    }

    @PostMapping("/funding")
    public TestControlDtos.TriggerFundingResponse triggerFunding(
            @Valid @RequestBody(required = false) TestControlDtos.TriggerFundingRequest body
    ) {
        FundingMonitor.SettleFundingNowOptions options = body != null
                ? new FundingMonitor.SettleFundingNowOptions(
                        body.symbol(), body.fundingRate(), body.markPrice(), body.fundingTime())
                : FundingMonitor.SettleFundingNowOptions.defaults();
        FundingMonitor.FundingBatchResult result = fundingMonitor.settleFundingNow(options);
        liquidationMonitor.waitForPending();
        return new TestControlDtos.TriggerFundingResponse(
                true,
                result.settledCount(),
                result.liquidatedCount(),
                result.fundingTime(),
                result.payments()
        );
    }
}
