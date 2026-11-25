package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.ai.ConsultationWorker;
import com.pethospital.identity.ConsentPurpose;
import com.pethospital.identity.PolicyCatalog;
import com.pethospital.knowledge.RagRetriever;
import com.pethospital.knowledge.RagRetriever.Candidate;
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
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = {"springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true",
    "ai.deepseek.api-key=fixture-worker-only", "ai.deepseek.read-timeout-ms=6000", "hospital.name=急诊夹具医院",
    "hospital.phone=021-12345678"})
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M1205IT {
    private static final long OWNER = 212501;
    private static final long WITHDRAWN = 212502;
    private static final String PRIVATE_NAME = "SyntheticWorkerOwner";
    private static final String PHONE = "138" + "00138000";
    private static final String SOURCE_URL = "https://example.org/worker-care";
    private static final String CHUNK = "护理片段夹具";
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();
    private static final ObjectMapper WIRE = new ObjectMapper();
    private static final AtomicInteger REQUESTS = new AtomicInteger();
    private static final AtomicReference<String> SENT = new AtomicReference<>();
    private static final AtomicReference<Reply> RESPONSE = new AtomicReference<>();
    private static final HttpServer HTTP = startStub();

    @Autowired JdbcTemplate jdbc;
    @Autowired ConsultationWorker worker;
    @Autowired PolicyCatalog policies;
    @MockitoSpyBean RagRetriever rag;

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
            INSERT INTO sys_user(id,username,display_name,status) VALUES
                (?,?,'问诊主人夹具','ACTIVE'),(?,'revoked-worker-fixture','撤回授权夹具','ACTIVE'),
                (212503,'worker-reviewer-fixture','审核员夹具','ACTIVE')
            """, OWNER, PRIVATE_NAME, WITHDRAWN);
        jdbc.update("""
            INSERT INTO pet(id,owner_user_id,name,species_code)
            VALUES (212511,?,'宠物夹具','CAT'),(212512,?,'撤回宠物夹具','CAT')
            """, OWNER, WITHDRAWN);
        consent(212521, OWNER, "ACCEPT");
        consent(212522, WITHDRAWN, "ACCEPT");
        jdbc.update("""
            INSERT INTO triage_rule(id,rule_code,revision_no,species_code,title,predicate_json,risk_level,fixed_advice,
                source_url,review_status,enabled,creator_user_id,reviewer_user_id,reviewed_at)
            VALUES (212524,'WORKER_EMERGENCY_FIXTURE',1,'CAT','急症规则夹具',CAST(? AS JSON),
                'EMERGENCY','保持环境安全并立即就医','https://example.org/rule','APPROVED',TRUE,?,212503,UTC_TIMESTAMP(3))
            """, """
            {"schemaVersion":"1","applicableSpecies":["CAT"],
             "expression":{"fact":"SYMPTOM","code":"SEIZURE","operator":"IS_PRESENT"}}
            """, OWNER);
        jdbc.update("""
            INSERT INTO knowledge_document(id,title,species_code,category_code,creator_user_id)
            VALUES (212525,'护理资料夹具','CAT','CARE',?)
            """, OWNER);
        jdbc.update("""
            INSERT INTO knowledge_version(id,document_id,version_no,content,source_title,source_url,content_hash)
            VALUES (212526,212525,1,?,'来源夹具',?,REPEAT('a',64))
            """, CHUNK, SOURCE_URL);
        jdbc.update("""
            INSERT INTO knowledge_chunk(id,knowledge_version_id,ordinal,content,content_hash,token_estimate,splitter_version)
            VALUES (212527,212526,0,?,REPEAT('a',64),12,'fixture-split-v1')
            """, CHUNK);
    }

    @BeforeEach
    void resetStub() {
        REQUESTS.set(0);
        SENT.set(null);
        RESPONSE.set(new Reply(answer(List.of()), null, null));
    }

    @AfterAll
    static void cleanup() {
        HTTP.stop(0);
        MYSQL.close();
    }

    @Test
    void fullEmergencyInputShortCircuitsEveryExternalService() {
        long message = queue(212530, OWNER, 212511, "平时精神尚可。".repeat(140) + "猫咪现在正在抽搐");
        assertThat(worker.runOnce()).isTrue();
        verifyNoInteractions(rag);
        assertThat(REQUESTS.get()).isZero();
        assertThat(state(message)).isEqualTo("COMPLETED");
        assertThat(reply(message)).containsEntry("source", "RULE").containsEntry("risk_level", "EMERGENCY");
        assertThat(reply(message).get("content").toString()).contains("立即就医", "急诊夹具医院");
        assertThat(jdbc.queryForMap("SELECT source,rule_id,final_risk_level FROM triage_event WHERE user_message_id=?", message))
            .containsEntry("source", "RULE").containsEntry("rule_id", 212524L).containsEntry("final_risk_level", "EMERGENCY");
        assertThat(calls(message)).isZero();
    }

    @Test
    void lowRiskClaimsOnceAndRecordsOnlyRetrievedReference() throws Exception {
        var citation = new Candidate("212527", "212525", "212526", "护理资料夹具", "CAT", "CARE",
            "来源夹具", SOURCE_URL, null, CHUNK, 0.81);
        doReturn(new RagRetriever.Retrieval(RagRetriever.Status.FOUND, null, List.of(citation)))
            .when(rag).retrieve(anyString(), anyString(), anyInt());
        long message = queue(212531, OWNER, 212511, "猫咪轻微打喷嚏 " + PRIVATE_NAME + " " + PHONE);
        var arrived = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        RESPONSE.set(new Reply(answer(List.of("R1")), arrived, release));
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var first = executor.submit(worker::runOnce);
            try {
                assertThat(arrived.await(5, TimeUnit.SECONDS)).isTrue();
                assertThat(state(message)).isEqualTo("PROCESSING");
                assertThat(jdbc.queryForObject("SELECT status FROM ai_call_log WHERE user_message_id=?", String.class, message))
                    .isEqualTo("CALLING");
                assertThat(worker.runOnce()).isFalse();
            } finally {
                release.countDown();
            }
            assertThat(first.get(5, TimeUnit.SECONDS)).isTrue();
        }
        verify(rag).retrieve(anyString(), anyString(), anyInt());
        assertThat(REQUESTS.get()).isOne();
        assertThat(SENT.get()).contains("参考 R1", CHUNK).doesNotContain(PRIVATE_NAME, PHONE);
        assertThat(state(message)).isEqualTo("COMPLETED");
        assertThat(reply(message)).containsEntry("source", "MODEL").containsEntry("risk_level", "ROUTINE")
            .containsEntry("disclaimer", "AI 生成可能有误，请以线下诊断为主");
        assertThat(jdbc.queryForMap("""
            SELECT r.chunk_id,r.content_snapshot,r.source_snapshot FROM ai_reference r
            JOIN ai_message m ON m.id=r.assistant_message_id WHERE m.reply_to_id=?
            """, message)).containsEntry("chunk_id", 212527L).containsEntry("content_snapshot", CHUNK)
            .containsEntry("source_snapshot", SOURCE_URL);
        assertThat(jdbc.queryForMap("SELECT status,prompt_tokens FROM ai_call_log WHERE user_message_id=?", message))
            .containsEntry("status", "COMPLETED").containsEntry("prompt_tokens", 31);
    }

    @Test
    void vectorOutageKeepsOnlySafeUnreferencedGuidance() {
        long message = queue(212532, OWNER, 212511, "猫咪精神不太好");
        assertThat(worker.runOnce()).isTrue();
        verify(rag).retrieve(anyString(), anyString(), anyInt());
        assertThat(REQUESTS.get()).isOne();
        assertThat(reply(message).get("content").toString()).contains("资料不足").doesNotContain("未经支持的病因", "未经支持的护理");
        assertThat(jdbc.queryForObject("""
            SELECT JSON_UNQUOTE(JSON_EXTRACT(input_snapshot_json,'$.retrieval.status')) FROM ai_call_log WHERE user_message_id=?
            """, String.class, message)).isEqualTo("UNAVAILABLE");
        assertThat(referenceCount(message)).isZero();
    }

    @Test
    void noMatchCannotSupplyAnInventedReference() {
        doReturn(new RagRetriever.Retrieval(RagRetriever.Status.INSUFFICIENT, "资料不足", List.of()))
            .when(rag).retrieve(anyString(), anyString(), anyInt());
        RESPONSE.set(new Reply(answer(List.of("R1")), null, null));
        long message = queue(212533, OWNER, 212511, "猫咪打喷嚏");
        assertThat(worker.runOnce()).isTrue();
        assertThat(REQUESTS.get()).isOne();
        assertThat(reply(message)).containsEntry("source", "FALLBACK");
        assertThat(referenceCount(message)).isZero();
        assertThat(jdbc.queryForObject("SELECT error_code FROM ai_call_log WHERE user_message_id=?", String.class, message))
            .isEqualTo("AI_ANSWER_INVALID");
    }

    @Test
    void withdrawalAfterQueuePreventsAllOutboundWork() {
        long message = queue(212534, WITHDRAWN, 212512, "猫咪精神不太好");
        consent(212523, WITHDRAWN, "WITHDRAW");
        assertThat(worker.runOnce()).isTrue();
        verifyNoInteractions(rag);
        assertThat(REQUESTS.get()).isZero();
        assertThat(state(message)).isEqualTo("FAILED");
        assertThat(jdbc.queryForObject("SELECT error_code FROM ai_message WHERE id=?", String.class, message))
            .isEqualTo("CONSENT_REQUIRED");
        assertThat(calls(message)).isZero();
    }

    private void consent(long id, long owner, String action) {
        var policy = policies.current(ConsentPurpose.AI_SERVICE);
        jdbc.update("""
            INSERT INTO consent_record(id,user_id,purpose,policy_version,action,notice_hash,idempotency_key)
            VALUES (?,?,'AI_SERVICE',?,?,?,?)
            """, id, owner, policy.policyVersion(), action, policy.noticeHash(), "m1205-consent-fixture-" + id);
    }

    private long queue(long session, long owner, long pet, String content) {
        jdbc.update("""
            INSERT INTO ai_session(id,user_id,pet_id,title,pet_snapshot_json)
            VALUES (?,?,?,'问诊轮夹具',JSON_OBJECT('speciesCode','CAT'))
            """, session, owner, pet);
        long id = session * 100;
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,source,processing_status,client_message_id,request_hash)
            VALUES (?,?,1,'USER',?,'USER','QUEUED',?,REPEAT('a',64))
            """, id, session, content, "m1205-queued-" + id);
        return id;
    }

    private String state(long message) {
        return jdbc.queryForObject("SELECT processing_status FROM ai_message WHERE id=?", String.class, message);
    }

    private int calls(long message) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM ai_call_log WHERE user_message_id=?", Integer.class, message);
    }

    private Map<String, Object> reply(long message) {
        return jdbc.queryForMap("SELECT source,risk_level,content,disclaimer FROM ai_message WHERE reply_to_id=?", message);
    }

    private int referenceCount(long message) {
        return jdbc.queryForObject("""
            SELECT COUNT(*) FROM ai_reference r JOIN ai_message m ON m.id=r.assistant_message_id WHERE m.reply_to_id=?
            """, Integer.class, message);
    }

    private static Map<String, Object> answer(List<String> references) {
        return Map.of("riskLevel", "ROUTINE", "riskReasons", List.of("模型理由夹具"),
            "possibleCauses", List.of("未经支持的病因"), "followupQuestions", List.of("症状持续多久"),
            "careAdvice", List.of("未经支持的护理"), "avoidActions", List.of(),
            "appointmentRecommended", true, "referenceIds", references);
    }

    private static HttpServer startStub() {
        try {
            var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/chat/completions", exchange -> {
                try (exchange) {
                    REQUESTS.incrementAndGet();
                    SENT.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
                    Reply reply = RESPONSE.get();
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
                    byte[] bytes = WIRE.writeValueAsBytes(Map.of("id", "worker-fixture", "choices", List.of(Map.of(
                        "message", Map.of("content", WIRE.writeValueAsString(reply.answer())))), "usage", Map.of("prompt_tokens", 31)));
                    exchange.getResponseHeaders().set("Content-Type", "application/json");
                    exchange.sendResponseHeaders(200, bytes.length);
                    exchange.getResponseBody().write(bytes);
                }
            });
            server.start();
            return server;
        } catch (IOException failure) {
            throw new IllegalStateException(failure);
        }
    }

    private record Reply(Map<String, Object> answer, CountDownLatch arrived, CountDownLatch release) { }
}
