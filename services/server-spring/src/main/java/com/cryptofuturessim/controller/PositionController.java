package com.cryptofuturessim.controller;

import com.cryptofuturessim.domain.entity.TradeEntity;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.repository.TradeRepository;
import com.cryptofuturessim.dto.PositionDtos;
import com.cryptofuturessim.engine.AccountQueryService;
import com.cryptofuturessim.engine.EngineMapper;
import com.cryptofuturessim.engine.TradingEngineService;
import com.cryptofuturessim.error.ApiErrorCode;
import com.cryptofuturessim.error.AppException;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import java.time.Instant;
import java.util.List;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.core.Authentication;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api")
@Validated
public class PositionController {

    private final TradingEngineService tradingEngineService;
    private final AccountQueryService accountQueryService;
    private final TradeRepository tradeRepository;

    public PositionController(
            TradingEngineService tradingEngineService,
            AccountQueryService accountQueryService,
            TradeRepository tradeRepository
    ) {
        this.tradingEngineService = tradingEngineService;
        this.accountQueryService = accountQueryService;
        this.tradeRepository = tradeRepository;
    }

    @GetMapping("/positions")
    public PositionDtos.ListPositionsResponse listPositions(Authentication authentication) {
        String userId = requireUserId(authentication);
        return new PositionDtos.ListPositionsResponse(tradingEngineService.getPositions(userId));
    }

    @PostMapping("/positions/{symbol}/close")
    public PositionDtos.ClosePositionResponse closePosition(
            Authentication authentication,
            @PathVariable SymbolCode symbol,
            @Valid @RequestBody(required = false) PositionDtos.ClosePositionRequest body
    ) {
        String userId = requireUserId(authentication);
        return tradingEngineService.closePosition(userId, symbol, body != null ? body.quantity() : null);
    }

    @PatchMapping("/positions/{symbol}/tpsl")
    public PositionDtos.UpdateTpSlResponse updateTpSl(
            Authentication authentication,
            @PathVariable SymbolCode symbol,
            @Valid @RequestBody PositionDtos.UpdateTpSlRequest body
    ) {
        String userId = requireUserId(authentication);
        return tradingEngineService.updatePositionTpSl(userId, symbol, body);
    }

    @PatchMapping("/positions/{symbol}/margin")
    public PositionDtos.AdjustPositionMarginResponse adjustMargin(
            Authentication authentication,
            @PathVariable SymbolCode symbol,
            @Valid @RequestBody PositionDtos.AdjustPositionMarginRequest body
    ) {
        String userId = requireUserId(authentication);
        return tradingEngineService.adjustPositionMargin(userId, symbol, body);
    }

    @GetMapping("/trades")
    public PositionDtos.ListTradesResponse listTrades(
            Authentication authentication,
            @RequestParam(required = false) SymbolCode symbol,
            @RequestParam(defaultValue = "100") @Min(1) @Max(200) int limit
    ) {
        String userId = requireUserId(authentication);
        Instant lastResetAt = accountQueryService.getUserLastResetAt(userId);
        PageRequest pageable = PageRequest.of(0, limit);
        List<TradeEntity> rows;
        if (symbol != null) {
            rows = lastResetAt != null
                    ? tradeRepository.findByUserIdAndSymbolAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
                            userId, symbol, lastResetAt, pageable)
                    : tradeRepository.findByUserIdAndSymbolOrderByCreatedAtDescIdDesc(userId, symbol, pageable);
        } else {
            rows = lastResetAt != null
                    ? tradeRepository.findByUserIdAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
                            userId, lastResetAt, pageable)
                    : tradeRepository.findByUserIdOrderByCreatedAtDescIdDesc(userId, pageable);
        }
        return new PositionDtos.ListTradesResponse(rows.stream().map(EngineMapper::toTradeDto).toList());
    }

    private static String requireUserId(Authentication authentication) {
        if (authentication == null
                || !(authentication.getPrincipal() instanceof String userId)
                || userId.isBlank()) {
            throw new AppException(401, ApiErrorCode.UNAUTHORIZED, "인증이 필요합니다.");
        }
        return userId;
    }
}
