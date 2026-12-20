package com.cryptofuturessim.controller;

import com.cryptofuturessim.error.ApiErrorCode;
import com.cryptofuturessim.error.AppException;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class CopilotStubController {

    @RequestMapping("/api/copilot/**")
    public void copilotUnavailable() {
        throw new AppException(
                503,
                ApiErrorCode.COPILOT_UNAVAILABLE,
                "AI 코파일럿은 Spring 백엔드 2단계에서 제공될 예정입니다."
        );
    }
}
