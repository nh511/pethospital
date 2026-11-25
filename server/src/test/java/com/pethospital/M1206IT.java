package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doReturn;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.pethospital.ai.ConsultationWorker;
import com.pethospital.identity.ConsentPurpose;
import com.pethospital.identity.PolicyCatalog;
import com.pethospital.identity.Rs256AccessTokenIssuer;
import com.pethospital.knowledge.RagRetriever;
import com.pethospital.knowledge.RagRetriever.Candidate;
import com.pethospital.testing.LocalDeepSeekStub;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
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
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = {"springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true",
    "ai.deepseek.api-key=fixture-answer-only", "ai.deepseek.read-timeout-ms=8000"})
@AutoConfigureMockMvc
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M1206IT {
    private static final long OWNER = 212601;
    private static final long OTHER = 212602;
    private static final long PET = 212610;
    private static final long DOCUMENT = 212620;
    private static final long VERSION = 212621;
    private static final long CHUNK = 212622;
    private static final String SOURCE = "https://example.org/consultation-citation";
    private static final String ORIGINAL = "原版护理证据夹具";
    private static final String MESSAGE = "/api/v1/ai/messages/{id}";
    private static final String REFERENCES = "/api/v1/ai/messages/{id}/references";
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();
    private static final LocalDeepSeekStub HTTP = LocalDeepSeekStub.start();

    @Autowired JdbcTemplate jdbc;
    @Autowired MockMvc mvc;
    @Autowired Rs256AccessTokenIssuer tokens;
    @Autowired PolicyCatalog policies;
    @Autowired ConsultationWorker worker;
    @MockitoSpyBean RagRetriever rag;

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
        jdbc.update("INSERT INTO pet(id,owner_user_id,name,species_code) VALUES (?,?,'引用宠物夹具','CAT')", PET, OWNER);
        var policy = policies.current(ConsentPurpose.AI_SERVICE);
        jdbc.update("""
            INSERT INTO consent_record(id,user_id,purpose,policy_version,action,notice_hash,idempotency_key)
            VALUES (212611,?,'AI_SERVICE',?,'ACCEPT',?,'m1206-consent-fixture')
            """, OWNER, policy.policyVersion(), policy.noticeHash());
        jdbc.update("""
            INSERT INTO triage_rule(id,rule_code,revision_no,species_code,title,predicate_json,risk_level,fixed_advice,
                source_url,review_status,enabled,creator_user_id,reviewer_user_id,reviewed_at)
            VALUES (212612,'ANSWER_URGENT_FIXTURE',1,'CAT','紧急规则夹具',CAST(? AS JSON),
                'URGENT','尽快就医','https://example.org/rule','APPROVED',TRUE,?,?,UTC_TIMESTAMP(3))
            """, """
            {"schemaVersion":"1","applicableSpecies":["CAT"],
             "expression":{"fact":"SYMPTOM","code":"UNCONTROLLED_BLEEDING","operator":"IS_PRESENT"}}
            """, OWNER, OTHER);
        jdbc.update("INSERT INTO knowledge_document(id,title,species_code,category_code,creator_user_id) VALUES (?,'引用夹具标题','CAT','CARE',?)",
            DOCUMENT, OWNER);
        jdbc.update("""
            INSERT INTO knowledge_version(id,document_id,version_no,content,source_title,source_url,content_hash,review_status,
                reviewer_user_id,reviewed_at,published_at)
            VALUES (?,?,1,?,'引用来源夹具',?,REPEAT('a',64),'APPROVED',?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))
            """, VERSION, DOCUMENT, ORIGINAL, SOURCE, OTHER);
        jdbc.update("UPDATE knowledge_document SET status='PUBLISHED',active_version_id=? WHERE id=?", VERSION, DOCUMENT);
        jdbc.update("""
            INSERT INTO knowledge_chunk(id,knowledge_version_id,ordinal,content,content_hash,token_estimate,splitter_version)
            VALUES (?,?,0,?,REPEAT('a',64),12,'fixture-split-v1')
            """, CHUNK, VERSION, ORIGINAL);
    }

    @AfterAll
    static void cleanup() {
        HTTP.close();
        MYSQL.close();
    }

    @Test
    void retainsHigherRuleRiskAndServesOriginalCitationOnlyToOwner() throws Exception {
        retrieval(DOCUMENT);
        HTTP.respond(200, valid("R1"));
        long message = queue(212630, "猫咪现在正在大量出血");
        assertThat(worker.runOnce()).isTrue();
        long reply = jdbc.queryForObject("SELECT id FROM ai_message WHERE reply_to_id=?", Long.class, message);
        assertThat(jdbc.queryForMap("SELECT risk_level,final_risk_level FROM triage_event WHERE user_message_id=?", message))
            .containsEntry("risk_level", "URGENT").containsEntry("final_risk_level", "URGENT");
        mvc.perform(get(MESSAGE, message).header(HttpHeaders.AUTHORIZATION, bearer(OWNER)))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.reply.riskLevel").value("URGENT"))
            .andExpect(jsonPath("$.data.reply.answer.appointmentRecommended").value(true))
            .andExpect(jsonPath("$.data.reply.disclaimer").value("AI 生成可能有误，请以线下诊断为主"))
            .andExpect(jsonPath("$.data.reply.answer.reasoning").doesNotExist());
        try {
            jdbc.update("UPDATE knowledge_document SET status='OFFLINE',title='更新标题' WHERE id=?", DOCUMENT);
            jdbc.update("UPDATE knowledge_chunk SET content='更新片段' WHERE id=?", CHUNK);
            for (long id : List.of(reply, message)) {
                mvc.perform(get(REFERENCES, id).header(HttpHeaders.AUTHORIZATION, bearer(OWNER)))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.data.length()").value(1))
                    .andExpect(jsonPath("$.data[0].content").value(ORIGINAL))
                    .andExpect(jsonPath("$.data[0].title").value("引用夹具标题"))
                    .andExpect(jsonPath("$.data[0].source").value(SOURCE));
                mvc.perform(get(REFERENCES, id).header(HttpHeaders.AUTHORIZATION, bearer(OTHER)))
                    .andExpect(status().isNotFound());
            }
        } finally {
            jdbc.update("UPDATE knowledge_document SET status='PUBLISHED',title='引用夹具标题' WHERE id=?", DOCUMENT);
            jdbc.update("UPDATE knowledge_chunk SET content=? WHERE id=?", ORIGINAL, CHUNK);
        }
    }

    @Test
    void rejectsUnsentReferenceAndUnknownModelFields() {
        retrieval(DOCUMENT);
        HTTP.respond(200, valid("R5"));
        long forged = queue(212631, "猫咪偶尔打喷嚏");
        assertThat(worker.runOnce()).isTrue();
        assertRejectedAnswer(forged);
        HTTP.respond(200, valid("R1").replaceFirst("\\{", "{\"reasoning\":\"隐式推理夹具\","));
        long extra = queue(212632, "猫咪偶尔打喷嚏");
        assertThat(worker.runOnce()).isTrue();
        assertRejectedAnswer(extra);
    }

    @Test
    void rejectsDuplicateKeysAndTrailingModelDocuments() {
        retrieval(DOCUMENT);
        HTTP.respond(200, valid("R1").replaceFirst("\\{", "{\"riskLevel\":\"EMERGENCY\","));
        long duplicate = queue(212633, "猫咪偶尔打喷嚏");
        assertThat(worker.runOnce()).isTrue();
        assertInvalidJson(duplicate);
        HTTP.respond(200, valid("R1") + " {}");
        long trailing = queue(212634, "猫咪偶尔打喷嚏");
        assertThat(worker.runOnce()).isTrue();
        assertInvalidJson(trailing);
    }

    @Test
    void lateWorkerCannotWriteOverNewTokenAndGeneration() throws Exception {
        retrieval(DOCUMENT);
        var arrived = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        HTTP.hold(valid("R1"), arrived, release);
        long message = queue(212635, "猫咪偶尔打喷嚏");
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var work = executor.submit(worker::runOnce);
            try {
                assertThat(arrived.await(5, TimeUnit.SECONDS)).isTrue();
                jdbc.update("""
                    UPDATE ai_message SET generation_no=1,processing_token='replacement-token',version=version+1
                    WHERE id=? AND processing_status='PROCESSING'
                    """, message);
            } finally {
                release.countDown();
            }
            assertThat(work.get(5, TimeUnit.SECONDS)).isTrue();
        }
        assertThat(jdbc.queryForMap("SELECT generation_no,processing_token,processing_status FROM ai_message WHERE id=?", message))
            .containsEntry("generation_no", 1).containsEntry("processing_token", "replacement-token")
            .containsEntry("processing_status", "PROCESSING");
        assertNoReplyOrDecision(message);
    }

    @Test
    void rollsBackReplyAndDecisionWhenReferenceRelationshipFails() {
        retrieval(DOCUMENT + 500);
        HTTP.respond(200, valid("R1"));
        long message = queue(212636, "猫咪偶尔打喷嚏");
        assertThat(worker.runOnce()).isTrue();
        assertThat(jdbc.queryForMap("SELECT processing_status,error_code FROM ai_message WHERE id=?", message))
            .containsEntry("processing_status", "FAILED_UNKNOWN").containsEntry("error_code", "AI_RESULT_NOT_SAVED");
        assertThat(jdbc.queryForObject("SELECT status FROM ai_call_log WHERE user_message_id=?", String.class, message))
            .isEqualTo("FAILED_UNKNOWN");
        assertNoReplyOrDecision(message);
    }

    private void assertRejectedAnswer(long message) {
        assertThat(jdbc.queryForMap("SELECT source,CAST(answer_json AS CHAR) AS answer FROM ai_message WHERE reply_to_id=?", message))
            .containsEntry("source", "FALLBACK").satisfies(row -> assertThat(row.get("answer").toString()).doesNotContain("隐式推理夹具"));
        assertThat(jdbc.queryForObject("SELECT error_code FROM ai_call_log WHERE user_message_id=?", String.class, message))
            .isEqualTo("AI_ANSWER_INVALID");
        assertThat(jdbc.queryForObject("""
            SELECT COUNT(*) FROM ai_reference r JOIN ai_message m ON m.id=r.assistant_message_id WHERE m.reply_to_id=?
            """, Integer.class, message)).isZero();
    }

    private void assertInvalidJson(long message) {
        assertThat(jdbc.queryForMap("SELECT processing_status,error_code FROM ai_message WHERE id=?", message))
            .containsEntry("processing_status", "FAILED").containsEntry("error_code", "DEEPSEEK_INVALID_RESPONSE");
        assertNoReplyOrDecision(message);
    }

    private void assertNoReplyOrDecision(long message) {
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM ai_message WHERE reply_to_id=?", Integer.class, message)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM triage_event WHERE user_message_id=?", Integer.class, message)).isZero();
    }

    private void retrieval(long document) {
        var candidate = new Candidate(Long.toString(CHUNK), Long.toString(document), Long.toString(VERSION),
            "引用夹具标题", "CAT", "CARE", "引用来源夹具", SOURCE, null, ORIGINAL, 0.83);
        doReturn(new RagRetriever.Retrieval(RagRetriever.Status.FOUND, null, List.of(candidate)))
            .when(rag).retrieve(anyString(), anyString(), anyInt());
    }

    private long queue(long session, String content) {
        jdbc.update("INSERT INTO ai_session(id,user_id,pet_id,title,pet_snapshot_json) VALUES (?,?,?,'引用会话夹具',JSON_OBJECT('speciesCode','CAT'))",
            session, OWNER, PET);
        long message = session * 100;
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,source,processing_status,client_message_id,request_hash)
            VALUES (?,?,1,'USER',?,'USER','QUEUED',?,REPEAT('a',64))
            """, message, session, content, "m1206-queued-" + message);
        return message;
    }

    private String bearer(long user) {
        return "Bearer " + tokens.issue(user, user, 0, "MINI", List.of("USER"), Instant.now(), 1800).value();
    }

    private void actor(long user) {
        jdbc.update("INSERT INTO sys_user(id,username,display_name,status) VALUES (?,?,'引用主人夹具','ACTIVE')", user, "m1206-" + user);
        jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code='USER'", user, user);
        Instant now = Instant.now();
        jdbc.update("""
            INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,family_id,expires_at,last_seen_at,created_at)
            VALUES (?,?,'MINI',?,?,?,?,?)
            """, user, user, "%064d".formatted(user), "m1206-" + user,
            Timestamp.from(now.plusSeconds(3600)), Timestamp.from(now), Timestamp.from(now));
    }

    private static String valid(String ref) {
        return """
            {"riskLevel":"ROUTINE","riskReasons":["模型理由夹具"],"possibleCauses":[],"followupQuestions":["症状持续多久"],
             "careAdvice":[],"avoidActions":[],"appointmentRecommended":false,"referenceIds":["%s"]}
            """.formatted(ref);
    }
}
