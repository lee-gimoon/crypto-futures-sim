package com.cryptofuturessim.ws;

import com.cryptofuturessim.auth.JwtService;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.http.HttpHeaders;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.WebSocketHandler;
import org.springframework.web.socket.server.HandshakeInterceptor;

@Component
public class WsAuthHandshakeInterceptor implements HandshakeInterceptor {

    public static final String USER_ID_ATTRIBUTE = "userId";

    private final JwtService jwtService;

    public WsAuthHandshakeInterceptor(JwtService jwtService) {
        this.jwtService = jwtService;
    }

    @Override
    public boolean beforeHandshake(
            ServerHttpRequest request,
            ServerHttpResponse response,
            WebSocketHandler wsHandler,
            Map<String, Object> attributes
    ) {
        String authHeader = request.getHeaders().getFirst(HttpHeaders.AUTHORIZATION);
        List<String> cookieHeaders = request.getHeaders().get(HttpHeaders.COOKIE);
        String cookieHeader = (cookieHeaders == null || cookieHeaders.isEmpty())
                ? null
                : String.join("; ", cookieHeaders);

        Optional<String> token = jwtService.extractTokenFromHeaders(authHeader, cookieHeader);
        if (token.isPresent()) {
            jwtService.verify(token.get())
                    .ifPresent(userId -> attributes.put(USER_ID_ATTRIBUTE, userId));
        }
        return true;
    }

    @Override
    public void afterHandshake(
            ServerHttpRequest request,
            ServerHttpResponse response,
            WebSocketHandler wsHandler,
            Exception exception
    ) {
        // No-op
    }
}
