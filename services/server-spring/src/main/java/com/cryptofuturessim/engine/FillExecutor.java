package com.cryptofuturessim.engine;

import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import com.cryptofuturessim.domain.entity.OrderEntity;
import com.cryptofuturessim.domain.entity.PositionEntity;
import com.cryptofuturessim.domain.entity.TradeEntity;
import com.cryptofuturessim.domain.entity.UserEntity;
import com.cryptofuturessim.domain.enums.FeeRole;
import com.cryptofuturessim.domain.enums.LedgerType;
import com.cryptofuturessim.domain.enums.MarginMode;
import com.cryptofuturessim.domain.enums.OrderSide;
import com.cryptofuturessim.domain.enums.OrderStatus;
import com.cryptofuturessim.domain.enums.OrderType;
import com.cryptofuturessim.domain.enums.PositionSide;
import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.enums.TradeAction;
import com.cryptofuturessim.domain.repository.LedgerEntryRepository;
import com.cryptofuturessim.domain.repository.OrderRepository;
import com.cryptofuturessim.domain.repository.PositionRepository;
import com.cryptofuturessim.domain.repository.TradeRepository;
import com.cryptofuturessim.domain.repository.UserRepository;
import com.cryptofuturessim.error.ApiErrorCode;
import com.cryptofuturessim.error.AppException;
import com.cryptofuturessim.math.FuturesMath;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Component
public class FillExecutor {

    private static final double QTY_EPSILON = 1e-9;

    private final UserRepository userRepository;
    private final PositionRepository positionRepository;
    private final OrderRepository orderRepository;
    private final TradeRepository tradeRepository;
    private final LedgerEntryRepository ledgerEntryRepository;
    private final EngineMapper engineMapper;

    public FillExecutor(
            UserRepository userRepository,
            PositionRepository positionRepository,
            OrderRepository orderRepository,
            TradeRepository tradeRepository,
            LedgerEntryRepository ledgerEntryRepository,
            EngineMapper engineMapper
    ) {
        this.userRepository = userRepository;
        this.positionRepository = positionRepository;
        this.orderRepository = orderRepository;
        this.tradeRepository = tradeRepository;
        this.ledgerEntryRepository = ledgerEntryRepository;
        this.engineMapper = engineMapper;
    }

    public record SyncTpSlParams(
            String userId,
            SymbolCode symbol,
            PositionSide positionSide,
            double quantity,
            MarginMode marginMode,
            int leverage,
            Double takeProfitPrice,
            Double stopLossPrice,
            Instant createdAt
    ) {
    }

    public record ExecuteFillParams(
            String userId,
            String orderId,
            SymbolCode symbol,
            OrderSide side,
            MarginMode marginMode,
            int leverage,
            double execQty,
            double fillPrice,
            FeeRole feeRole,
            boolean reduceOnly,
            Double takeProfitPrice,
            Double stopLossPrice
    ) {
    }

    public record ExecuteFillResult(
            PositionEntity position,
            TradeEntity trade,
            double realizedPnl
    ) {
    }

    @Transactional
    public void syncTpSlOrders(SyncTpSlParams params) {
        cancelMatchingOpenOrders(params.userId(), params.symbol(), FillExecutor::isTpSlOrder);

        OrderSide closeSide = params.positionSide() == PositionSide.LONG ? OrderSide.SELL : OrderSide.BUY;
        List<OrderEntity> created = new ArrayList<>(2);
        if (params.takeProfitPrice() != null) {
            created.add(buildTpSlOrder(params, closeSide, OrderType.TAKE_PROFIT_MARKET,
                    params.takeProfitPrice(), params.takeProfitPrice(), null));
        }
        if (params.stopLossPrice() != null) {
            created.add(buildTpSlOrder(params, closeSide, OrderType.STOP_MARKET,
                    params.stopLossPrice(), null, params.stopLossPrice()));
        }
        if (!created.isEmpty()) {
            orderRepository.saveAllAndFlush(created);
        }
    }

