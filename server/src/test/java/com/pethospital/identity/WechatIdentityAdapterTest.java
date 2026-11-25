package com.pethospital.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.shared.BusinessException;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class WechatIdentityAdapterTest {
    private HttpServer server;

    @BeforeEach
    void startServer() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.start();
    }

    @AfterEach
    void stopServer() {
        server.stop(0);
    }

    @ParameterizedTest
    @ValueSource(strings = {"application/json", "text/plain"})
    void realModeSendsServerCredentialsAndOnlyReturnsOpenId(String contentType) {
        AtomicReference<String> query = new AtomicReference<>();
        server.createContext("/ok", exchange -> {
            query.set(exchange.getRequestURI().getRawQuery());
            byte[] body = """
                {"openid":"real-openid-001","errcode":0,"session_key":"provider-session-fixture"}
                """.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", contentType);
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        String secretFixture = "server-only-secret-fixture";
        var adapter = new WechatIdentityConfiguration.RealWechatIdentityAdapter(
            "wx-app-id-fixture",
            secretFixture,
            endpoint("/ok"),
            new ObjectMapper()
        );

        assertThat(adapter.exchange("temporary-code").openId()).isEqualTo("real-openid-001");
        assertThat(query.get()).contains(
            "appid=wx-app-id-fixture",
            "secret=server-only-secret-fixture",
            "js_code=temporary-code",
            "grant_type=authorization_code"
        );
    }

    @Test
    void realModeMapsWechatErrorWithoutLeakingCredentialOrProviderDetail() {
        server.createContext("/bad", exchange -> {
            byte[] body = "{\"errcode\":40029,\"errmsg\":\"invalid code\"}"
                .getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "text/plain");
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        String secretFixture = "do-not-expose-this-fixture";
        var adapter = new WechatIdentityConfiguration.RealWechatIdentityAdapter(
            "wx-app-id-fixture",
            secretFixture,
            endpoint("/bad"),
            new ObjectMapper()
        );

        assertThatThrownBy(() -> adapter.exchange("rejected-code"))
            .isInstanceOfSatisfying(BusinessException.class, exception -> {
                assertThat(exception.code).isEqualTo("WECHAT_CODE_INVALID");
                assertThat(exception.getMessage()).doesNotContain(secretFixture, "40029", "invalid code");
            });
    }

    @Test
    void invalidProviderBodyReturnsGatewayErrorWithoutLeakingResponse() {
        server.createContext("/malformed", exchange -> {
            byte[] body = "private-provider-response".getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "text/plain");
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        var adapter = new WechatIdentityConfiguration.RealWechatIdentityAdapter(
            "wx-app-id-fixture", "secret-fixture", endpoint("/malformed"), new ObjectMapper());

        assertThatThrownBy(() -> adapter.exchange("temporary-code"))
            .isInstanceOfSatisfying(BusinessException.class, exception -> {
                assertThat(exception.code).isEqualTo("WECHAT_SERVICE_UNAVAILABLE");
                assertThat(exception.getMessage()).doesNotContain("private-provider-response", "secret-fixture", "temporary-code");
                assertThat(exception.getCause()).isNull();
            });
    }

    private String endpoint(String path) {
        return "http://127.0.0.1:" + server.getAddress().getPort() + path;
    }
}
