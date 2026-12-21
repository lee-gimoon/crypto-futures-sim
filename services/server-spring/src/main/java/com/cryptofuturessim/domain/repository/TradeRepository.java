package com.cryptofuturessim.domain.repository;

import com.cryptofuturessim.domain.entity.TradeEntity;
import com.cryptofuturessim.domain.enums.SymbolCode;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface TradeRepository extends JpaRepository<TradeEntity, String> {

    Optional<TradeEntity> findFirstByUserIdOrderByCreatedAtDescIdDesc(String userId);

    List<TradeEntity> findByUserIdOrderByCreatedAtAscIdAsc(String userId);

    List<TradeEntity> findByUserIdAndCreatedAtAfterOrderByCreatedAtAscIdAsc(String userId, Instant lastResetAt);

    List<TradeEntity> findByUserIdOrderByCreatedAtDescIdDesc(String userId, Pageable pageable);

    List<TradeEntity> findByUserIdAndSymbolOrderByCreatedAtDescIdDesc(
            String userId,
            SymbolCode symbol,
            Pageable pageable
    );

    List<TradeEntity> findByUserIdAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
            String userId,
            Instant lastResetAt,
            Pageable pageable
    );

    List<TradeEntity> findByUserIdAndSymbolAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
            String userId,
            SymbolCode symbol,
            Instant lastResetAt,
            Pageable pageable
    );

    @Query("select coalesce(sum(t.realizedPnl), 0.0) from TradeEntity t where t.userId = :userId")
    double sumRealizedPnlByUserId(@Param("userId") String userId);

    @Query("""
            select coalesce(sum(t.realizedPnl), 0.0)
            from TradeEntity t
            where t.userId = :userId and t.createdAt > :after
            """)
    double sumRealizedPnlByUserIdAndCreatedAtAfter(
            @Param("userId") String userId,
            @Param("after") Instant after
    );

    @Query(value = """
            SELECT
              u.id AS "userId",
              COALESCE(SUM(t.realized_pnl), 0.0) AS "realizedPnl",
              COUNT(t.id) AS "totalTrades",
              COALESCE(SUM(CASE WHEN t.action IN ('PARTIAL_CLOSE', 'CLOSE', 'LIQUIDATION') THEN 1 ELSE 0 END), 0) AS "closingTrades",
              COALESCE(SUM(CASE WHEN t.action IN ('PARTIAL_CLOSE', 'CLOSE', 'LIQUIDATION') AND t.realized_pnl > 0 THEN 1 ELSE 0 END), 0) AS "winCount"
            FROM users u
            LEFT JOIN trades t
              ON t.user_id = u.id
             AND (u.last_reset_at IS NULL OR t.created_at > u.last_reset_at)
            GROUP BY u.id
            """, nativeQuery = true)
    List<LeaderboardTradeAggProjection> aggregateLeaderboardTrades();
}
