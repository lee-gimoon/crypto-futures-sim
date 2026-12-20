package com.cryptofuturessim.domain.repository;

import com.cryptofuturessim.domain.entity.LedgerEntryEntity;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;

public interface LedgerEntryRepository extends JpaRepository<LedgerEntryEntity, String> {

    Optional<LedgerEntryEntity> findFirstByUserIdOrderByCreatedAtDescIdDesc(String userId);

    List<LedgerEntryEntity> findByUserIdOrderByCreatedAtAscIdAsc(String userId);

    List<LedgerEntryEntity> findByUserIdAndCreatedAtAfterOrderByCreatedAtAscIdAsc(
            String userId,
            Instant lastResetAt
    );

    List<LedgerEntryEntity> findByUserIdOrderByCreatedAtDescIdDesc(String userId, Pageable pageable);
}
