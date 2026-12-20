package com.cryptofuturessim.error;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonInclude.Include;

public record ApiErrorBody(
        ApiErrorCode code,
        String message,
        @JsonInclude(Include.NON_NULL) Object details
) {
}
