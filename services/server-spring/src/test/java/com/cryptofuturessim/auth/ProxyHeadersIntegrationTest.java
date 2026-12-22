package com.cryptofuturessim.auth;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.not;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:proxyheaderstest;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "JWT_SECRET=0123456789abcdef",
        "MARKET_MODE=mock",
        "TRUST_PROXY=10.0.0.0/8"
})
@AutoConfigureMockMvc
class ProxyHeadersIntegrationTest {

    private static final int LOGIN_FAILURES_PER_IP = 30;

    @Autowired
    private MockMvc mockMvc;

    private int emailSeq = 0;

    private ResultActions send(String path, String peer, String forwardedFor, String body) throws Exception {
        return mockMvc.perform(post(path)
                .with(request -> {
                    request.setRemoteAddr(peer);
                    return request;
                })
                .header("X-Forwarded-For", forwardedFor)
                .header("X-Forwarded-Proto", "https")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body));
    }

    private ResultActions failLogin(String forwardedFor) throws Exception {
        return send("/api/auth/login", "10.0.0.5", forwardedFor,
                "{\"email\":\"spray-" + emailSeq++ + "@test.local\",\"password\":\"wrong-password\"}");
    }

    @Test
    void marksCookieSecureOnlyWhenTheProxyIsTrusted() throws Exception {
        String user = "{\"email\":\"%s@test.local\",\"password\":\"password123\",\"nickname\":\"%s\"}";
        send("/api/auth/register", "10.0.0.5", "203.0.113.1", user.formatted("proxied", "proxied"))
                .andExpect(status().isCreated())
                .andExpect(header().string(HttpHeaders.SET_COOKIE, containsString("Secure")));
        send("/api/auth/register", "198.51.100.1", "203.0.113.1", user.formatted("direct", "direct"))
                .andExpect(status().isCreated())
                .andExpect(header().string(HttpHeaders.SET_COOKIE, not(containsString("Secure"))));
    }

    @Test
    void countsLoginFailuresPerRealClient() throws Exception {
        for (int i = 0; i < LOGIN_FAILURES_PER_IP; i++) {
            failLogin("203.0.113.7").andExpect(status().isUnauthorized());
        }
        failLogin("203.0.113.7").andExpect(status().isTooManyRequests());
        failLogin("192.0.2.1, 203.0.113.7").andExpect(status().isTooManyRequests());
        failLogin("198.51.100.9").andExpect(status().isUnauthorized());
    }
}
