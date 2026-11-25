package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.identity.ConsentPurpose;
import com.pethospital.identity.PolicyCatalog;
import com.pethospital.identity.Rs256AccessTokenIssuer;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import java.sql.Timestamp;
import java.time.Instant;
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
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.MvcResult;

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = { "springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true" })
@AutoConfigureMockMvc
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M1202IT {
    private static final String SESSIONS = "/api/v1/ai/sessions/{id}/messages";
    private static final String MESSAGE = "/api/v1/ai/messages/{id}";
    private static final long OWNER = 212201;
    private static final long OTHER = 212202;
    private static final long PET = 212211;
    private static final long ARCHIVED_PET = 212212;
    private static final long OTHER_PET = 212213;
    private static final long REPLAY = 212220;
    private static final long RACE = 212221;
    private static final long CLOSED = 212222;
    private static final long ARCHIVED = 212223;
    private static final long WITHOUT_CONSENT = 212224;
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();

    @Autowired JdbcTemplate jdbc;
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired Rs256AccessTokenIssuer tokens;
    @Autowired PolicyCatalog policies;

    @DynamicPropertySource
    static void mysql(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", MYSQL::jdbcUrl);
        registry.add("spring.datasource.username", MYSQL::username);
        registry.add("spring.datasource.password", MYSQL::password);
    }

    @BeforeAll
    void seed() throws Exception {
        seedActor(OWNER);
        seedActor(OTHER);
        jdbc.update("""
            INSERT INTO pet(id,owner_user_id,name,species_code,status)
            VALUES (?,?,'主人宠物夹具','CAT','ACTIVE'),(?,?,'归档宠物夹具','CAT','ARCHIVED'),(?,?,'另一主人宠物夹具','DOG','ACTIVE')
            """, PET, OWNER, ARCHIVED_PET, OWNER, OTHER_PET, OTHER);
        seedSession(REPLAY, OWNER, PET, "OPEN");
        seedSession(RACE, OWNER, PET, "OPEN");
        seedSession(CLOSED, OWNER, PET, "CLOSED");
        seedSession(ARCHIVED, OWNER, ARCHIVED_PET, "OPEN");
        seedSession(WITHOUT_CONSENT, OTHER, OTHER_PET, "OPEN");
        var policy = policies.current(ConsentPurpose.AI_SERVICE);
        mvc.perform(post("/api/v1/me/consents").header(HttpHeaders.AUTHORIZATION, bearer(OWNER))
            .header("Idempotency-Key", "m1202-consent-accept-fixture").contentType(MediaType.APPLICATION_JSON)
            .content(json.writeValueAsString(Map.of("purpose", "AI_SERVICE", "action", "ACCEPT",
                "policyVersion", policy.policyVersion(), "noticeHash", policy.noticeHash())))).andExpect(status().isOk());
    }

    @AfterAll
    static void cleanup() {
        MYSQL.close();
    }

    @Test
    void deduplicatesBothKeysAndPersistsOnlyOneQueuedMessage() throws Exception {
        String text = "消息去重夹具";
        var first = send(REPLAY, OWNER, "m1202-replay-first-key", "replay-client", text)
            .andExpect(status().isAccepted()).andExpect(jsonPath("$.data.processingStatus").value("QUEUED"))
            .andExpect(jsonPath("$.data.generationNo").value(0)).andReturn();
        long message = messageId(first);
        send(REPLAY, OWNER, "m1202-replay-first-key", "replay-client", text).andExpect(status().isAccepted())
            .andExpect(jsonPath("$.data.userMessageId").value(Long.toString(message)));
        send(REPLAY, OWNER, "m1202-replay-second-key", "replay-client", text).andExpect(status().isAccepted())
            .andExpect(jsonPath("$.data.userMessageId").value(Long.toString(message)));
        send(REPLAY, OWNER, "m1202-replay-second-key", "replay-client", "内容变更").andExpect(status().isConflict())
            .andExpect(jsonPath("$.code").value("IDEMPOTENCY_CONFLICT"));
        send(REPLAY, OWNER, "m1202-replay-mismatch-key", "replay-client", "内容变更").andExpect(status().isConflict())
            .andExpect(jsonPath("$.code").value("IDEMPOTENCY_CONFLICT"));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM ai_message WHERE session_id=?", Integer.class, REPLAY)).isOne();
        assertThat(jdbc.queryForObject("SELECT version FROM ai_session WHERE id=?", Integer.class, REPLAY)).isOne();
        assertThat(jdbc.queryForObject("""
            SELECT JSON_UNQUOTE(JSON_EXTRACT(user_input_json,'$.screeningAnswers.breathingDifficulty'))
            FROM ai_message WHERE id=?
            """, String.class, message)).isEqualTo("NO");
        assertThat(jdbc.queryForObject("""
            SELECT CAST(after_json AS CHAR) FROM audit_log WHERE operation_key='m1202-replay-first-key'
            """, String.class)).doesNotContain(text, "breathingDifficulty");
        mvc.perform(get(MESSAGE, message).header(HttpHeaders.AUTHORIZATION, bearer(OWNER)))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.processingStatus").value("QUEUED"))
            .andExpect(jsonPath("$.data.references").isEmpty());
        mvc.perform(get(MESSAGE, message).header(HttpHeaders.AUTHORIZATION, bearer(OTHER))).andExpect(status().isNotFound());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM ai_call_log WHERE session_id=?", Integer.class, REPLAY)).isZero();
    }

    @Test
    void blocksClosedArchivedForeignAndUnauthorizedNewTurns() throws Exception {
        send(CLOSED, OWNER, "m1202-closed-request-key", "closed-client", "消息夹具").andExpect(status().isConflict())
            .andExpect(jsonPath("$.code").value("AI_SESSION_CLOSED"));
        send(ARCHIVED, OWNER, "m1202-archived-request-key", "archived-client", "消息夹具").andExpect(status().isConflict())
            .andExpect(jsonPath("$.code").value("PET_ARCHIVED"));
        send(WITHOUT_CONSENT, OWNER, "m1202-foreign-request-key", "foreign-client", "消息夹具").andExpect(status().isNotFound());
        send(WITHOUT_CONSENT, OTHER, "m1202-consent-request-key", "consent-client", "消息夹具").andExpect(status().isForbidden())
            .andExpect(jsonPath("$.code").value("CONSENT_REQUIRED"));
        mvc.perform(get(SESSIONS, WITHOUT_CONSENT).header(HttpHeaders.AUTHORIZATION, bearer(OWNER))).andExpect(status().isNotFound());
        mvc.perform(post(SESSIONS, RACE).header(HttpHeaders.AUTHORIZATION, bearer(OWNER))
            .header("Idempotency-Key", "m1202-invalid-screening-key").contentType(MediaType.APPLICATION_JSON)
            .content(json.writeValueAsString(Map.of("clientMessageId", "invalid-answer", "content", "夹具",
                "screeningAnswers", Map.of("breathingDifficulty", "invalid"))))).andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject("""
            SELECT COUNT(*) FROM ai_message WHERE session_id IN (?,?,?)
            """, Integer.class, CLOSED, ARCHIVED, WITHOUT_CONSENT)).isZero();
    }

    @Test
    void concurrentTurnsAllocateStableSequenceAndPollingReadsPersistedReply() throws Exception {
        CountDownLatch start = new CountDownLatch(1);
        long winner;
        try (var threads = Executors.newVirtualThreadPerTaskExecutor()) {
            var a = threads.submit(() -> {
                start.await();
                return send(RACE, OWNER, "m1202-race-first-request", "race-first", "第一条夹具").andReturn();
            });
            var b = threads.submit(() -> {
                start.await();
                return send(RACE, OWNER, "m1202-race-second-request", "race-second", "第二条夹具").andReturn();
            });
            start.countDown();
            MvcResult first = a.get(10, TimeUnit.SECONDS);
            MvcResult second = b.get(10, TimeUnit.SECONDS);
            assertThat(List.of(first.getResponse().getStatus(), second.getResponse().getStatus()))
                .containsExactlyInAnyOrder(202, 409);
            boolean firstWon = first.getResponse().getStatus() == 202;
            winner = messageId(firstWon ? first : second);
            assertThat(json.readTree((firstWon ? second : first).getResponse().getContentAsString()).path("code").asText())
                .isEqualTo("AI_TURN_IN_PROGRESS");
        }
        jdbc.update("UPDATE ai_message SET processing_status='COMPLETED' WHERE id=?", winner);
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,reply_to_id,source,processing_status,risk_level,disclaimer)
            VALUES (212225,?,2,'ASSISTANT','已落库回复夹具',?,'FALLBACK','COMPLETED','UNKNOWN','AI 生成可能有误，请以线下诊断为主')
            """, RACE, winner);
        long next = messageId(send(RACE, OWNER, "m1202-race-next-request", "race-next", "下一条夹具")
            .andExpect(status().isAccepted()).andReturn());
        mvc.perform(get(SESSIONS, RACE).param("afterSeq", "0").param("limit", "2").header(HttpHeaders.AUTHORIZATION, bearer(OWNER)))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.items[0].id").value(Long.toString(winner)))
            .andExpect(jsonPath("$.data.items[1].id").value("212225")).andExpect(jsonPath("$.data.nextAfterSeq").value(2))
            .andExpect(jsonPath("$.data.hasMore").value(true));
        mvc.perform(get(SESSIONS, RACE).param("afterSeq", "2").param("limit", "2").header(HttpHeaders.AUTHORIZATION, bearer(OWNER)))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.items[0].id").value(Long.toString(next)))
            .andExpect(jsonPath("$.data.items[0].seqNo").value(3)).andExpect(jsonPath("$.data.hasMore").value(false));
        mvc.perform(get(MESSAGE, winner).header(HttpHeaders.AUTHORIZATION, bearer(OWNER))).andExpect(status().isOk())
            .andExpect(jsonPath("$.data.processingStatus").value("COMPLETED"))
            .andExpect(jsonPath("$.data.reply.content").value("已落库回复夹具"))
            .andExpect(jsonPath("$.data.reply.disclaimer").value("AI 生成可能有误，请以线下诊断为主"));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM ai_call_log WHERE session_id=?", Integer.class, RACE)).isZero();
    }

    private ResultActions send(long session, long owner, String operation, String clientId, String content) throws Exception {
        return mvc.perform(post(SESSIONS, session).header(HttpHeaders.AUTHORIZATION, bearer(owner))
            .header("Idempotency-Key", operation).contentType(MediaType.APPLICATION_JSON)
            .content(json.writeValueAsString(Map.of("clientMessageId", clientId, "content", content,
                "screeningAnswers", Map.of("breathingDifficulty", "NO")))));
    }

    private long messageId(MvcResult result) throws Exception {
        return json.readTree(result.getResponse().getContentAsString()).path("data").path("userMessageId").asLong();
    }

    private String bearer(long userId) {
        return "Bearer " + tokens.issue(userId, userId, 0, "MINI", List.of("USER"), Instant.now(), 1800).value();
    }

    private void seedSession(long id, long owner, long pet, String status) {
        jdbc.update("""
            INSERT INTO ai_session(id,user_id,pet_id,title,status,pet_snapshot_json)
            VALUES (?,?,?,'消息会话夹具',?,JSON_OBJECT('speciesCode','CAT'))
            """, id, owner, pet, status);
    }

    private void seedActor(long id) {
        jdbc.update("INSERT INTO sys_user(id,username,display_name,status) VALUES (?,?,'消息主人夹具','ACTIVE')", id, "m1202-" + id);
        jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code='USER'", id, id);
        Instant now = Instant.now();
        jdbc.update("""
            INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,family_id,expires_at,last_seen_at,created_at)
            VALUES (?,?,'MINI',?,?,?,?,?)
            """, id, id, "%064d".formatted(id), "m1202-" + id,
            Timestamp.from(now.plusSeconds(3600)), Timestamp.from(now), Timestamp.from(now));
    }
}
