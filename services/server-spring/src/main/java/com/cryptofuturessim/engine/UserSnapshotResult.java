package com.cryptofuturessim.engine;

import com.cryptofuturessim.domain.entity.UserEntity;
import com.cryptofuturessim.dto.AccountDtos;
import com.cryptofuturessim.dto.OrderDtos;
import com.cryptofuturessim.dto.PositionDtos;
import java.util.List;

public record UserSnapshotResult(
        UserEntity user,
        AccountDtos.AccountSummaryDto account,
        List<PositionDtos.EnrichedPositionDto> positions,
        List<OrderDtos.OrderDto> openOrders,
        boolean isCrossLiquidated
) {
}
