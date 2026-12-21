package com.cryptofuturessim.engine;

import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import com.cryptofuturessim.domain.entity.OrderEntity;
import com.cryptofuturessim.domain.entity.PositionEntity;
import com.cryptofuturessim.domain.entity.TradeEntity;
import com.cryptofuturessim.domain.entity.UserEntity;
import com.cryptofuturessim.domain.enums.LeaderboardSortBy;
import com.cryptofuturessim.domain.enums.LedgerType;
import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.OrderStatus;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.enums.TradeAction;
import com.cryptofuturessim.domain.repository.FundingPaymentRepository;
import com.cryptofuturessim.domain.repository.LeaderboardTradeAggProjection;
import com.cryptofuturessim.domain.repository.LedgerEntryRepository;
import com.cryptofuturessim.domain.repository.OrderRepository;
import com.cryptofuturessim.domain.repository.PositionRepository;
import com.cryptofuturessim.domain.repository.TradeRepository;
import com.cryptofuturessim.domain.repository.UserRepository;
import com.cryptofuturessim.dto.AccountDtos;
import com.cryptofuturessim.dto.LeaderboardDtos;
import com.cryptofuturessim.dto.OrderDtos;
import com.cryptofuturessim.dto.PositionDtos;
import com.cryptofuturessim.error.ApiErrorCode;
import com.cryptofuturessim.error.AppException;
import com.cryptofuturessim.market.MarketHub;
import com.cryptofuturessim.math.FuturesMath;
import com.cryptofuturessim.math.MathTypes;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class AccountQueryService {

    private static final String INVALID_SESSION_MESSAGE = "유효하지 않은 사용자 세션입니다.";

    private final UserRepository userRepository;
    private final PositionRepository positionRepository;
    private final OrderRepository orderRepository;
    private final TradeRepository tradeRepository;
    private final LedgerEntryRepository ledgerEntryRepository;
    private final FundingPaymentRepository fundingPaymentRepository;
    private final MarketHub marketHub;

    public AccountQueryService(
            UserRepository userRepository,
            PositionRepository positionRepository,
            OrderRepository orderRepository,
            TradeRepository tradeRepository,
            LedgerEntryRepository ledgerEntryRepository,
            FundingPaymentRepository fundingPaymentRepository,
            MarketHub marketHub
    ) {
        this.userRepository = userRepository;
        this.positionRepository = positionRepository;
        this.orderRepository = orderRepository;
        this.tradeRepository = tradeRepository;
        this.ledgerEntryRepository = ledgerEntryRepository;
        this.fundingPaymentRepository = fundingPaymentRepository;
        this.marketHub = marketHub;
    }

    @Transactional(readOnly = true)
    public UserSnapshotResult buildUserSnapshot(String userId) {
        UserEntity user = userRepository.findById(userId)
                .orElseThrow(() -> new AppException(401, ApiErrorCode.UNAUTHORIZED, INVALID_SESSION_MESSAGE));

        List<PositionEntity> positions = positionRepository.findByUserIdOrderByOpenedAtAsc(userId);
        List<OrderEntity> openOrders = orderRepository.findByUserIdAndStatusOrderByCreatedAtDesc(
                userId, OrderStatus.OPEN
        );
        Instant lastResetAt = user.getLastResetAt();
        double rawRealizedPnl = lastResetAt != null
                ? tradeRepository.sumRealizedPnlByUserIdAndCreatedAtAfter(userId, lastResetAt)
                : tradeRepository.sumRealizedPnlByUserId(userId);
        double realizedPnl = FuturesMath.roundUsdt(rawRealizedPnl);

        Map<SymbolCode, Double> markPrices = marketHub.getMarkPrices();
        MathTypes.ComputedAccountResult computed = FuturesMath.calculateAccountMetrics(
                new MathTypes.AccountMetricsInput(
                        user.getWalletBalance(),
                        user.getInitialBalance(),
                        realizedPnl,
                        user.getResetCount(),
                        positions.stream().map(EngineMapper::toPositionMathInput).toList(),
                        openOrders.stream()
                                .map(order -> new MathTypes.OpenOrderMarginInput(order.getLockedMargin()))
                                .toList(),
                        markPrices
                )
        );

        List<PositionDtos.EnrichedPositionDto> enrichedPositions = new ArrayList<>(positions.size());
        for (PositionEntity pos : positions) {
            MathTypes.ComputedPositionMetrics pm = computed.positionMetrics().get(pos.getId());
            if (pm != null) {
                enrichedPositions.add(EngineMapper.toEnrichedPositionDto(pos, pm));
            }
        }

        List<OrderDtos.OrderDto> openOrderDtos = openOrders.stream()
                .map(EngineMapper::toOrderDto)
                .toList();

        return new UserSnapshotResult(
                user,
                AccountDtos.AccountSummaryDto.from(computed.account()),
                enrichedPositions,
                openOrderDtos,
                computed.isCrossLiquidated()
        );
    }

    public double computeRawFreeMargin(UserSnapshotResult snapshot) {
        double totalCrossUPnL = 0.0;
        for (PositionDtos.EnrichedPositionDto pos : snapshot.positions()) {
            if (pos.marginMode() == MarginMode.CROSS) {
                totalCrossUPnL += pos.unrealizedPnl();
            }
        }
        AccountDtos.AccountSummaryDto account = snapshot.account();
        return FuturesMath.roundUsdt(
                snapshot.user().getWalletBalance()
                        - account.isolatedUsed()
                        - account.crossInitialMargin()
                        - account.orderLockedMargin()
                        + totalCrossUPnL
        );
    }

    @Transactional(readOnly = true)
    public Instant getUserLastResetAt(String userId) {
        UserEntity user = userRepository.findById(userId)
                .orElseThrow(() -> new AppException(401, ApiErrorCode.UNAUTHORIZED, INVALID_SESSION_MESSAGE));
        return user.getLastResetAt();
    }

    @Transactional(readOnly = true)
    public AccountDtos.PortfolioStatsDto queryPortfolioStats(String userId) {
        UserSnapshotResult snapshot = buildUserSnapshot(userId);
        UserEntity user = snapshot.user();
        AccountDtos.AccountSummaryDto account = snapshot.account();
        Instant lastResetAt = user.getLastResetAt();

        List<TradeEntity> trades = lastResetAt != null
                ? tradeRepository.findByUserIdAndCreatedAtAfterOrderByCreatedAtAscIdAsc(userId, lastResetAt)
                : tradeRepository.findByUserIdOrderByCreatedAtAscIdAsc(userId);
        List<LedgerEntryEntity> ledgerEntries = lastResetAt != null
                ? ledgerEntryRepository.findByUserIdAndCreatedAtAfterOrderByCreatedAtAscIdAsc(userId, lastResetAt)
                : ledgerEntryRepository.findByUserIdOrderByCreatedAtAscIdAsc(userId);
        double totalFundingFee = FuturesMath.roundUsdt(
                lastResetAt != null
                        ? fundingPaymentRepository.sumAmountByUserIdAndCreatedAtAfter(userId, lastResetAt)
                        : fundingPaymentRepository.sumAmountByUserId(userId)
        );

        List<TradeEntity> closingList = trades.stream()
                .filter(t -> t.getAction() == TradeAction.PARTIAL_CLOSE
                        || t.getAction() == TradeAction.CLOSE
                        || t.getAction() == TradeAction.LIQUIDATION)
                .toList();
        int closingTrades = closingList.size();
        int winCount = 0;
        int lossCount = 0;
        double grossProfit = 0.0;
        double grossLossRaw = 0.0;
        double bestTradeRaw = Double.NEGATIVE_INFINITY;
        double worstTradeRaw = Double.POSITIVE_INFINITY;

        for (TradeEntity trade : closingList) {
            double pnl = trade.getRealizedPnl();
            if (pnl > 0.0) {
                winCount++;
                grossProfit += pnl;
            } else if (pnl < 0.0) {
                lossCount++;
                grossLossRaw += pnl;
            }
            if (pnl > bestTradeRaw) {
                bestTradeRaw = pnl;
            }
            if (pnl < worstTradeRaw) {
                worstTradeRaw = pnl;
            }
        }

        double winRate = closingTrades > 0
                ? FuturesMath.roundToDecimals(((double) winCount / closingTrades) * 100.0, 2)
                : 0.0;
        double grossLoss = Math.abs(grossLossRaw);
        Double profitFactor = grossLoss > 0.0
                ? FuturesMath.roundToDecimals(grossProfit / grossLoss, 2)
                : null;

        double totalRealizedPnl = FuturesMath.roundUsdt(
                trades.stream().mapToDouble(TradeEntity::getRealizedPnl).sum()
        );
        double totalFees = FuturesMath.roundUsdt(
                trades.stream().mapToDouble(TradeEntity::getFee).sum()
        );
        double bestTradePnl = closingTrades > 0 ? FuturesMath.roundUsdt(bestTradeRaw) : 0.0;
        double worstTradePnl = closingTrades > 0 ? FuturesMath.roundUsdt(worstTradeRaw) : 0.0;

        List<AccountDtos.EquityPointDto> equityCurve = new ArrayList<>();
        equityCurve.add(new AccountDtos.EquityPointDto(
                lastResetAt != null ? lastResetAt : user.getCreatedAt(),
                FuturesMath.roundUsdt(user.getInitialBalance()),
                0.0
        ));

        double cumPnl = 0.0;
        for (LedgerEntryEntity entry : ledgerEntries) {
            if (entry.getType() == LedgerType.INITIAL_SEED || entry.getType() == LedgerType.RESET) {
                continue;
            }
            if (entry.getType() == LedgerType.REALIZED_PNL || entry.getType() == LedgerType.LIQUIDATION) {
                cumPnl = FuturesMath.roundUsdt(cumPnl + entry.getAmount());
            }
            equityCurve.add(new AccountDtos.EquityPointDto(
                    entry.getCreatedAt(),
                    FuturesMath.roundUsdt(entry.getBalanceAfter()),
                    cumPnl
            ));
        }

        double peak = user.getInitialBalance();
        double maxDd = 0.0;
        for (AccountDtos.EquityPointDto pt : equityCurve) {
            double effectiveBal = Math.max(0.0, pt.balance());
            if (effectiveBal > peak) {
                peak = effectiveBal;
            } else if (peak > 0.0) {
                maxDd = Math.max(maxDd, ((peak - effectiveBal) / peak) * 100.0);
            }
        }
        if (account.totalEquity() > peak) {
            peak = account.totalEquity();
        } else if (peak > 0.0) {
            maxDd = Math.max(maxDd, ((peak - account.totalEquity()) / peak) * 100.0);
        }

        return new AccountDtos.PortfolioStatsDto(
                account,
                trades.size(),
                closingTrades,
                winCount,
                lossCount,
                winRate,
                profitFactor,
                totalRealizedPnl,
                totalFees,
                totalFundingFee,
                bestTradePnl,
                worstTradePnl,
                FuturesMath.roundToDecimals(maxDd, 2),
                equityCurve
        );
    }

    @Transactional(readOnly = true)
    public LeaderboardDtos.LeaderboardResponse queryLeaderboard(
            LeaderboardSortBy sortBy,
            int limit,
            String currentUserId
    ) {
        List<UserEntity> users = userRepository.findAll();
        List<LeaderboardTradeAggProjection> aggRows = tradeRepository.aggregateLeaderboardTrades();
        Map<String, LeaderboardTradeAggProjection> aggByUserId = new HashMap<>(aggRows.size());
        for (LeaderboardTradeAggProjection row : aggRows) {
            aggByUserId.put(row.getUserId(), row);
        }

        Map<String, List<PositionEntity>> positionsByUserId = positionRepository.findAll().stream()
                .collect(Collectors.groupingBy(PositionEntity::getUserId));
        Map<SymbolCode, Double> markPrices = marketHub.getMarkPrices();

        List<UnrankedEntry> rawEntries = new ArrayList<>(users.size());
        for (UserEntity user : users) {
            LeaderboardTradeAggProjection agg = aggByUserId.get(user.getId());
            double realizedPnl = FuturesMath.roundUsdt(agg != null ? agg.getRealizedPnl() : 0.0);
            int totalTrades = agg != null ? Math.toIntExact(agg.getTotalTrades()) : 0;
            long closingTrades = agg != null ? agg.getClosingTrades() : 0L;
            long winCount = agg != null ? agg.getWinCount() : 0L;
            double winRate = closingTrades > 0
                    ? FuturesMath.roundToDecimals(((double) winCount / closingTrades) * 100.0, 2)
                    : 0.0;

            List<PositionEntity> userPositions = positionsByUserId.getOrDefault(user.getId(), List.of());
            MathTypes.ComputedAccountResult computed = FuturesMath.calculateAccountMetrics(
                    new MathTypes.AccountMetricsInput(
                            user.getWalletBalance(),
                            user.getInitialBalance(),
                            realizedPnl,
                            user.getResetCount(),
                            userPositions.stream().map(EngineMapper::toPositionMathInput).toList(),
                            List.of(),
                            markPrices
                    )
            );

            Boolean isMe = Objects.equals(currentUserId, user.getId()) ? Boolean.TRUE : null;
            rawEntries.add(new UnrankedEntry(
                    user.getId(),
                    user.getNickname(),
                    computed.account().totalEquity(),
                    computed.account().walletBalance(),
                    computed.account().unrealizedPnl(),
                    realizedPnl,
                    computed.account().roiPercent(),
                    winRate,
                    totalTrades,
                    user.getResetCount(),
                    isMe
            ));
        }

        rawEntries.sort(leaderboardComparator(sortBy));

        List<LeaderboardDtos.LeaderboardEntryDto> ranked = new ArrayList<>(rawEntries.size());
        LeaderboardDtos.LeaderboardEntryDto myRank = null;
        for (int i = 0; i < rawEntries.size(); i++) {
            UnrankedEntry e = rawEntries.get(i);
            LeaderboardDtos.LeaderboardEntryDto dto = new LeaderboardDtos.LeaderboardEntryDto(
                    i + 1,
                    e.userId(),
                    e.nickname(),
                    e.totalEquity(),
                    e.walletBalance(),
                    e.unrealizedPnl(),
                    e.realizedPnl(),
                    e.roiPercent(),
                    e.winRate(),
                    e.totalTrades(),
                    e.resetCount(),
                    e.isMe()
            );
            ranked.add(dto);
            if (currentUserId != null && currentUserId.equals(e.userId())) {
                myRank = dto;
            }
        }

        int sliceEnd = Math.max(0, Math.min(limit, ranked.size()));
        return new LeaderboardDtos.LeaderboardResponse(
                Instant.now(),
                new ArrayList<>(ranked.subList(0, sliceEnd)),
                myRank
        );
    }

    private static Comparator<UnrankedEntry> leaderboardComparator(LeaderboardSortBy sortBy) {
        if (sortBy == LeaderboardSortBy.REALIZED_PNL) {
            return Comparator.comparingDouble(UnrankedEntry::realizedPnl).reversed()
                    .thenComparing(Comparator.comparingDouble(UnrankedEntry::roiPercent).reversed())
                    .thenComparing(UnrankedEntry::nickname);
        }
        if (sortBy == LeaderboardSortBy.WIN_RATE) {
            return Comparator.comparingDouble(UnrankedEntry::winRate).reversed()
                    .thenComparing(Comparator.comparingInt(UnrankedEntry::totalTrades).reversed())
                    .thenComparing(Comparator.comparingDouble(UnrankedEntry::roiPercent).reversed())
                    .thenComparing(UnrankedEntry::nickname);
        }
        return Comparator.comparingDouble(UnrankedEntry::roiPercent).reversed()
                .thenComparing(Comparator.comparingDouble(UnrankedEntry::totalEquity).reversed())
                .thenComparing(UnrankedEntry::nickname);
    }

    private record UnrankedEntry(
            String userId,
            String nickname,
            double totalEquity,
            double walletBalance,
            double unrealizedPnl,
            double realizedPnl,
            double roiPercent,
            double winRate,
            int totalTrades,
            int resetCount,
            Boolean isMe
    ) {
    }
}
