package com.cryptofuturessim.controller;

import com.cryptofuturessim.domain.entity.FundingPaymentEntity;
import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.repository.FundingPaymentRepository;
import com.cryptofuturessim.domain.repository.LedgerEntryRepository;
import com.cryptofuturessim.dto.AccountDtos;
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
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/account")
@Validated
public class AccountController {

    private final TradingEngineService tradingEngineService;
    private final AccountQueryService accountQueryService;
    private final LedgerEntryRepository ledgerEntryRepository;
    private final FundingPaymentRepository fundingPaymentRepository;

    public AccountController(
            TradingEngineService tradingEngineService,
            AccountQueryService accountQueryService,
            LedgerEntryRepository ledgerEntryRepository,
            FundingPaymentRepository fundingPaymentRepository
    ) {
        this.tradingEngineService = tradingEngineService;
        this.accountQueryService = accountQueryService;
        this.ledgerEntryRepository = ledgerEntryRepository;
        this.fundingPaymentRepository = fundingPaymentRepository;
    }

    @GetMapping("/summary")
    public AccountDtos.AccountSummaryResponse summary(Authentication authentication) {
        String userId = requireUserId(authentication);
        return new AccountDtos.AccountSummaryResponse(tradingEngineService.getAccountSummary(userId));
    }

    @GetMapping("/preferences")
    public AccountDtos.PreferencesResponse preferences(Authentication authentication) {
        String userId = requireUserId(authentication);
        return new AccountDtos.PreferencesResponse(tradingEngineService.getPreferences(userId));
    }

    @PatchMapping("/preferences")
    public AccountDtos.UpdatePreferenceResponse updatePreference(
            Authentication authentication,
            @Valid @RequestBody AccountDtos.UpdatePreferenceRequest input
    ) {
        String userId = requireUserId(authentication);
        return tradingEngineService.updatePreferenceWithSnapshot(userId, input);
    }

    @PostMapping("/reset")
    public AccountDtos.ResetAccountResponse reset(Authentication authentication) {
        String userId = requireUserId(authentication);
        return tradingEngineService.resetAccount(userId);
    }

    @GetMapping("/portfolio")
    public AccountDtos.PortfolioResponse portfolio(Authentication authentication) {
        String userId = requireUserId(authentication);
        return new AccountDtos.PortfolioResponse(tradingEngineService.getPortfolioStats(userId));
    }

    @GetMapping("/ledger")
    public AccountDtos.LedgerResponse ledger(
            Authentication authentication,
            @RequestParam(defaultValue = "100") @Min(1) @Max(200) int limit
    ) {
        String userId = requireUserId(authentication);
        // Full audit history — never filtered by lastResetAt
        List<LedgerEntryEntity> rows = ledgerEntryRepository.findByUserIdOrderByCreatedAtDescIdDesc(
                userId, PageRequest.of(0, limit));
        return new AccountDtos.LedgerResponse(rows.stream().map(EngineMapper::toLedgerDto).toList());
    }

    @GetMapping("/funding")
    public AccountDtos.ListFundingPaymentsResponse funding(
            Authentication authentication,
            @RequestParam(required = false) SymbolCode symbol,
            @RequestParam(defaultValue = "100") @Min(1) @Max(200) int limit
    ) {
        String userId = requireUserId(authentication);
        Instant lastResetAt = accountQueryService.getUserLastResetAt(userId);
        PageRequest pageable = PageRequest.of(0, limit);
        List<FundingPaymentEntity> rows;
        if (symbol != null) {
            rows = lastResetAt != null
                    ? fundingPaymentRepository.findByUserIdAndSymbolAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
                            userId, symbol, lastResetAt, pageable)
                    : fundingPaymentRepository.findByUserIdAndSymbolOrderByCreatedAtDescIdDesc(
                            userId, symbol, pageable);
        } else {
            rows = lastResetAt != null
                    ? fundingPaymentRepository.findByUserIdAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
                            userId, lastResetAt, pageable)
                    : fundingPaymentRepository.findByUserIdOrderByCreatedAtDescIdDesc(userId, pageable);
        }
        return new AccountDtos.ListFundingPaymentsResponse(
                rows.stream().map(EngineMapper::toFundingPaymentDto).toList());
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
