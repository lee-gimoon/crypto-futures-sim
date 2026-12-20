package com.cryptofuturessim.engine;

import com.cryptofuturessim.domain.entity.FundingPaymentEntity;
import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import com.cryptofuturessim.domain.entity.OrderEntity;
import com.cryptofuturessim.domain.entity.PositionEntity;
import com.cryptofuturessim.domain.entity.TradeEntity;
import com.cryptofuturessim.domain.entity.UserEntity;
import com.cryptofuturessim.domain.repository.FundingPaymentRepository;
import com.cryptofuturessim.domain.repository.LedgerEntryRepository;
import com.cryptofuturessim.domain.repository.TradeRepository;
import com.cryptofuturessim.dto.AccountDtos;
import com.cryptofuturessim.dto.AuthDtos;
import com.cryptofuturessim.dto.OrderDtos;
import com.cryptofuturessim.dto.PositionDtos;
import com.cryptofuturessim.math.MathTypes;
import java.time.Instant;
import java.util.UUID;
import org.springframework.stereotype.Component;

@Component
public class EngineMapper {

    private final TradeRepository tradeRepository;
    private final LedgerEntryRepository ledgerEntryRepository;
    private final FundingPaymentRepository fundingPaymentRepository;

    public EngineMapper(
            TradeRepository tradeRepository,
            LedgerEntryRepository ledgerEntryRepository,
            FundingPaymentRepository fundingPaymentRepository
    ) {
        this.tradeRepository = tradeRepository;
        this.ledgerEntryRepository = ledgerEntryRepository;
        this.fundingPaymentRepository = fundingPaymentRepository;
    }

    public static String nextId() {
        return UUID.randomUUID().toString();
    }

    public static Instant nextPostResetInstant(Instant lastResetAt, Long minTimeMs) {
        long now = System.currentTimeMillis();
        long afterReset = lastResetAt != null ? lastResetAt.toEpochMilli() + 1L : 0L;
        long floor = minTimeMs != null ? minTimeMs : 0L;
        return Instant.ofEpochMilli(Math.max(now, Math.max(afterReset, floor)));
    }

    public long nextMonotonicTxBaseMs(String userId, Instant lastResetAt) {
        long latestTradeMs = tradeRepository.findFirstByUserIdOrderByCreatedAtDescIdDesc(userId)
                .map(trade -> trade.getCreatedAt().toEpochMilli() + 1L)
                .orElse(0L);
        long latestLedgerMs = ledgerEntryRepository.findFirstByUserIdOrderByCreatedAtDescIdDesc(userId)
                .map(entry -> entry.getCreatedAt().toEpochMilli() + 1L)
                .orElse(0L);
        long latestFundingMs = fundingPaymentRepository.findFirstByUserIdOrderByCreatedAtDescIdDesc(userId)
                .map(payment -> payment.getCreatedAt().toEpochMilli() + 1L)
                .orElse(0L);

        long lastResetMs = lastResetAt != null ? lastResetAt.toEpochMilli() + 1L : 0L;
        long now = System.currentTimeMillis();
        return Math.max(
                now,
                Math.max(lastResetMs, Math.max(latestTradeMs, Math.max(latestLedgerMs, latestFundingMs)))
        );
    }

    public static AuthDtos.UserDto toUserDto(UserEntity user) {
        return new AuthDtos.UserDto(
                user.getId(),
                user.getEmail(),
                user.getNickname(),
                user.getResetCount(),
                user.getLastResetAt(),
                user.getCreatedAt()
        );
    }

    public static MathTypes.PositionMathInput toPositionMathInput(PositionEntity pos) {
        return new MathTypes.PositionMathInput(
                pos.getId(),
                pos.getSymbol(),
                pos.getSide(),
                pos.getMarginMode(),
                pos.getLeverage(),
                pos.getQuantity(),
                pos.getEntryPrice(),
                pos.getIsolatedMargin(),
                pos.getTakeProfitPrice(),
                pos.getStopLossPrice()
        );
    }

    public static PositionDtos.EnrichedPositionDto toEnrichedPositionDto(
            PositionEntity pos,
            MathTypes.ComputedPositionMetrics metrics
    ) {
        return new PositionDtos.EnrichedPositionDto(
                pos.getId(),
                pos.getSymbol(),
                pos.getSide(),
                pos.getMarginMode(),
                pos.getLeverage(),
                pos.getQuantity(),
                pos.getEntryPrice(),
                metrics.markPrice(),
                metrics.notional(),
                metrics.initialMargin(),
                pos.getIsolatedMargin(),
                metrics.maintenanceMargin(),
                metrics.unrealizedPnl(),
                metrics.roePercent(),
                metrics.liquidationPrice(),
                metrics.marginRatio(),
                pos.getTakeProfitPrice(),
                pos.getStopLossPrice(),
                pos.getOpenedAt(),
                pos.getUpdatedAt()
        );
    }

    public static OrderDtos.OrderDto toOrderDto(OrderEntity order) {
        return new OrderDtos.OrderDto(
                order.getId(),
                order.getSymbol(),
                order.getSide(),
                order.getType(),
                order.getMarginMode(),
                order.getLeverage(),
                order.getPrice(),
                order.getTriggerPrice(),
                order.getQuantity(),
                order.getFilledQuantity(),
                order.getAvgFillPrice(),
                order.isReduceOnly(),
                order.getLockedMargin(),
                order.getTakeProfitPrice(),
                order.getStopLossPrice(),
                order.getStatus(),
                order.getRejectReason(),
                order.getCreatedAt(),
                order.getUpdatedAt(),
                order.getFilledAt()
        );
    }

    public static PositionDtos.TradeDto toTradeDto(TradeEntity trade) {
        return new PositionDtos.TradeDto(
                trade.getId(),
                trade.getOrderId(),
                trade.getSymbol(),
                trade.getSide(),
                trade.getPositionSide(),
                trade.getAction(),
                trade.getPrice(),
                trade.getQuantity(),
                trade.getNotional(),
                trade.getFee(),
                trade.getFeeRole(),
                trade.getRealizedPnl(),
                trade.getCreatedAt()
        );
    }

    public static AccountDtos.LedgerEntryDto toLedgerDto(LedgerEntryEntity entry) {
        return new AccountDtos.LedgerEntryDto(
                entry.getId(),
                entry.getType(),
                entry.getAmount(),
                entry.getBalanceAfter(),
                entry.getSymbol(),
                entry.getNote(),
                entry.getCreatedAt()
        );
    }

    public static AccountDtos.FundingPaymentDto toFundingPaymentDto(FundingPaymentEntity payment) {
        return new AccountDtos.FundingPaymentDto(
                payment.getId(),
                payment.getSymbol(),
                payment.getPositionSide(),
                payment.getMarginMode(),
                payment.getQuantity(),
                payment.getMarkPrice(),
                payment.getFundingRate(),
                payment.getAmount(),
                payment.getIsolatedMarginDelta(),
                payment.getFundingTime(),
                payment.getCreatedAt()
        );
    }
}
