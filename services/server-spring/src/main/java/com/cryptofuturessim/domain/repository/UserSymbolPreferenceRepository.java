package com.cryptofuturessim.domain.repository;

import com.cryptofuturessim.domain.entity.UserSymbolPreferenceEntity;
import com.cryptofuturessim.domain.enums.SymbolCode;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;

public interface UserSymbolPreferenceRepository extends JpaRepository<UserSymbolPreferenceEntity, String> {

    List<UserSymbolPreferenceEntity> findByUserId(String userId);

    Optional<UserSymbolPreferenceEntity> findByUserIdAndSymbol(String userId, SymbolCode symbol);
}
