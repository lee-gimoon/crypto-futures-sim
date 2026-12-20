package com.cryptofuturessim.engine;

import com.cryptofuturessim.domain.enums.SymbolCode;
import com.cryptofuturessim.domain.enums.UserEventType;
import com.cryptofuturessim.dto.AccountDtos;
import com.cryptofuturessim.dto.OrderDtos;
import com.cryptofuturessim.dto.PositionDtos;
import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;

public interface EngineNotifier {

    void notifyAccountUpdate(String userId, AccountSnapshotPayload payload);

    void notifyUserEvent(String userId, UserEventPayload event);

    record AccountSnapshotPayload(
            AccountDtos.AccountSummaryDto account,
            List<PositionDtos.EnrichedPositionDto> positions,
            List<OrderDtos.OrderDto> openOrders
    ) {
    }

    record UserEventPayload(
            UserEventType eventType,
            String title,
            String message,
            SymbolCode symbol,
            @JsonInclude(JsonInclude.Include.NON_NULL)
            Double pnl
    ) {
    }
}
