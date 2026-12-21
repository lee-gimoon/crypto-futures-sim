package com.cryptofuturessim.controller;

import org.springframework.context.annotation.Condition;
import org.springframework.context.annotation.ConditionContext;
import org.springframework.core.env.Environment;
import org.springframework.core.type.AnnotatedTypeMetadata;

/**
 * Registers {@link TestControlController} only when test controls are explicitly enabled
 * in mock market mode and outside production (aligned with {@code AppProperties#isTestControlsActive()}).
 */
public class TestControlsEnabledCondition implements Condition {

    @Override
    public boolean matches(ConditionContext context, AnnotatedTypeMetadata metadata) {
        Environment env = context.getEnvironment();
        boolean enabled = Boolean.TRUE.equals(env.getProperty("app.enable-test-controls", Boolean.class, false));
        String marketMode = env.getProperty("app.market-mode", "auto");
        String appEnv = env.getProperty("app.app-env", "development");
        return enabled && "mock".equalsIgnoreCase(marketMode) && !"production".equalsIgnoreCase(appEnv);
    }
}
