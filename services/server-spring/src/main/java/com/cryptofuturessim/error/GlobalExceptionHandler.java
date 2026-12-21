package com.cryptofuturessim.error;

import jakarta.validation.ConstraintViolation;
import jakarta.validation.ConstraintViolationException;
import java.util.ArrayList;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.validation.FieldError;
import org.springframework.validation.ObjectError;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.servlet.NoHandlerFoundException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

@RestControllerAdvice
public class GlobalExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    private record ValidationIssue(String field, String message) {
    }

    @ExceptionHandler(AppException.class)
    public ResponseEntity<ApiErrorResponse> handleAppException(AppException ex) {
        return errorResponse(ex.getStatusCode(), ex.getCode(), ex.getMessage(), ex.getDetails());
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<ApiErrorResponse> handleValidation(MethodArgumentNotValidException ex) {
        List<ValidationIssue> issues = new ArrayList<>();
        for (FieldError fieldError : ex.getBindingResult().getFieldErrors()) {
            String message = fieldError.getDefaultMessage() != null
                    ? fieldError.getDefaultMessage()
                    : "입력값이 올바르지 않습니다.";
            issues.add(new ValidationIssue(fieldError.getField(), message));
        }
        for (ObjectError globalError : ex.getBindingResult().getGlobalErrors()) {
            String message = globalError.getDefaultMessage() != null
                    ? globalError.getDefaultMessage()
                    : "입력값이 올바르지 않습니다.";
            issues.add(new ValidationIssue(globalError.getObjectName(), message));
        }
        String firstMessage = issues.isEmpty() ? "입력값이 올바르지 않습니다." : issues.get(0).message();
        return errorResponse(
                HttpStatus.BAD_REQUEST.value(),
                ApiErrorCode.VALIDATION_ERROR,
                firstMessage,
                issues.isEmpty() ? null : issues
        );
    }

    @ExceptionHandler(ConstraintViolationException.class)
    public ResponseEntity<ApiErrorResponse> handleConstraintViolation(ConstraintViolationException ex) {
        List<ValidationIssue> issues = new ArrayList<>();
        for (ConstraintViolation<?> violation : ex.getConstraintViolations()) {
            String field = violation.getPropertyPath() != null ? violation.getPropertyPath().toString() : "";
            String message = violation.getMessage() != null ? violation.getMessage() : "입력값이 올바르지 않습니다.";
            issues.add(new ValidationIssue(field, message));
        }
        String firstMessage = issues.isEmpty() ? "입력값이 올바르지 않습니다." : issues.get(0).message();
        return errorResponse(
                HttpStatus.BAD_REQUEST.value(),
                ApiErrorCode.VALIDATION_ERROR,
                firstMessage,
                issues.isEmpty() ? null : issues
        );
    }

    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    public ResponseEntity<ApiErrorResponse> handleTypeMismatch(MethodArgumentTypeMismatchException ex) {
        return errorResponse(
                HttpStatus.BAD_REQUEST.value(),
                ApiErrorCode.VALIDATION_ERROR,
                "요청 파라미터 형식이 올바르지 않습니다: " + ex.getName(),
                null
        );
    }

    @ExceptionHandler(MissingServletRequestParameterException.class)
    public ResponseEntity<ApiErrorResponse> handleMissingParam(MissingServletRequestParameterException ex) {
        return errorResponse(
                HttpStatus.BAD_REQUEST.value(),
                ApiErrorCode.VALIDATION_ERROR,
                "필수 요청 파라미터가 누락되었습니다: " + ex.getParameterName(),
                null
        );
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<ApiErrorResponse> handleUnreadableBody(HttpMessageNotReadableException ex) {
        return errorResponse(
                HttpStatus.BAD_REQUEST.value(),
                ApiErrorCode.VALIDATION_ERROR,
                "요청 JSON 형식이 올바르지 않습니다.",
                null
        );
    }

    @ExceptionHandler({NoResourceFoundException.class, NoHandlerFoundException.class})
    public ResponseEntity<ApiErrorResponse> handleNotFound(Exception ex) {
        return errorResponse(
                HttpStatus.NOT_FOUND.value(),
                ApiErrorCode.NOT_FOUND,
                "요청한 경로를 찾을 수 없습니다.",
                null
        );
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<ApiErrorResponse> handleUnexpected(Exception ex) {
        log.error("Unhandled exception", ex);
        return errorResponse(
                HttpStatus.INTERNAL_SERVER_ERROR.value(),
                ApiErrorCode.INTERNAL_ERROR,
                "서버 내부 오류가 발생했습니다.",
                null
        );
    }

    private ResponseEntity<ApiErrorResponse> errorResponse(
            int statusCode,
            ApiErrorCode code,
            String message,
            Object details
    ) {
        return ResponseEntity.status(statusCode)
                .body(new ApiErrorResponse(new ApiErrorBody(code, message, details)));
    }
}