    @Transactional
    public ExecuteFillResult executeFill(ExecuteFillParams params) {
        if (params.feeRole() == FeeRole.LIQUIDATION) {
            throw new IllegalArgumentException("FillExecutor feeRole cannot be LIQUIDATION");
        }

        UserEntity user = userRepository.findById(params.userId())
                .orElseThrow(() -> new AppException(401, ApiErrorCode.UNAUTHORIZED, "사용자를 찾을 수 없습니다."));
        PositionEntity existingPos = positionRepository
                .findByUserIdAndSymbol(params.userId(), params.symbol())
                .orElse(null);

        PositionSide intendedSide = params.side() == OrderSide.BUY ? PositionSide.LONG : PositionSide.SHORT;
        double roundedFillPrice = FuturesMath.roundPrice(params.symbol(), params.fillPrice());
        long baseMs = engineMapper.nextMonotonicTxBaseMs(params.userId(), user.getLastResetAt());
        Instant txDate = Instant.ofEpochMilli(baseMs);
        Instant feeTxDate = Instant.ofEpochMilli(baseMs + 1L);

        // Case 1: OPEN new position
        if (existingPos == null) {
            if (params.reduceOnly()) {
                throw new AppException(400, ApiErrorCode.INVALID_ORDER,
                        "보유 포지션이 없어 reduceOnly 주문을 체결할 수 없습니다.");
            }
            return openNewPosition(user, params, intendedSide, roundedFillPrice, txDate, feeTxDate,
                    params.execQty(), user.getWalletBalance(),
                    params.symbol() + " " + intendedSide + " 진입 수수료 (" + params.feeRole() + ")", 0.0);
        }

        // Case 2: ADD to existing same-side position
        if (existingPos.getSide() == intendedSide) {
            if (params.reduceOnly()) {
                throw new AppException(400, ApiErrorCode.INVALID_ORDER,
                        "reduceOnly 주문은 기존 포지션과 반대 방향이어야 합니다.");
            }
            return addToPosition(user, existingPos, params, roundedFillPrice, txDate, feeTxDate);
        }

        // Case 3: PARTIAL_CLOSE
        if (params.execQty() < existingPos.getQuantity() - QTY_EPSILON) {
            return partialClosePosition(user, existingPos, params, roundedFillPrice, txDate, feeTxDate);
        }

        // Case 4 & Case 5: FULL_CLOSE (and optional FLIP)
        double closeQty = existingPos.getQuantity();
        double closePnl = FuturesMath.calculateUnrealizedPnl(
                existingPos.getSide(), existingPos.getEntryPrice(), roundedFillPrice, closeQty
        );
        double closeFee = FuturesMath.calculateFee(roundedFillPrice, closeQty, params.feeRole());
        double balanceAfterClosePnl = FuturesMath.roundUsdt(user.getWalletBalance() + closePnl);
        double balanceAfterClose = FuturesMath.roundUsdt(balanceAfterClosePnl - closeFee);

        user.setWalletBalance(balanceAfterClose);
        userRepository.saveAndFlush(user);

        PositionSide closedSide = existingPos.getSide();
        positionRepository.delete(existingPos);
        positionRepository.flush();

        cancelMatchingOpenOrders(params.userId(), params.symbol(),
                order -> isTpSlOrder(order) || order.isReduceOnly());

        TradeEntity closeTrade = saveTrade(params.userId(), params.orderId(), params.symbol(), params.side(),
                closedSide, TradeAction.CLOSE, roundedFillPrice, closeQty, closeFee, params.feeRole(), closePnl, txDate);
        if (closePnl != 0.0) {
            saveLedger(params.userId(), LedgerType.REALIZED_PNL, closePnl, balanceAfterClosePnl,
                    params.symbol(), params.symbol() + " " + closedSide + " 전량 청산 손익", txDate);
        }
        saveLedger(params.userId(), LedgerType.FEE, negateFee(closeFee), balanceAfterClose,
                params.symbol(), params.symbol() + " 전량 청산 수수료 (" + params.feeRole() + ")", feeTxDate);

        double remQty = FuturesMath.roundQuantity(params.symbol(), params.execQty() - closeQty);
        if (remQty <= QTY_EPSILON || params.reduceOnly()) {
            return new ExecuteFillResult(null, closeTrade, closePnl);
        }

        // Case 5: FLIP open remainder
        Instant openTxDate = Instant.ofEpochMilli(baseMs + 2L);
        Instant openFeeTxDate = Instant.ofEpochMilli(baseMs + 3L);
        return openNewPosition(user, params, intendedSide, roundedFillPrice, openTxDate, openFeeTxDate,
                remQty, balanceAfterClose,
                params.symbol() + " " + intendedSide + " 반전 진입 수수료 (" + params.feeRole() + ")", closePnl);
    }

