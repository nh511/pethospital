package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.identity.ConsentPurpose;
import com.pethospital.identity.PolicyCatalog;
import com.pethospital.identity.WechatOpenIdProtector;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.Base64;
import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.autoconfigure.web.servlet.MockMvcPrint;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

@Tag(TestTags.REAL_SERVICE)
@SpringBootTest(properties = {
    "springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true", "identity.wechat.mode=real",
    "identity.wechat.endpoint=https://api.weixin.qq.com/sns/jscode2session"
})
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
class M0302LiveIT {
    private static MySqlTestContainer mysql;

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired JwtDecoder jwtDecoder;
    @Autowired PolicyCatalog policies;
    @Autowired WechatOpenIdProtector openIds;

    @DynamicPropertySource
    static void isolatedDatabase(DynamicPropertyRegistry registry) {
        if (!"true".equalsIgnoreCase(System.getenv("RUN_WECHAT_LIVE"))) {
            throw new IllegalStateException("M0302LiveIT requires RUN_WECHAT_LIVE=true");
        }
        String appId = requireEnvironment("WECHAT_APP_ID");
        if (!appId.matches("^wx[0-9a-fA-F]{16}$")) {
            throw new IllegalStateException("WECHAT_APP_ID must be a real-format mini-program AppID");
        }
        String appSecret = requireEnvironment("WECHAT_APP_SECRET");
        if (requireEnvironment("WECHAT_LIVE_CODE_1").equals(requireEnvironment("WECHAT_LIVE_CODE_2"))) {
            throw new IllegalStateException("M0302LiveIT requires two distinct fresh login codes from the same WeChat account");
        }
        mysql = MySqlTestContainer.start();
        registry.add("spring.datasource.url", mysql::jdbcUrl);
        registry.add("spring.datasource.username", mysql::username);
        registry.add("spring.datasource.password", mysql::password);
        registry.add("identity.wechat.app-id", () -> appId);
        registry.add("identity.wechat.app-secret", () -> appSecret);
        String hmacKey = ephemeralKey();
        String encryptionKey = ephemeralKey();
        registry.add("identity.wechat.openid-hmac-key-base64", () -> hmacKey);
        registry.add("identity.wechat.openid-encryption-key-base64", () -> encryptionKey);
    }

    @AfterAll
    static void stopMysql() {
        if (mysql != null) {
            mysql.close();
        }
    }

    @Test
    void twoRealExchangesReuseProtectedAccountAndCreateIndependentSessions() throws Exception {
        String policy = policies.current(ConsentPurpose.PRIVACY).policyVersion();
        JsonNode first = login(requireEnvironment("WECHAT_LIVE_CODE_1"), policy);
        JsonNode second = login(requireEnvironment("WECHAT_LIVE_CODE_2"), policy);

        long user = first.at("/user/id").asLong();
        assertThat(user).isPositive().isEqualTo(second.at("/user/id").asLong());
        assertThat(first.at("/user/roles/0").asText()).isEqualTo("USER");
        assertThat(second.at("/user/roles/0").asText()).isEqualTo("USER");
        long firstSession = first.path("sessionId").asLong();
        long secondSession = second.path("sessionId").asLong();
        assertThat(firstSession).isPositive();
        assertThat(secondSession).isPositive().isNotEqualTo(firstSession);
        verifySession(first, user, firstSession);
        verifySession(second, user, secondSession);

        String hash = jdbc.queryForObject("SELECT wechat_openid_hash FROM sys_user WHERE id=?", String.class, user);
        byte[] cipher = jdbc.queryForObject("SELECT wechat_openid_cipher FROM sys_user WHERE id=?", byte[].class, user);
        String openId = openIds.decrypt(cipher);
        assertThat(!openId.isBlank() && hash.equals(openIds.hash(openId))).isTrue();
        assertThat(hash.contains(openId) || new String(cipher, StandardCharsets.UTF_8).contains(openId)).isFalse();
        assertThat(first.toString().contains(openId) || second.toString().contains(openId)
            || first.toString().contains(hash) || second.toString().contains(hash)).isFalse();
        long accounts = count("SELECT COUNT(*) FROM sys_user WHERE wechat_openid_hash IS NOT NULL");
        long sessions = count("SELECT COUNT(*) FROM auth_session WHERE user_id=? AND client_type='MINI'", user);
        long consents = count("""
            SELECT COUNT(*) FROM consent_record
            WHERE user_id=? AND purpose='PRIVACY' AND action='ACCEPT' AND policy_version=?
            """, user, policy);
        assertThat(accounts).isOne();
        assertThat(sessions).isEqualTo(2);
        assertThat(consents).isOne();

        Path report = Path.of("target", "wechat-live", "m0302.json");
        Files.createDirectories(report.getParent());
        json.writerWithDefaultPrettyPrinter().writeValue(report.toFile(), Map.of(
            "recordedAt", Instant.now().toString(), "endpoint", "api.weixin.qq.com/sns/jscode2session",
            "successfulExchanges", 2, "protectedAccounts", accounts, "miniSessions", sessions,
            "privacyAcceptances", consents, "protectedStorageVerified", true));
    }

    private JsonNode login(String code, String policy) throws Exception {
        var request = mvc.perform(post("/api/v1/auth/wechat/login").contentType(MediaType.APPLICATION_JSON)
            .content(json.writeValueAsBytes(Map.of("code", code, "privacyPolicyVersion", policy))));
        var response = request.andReturn().getResponse();
        JsonNode envelope = json.readTree(response.getContentAsByteArray());
        String errorCode = envelope.path("code").asText();
        String diagnostic = switch (errorCode) {
            case "WECHAT_CODE_INVALID", "WECHAT_SERVICE_UNAVAILABLE", "VALIDATION_ERROR",
                "POLICY_VERSION_OUTDATED", "INTERNAL_ERROR" -> errorCode;
            default -> "UNCLASSIFIED";
        };
        assertThat(response.getStatus()).as("微信换码 HTTP 状态，应用错误码 %s", diagnostic).isEqualTo(200);
        request.andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"));
        return envelope.path("data");
    }

    private void verifySession(JsonNode data, long user, long sessionId) {
        assertThat(data.path("refreshToken").isTextual() && !data.path("refreshToken").asText().isBlank()).isTrue();
        Jwt jwt = jwtDecoder.decode(data.path("accessToken").asText());
        assertThat(jwt.getSubject()).isEqualTo(Long.toString(user));
        assertThat(jwt.getAudience()).containsExactly("MINI");
        assertThat(jwt.getClaimAsString("sessionId")).isEqualTo(Long.toString(sessionId));
    }

    private long count(String query, Object... args) {
        return jdbc.queryForObject(query, Long.class, args);
    }

    private static String requireEnvironment(String name) {
        String value = System.getenv(name);
        if (value == null || value.isBlank()) {
            throw new IllegalStateException("M0302LiveIT requires " + name);
        }
        return value;
    }

    private static String ephemeralKey() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        return Base64.getEncoder().encodeToString(bytes);
    }
}
