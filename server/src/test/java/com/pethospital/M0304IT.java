package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.identity.ConsentPurpose;
import com.pethospital.identity.PolicyCatalog;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import jakarta.servlet.http.Cookie;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.autoconfigure.web.servlet.MockMvcPrint;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = {
    "springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true",
    "identity.wechat.mode=stub", "identity.wechat.stub.code=wechat-test-code",
    "identity.wechat.stub.openid=wechat-test-openid",
    "identity.wechat.openid-hmac-key-base64=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
    "identity.wechat.openid-encryption-key-base64=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
    "identity.auth.web-origin=https://console.example.test"
})
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M0304IT {
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();
    private static final String PASSWORD = "m0304-fixture-old!";
    private static final String NEXT_PASSWORD = "m0304-fixture-new!";
    private static final String ORIGIN = "https://console.example.test";
    private static final String REFRESH_COOKIE = "__Host-pet_refresh";
    private static final String CSRF_COOKIE = "__Host-pet_csrf";

    @Autowired JdbcTemplate jdbc;
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired PolicyCatalog policies;
    @Autowired PasswordEncoder encoder;

    @DynamicPropertySource
    static void database(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", MYSQL::jdbcUrl);
        registry.add("spring.datasource.username", MYSQL::username);
        registry.add("spring.datasource.password", MYSQL::password);
    }

    @BeforeAll
    void seed() {
        String hash = encoder.encode(PASSWORD);
        for (long id : List.of(30401L, 30402L, 30403L, 30404L)) {
            jdbc.update("""
                INSERT INTO sys_user(id,username,password_hash,display_name,status)
                VALUES (?,?,?,'会话夹具','ACTIVE')
                """, id, "m0304-" + id, hash);
            jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code=?",
                id, id, id == 30402L ? "DOCTOR" : "USER");
        }
    }

    @AfterAll
    static void stop() {
        MYSQL.close();
    }

    @Test
    void miniRotationPreservesFamilyAndReplayRevokesOnlyThatFamily() throws Exception {
        JsonNode initial = miniLogin(30401);
        JsonNode other = miniLogin(30401);
        JsonNode rotated = data(refresh(initial.path("refreshToken").asText()).andExpect(status().isOk()));
        long first = initial.path("sessionId").asLong();
        long second = rotated.path("sessionId").asLong();
        assertThat(first).isNotEqualTo(second);
        assertThat(jdbc.queryForObject("""
            SELECT COUNT(*) FROM auth_session a JOIN auth_session b
                ON a.rotated_to_id=b.id AND a.family_id=b.family_id AND a.expires_at=b.expires_at
            WHERE a.id=? AND b.id=? AND a.revoked_at IS NOT NULL AND b.revoked_at IS NULL
            """, Integer.class, first, second)).isOne();
        requestMe(initial).andExpect(status().isUnauthorized());
        requestMe(rotated).andExpect(status().isOk());
        refresh(initial.path("refreshToken").asText()).andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.code").value("REFRESH_TOKEN_REUSED"));
        requestMe(rotated).andExpect(status().isUnauthorized());
        requestMe(other).andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_log WHERE action='AUTH_REFRESH_REUSE' AND resource_id=?",
            Integer.class, first)).isOne();
    }

    @Test
    void parallelRefreshRotatesOnceAndRevokesWinningSessionOnReuse() throws Exception {
        JsonNode initial = miniLogin(30403);
        String token = initial.path("refreshToken").asText();
        var ready = new CountDownLatch(2);
        var go = new CountDownLatch(1);
        try (var workers = Executors.newFixedThreadPool(2)) {
            var first = workers.submit(() -> refreshTogether(token, ready, go));
            var second = workers.submit(() -> refreshTogether(token, ready, go));
            boolean bothReady = ready.await(10, TimeUnit.SECONDS);
            go.countDown();
            assertThat(bothReady).isTrue();
            var replies = List.of(first.get(20, TimeUnit.SECONDS), second.get(20, TimeUnit.SECONDS));
            assertThat(replies.stream().map(reply -> reply.getResponse().getStatus())).containsExactlyInAnyOrder(200, 401);
            for (MvcResult reply : replies) {
                if (reply.getResponse().getStatus() == 200) {
                    requestMe(envelope(reply).path("data")).andExpect(status().isUnauthorized());
                } else {
                    assertThat(envelope(reply).path("code").asText()).isEqualTo("REFRESH_TOKEN_REUSED");
                }
            }
        }
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM auth_session WHERE user_id=? AND revoked_at IS NULL",
            Integer.class, 30403L)).isZero();
    }

    @Test
    void webRefreshRequiresOriginAndCsrfRotatesCookiesAndLogoutRevokesCurrentSession() throws Exception {
        var login = perform(post("/api/v1/auth/web/login"), Map.of("username", "m0304-30402", "password", PASSWORD))
            .andExpect(status().isOk()).andReturn();
        Cookie refresh = login.getResponse().getCookie(REFRESH_COOKIE);
        Cookie csrf = login.getResponse().getCookie(CSRF_COOKIE);
        assertThat(refresh != null && refresh.isHttpOnly() && refresh.getSecure()).isTrue();
        assertThat(csrf != null && !csrf.isHttpOnly() && csrf.getSecure()).isTrue();
        assertThat(login.getResponse().getHeaders(HttpHeaders.SET_COOKIE).stream()
            .allMatch(value -> value.contains("SameSite=Strict"))).isTrue();

        mvc.perform(post("/api/v1/auth/refresh").cookie(refresh, csrf).header(HttpHeaders.ORIGIN, "https://other.example.test")
            .header("X-CSRF-Token", csrf.getValue())).andExpect(status().isForbidden());
        mvc.perform(post("/api/v1/auth/refresh").cookie(refresh, csrf).header(HttpHeaders.ORIGIN, ORIGIN))
            .andExpect(status().isForbidden());
        refresh(refresh.getValue()).andExpect(status().isUnauthorized());

        var rotated = mvc.perform(post("/api/v1/auth/refresh").cookie(refresh, csrf).header(HttpHeaders.ORIGIN, ORIGIN)
                .header("X-CSRF-Token", csrf.getValue())).andExpect(status().isOk())
            .andExpect(jsonPath("$.data.refreshToken").doesNotExist()).andReturn();
        Cookie nextRefresh = rotated.getResponse().getCookie(REFRESH_COOKIE);
        Cookie nextCsrf = rotated.getResponse().getCookie(CSRF_COOKIE);
        JsonNode session = envelope(rotated).path("data");
        requestMe(envelope(login).path("data")).andExpect(status().isUnauthorized());
        requestMe(session).andExpect(status().isOk());

        mvc.perform(post("/api/v1/auth/logout").cookie(nextRefresh, nextCsrf)
                .header(HttpHeaders.ORIGIN, ORIGIN).header("X-CSRF-Token", nextCsrf.getValue())
                .header(HttpHeaders.AUTHORIZATION, bearer(session)))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.loggedOut").value(true))
            .andExpect(result -> assertThat(result.getResponse().getCookie(REFRESH_COOKIE).getMaxAge()).isZero());
        requestMe(session).andExpect(status().isUnauthorized());
        mvc.perform(post("/api/v1/auth/refresh").cookie(nextRefresh, nextCsrf)
                .header(HttpHeaders.ORIGIN, ORIGIN).header("X-CSRF-Token", nextCsrf.getValue()))
            .andExpect(status().isUnauthorized());
    }

    @Test
    void passwordChangeVerifiesOldPasswordAndRevokesAllAccessAndRefresh() throws Exception {
        JsonNode first = miniLogin(30404);
        JsonNode second = miniLogin(30404);
        perform(post("/api/v1/me/change-password").header(HttpHeaders.AUTHORIZATION, bearer(first)),
            Map.of("oldPassword", "incorrect", "newPassword", NEXT_PASSWORD)).andExpect(status().isUnauthorized());
        requestMe(second).andExpect(status().isOk());
        perform(post("/api/v1/me/change-password").header(HttpHeaders.AUTHORIZATION, bearer(first)),
            Map.of("oldPassword", PASSWORD, "newPassword", NEXT_PASSWORD))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.passwordChanged").value(true));
        requestMe(first).andExpect(status().isUnauthorized());
        requestMe(second).andExpect(status().isUnauthorized());
        refresh(second.path("refreshToken").asText()).andExpect(status().isUnauthorized());
        perform(post("/api/v1/auth/user/login"), Map.of("username", "m0304-30404", "password", PASSWORD))
            .andExpect(status().isUnauthorized());
        perform(post("/api/v1/auth/user/login"), Map.of("username", "m0304-30404", "password", NEXT_PASSWORD))
            .andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT token_version FROM sys_user WHERE id=30404", Integer.class)).isOne();
    }

    @Test
    void firstWechatPasswordNeedsFreshCodeAndRevokesExistingSession() throws Exception {
        String privacy = policies.current(ConsentPurpose.PRIVACY).policyVersion();
        JsonNode session = data(perform(post("/api/v1/auth/wechat/login"),
            Map.of("code", "wechat-test-code", "privacyPolicyVersion", privacy)).andExpect(status().isOk()));
        String bearer = bearer(session);
        perform(post("/api/v1/me/change-password").header(HttpHeaders.AUTHORIZATION, bearer),
            Map.of("newPassword", NEXT_PASSWORD)).andExpect(status().isBadRequest())
            .andExpect(jsonPath("$.code").value("WECHAT_CODE_REQUIRED"));
        perform(post("/api/v1/me/change-password").header(HttpHeaders.AUTHORIZATION, bearer),
            Map.of("code", "wrong-code", "newPassword", NEXT_PASSWORD)).andExpect(status().isUnauthorized());
        perform(post("/api/v1/me/change-password").header(HttpHeaders.AUTHORIZATION, bearer),
            Map.of("code", "wechat-test-code", "newPassword", NEXT_PASSWORD)).andExpect(status().isOk());
        requestMe(session).andExpect(status().isUnauthorized());
        String hash = jdbc.queryForObject("SELECT password_hash FROM sys_user WHERE id=?", String.class,
            session.at("/user/id").asLong());
        assertThat(encoder.matches(NEXT_PASSWORD, hash)).isTrue();
    }

    private MvcResult refreshTogether(String token, CountDownLatch ready, CountDownLatch go) throws Exception {
        ready.countDown();
        if (!go.await(10, TimeUnit.SECONDS)) {
            throw new AssertionError("并发刷新屏障超时");
        }
        return refresh(token).andReturn();
    }

    private JsonNode miniLogin(long user) throws Exception {
        return data(perform(post("/api/v1/auth/user/login"), Map.of("username", "m0304-" + user, "password", PASSWORD))
            .andExpect(status().isOk()));
    }

    private ResultActions refresh(String token) throws Exception {
        return perform(post("/api/v1/auth/refresh"), Map.of("refreshToken", token));
    }

    private ResultActions requestMe(JsonNode session) throws Exception {
        return mvc.perform(get("/api/v1/me").header(HttpHeaders.AUTHORIZATION, bearer(session)));
    }

    private static String bearer(JsonNode session) {
        return "Bearer " + session.path("accessToken").asText();
    }

    private ResultActions perform(MockHttpServletRequestBuilder request, Object body) throws Exception {
        return mvc.perform(request.contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(body)));
    }

    private JsonNode data(ResultActions response) throws Exception {
        return envelope(response.andReturn()).path("data");
    }

    private JsonNode envelope(MvcResult result) throws Exception {
        return json.readTree(result.getResponse().getContentAsByteArray());
    }
}
