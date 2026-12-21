package com.cryptofuturessim.domain.repository;

import com.cryptofuturessim.domain.entity.PositionEntity;
import com.cryptofuturessim.domain.enums.SymbolCode;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface PositionRepository extends JpaRepository<PositionEntity, String> {

    List<PositionEntity> findByUserIdOrderByOpenedAtAsc(String userId);

    List<PositionEntity> findByUserIdIn(Collection<String> userIds);

    Optional<PositionEntity> findByUserIdAndSymbol(String userId, SymbolCode symbol);

    @Query("select distinct p.userId from PositionEntity p where p.symbol = :symbol")
    List<String> findDistinctUserIdsBySymbol(@Param("symbol") SymbolCode symbol);

    @Query("select distinct p.userId from PositionEntity p where p.symbol in :symbols")
    List<String> findDistinctUserIdsBySymbolIn(@Param("symbols") Collection<SymbolCode> symbols);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("delete from PositionEntity p where p.userId = :userId")
    int deleteByUserId(@Param("userId") String userId);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("update PositionEntity p set p.takeProfitPrice = null where p.userId = :userId and p.symbol = :symbol")
    int clearTakeProfitPrice(@Param("userId") String userId, @Param("symbol") SymbolCode symbol);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("update PositionEntity p set p.stopLossPrice = null where p.userId = :userId and p.symbol = :symbol")
    int clearStopLossPrice(@Param("userId") String userId, @Param("symbol") SymbolCode symbol);
}
