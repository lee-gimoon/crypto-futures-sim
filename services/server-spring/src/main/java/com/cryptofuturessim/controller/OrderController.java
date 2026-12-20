package com.cryptofuturessim.controller;

import com.cryptofuturessim.domain.entity.OrderEntity;
import com.cryptofuturessim.domain.enums.OrderStatus;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.repository.OrderRepository;
import com.cryptofuturessim.dto.OrderDtos;
import com.cryptofuturessim.engine.AccountQueryService;
import com.cryptofuturessim.engine.EngineMapper;
import com.cryptofuturessim.engine.TradingEngineService;
import com.cryptofuturessim.error.ApiErrorCode;
import com.cryptofuturessim.error.AppException;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import java.time.Instant;
import java.util.List;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/orders")
@Validated
public class OrderController {

    public enum OrderListStatus {
        OPEN,
        HISTORY
    }

    private final TradingEngineService tradingEngineService;
    private final AccountQueryService accountQueryService;
    private final OrderRepository orderRepository;

    public OrderController(
            TradingEngineService tradingEngineService,
            AccountQueryService accountQueryService,
            OrderRepository orderRepository
    ) {
        this.tradingEngineService = tradingEngineService;
        this.accountQueryService = accountQueryService;
        this.orderRepository = orderRepository;
    }

    @PostMapping
    public ResponseEntity<OrderDtos.CreateOrderResponse> createOrder(
            Authentication authentication,
            @Valid @RequestBody OrderDtos.CreateOrderRequest input
    ) {
        String userId = requireUserId(authentication);
        OrderDtos.CreateOrderResponse result = tradingEngineService.placeOrder(userId, input);
        return ResponseEntity.status(HttpStatus.CREATED).body(result);
    }

    @GetMapping
    public OrderDtos.ListOrdersResponse listOrders(
            Authentication authentication,
            @RequestParam(defaultValue = "OPEN") OrderListStatus status,
            @RequestParam(required = false) SymbolCode symbol,
            @RequestParam(defaultValue = "50") @Min(1) @Max(200) int limit
    ) {
        String userId = requireUserId(authentication);
        Instant lastResetAt = accountQueryService.getUserLastResetAt(userId);
        PageRequest pageable = PageRequest.of(0, limit);
        List<OrderEntity> rows;
        if (status == OrderListStatus.OPEN) {
            if (symbol != null) {
                rows = lastResetAt != null
                        ? orderRepository.findByUserIdAndSymbolAndStatusAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
                                userId, symbol, OrderStatus.OPEN, lastResetAt, pageable)
                        : orderRepository.findByUserIdAndSymbolAndStatusOrderByCreatedAtDescIdDesc(
                                userId, symbol, OrderStatus.OPEN, pageable);
            } else {
                rows = lastResetAt != null
                        ? orderRepository.findByUserIdAndStatusAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
                                userId, OrderStatus.OPEN, lastResetAt, pageable)
                        : orderRepository.findByUserIdAndStatusOrderByCreatedAtDescIdDesc(
                                userId, OrderStatus.OPEN, pageable);
            }
        } else {
            if (symbol != null) {
                rows = lastResetAt != null
                        ? orderRepository.findByUserIdAndSymbolAndStatusNotAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
                                userId, symbol, OrderStatus.OPEN, lastResetAt, pageable)
                        : orderRepository.findByUserIdAndSymbolAndStatusNotOrderByCreatedAtDescIdDesc(
                                userId, symbol, OrderStatus.OPEN, pageable);
            } else {
                rows = lastResetAt != null
                        ? orderRepository.findByUserIdAndStatusNotAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
                                userId, OrderStatus.OPEN, lastResetAt, pageable)
                        : orderRepository.findByUserIdAndStatusNotOrderByCreatedAtDescIdDesc(
                                userId, OrderStatus.OPEN, pageable);
            }
        }
        return new OrderDtos.ListOrdersResponse(rows.stream().map(EngineMapper::toOrderDto).toList());
    }

    @DeleteMapping("/{id}")
    public OrderDtos.CancelOrderResponse cancelOrder(
            Authentication authentication,
            @PathVariable @NotBlank String id
    ) {
        String userId = requireUserId(authentication);
        return tradingEngineService.cancelOrder(userId, id);
    }

    @DeleteMapping
    public OrderDtos.CancelAllOrdersResponse cancelAllOrders(
            Authentication authentication,
            @RequestParam(required = false) SymbolCode symbol
    ) {
        String userId = requireUserId(authentication);
        return tradingEngineService.cancelAllOrders(userId, symbol);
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