    @Transactional
    public void clearPositionTpSlOnOrderCancel(List<OrderEntity> canceledOrders) {
        if (canceledOrders == null || canceledOrders.isEmpty()) {
            return;
        }
        for (OrderEntity order : canceledOrders) {
            if (order.getType() == OrderType.TAKE_PROFIT_MARKET) {
                positionRepository.findByUserIdAndSymbol(order.getUserId(), order.getSymbol())
                        .ifPresent(position -> {
                            position.setTakeProfitPrice(null);
                            positionRepository.saveAndFlush(position);
                        });
            } else if (order.getType() == OrderType.STOP_MARKET) {
                positionRepository.findByUserIdAndSymbol(order.getUserId(), order.getSymbol())
                        .ifPresent(position -> {
                            position.setStopLossPrice(null);
                            positionRepository.saveAndFlush(position);
                        });
            }
        }
    }

    private ExecuteFillResult openNewPosition(
            UserEntity user,
            ExecuteFillParams params,
            PositionSide side,
            double roundedFillPrice,
            Instant txDate,
            Instant feeTxDate,
            double qty,
            double startingBalance,
            String feeNote,
            double returnedRealizedPnl
    ) {
        double fee = FuturesMath.calculateFee(roundedFillPrice, qty, params.feeRole());
        double im = FuturesMath.calculateInitialMargin(roundedFillPrice, qty, params.leverage());
        double newBalance = FuturesMath.roundUsdt(startingBalance - fee);

        user.setWalletBalance(newBalance);
        userRepository.saveAndFlush(user);

        PositionEntity position = new PositionEntity();
        position.setId(EngineMapper.nextId());
        position.setUserId(params.userId());
        position.setSymbol(params.symbol());
        position.setSide(side);
        position.setMarginMode(params.marginMode());
        position.setLeverage(params.leverage());
        position.setQuantity(qty);
        position.setEntryPrice(roundedFillPrice);
        position.setIsolatedMargin(params.marginMode() == MarginMode.ISOLATED ? im : 0.0);
        position.setTakeProfitPrice(params.takeProfitPrice());
        position.setStopLossPrice(params.stopLossPrice());
        position = positionRepository.saveAndFlush(position);

        syncTpSlOrders(new SyncTpSlParams(
                params.userId(), params.symbol(), side, qty, params.marginMode(), params.leverage(),
                params.takeProfitPrice(), params.stopLossPrice(), txDate
        ));

        TradeEntity trade = saveTrade(params.userId(), params.orderId(), params.symbol(), params.side(),
                side, TradeAction.OPEN, roundedFillPrice, qty, fee, params.feeRole(), 0.0, txDate);
        saveLedger(params.userId(), LedgerType.FEE, negateFee(fee), newBalance,
                params.symbol(), feeNote, feeTxDate);

        return new ExecuteFillResult(position, trade, returnedRealizedPnl);
    }

