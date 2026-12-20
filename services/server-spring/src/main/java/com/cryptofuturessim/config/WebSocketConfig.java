package com.cryptofuturessim.config;

import com.cryptofuturessim.ws.TradingWebSocketHandler;
import com.cryptofuturessim.ws.WsAuthHandshakeInterceptor;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistration;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;

@Configuration
@EnableWebSocket
public class WebSocketConfig implements WebSocketConfigurer {

    private final TradingWebSocketHandler tradingWebSocketHandler;
    private final WsAuthHandshakeInterceptor wsAuthHandshakeInterceptor;
    private final AppProperties appProperties;

    public WebSocketConfig(
            TradingWebSocketHandler tradingWebSocketHandler,
            WsAuthHandshakeInterceptor wsAuthHandshakeInterceptor,
            AppProperties appProperties
    ) {
        this.tradingWebSocketHandler = tradingWebSocketHandler;
        this.wsAuthHandshakeInterceptor = wsAuthHandshakeInterceptor;
        this.appProperties = appProperties;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        WebSocketHandlerRegistration registration = registry
                .addHandler(tradingWebSocketHandler, "/ws")
                .addInterceptors(wsAuthHandshakeInterceptor);

        if ("production".equalsIgnoreCase(appProperties.getAppEnv())) {
            registration.setAllowedOrigins(appProperties.getClientOrigin());
        } else {
            registration.setAllowedOriginPatterns(
                    appProperties.getClientOrigin(),
                    "http://localhost:*",
                    "http://127.0.0.1:*"
            );
        }
    }
}
