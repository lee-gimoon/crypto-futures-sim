package com.cryptofuturessim.config;

import com.cryptofuturessim.domain.enums.KlineInterval;
import com.cryptofuturessim.domain.enums.LeaderboardSortBy;
import org.springframework.context.annotation.Configuration;
import org.springframework.format.FormatterRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration
public class WebMvcConvertersConfig implements WebMvcConfigurer {

    @Override
    public void addFormatters(FormatterRegistry registry) {
        registry.addConverter(String.class, KlineInterval.class, KlineInterval::fromWireValue);
        registry.addConverter(String.class, LeaderboardSortBy.class, LeaderboardSortBy::fromWireValue);
    }
}
