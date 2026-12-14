package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.pethospital.ai.ConsultationWorker;
import com.pethospital.ai.ContextBuilder;
import com.pethospital.identity.ConsentPurpose;
import com.pethospital.identity.PolicyCatalog;
import com.pethospital.identity.Rs256AccessTokenIssuer;
import com.pethospital.testing.LocalDeepSeekStub;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import java.sql.Timestamp;
import java.time.Instant;
import javax.sql.DataSource;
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

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = {"springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true",
    "ai.deepseek.api-key=fixture-recovery-only", "ai.deepseek.read-timeout-ms=8000"})
@AutoConfigureMockMvc
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M1207IT {
    private static final long OWNER = 212701;
    private static final long OTHER = 212702;
    private static final long PET = 212710;
    private static final String MESSAGE = "/api/v1/ai/messages/{id}";
    private static final String RETRY = MESSAGE + "/retry";
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();
    private static final LocalDeepSeekStub HTTP = LocalDeepSeekStub.start();

    @Autowired JdbcTemplate jdbc;
    @Autowired MockMvc mvc;
    @Autowired Rs256AccessTokenIssuer tokens;
    @Autowired PolicyCatalog policies;
    @Autowired ConsultationWorker worker;
    @Autowired ContextBuilder context;

    @DynamicPropertySource
    static void environment(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", MYSQL::jdbcUrl);
        registry.add("spring.datasource.username", MYSQL::username);
        registry.add("spring.datasource.password", MYSQL::password);
        registry.add("ai.deepseek.endpoint", HTTP::endpoint);
    }

    @BeforeAll
    void fixtures() {
        actor(OWNER);
        actor(OTHER);
        jdbc.update("INSERT INTO pet(id,owner_user_id,name,species_code) VALUES (?,?,'恢复宠物夹具','CAT')", PET, OWNER);
        var policy = policies.current(ConsentPurpose.AI_SERVICE);
        jdbc.update("""
            INSERT INTO consent_record(id,user_id,purpose,policy_version,action,notice_hash,idempotency_key)
            VALUES (212711,?,'AI_SERVICE',?,'ACCEPT',?,'m1207-consent-fixture')
            """, OWNER, policy.policyVersion(), policy.noticeHash());
    }

    @AfterAll
    static void cleanup(@Autowired DataSource dataSource) throws Exception {
        try {
            HTTP.close();
        } finally {
            MYSQL.close(dataSource);
        }
    }

    @Test
    void expiredClaimWithoutExternalAttemptCanBeRecoveredInSameGeneration() {
        long message = queue(212720, "猫咪轻微打喷嚏");
        jdbc.update("""
            UPDATE ai_message SET processing_status='PROCESSING',processing_token='crashed-before-outbound',
                lease_until=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE id=?
            """, message);
        int before = HTTP.requests();
        HTTP.respond(200, answer("ROUTINE"));
        assertThat(worker.runOnce()).isTrue();
        assertThat(worker.runOnce()).isFalse();
        assertThat(HTTP.requests() - before).isOne();
        assertThat(state(message)).containsEntry("generation_no", 0).containsEntry("processing_status", "COMPLETED");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM ai_message WHERE reply_to_id=?", Integer.class, message)).isOne();
    }

    @Test
    void unknownOutcomeRequiresExplicitRetryAndLateResultCannotReplaceNewGeneration() throws Exception {
        long message = queue(212721, "猫咪轻微打喷嚏");
        int before = HTTP.requests();
        var arrived = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        HTTP.hold(answer("EMERGENCY"), arrived, release);
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var oldWorker = executor.submit(worker::runOnce);
            try {
                assertThat(arrived.await(5, TimeUnit.SECONDS)).isTrue();
                expire(message);
                assertThat(worker.runOnce()).isFalse();
                assertThat(HTTP.requests() - before).isOne();
                assertThat(state(message)).containsEntry("generation_no", 0).containsEntry("processing_status", "FAILED_UNKNOWN");
                mvc.perform(get(MESSAGE, message).header(HttpHeaders.AUTHORIZATION, bearer(OWNER)))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.data.userMessage").value("结果未能保存，重新生成可能再次产生模型调用。"));
                int version = (Integer) state(message).get("version");
                retry(message, OTHER, "m1207-foreign-retry-key", version).andExpect(status().isNotFound());
                retry(message, OWNER, "m1207-explicit-retry-key", version).andExpect(status().isAccepted())
                    .andExpect(jsonPath("$.data.generationNo").value(1));
                retry(message, OWNER, "m1207-explicit-retry-key", version).andExpect(status().isAccepted())
                    .andExpect(jsonPath("$.data.generationNo").value(1));
                HTTP.respond(200, answer("ROUTINE"));
                assertThat(worker.runOnce()).isTrue();
            } finally {
                release.countDown();
            }
            assertThat(oldWorker.get(5, TimeUnit.SECONDS)).isTrue();
        }
        assertThat(HTTP.requests() - before).isEqualTo(2);
        assertThat(state(message)).containsEntry("generation_no", 1).containsEntry("processing_status", "COMPLETED");
        assertThat(jdbc.queryForMap("SELECT generation_no,risk_level FROM ai_message WHERE reply_to_id=?", message))
            .containsEntry("generation_no", 1).containsEntry("risk_level", "ROUTINE");
        assertThat(jdbc.queryForList("SELECT status FROM ai_call_log WHERE user_message_id=? ORDER BY generation_no",
            String.class, message)).containsExactly("FAILED_UNKNOWN", "COMPLETED");
        retry(message, OWNER, "m1207-completed-retry-key", (Integer) state(message).get("version"))
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("AI_RETRY_NOT_ALLOWED"));
    }

    @Test
    void knownFailureRetryChecksVersionAndExistingActiveTurn() throws Exception {
        long session = 212722;
        long message = queue(session, "猫咪轻微打喷嚏");
        HTTP.respond(503, "");
        assertThat(worker.runOnce()).isTrue();
        assertThat(state(message)).containsEntry("processing_status", "FAILED").containsEntry("error_code", "DEEPSEEK_UNAVAILABLE");
        int version = (Integer) state(message).get("version");
        retry(message, OWNER, "m1207-stale-version-key", version - 1)
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("VERSION_CONFLICT"));
        addMessage(message + 1, session, 2, "后来轮次夹具");
        retry(message, OWNER, "m1207-existing-turn-key", version)
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("AI_TURN_IN_PROGRESS"));
        HTTP.respond(200, answer("ROUTINE"));
        assertThat(worker.runOnce()).isTrue();
        retry(message, OWNER, "m1207-known-retry-key", version).andExpect(status().isAccepted())
            .andExpect(jsonPath("$.data.generationNo").value(1));
        assertThat(worker.runOnce()).isTrue();
        assertThat(state(message)).containsEntry("processing_status", "COMPLETED").containsEntry("generation_no", 1);
    }

    @Test
    void unknownSummaryIsNotAutomaticallySentAgainAndLateReplyRetainsQuestionContext() {
        long session = 212723;
        long message = queue(session, "早期问题夹具");
        jdbc.update("UPDATE ai_message SET processing_status='PROCESSING',processing_token='summary-expired',generation_no=2 WHERE id=?", message);
        expire(message);
        jdbc.update("""
            INSERT INTO ai_call_log(id,session_id,user_message_id,call_kind,business_ref,generation_no,provider,model,status,started_at)
            VALUES (212719,?,?,'SUMMARY','m1207-summary-crash',2,'DEEPSEEK','deepseek-flash','CALLING',UTC_TIMESTAMP(3))
            """, session, message);
        int before = HTTP.requests();
        assertThat(worker.runOnce()).isFalse();
        assertThat(HTTP.requests()).isEqualTo(before);
        assertThat(state(message)).containsEntry("processing_status", "FAILED_UNKNOWN").containsEntry("generation_no", 2);
        assertThat(jdbc.queryForObject("SELECT status FROM ai_call_log WHERE id=212719", String.class)).isEqualTo("FAILED_UNKNOWN");

        jdbc.update("UPDATE ai_session SET summary_text='旧边界摘要夹具',summary_through_seq=2,summary_version=1 WHERE id=?", session);
        jdbc.update("UPDATE ai_message SET processing_status='COMPLETED' WHERE id=?", message);
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,reply_to_id,source,processing_status,disclaimer,generation_no)
            VALUES (?,?,3,'ASSISTANT','后到回复夹具',?,'FALLBACK','COMPLETED','AI 生成可能有误，请以线下诊断为主',2)
            """, message + 1, session, message);
        addMessage(message + 2, session, 4, "当前问题夹具");
        assertThat(context.prepare(session, message + 2).history()).extracting(item -> item.content())
            .containsExactly("早期问题夹具", "后到回复夹具");
        HTTP.respond(200, answer("ROUTINE"));
        assertThat(worker.runOnce()).isTrue();
    }

    private ResultActions retry(long message, long owner, String key, int version) throws Exception {
        return mvc.perform(post(RETRY, message).header(HttpHeaders.AUTHORIZATION, bearer(owner))
            .header("Idempotency-Key", key).contentType(MediaType.APPLICATION_JSON)
            .content("{\"version\":" + version + "}"));
    }

    private Map<String, Object> state(long message) {
        return jdbc.queryForMap("SELECT processing_status,error_code,generation_no,version FROM ai_message WHERE id=?", message);
    }

    private void expire(long message) {
        jdbc.update("UPDATE ai_message SET lease_until=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE id=?", message);
    }

    private long queue(long session, String content) {
        jdbc.update("INSERT INTO ai_session(id,user_id,pet_id,title,pet_snapshot_json) VALUES (?,?,?,'恢复会话夹具',JSON_OBJECT('speciesCode','CAT'))",
            session, OWNER, PET);
        long message = session * 100;
        addMessage(message, session, 1, content);
        return message;
    }

    private void addMessage(long message, long session, int sequence, String content) {
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,source,processing_status,client_message_id,request_hash)
            VALUES (?,?,?,'USER',?,'USER','QUEUED',?,REPEAT('a',64))
            """, message, session, sequence, content, "m1207-queued-" + message);
    }

    private String bearer(long user) {
        return "Bearer " + tokens.issue(user, user, 0, "MINI", List.of("USER"), Instant.now(), 1800).value();
    }

    private void actor(long user) {
        jdbc.update("INSERT INTO sys_user(id,username,display_name,status) VALUES (?,?,'恢复主人夹具','ACTIVE')", user, "m1207-" + user);
        jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code='USER'", user, user);
        Instant now = Instant.now();
        jdbc.update("""
            INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,family_id,expires_at,last_seen_at,created_at)
            VALUES (?,?,'MINI',?,?,?,?,?)
            """, user, user, "%064d".formatted(user), "m1207-" + user,
            Timestamp.from(now.plusSeconds(3600)), Timestamp.from(now), Timestamp.from(now));
    }

    private static String answer(String risk) {
        return """
            {"riskLevel":"%s","riskReasons":[],"possibleCauses":[],"followupQuestions":[],"careAdvice":[],
             "avoidActions":[],"appointmentRecommended":false,"referenceIds":[]}
            """.formatted(risk);
    }
}
