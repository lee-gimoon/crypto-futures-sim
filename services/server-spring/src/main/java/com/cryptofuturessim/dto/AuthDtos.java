package com.cryptofuturessim.dto;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.util.Locale;

public final class AuthDtos {

    private AuthDtos() {
    }

    public record UserDto(
            String id,
            String email,
            String nickname,
            int resetCount,
            Instant lastResetAt,
            Instant createdAt
    ) {
    }

    public record RegisterRequest(
            @NotBlank(message = "이메일을 입력해 주세요.")
            @Email(message = "올바른 이메일 형식이 아닙니다.")
            String email,
            @NotBlank(message = "비밀번호를 입력해 주세요.")
            @Size(min = 6, max = 100, message = "비밀번호는 6자 이상 100자 이하여야 합니다.")
            String password,
            @NotBlank(message = "닉네임을 입력해 주세요.")
            @Size(min = 2, max = 20, message = "닉네임은 2자 이상 20자 이하여야 합니다.")
            @Pattern(
                    regexp = "^[a-zA-Z0-9가-힣_-]+$",
                    message = "닉네임은 한글, 영문, 숫자, 밑줄(_), 하이픈(-)만 사용할 수 있습니다."
            )
            String nickname
    ) {
        public RegisterRequest {
            email = email != null ? email.trim().toLowerCase(Locale.ROOT) : null;
            nickname = nickname != null ? nickname.trim() : null;
        }
    }

    public record LoginRequest(
            @NotBlank(message = "이메일을 입력해 주세요.")
            @Email(message = "올바른 이메일 형식이 아닙니다.")
            String email,
            @NotBlank(message = "비밀번호를 입력해 주세요.")
            String password
    ) {
        public LoginRequest {
            email = email != null ? email.trim().toLowerCase(Locale.ROOT) : null;
        }
    }

    public record AuthResponse(
            UserDto user,
            AccountDtos.AccountSummaryDto account
    ) {
    }

    public record LogoutResponse(boolean ok) {
    }
}
