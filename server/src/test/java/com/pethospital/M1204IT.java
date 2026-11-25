package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.ai.ContextBuilder;
import com.pethospital.ai.RollingSummaryService;
import com.pethospital.ai.RollingSummaryService.Outcome;
import com.pethospital.identity.ConsentPurpose;
import com.pethospital.identity.PolicyCatalog;
import com.pethospital.knowledge.RagRetriever.Candidate;
import com.pethospital.shared.BusinessException;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = {"springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true",
    "ai.deepseek.api-key=fixture-summary-only", "ai.deepseek.read-timeout-ms=6000"})
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M1204IT {
    private static final long OWNER = 212401;
    private static final long OTHER = 212402;
    private static final long PET = 212411;
    private static final String PRIVATE_NAME = "SyntheticOwnerForSummary";
    private static final String PET_NAME = "SyntheticPetForSummary";
    private static final String PHONE = "138" + "00138000";
    private static final String LONG_MESSAGE = "头部症状 " + PRIVATE_NAME + " " + PHONE + " " + "呕吐🐱".repeat(430) + " 尾部症状";
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();
    private static final ObjectMapper WIRE = new ObjectMapper();
    private static final AtomicReference<Reply> REPLY = new AtomicReference<>();
    private static final AtomicReference<String> SENT = new AtomicReference<>();
    private static final AtomicInteger REQUESTS = new AtomicInteger();
    private static final HttpServer HTTP = startStub();

    @Autowired JdbcTemplate jdbc;
    @Autowired ContextBuilder context;
    @Autowired RollingSummaryService summaries;
    @Autowired PolicyCatalog policies;

    @DynamicPropertySource
    static void environment(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", MYSQL::jdbcUrl);
        registry.add("spring.datasource.username", MYSQL::username);
        registry.add("spring.datasource.password", MYSQL::password);
        registry.add("ai.deepseek.endpoint", () -> "http://127.0.0.1:" + HTTP.getAddress().getPort());
    }

    @BeforeAll
    void fixtures() {
        jdbc.update("""
            INSERT INTO sys_user(id,username,display_name,status)
            VALUES (?,?,'摘要主人夹具','ACTIVE'),(?,'summary-fixture-doctor','摘要医生夹具','ACTIVE')
            """, OWNER, PRIVATE_NAME, OTHER);
        jdbc.update("INSERT INTO pet(id,owner_user_id,name,species_code) VALUES (?,?,?,'CAT'),(212412,?,'另一宠物','DOG')",
            PET, OWNER, PET_NAME, OTHER);
        var policy = policies.current(ConsentPurpose.AI_SERVICE);
        jdbc.update("""
            INSERT INTO consent_record(id,user_id,purpose,policy_version,action,notice_hash,idempotency_key)
            VALUES (212403,?,'AI_SERVICE',?,'ACCEPT',?,'m1204-summary-fixture-consent')
            """, OWNER, policy.policyVersion(), policy.noticeHash());
        jdbc.update("INSERT INTO doctor_profile(id,user_id,doctor_name,status) VALUES (212420,?,'摘要医生夹具','ACTIVE')", OTHER);
        jdbc.update("""
            INSERT INTO doctor_slot(id,doctor_id,slot_date,start_at,end_at,capacity,occupied_count,status)
            VALUES (212421,212420,'2026-10-01','2026-10-01 09:00:00','2026-10-01 10:00:00',3,2,'CLOSED')
            """);
        medical(212422, 212424, "SUBMITTED", """
            {"allergies":["鸡肉"],"medications":[{"name":"用药夹具","dosage":"1片","frequency":"每日一次","duration":"7天"}]}
            """);
        medical(212423, 212425, "DRAFT", """
            {"allergies":["草稿过敏"],"medications":[{"name":"草稿用药"}]}
            """);
        jdbc.update("""
            INSERT INTO pet_health_log(id,pet_id,author_user_id,observed_at,weight_kg)
            VALUES (212426,?,?,'2026-10-02 08:00:00',4.80)
            """, PET, OWNER);
    }

    @AfterAll
    static void cleanup() {
        HTTP.stop(0);
        MYSQL.close();
    }

    @Test
    void savesOneSummaryAndExcludesItsHistoryFromNextPrompt() {
        long session = 212430;
        long message = history(session, OWNER, PET, 0);
        REPLY.set(new Reply(Map.of("summary", "已归纳 " + PET_NAME + " " + PHONE), null, null));
        int requestsBefore = REQUESTS.get();
        assertThat(summaries.summarize(session, message)).isEqualTo(Outcome.SAVED);
        assertThat(summaries.summarize(session, message)).isEqualTo(Outcome.SKIPPED);
        assertThat(REQUESTS.get() - requestsBefore).isOne();
        assertThat(SENT.get()).contains("往轮问题1", "往轮回复2").doesNotContain("往轮问题3", PRIVATE_NAME, PET_NAME, PHONE);
        assertThat(boundary(session)).isEqualTo(4);
        assertThat(jdbc.queryForObject("SELECT summary_version FROM ai_session WHERE id=?", Integer.class, session)).isOne();
        var prepared = context.prepare(session, message);
        assertThat(prepared.summary()).contains("已归纳", "[IDENTITY_REDACTED]", "[PHONE_REDACTED]");
        assertThat(prepared.history()).hasSize(8).allSatisfy(line -> assertThat(line.content()).doesNotContain("往轮问题1", "往轮回复2"));
        assertThat(prepared.pastRisks()).extracting(ContextBuilder.PastRisk::sequence).containsExactly(2);
        assertThat(prepared.clinical().allergies()).containsExactly("鸡肉");
        assertThat(prepared.clinical().medications()).extracting(item -> item.name()).containsExactly("用药夹具");
        assertThat(prepared.clinical().recordId()).isEqualTo("212424");
        assertThat(prepared.clinical().weight().weightKg()).isEqualByComparingTo("4.80");
        assertThat(prepared.retrieval().shortened()).isTrue();
        assertThat(prepared.retrieval().query()).contains("头部症状", "尾部症状").doesNotContain(PHONE);
        assertThat(prepared.retrieval().queryLength()).isLessThanOrEqualTo(480);
        assertThat(jdbc.queryForObject("SELECT content FROM ai_message WHERE id=?", String.class, message)).isEqualTo(LONG_MESSAGE);
        var reference = new Candidate("1", "2", "3", "护理资料", "CAT", "CARE", "参考",
            null, null, "参考片段 " + PRIVATE_NAME, 0.8);
        var prompt = context.generationPrompt(prepared, List.of(reference));
        assertThat(prompt.references()).containsExactly(reference);
        String joined = String.join("\n", prompt.messages().stream().map(item -> item.content()).toList());
        assertThat(joined).contains("鸡肉", "用药夹具", "EMERGENCY", "参考 R1", "头部症状")
            .doesNotContain("草稿过敏", "草稿用药", PRIVATE_NAME, PET_NAME, PHONE, "往轮问题1");
        assertThat(prompt.messages().stream().mapToInt(item -> item.content().getBytes(StandardCharsets.UTF_8).length + 16).sum())
            .isLessThanOrEqualTo(ContextBuilder.MAX_PROMPT_BYTES);
        assertThat(jdbc.queryForMap("""
            SELECT status,prompt_tokens,completion_tokens,cached_tokens FROM ai_call_log WHERE session_id=? AND call_kind='SUMMARY'
            """, session)).containsEntry("status", "COMPLETED").containsEntry("prompt_tokens", 22)
            .containsEntry("completion_tokens", 7).containsEntry("cached_tokens", 3);
        assertThat(jdbc.queryForObject("SELECT CAST(input_snapshot_json AS CHAR) FROM ai_call_log WHERE session_id=?",
            String.class, session)).doesNotContain(PRIVATE_NAME, PET_NAME, PHONE, "隐式推理夹具");
    }

    @Test
    void rejectsUnexpectedOutputAndPreservesPreviousBoundaryAndClinicalFacts() {
        long session = 212431;
        long message = history(session, OWNER, PET, 2);
        REPLY.set(new Reply(Map.of("summary", "新摘要夹具", "reasoning", "隐式推理夹具"), null, null));
        int requestsBefore = REQUESTS.get();
        assertThat(summaries.summarize(session, message)).isEqualTo(Outcome.FAILED);
        assertThat(summaries.summarize(session, message)).isEqualTo(Outcome.SKIPPED);
        assertThat(REQUESTS.get() - requestsBefore).isOne();
        assertThat(boundary(session)).isEqualTo(2);
        var prepared = context.prepare(session, message);
        assertThat(prepared.summary()).isEqualTo("旧摘要夹具");
        assertThat(prepared.history()).anySatisfy(line -> assertThat(line.content()).contains("往轮问题2"));
        assertThat(prepared.clinical().allergies()).containsExactly("鸡肉");
        assertThat(jdbc.queryForMap("SELECT status,error_code FROM ai_call_log WHERE session_id=?", session))
            .containsEntry("status", "FAILED").containsEntry("error_code", "SUMMARY_INVALID_RESPONSE");
    }

    @Test
    void concurrentSummarySkipsSecondCallAndPreservesNewerWrite() throws Exception {
        long session = 212432;
        long message = history(session, OWNER, PET, 0);
        var arrived = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        REPLY.set(new Reply(Map.of("summary", "落后摘要夹具"), arrived, release));
        int requestsBefore = REQUESTS.get();
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var first = executor.submit(() -> summaries.summarize(session, message));
            try {
                assertThat(arrived.await(5, TimeUnit.SECONDS)).isTrue();
                assertThat(summaries.summarize(session, message)).isEqualTo(Outcome.SKIPPED);
                jdbc.update("UPDATE ai_session SET summary_text='更新摘要夹具',summary_through_seq=6,summary_version=1 WHERE id=?", session);
            } finally {
                release.countDown();
            }
            assertThat(first.get(5, TimeUnit.SECONDS)).isEqualTo(Outcome.FAILED);
        }
        assertThat(REQUESTS.get() - requestsBefore).isOne();
        assertThat(boundary(session)).isEqualTo(6);
        assertThat(context.prepare(session, message).summary()).isEqualTo("更新摘要夹具");
        assertThat(jdbc.queryForObject("SELECT error_code FROM ai_call_log WHERE session_id=?", String.class, session))
            .isEqualTo("SUMMARY_BOUNDARY_CHANGED");
    }

    @Test
    void skipsUnconsentedSessionWithoutOutboundCall() {
        long session = 212433;
        long message = history(session, OTHER, 212412, 0);
        int requestsBefore = REQUESTS.get();
        assertThat(summaries.summarize(session, message)).isEqualTo(Outcome.SKIPPED);
        assertThat(REQUESTS.get()).isEqualTo(requestsBefore);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM ai_call_log WHERE session_id=?", Integer.class, session)).isZero();
    }

    @Test
    void rejectsOverBudgetCriticalFactsInsteadOfDroppingAllergies() throws Exception {
        long session = 212434;
        long message = history(session, OWNER, PET, 0);
        String prior = jdbc.queryForObject("SELECT CAST(content_json AS CHAR) FROM medical_record WHERE id=212424", String.class);
        try {
            jdbc.update("UPDATE medical_record SET content_json=CAST(? AS JSON) WHERE id=212424",
                WIRE.writeValueAsString(Map.of("allergies", java.util.Collections.nCopies(50, "重要过敏夹具".repeat(36)))));
            var prepared = context.prepare(session, message);
            assertThat(prepared.clinical().allergies()).hasSize(50);
            assertThatThrownBy(() -> context.generationPrompt(prepared, List.of()))
                .isInstanceOfSatisfying(BusinessException.class, error ->
                    assertThat(error.code).isEqualTo("AI_CLINICAL_CONTEXT_TOO_LARGE"));
        } finally {
            jdbc.update("UPDATE medical_record SET content_json=CAST(? AS JSON) WHERE id=212424", prior);
        }
    }

    private void medical(long appointment, long record, String status, String content) {
        jdbc.update("""
            INSERT INTO appointment(id,appointment_no,user_id,pet_id,doctor_id,slot_id,scheduled_start_at,scheduled_end_at,
                initial_start_at,status,chief_complaint,confirm_deadline_at,completed_at,idempotency_key,request_hash)
            VALUES (?,?,?, ?,212420,212421,'2026-10-01 09:00:00','2026-10-01 10:00:00','2026-10-01 09:00:00',
                'COMPLETED','上下文夹具','2026-10-01 08:00:00','2026-10-01 09:30:00',?,REPEAT('a',64))
            """, appointment, "M1204-" + appointment, OWNER, PET, "m1204-appointment-" + appointment);
        boolean submitted = "SUBMITTED".equals(status);
        jdbc.update("""
            INSERT INTO medical_record(id,appointment_id,pet_id,doctor_id,status,content_json,revision_no,submitted_at)
            VALUES (?,?,?,212420,?,CAST(? AS JSON),?,?)
            """, record, appointment, PET, status, content, submitted ? 1 : 0, submitted ? "2026-10-01 10:00:00" : null);
    }

    private long history(long session, long owner, long pet, int boundary) {
        jdbc.update("""
            INSERT INTO ai_session(id,user_id,pet_id,title,pet_snapshot_json,summary_text,summary_through_seq,summary_version)
            VALUES (?,?,?,'摘要会话',JSON_OBJECT('speciesCode','CAT'),?,?,?)
            """, session, owner, pet, boundary == 0 ? null : "旧摘要夹具", boundary, boundary == 0 ? 0 : 1);
        int turnCount = boundary == 0 ? 6 : 7;
        for (int turn = 1; turn <= turnCount; turn++) {
            long id = session * 100 + turn * 2 - 1;
            userMessage(id, session, turn * 2 - 1, "往轮问题" + turn + " " + PRIVATE_NAME, "COMPLETED");
            jdbc.update("""
                INSERT INTO ai_message(id,session_id,seq_no,role,content,reply_to_id,source,processing_status,risk_level,disclaimer)
                VALUES (?,?,?,'ASSISTANT',?,?,'FALLBACK','COMPLETED',?,'AI 生成可能有误，请以线下诊断为主')
                """, id + 1, session, turn * 2, "往轮回复" + turn, id, turn == 1 ? "EMERGENCY" : "ROUTINE");
        }
        long current = session * 100 + turnCount * 2 + 1;
        userMessage(current, session, turnCount * 2 + 1, LONG_MESSAGE, "QUEUED");
        return current;
    }

    private void userMessage(long id, long session, int seq, String content, String status) {
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,source,processing_status,client_message_id,request_hash)
            VALUES (?,?,?,'USER',?,'USER',?,?,REPEAT('a',64))
            """, id, session, seq, content, status, "m1204-" + id);
    }

    private int boundary(long session) {
        return jdbc.queryForObject("SELECT summary_through_seq FROM ai_session WHERE id=?", Integer.class, session);
    }

    private static HttpServer startStub() {
        try {
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/chat/completions", exchange -> {
                try (exchange) {
                    REQUESTS.incrementAndGet();
                    SENT.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
                    Reply reply = REPLY.get();
                    if (reply.arrived() != null) {
                        reply.arrived().countDown();
                        try {
                            if (!reply.release().await(6, TimeUnit.SECONDS)) {
                                exchange.sendResponseHeaders(503, -1);
                                return;
                            }
                        } catch (InterruptedException failure) {
                            Thread.currentThread().interrupt();
                            exchange.sendResponseHeaders(503, -1);
                            return;
                        }
                    }
                    byte[] payload = WIRE.writeValueAsBytes(Map.of("id", "summary-fixture", "choices",
                        List.of(Map.of("message", Map.of("content", WIRE.writeValueAsString(reply.body()),
                            "reasoning_content", "隐式推理夹具"))),
                        "usage", Map.of("prompt_tokens", 22, "completion_tokens", 7,
                            "prompt_tokens_details", Map.of("cached_tokens", 3))));
                    exchange.getResponseHeaders().set("Content-Type", "application/json");
                    exchange.sendResponseHeaders(200, payload.length);
                    exchange.getResponseBody().write(payload);
                }
            });
            server.start();
            return server;
        } catch (IOException failure) {
            throw new IllegalStateException(failure);
        }
    }

    private record Reply(Map<String, String> body, CountDownLatch arrived, CountDownLatch release) { }
}
