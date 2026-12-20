package com.cryptofuturessim.error;

public class AppException extends RuntimeException {

    private final int statusCode;
    private final ApiErrorCode code;
    private final Object details;

    public AppException(int statusCode, ApiErrorCode code, String message) {
        this(statusCode, code, message, null);
    }

    public AppException(int statusCode, ApiErrorCode code, String message, Object details) {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
        this.details = details;
    }

    public int getStatusCode() {
        return statusCode;
    }

    public ApiErrorCode getCode() {
        return code;
    }

    public Object getDetails() {
        return details;
    }
}
