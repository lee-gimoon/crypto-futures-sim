package com.cryptofuturessim.domain.repository;

import com.cryptofuturessim.domain.entity.FundingPaymentEntity;
import com.cryptofuturessim.domain.enums.SymbolCode;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface FundingPaymentRepository extends JpaRepository<FundingPaymentEntity, String> {

    Optional<FundingPaymentEntity> findFirstByUserIdOrderByCreatedAtDescIdDesc(String userId);

    Optional<FundingPaymentEntity> findByUserIdAndSymbolAndFundingTime(
            String userId,
            SymbolCode symbol,
            Instant fundingTime
    );

    List<FundingPaymentEntity> findByUserIdOrderByCreatedAtDescIdDesc(String userId, Pageable pageable);

    List<FundingPaymentEntity> findByUserIdAndSymbolOrderByCreatedAtDescIdDesc(
            String userId,
            SymbolCode symbol,
            Pageable pageable
    );

    List<FundingPaymentEntity> findByUserIdAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
            String userId,
            Instant lastResetAt,
            Pageable pageable
    );

    List<FundingPaymentEntity> findByUserIdAndSymbolAndCreatedAtAfterOrderByCreatedAtDescIdDesc(
            String userId,
            SymbolCode symbol,
            Instant lastResetAt,
            Pageable pageable
    );

    @Query("select coalesce(sum(f.amount), 0.0) from FundingPaymentEntity f where f.userId = :userId")
    double sumAmountByUserId(@Param("userId") String userId);

    @Query("""
            select coalesce(sum(f.amount), 0.0)
            from FundingPaymentEntity f
            where f.userId = :userId and f.createdAt > :after
            """)
    double sumAmountByUserIdAndCreatedAtAfter(
            @Param("userId") String userId,
            @Param("after") Instant after
    );
}