    private ExecuteFillResult addToPosition(
            UserEntity user,
            PositionEntity existingPos,
            ExecuteFillParams params,
            double roundedFillPrice,
            Instant txDate,
            Instant feeTxDate
    ) {
        MarginMode posMarginMode = existingPos.getMarginMode();
        double newQty = FuturesMath.roundQuantity(params.symbol(), existingPos.getQuantity() + params.execQty());
        double newEntry = FuturesMath.calculateMergedEntryPrice(
                existingPos.getQuantity(), existingPos.getEntryPrice(),
                params.execQty(), roundedFillPrice, params.symbol()
        );
        double addedIm = posMarginMode == MarginMode.ISOLATED
                ? FuturesMath.calculateInitialMargin(roundedFillPrice, params.execQty(), existingPos.getLeverage())
                : 0.0;
        double newIsoMargin = posMarginMode == MarginMode.ISOLATED
                ? FuturesMath.roundUsdt(existingPos.getIsolatedMargin() + addedIm)
                : 0.0;
        double fee = FuturesMath.calculateFee(roundedFillPrice, params.execQty(), params.feeRole());
        double newBalance = FuturesMath.roundUsdt(user.getWalletBalance() - fee);
        Double nextTp = params.takeProfitPrice() != null ? params.takeProfitPrice() : existingPos.getTakeProfitPrice();
        Double nextSl = params.stopLossPrice() != null ? params.stopLossPrice() : existingPos.getStopLossPrice();

        user.setWalletBalance(newBalance);
        userRepository.saveAndFlush(user);

        existingPos.setQuantity(newQty);
        existingPos.setEntryPrice(newEntry);
        existingPos.setIsolatedMargin(newIsoMargin);
        existingPos.setTakeProfitPrice(nextTp);
        existingPos.setStopLossPrice(nextSl);
        PositionEntity position = positionRepository.saveAndFlush(existingPos);

        syncTpSlOrders(new SyncTpSlParams(
                params.userId(), params.symbol(), existingPos.getSide(), newQty,
                posMarginMode, existingPos.getLeverage(), nextTp, nextSl, txDate
        ));

        TradeEntity trade = saveTrade(params.userId(), params.orderId(), params.symbol(), params.side(),
                existingPos.getSide(), TradeAction.ADD, roundedFillPrice, params.execQty(),
                fee, params.feeRole(), 0.0, txDate);
        saveLedger(params.userId(), LedgerType.FEE, negateFee(fee), newBalance,
                params.symbol(), params.symbol() + " " + existingPos.getSide() + " 추가 진입 수수료 (" + params.feeRole() + ")",
                feeTxDate);

        return new ExecuteFillResult(position, trade, 0.0);
    }

    private ExecuteFillResult partialClosePosition(
            UserEntity user,
            PositionEntity existingPos,
            ExecuteFillParams params,
            double roundedFillPrice,
            Instant txDate,
            Instant feeTxDate
    ) {
        double closeRatio = params.execQty() / existingPos.getQuantity();
        double realizedPnl = FuturesMath.calculateUnrealizedPnl(
                existingPos.getSide(), existingPos.getEntryPrice(), roundedFillPrice, params.execQty()
        );
        double fee = FuturesMath.calculateFee(roundedFillPrice, params.execQty(), params.feeRole());
        double newQty = FuturesMath.roundQuantity(params.symbol(), existingPos.getQuantity() - params.execQty());
        double newIsoMargin = existingPos.getMarginMode() == MarginMode.ISOLATED
                ? FuturesMath.roundUsdt(existingPos.getIsolatedMargin() * (1.0 - closeRatio))
                : 0.0;
        double balanceAfterPnl = FuturesMath.roundUsdt(user.getWalletBalance() + realizedPnl);
        double newBalance = FuturesMath.roundUsdt(balanceAfterPnl - fee);

        user.setWalletBalance(newBalance);
        userRepository.saveAndFlush(user);

        existingPos.setQuantity(newQty);
        existingPos.setIsolatedMargin(newIsoMargin);
        PositionEntity position = positionRepository.saveAndFlush(existingPos);

        // TP/SL orders follow the remaining position quantity, and (Binance-style
        // reduceOnly auto-adjust) resting reduceOnly LIMIT orders are shrunk so they
        // can never close more than the remaining position.
        List<OrderEntity> toResize = orderRepository
                .findByUserIdAndSymbolAndStatus(params.userId(), params.symbol(), OrderStatus.OPEN)
                .stream()
                .filter(ord -> isTpSlOrder(ord)
                        || (ord.getType() == OrderType.LIMIT && ord.isReduceOnly() && ord.getQuantity() > newQty))
                .toList();
        if (!toResize.isEmpty()) {
            for (OrderEntity ord : toResize) {
                ord.setQuantity(newQty);
            }
            orderRepository.saveAllAndFlush(toResize);
        }

        TradeEntity trade = saveTrade(params.userId(), params.orderId(), params.symbol(), params.side(),
                existingPos.getSide(), TradeAction.PARTIAL_CLOSE, roundedFillPrice, params.execQty(),
                fee, params.feeRole(), realizedPnl, txDate);
        if (realizedPnl != 0.0) {
            saveLedger(params.userId(), LedgerType.REALIZED_PNL, realizedPnl, balanceAfterPnl,
                    params.symbol(), params.symbol() + " " + existingPos.getSide() + " 부분 청산 손익", txDate);
        }
        saveLedger(params.userId(), LedgerType.FEE, negateFee(fee), newBalance,
                params.symbol(), params.symbol() + " 부분 청산 수수료 (" + params.feeRole() + ")", feeTxDate);

        return new ExecuteFillResult(position, trade, realizedPnl);
    }

