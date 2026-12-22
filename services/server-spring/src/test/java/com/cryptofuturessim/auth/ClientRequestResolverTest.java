package com.cryptofuturessim.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.cryptofuturessim.config.AppProperties;
import com.cryptofuturessim.config.TrustedProxies;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.mock.web.MockHttpServletRequest;

class ClientRequestResolverTest {

    private static ClientRequestResolver resolver(String trustProxy, String clientOrigin) {
        AppProperties properties = new AppProperties();
        properties.setTrustProxy(trustProxy);
        properties.setClientOrigin(clientOrigin);
        return new ClientRequestResolver(properties);
    }

    private static MockHttpServletRequest request(String remoteAddr, String forwardedFor, String proto) {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setRemoteAddr(remoteAddr);
        if (forwardedFor != null) {
            request.addHeader("X-Forwarded-For", forwardedFor);
        }
        if (proto != null) {
            request.addHeader("X-Forwarded-Proto", proto);
        }
        return request;
    }

    @Test
    void usesTheAddressAddedByTrustedProxies() {
        ClientRequestResolver resolver = resolver("10.0.0.0/8, loopback", "http://localhost:5173");

        assertThat(resolver.clientIp(request("10.0.0.5", "203.0.113.7", null))).isEqualTo("203.0.113.7");
        // The client can prepend fake addresses, but only the one the proxy added counts.
        assertThat(resolver.clientIp(request("10.0.0.5", "192.0.2.1, 203.0.113.7", null)))
                .isEqualTo("203.0.113.7");
        assertThat(resolver.clientIp(request("127.0.0.1", "203.0.113.7, 10.1.2.3", null)))
                .isEqualTo("203.0.113.7");
        assertThat(resolver.clientIp(request("0:0:0:0:0:0:0:1", "203.0.113.7", null)))
                .isEqualTo("203.0.113.7");
        assertThat(resolver.clientIp(request("10.0.0.5", null, null))).isEqualTo("10.0.0.5");
        assertThat(resolver.clientIp(request("10.0.0.5", "unknown", null))).isEqualTo("unknown");
    }

    @Test
    void ignoresForwardedHeadersFromUntrustedPeers() {
        for (String trustProxy : new String[] {"", "loopback"}) {
            ClientRequestResolver resolver = resolver(trustProxy, "http://localhost:5173");
            MockHttpServletRequest request = request("198.51.100.9", "203.0.113.7", "https");
            assertThat(resolver.clientIp(request)).isEqualTo("198.51.100.9");
            assertThat(resolver.isSecure(request)).isFalse();
        }
    }

    @Test
    void isSecureBehindAnHttpsProxyOrForAnHttpsSite() {
        ClientRequestResolver trusted = resolver("uniquelocal", "http://localhost:5173");
        assertThat(trusted.isSecure(request("192.168.0.2", null, "https"))).isTrue();
        assertThat(trusted.isSecure(request("192.168.0.2", null, "https, http"))).isFalse();
        assertThat(trusted.isSecure(request("192.168.0.2", null, null))).isFalse();
        assertThat(resolver("", "https://sim.example").isSecure(request("192.168.0.2", null, null))).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {"true", "1", "*", "0.0.0.0/0", "::/0", "10.0.0.0/33", "10.0.0/8", "proxy.local"})
    void rejectsValuesThatAreNotProxyAddresses(String value) {
        assertThatThrownBy(() -> TrustedProxies.parse(value))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("TRUST_PROXY");
    }
}
