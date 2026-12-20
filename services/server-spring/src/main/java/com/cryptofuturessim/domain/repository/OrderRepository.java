package com.cryptofuturessim.domain.repository;

import com.cryptofuturessim.domain.entity.OrderEntity;
import com.cryptofuturessim.domain.enums.OrderStatus;
import com.cryptofuturessim.domain.enums.OrderType;
import com.cryptofuturessim.domain.enums.SymbolCode;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface OrderRepository extends JpaRepository<OrderEntity, String> {

    List<OrderEntity> findByUserIdAndStatus(String userId, OrderStatus status);

    List<OrderEntity> findByUserIdAndStatusOrderByCreatedAtDesc(String userId, OrderStatus status);

    List<OrderEntity> findByUserIdAndSymbolAndStatus(String userId, SymbolCode symbol, OrderStatus status);

    List<OrderEntity> findByUserIdAndSymbolAndStatusAndType(
            String userId,
            SymbolCode symbol,
            OrderStatus status,
            OrderType type
    );

    Optional<OrderEntity> findByIdAndUserId(String id, String userId);

    Optional<OrderEntity> findFirstByUserIdAndSymbolAndStatusAndType(
            String userId,
            SymbolCode symbol,
            OrderStatus status,
            OrderType type
    );

    Optional<OrderEntity> findFirstByUserIdOrderByCreatedAtDescIdDesc(String userId);

    List<OrderEntity> findByUserIdAndStatusOrderByCreatedAtDescIdDesc(
            String userId,
            OrderStatus status,
            Pageable pageable
    );

    List<OrderEntity> findByUserIdAndSymbolAndStatusOrderByCreatedAtDescIdDesc(
            String userId,
            SymbolCode symbol,
            OrderStatus status,
            Pageable pageable
    );

    List<OrderEntity> findByUserIdAndStatusAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
            String userId,
            OrderStatus status,
            Instant after,
            Pageable pageable
    );

    List<OrderEntity> findByUserIdAndSymbolAndStatusAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
            String userId,
            SymbolCode symbol,
            OrderStatus status,
            Instant after,
            Pageable pageable
    );

    List<OrderEntity> findByUserIdAndStatusNotOrderByCreatedAtDescIdDesc(
            String userId,
            OrderStatus status,
            Pageable pageable
    );

    List<OrderEntity> findByUserIdAndSymbolAndStatusNotOrderByCreatedAtDescIdDesc(
            String userId,
            SymbolCode symbol,
            OrderStatus status,
            Pageable pageable
    );

    List<OrderEntity> findByUserIdAndStatusNotAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
            String userId,
            OrderStatus status,
            Instant after,
            Pageable pageable
    );

    List<OrderEntity> findByUserIdAndSymbolAndStatusNotAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
            String userId,
            SymbolCode symbol,
            OrderStatus status,
            Instant after,
            Pageable pageable
    );

    @Query("select distinct o.userId from OrderEntity o where o.symbol = :symbol")
    List<String> findDistinctUserIdsBySymbol(@Param("symbol") SymbolCode symbol);

    @Query("""
            select distinct o.userId
            from OrderEntity o
            where o.symbol = :symbol and o.status = :status and o.type = :type
            """)
    List<String> findDistinctUserIdsBySymbolAndStatusAndType(
            @Param("symbol") SymbolCode symbol,
            @Param("status") OrderStatus status,
            @Param("type") OrderType type
    );

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            update OrderEntity o
            set o.status = com.cryptofuturessim.domain.enums.OrderStatus.CANCELED,
                o.lockedMargin = 0.0,
                o.updatedAt = :now
            where o.userId = :userId
              and o.symbol = :symbol
              and o.status = com.cryptofuturessim.domain.enums.OrderStatus.OPEN
              and o.type in (
                  com.cryptofuturessim.domain.enums.OrderType.TAKE_PROFIT_MARKET,
                  com.cryptofuturessim.domain.enums.OrderType.STOP_MARKET
              )
            """)
    int cancelOpenTpSlOrders(
            @Param("userId") String userId,
            @Param("symbol") SymbolCode symbol,
            @Param("now") Instant now
    );

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            update OrderEntity o
            set o.status = com.cryptofuturessim.domain.enums.OrderStatus.CANCELED,
                o.lockedMargin = 0.0,
                o.updatedAt = :now
            where o.userId = :userId
              and o.status = com.cryptofuturessim.domain.enums.OrderStatus.OPEN
            """)
    int cancelOpenOrdersByUser(@Param("userId") String userId, @Param("now") Instant now);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            update OrderEntity o
            set o.status = com.cryptofuturessim.domain.enums.OrderStatus.CANCELED,
                o.lockedMargin = 0.0,
                o.updatedAt = :now
            where o.userId = :userId
              and o.symbol = :symbol
              and o.status = com.cryptofuturessim.domain.enums.OrderStatus.OPEN
            """)
    int cancelOpenOrdersByUserAndSymbol(
            @Param("userId") String userId,
            @Param("symbol") SymbolCode symbol,
            @Param("now") Instant now
    );

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            update OrderEntity o
            set o.status = :newStatus,
                o.lockedMargin = 0.0,
                o.updatedAt = :now
            where o.userId = :userId
              and o.symbol = :symbol
              and o.status = com.cryptofuturessim.domain.enums.OrderStatus.OPEN
              and (:excludeOrderId is null or o.id <> :excludeOrderId)
              and (
                  o.type in (
                      com.cryptofuturessim.domain.enums.OrderType.TAKE_PROFIT_MARKET,
                      com.cryptofuturessim.domain.enums.OrderType.STOP_MARKET
                  )
                  or o.reduceOnly = true
              )
            """)
    int updateStatusForTpSlAndReduceOnly(
            @Param("userId") String userId,
            @Param("symbol") SymbolCode symbol,
            @Param("excludeOrderId") String excludeOrderId,
            @Param("newStatus") OrderStatus newStatus,
            @Param("now") Instant now
    );

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            update OrderEntity o
            set o.status = com.cryptofuturessim.domain.enums.OrderStatus.CANCELED,
                o.lockedMargin = 0.0,
                o.updatedAt = :now
            where o.userId = :userId
              and o.status = com.cryptofuturessim.domain.enums.OrderStatus.OPEN
              and (o.reduceOnly = false or o.symbol in :crossSymbols)
            """)
    int cancelOpenOrdersForCrossLiquidation(
            @Param("userId") String userId,
            @Param("crossSymbols") Collection<SymbolCode> crossSymbols,
            @Param("now") Instant now
    );
}