    private void cancelMatchingOpenOrders(String userId, SymbolCode symbol, Predicate<OrderEntity> matcher) {
        List<OrderEntity> toCancel = orderRepository
                .findByUserIdAndSymbolAndStatus(userId, symbol, OrderStatus.OPEN)
                .stream()
                .filter(matcher)
                .toList();
        if (!toCancel.isEmpty()) {
            for (OrderEntity order : toCancel) {
                order.setStatus(OrderStatus.CANCELED);
                order.setLockedMargin(0.0);
            }
            orderRepository.saveAllAndFlush(toCancel);
        }
    }

    private static boolean isTpSlOrder(OrderEntity order) {
        return order.getType() == OrderType.TAKE_PROFIT_MARKET || order.getType() == OrderType.STOP_MARKET;
    }

    private static double negateFee(double fee) {
        return fee == 0.0 ? 0.0 : -fee;
    }

    private OrderEntity buildTpSlOrder(
            SyncTpSlParams params,
            OrderSide closeSide,
            OrderType type,
            double triggerPrice,
            Double takeProfitPrice,
            Double stopLossPrice
    ) {
        OrderEntity order = new OrderEntity();
        order.setId(EngineMapper.nextId());
        order.setUserId(params.userId());
        order.setSymbol(params.symbol());
        order.setSide(closeSide);
        order.setType(type);
        order.setMarginMode(params.marginMode());
        order.setLeverage(params.leverage());
        order.setPrice(null);
        order.setTriggerPrice(triggerPrice);
        order.setQuantity(params.quantity());
        order.setFilledQuantity(0.0);
        order.setReduceOnly(true);
        order.setLockedMargin(0.0);
        order.setTakeProfitPrice(takeProfitPrice);
        order.setStopLossPrice(stopLossPrice);
        order.setStatus(OrderStatus.OPEN);
        order.setCreatedAt(params.createdAt());
        order.setUpdatedAt(params.createdAt());
        return order;
    }

    private TradeEntity saveTrade(
            String userId,
            String orderId,
            SymbolCode symbol,
            OrderSide side,
            PositionSide positionSide,
            TradeAction action,
            double price,
            double quantity,
            double fee,
            FeeRole feeRole,
            double realizedPnl,
            Instant createdAt
    ) {
        TradeEntity trade = new TradeEntity();
        trade.setId(EngineMapper.nextId());
        trade.setUserId(userId);
        trade.setOrderId(orderId);
        trade.setSymbol(symbol);
        trade.setSide(side);
        trade.setPositionSide(positionSide);
        trade.setAction(action);
        trade.setPrice(price);
        trade.setQuantity(quantity);
        trade.setNotional(FuturesMath.roundUsdt(price * quantity));
        trade.setFee(fee);
        trade.setFeeRole(feeRole);
        trade.setRealizedPnl(realizedPnl);
        trade.setCreatedAt(createdAt);
        return tradeRepository.saveAndFlush(trade);
    }

    private void saveLedger(
            String userId,
            LedgerType type,
            double amount,
            double balanceAfter,
            SymbolCode symbol,
            String note,
            Instant createdAt
    ) {
        LedgerEntryEntity entry = new LedgerEntryEntity();
        entry.setId(EngineMapper.nextId());
        entry.setUserId(userId);
        entry.setType(type);
        entry.setAmount(amount);
        entry.setBalanceAfter(balanceAfter);
        entry.setSymbol(symbol);
        entry.setNote(note);
        entry.setCreatedAt(createdAt);
        ledgerEntryRepository.saveAndFlush(entry);
    }
}
