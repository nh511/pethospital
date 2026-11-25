package com.pethospital;

import javax.sql.DataSource;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.identity.Rs256AccessTokenIssuer;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Map;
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
import org.springframework.test.web.servlet.MockMvc;

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = {"springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true"})
@AutoConfigureMockMvc
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M1208IT {
    private static final long OWNER = 212801;
    private static final long DOCTOR = 212802;
    private static final long OTHER_DOCTOR = 212803;
    private static final long PLAIN = 212804;
    private static final long AUDITOR = 212805;
    private static final long CONTEXT = 212806;
    private static final long PET = 212810;
    private static final long DOCTOR_PROFILE = 212811;
    private static final long SLOT = 212812;
    private static final long SESSION = 212820;
    private static final long USER_MESSAGE = 212821;
    private static final long ASSISTANT = 212822;
    private static final String PRIVATE_NAME = "SyntheticAuditOwner";
    private static final String PHONE = "138" + "00138000";
    private static final String SNAPSHOT = "知识下架前的历史片段夹具";
    private static final String STAFF = "/api/v1/staff/appointments/{id}/ai-session";
    private static final String ADMIN = "/api/v1/admin/ai/sessions";
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();

    @Autowired JdbcTemplate jdbc;
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired Rs256AccessTokenIssuer tokens;

    @DynamicPropertySource
    static void environment(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", MYSQL::jdbcUrl);
        registry.add("spring.datasource.username", MYSQL::username);
        registry.add("spring.datasource.password", MYSQL::password);
    }

    @BeforeAll
    void fixtures() throws Exception {
        actor(OWNER, PRIVATE_NAME, "MINI", "USER");
        actor(DOCTOR, "collab-doctor", "WEB", "DOCTOR");
        actor(OTHER_DOCTOR, "collab-other-doctor", "WEB", "DOCTOR");
        actor(PLAIN, "collab-plain", "WEB", "ADMIN");
        actor(AUDITOR, "collab-auditor", "WEB", "ADMIN");
        actor(CONTEXT, "collab-context", "WEB", "ADMIN");
        permissions();
        jdbc.update("""
            INSERT INTO pet(id,owner_user_id,name,species_code) VALUES (?,?, '协同宠物夹具','CAT'),
                (212813,?,'另一个宠物夹具','CAT')
            """, PET, OWNER, OWNER);
        jdbc.update("""
            INSERT INTO doctor_profile(id,user_id,doctor_name,status)
            VALUES (?,?,'协同医生夹具','ACTIVE'),(212814,?,'其他医生夹具','ACTIVE')
            """, DOCTOR_PROFILE, DOCTOR, OTHER_DOCTOR);
        jdbc.update("""
            INSERT INTO doctor_slot(id,doctor_id,slot_date,start_at,end_at,capacity,occupied_count,status)
            VALUES (?,?,'2026-10-01','2026-10-01 09:00:00','2026-10-01 10:00:00',8,4,'CLOSED')
            """, SLOT, DOCTOR_PROFILE);
        jdbc.update("""
            INSERT INTO ai_session(id,user_id,pet_id,title,pet_snapshot_json)
            VALUES (?,?,?,'主人标题夹具',JSON_OBJECT('speciesCode','CAT'))
            """, SESSION, OWNER, PET);
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,source,processing_status,client_message_id,request_hash)
            VALUES (?,?,1,'USER',?,'USER','COMPLETED','m1208-source-fixture',REPEAT('a',64))
            """, USER_MESSAGE, SESSION, "主人 " + PRIVATE_NAME + " 手机 " + PHONE + " 症状夹具");
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,reply_to_id,source,processing_status,risk_level,disclaimer)
            VALUES (?,?,2,'ASSISTANT','助手回复夹具',?,'FALLBACK','COMPLETED','UNKNOWN','AI 生成可能有误，请以线下诊断为主')
            """, ASSISTANT, SESSION, USER_MESSAGE);
        appointment(212830, PET, SESSION, "CONFIRMED", null);
        appointment(212831, PET, SESSION, "PENDING", null);
        appointment(212832, PET, null, "CONFIRMED", null);
        appointment(212833, 212813, SESSION, "CONFIRMED", null);
        appointment(212834, PET, SESSION, "COMPLETED", Instant.now().minusSeconds(31L * 86400));
        appointment(212835, PET, SESSION, "COMPLETED", Instant.now().minusSeconds(86400));
        seedReference();
        jdbc.update("""
            INSERT INTO ai_call_log(id,session_id,user_message_id,call_kind,business_ref,provider,model,provider_request_id,
                status,input_snapshot_json,prompt_tokens,completion_tokens,started_at,finished_at)
            VALUES (212844,?,?,'GENERATION','m1208-generation-fixture','DEEPSEEK','deepseek-flash','private-provider-id-fixture',
                'COMPLETED',CAST(? AS JSON),21,7,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))
            """, SESSION, USER_MESSAGE, json.writeValueAsString(Map.of("summaryThroughSeq", 0,
                "messages", List.of(Map.of("role", "user", "content", "模型输入夹具 " + PRIVATE_NAME + " " + PHONE,
                    "reasoning", "私有推理字段夹具")), "apiKey", "仅数据库夹具字段")));
    }

    @AfterAll
    static void cleanup(@Autowired DataSource dataSource) throws Exception {
        MYSQL.close(dataSource);
    }

    @Test
    void doctorCanReadOnlyRequestedAuthorizedAppointmentAndRetainsOfflineReference() throws Exception {
        String doctor = bearer(DOCTOR, "WEB", "DOCTOR");
        mvc.perform(get(STAFF, 212830).param("afterSeq", "1").param("limit", "1").header(HttpHeaders.AUTHORIZATION, doctor))
            .andExpect(status().isOk()).andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
            .andExpect(jsonPath("$.data.session.sessionId").value(Long.toString(SESSION)))
            .andExpect(jsonPath("$.data.messages.items.length()").value(1))
            .andExpect(jsonPath("$.data.messages.items[0].content").value("助手回复夹具"))
            .andExpect(jsonPath("$.data.references[0].reference.content").value(SNAPSHOT))
            .andExpect(jsonPath("$.data.calls").doesNotExist());
        for (long appointment : List.of(212831L, 212832L, 212833L, 212834L)) {
            mvc.perform(get(STAFF, appointment).header(HttpHeaders.AUTHORIZATION, doctor)).andExpect(status().isNotFound());
        }
        mvc.perform(get(STAFF, 212835).header(HttpHeaders.AUTHORIZATION, doctor)).andExpect(status().isOk());
        mvc.perform(get(STAFF, 212830).header(HttpHeaders.AUTHORIZATION, bearer(OTHER_DOCTOR, "WEB", "DOCTOR")))
            .andExpect(status().isNotFound());
        mvc.perform(get(STAFF, 212830).header(HttpHeaders.AUTHORIZATION, bearer(OWNER, "MINI", "USER")))
            .andExpect(status().isForbidden());
        assertThat(countAudit(DOCTOR, "DOCTOR_AI_SESSION_READ")).isEqualTo(2);
        assertThat(countAudit(OTHER_DOCTOR, "DOCTOR_AI_SESSION_READ")).isZero();
    }

    @Test
    void ordinaryAdminDeniedAndAuditPermissionShowsOnlyRedactedDefaultDetail() throws Exception {
        String plain = bearer(PLAIN, "WEB", "ADMIN");
        mvc.perform(get(ADMIN).header(HttpHeaders.AUTHORIZATION, plain)).andExpect(status().isForbidden());
        mvc.perform(get(ADMIN + "/{id}", SESSION).header(HttpHeaders.AUTHORIZATION, plain)).andExpect(status().isForbidden());
        String auditor = bearer(AUDITOR, "WEB", "ADMIN");
        mvc.perform(get(ADMIN).param("pageSize", "1").header(HttpHeaders.AUTHORIZATION, auditor))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.items[0].sessionId").value(Long.toString(SESSION)))
            .andExpect(jsonPath("$.data.items[0].title").doesNotExist());
        var response = mvc.perform(get(ADMIN + "/{id}", SESSION).header(HttpHeaders.AUTHORIZATION, auditor))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.calls[0].promptTokens").value(21))
            .andExpect(jsonPath("$.data.calls[0].inputSnapshot").doesNotExist())
            .andExpect(jsonPath("$.data.transcript.references[0].reference.content").value(SNAPSHOT)).andReturn();
        assertThat(response.getResponse().getContentAsString()).contains("[IDENTITY_REDACTED]", "[PHONE_REDACTED]")
            .doesNotContain(PRIVATE_NAME, PHONE, "模型输入夹具", "private-provider-id-fixture");
        mvc.perform(get(ADMIN + "/{id}", SESSION).param("includeContext", "true").header(HttpHeaders.AUTHORIZATION, auditor))
            .andExpect(status().isForbidden());
        assertThat(countAudit(AUDITOR, "ADMIN_AI_SESSION_LIST")).isOne();
        assertThat(countAudit(AUDITOR, "ADMIN_AI_SESSION_READ")).isOne();
        assertThat(countAudit(AUDITOR, "ADMIN_AI_SESSION_CONTEXT_READ")).isZero();
    }

    @Test
    void dualPermissionReturnsAllowlistedAndResanitizedContextWithAudit() throws Exception {
        String admin = bearer(CONTEXT, "WEB", "ADMIN");
        var result = mvc.perform(get(ADMIN + "/{id}", SESSION).param("includeContext", "true")
            .header(HttpHeaders.AUTHORIZATION, admin)).andExpect(status().isOk())
            .andExpect(jsonPath("$.data.calls[0].inputSnapshot.summaryThroughSeq").value(0))
            .andExpect(jsonPath("$.data.calls[0].inputSnapshot.messages[0].role").value("user")).andReturn();
        assertThat(result.getResponse().getContentAsString()).contains("模型输入夹具", "[IDENTITY_REDACTED]", "[PHONE_REDACTED]")
            .doesNotContain(PRIVATE_NAME, PHONE, "仅数据库夹具字段", "私有推理字段夹具", "private-provider-id-fixture");
        assertThat(countAudit(CONTEXT, "ADMIN_AI_SESSION_CONTEXT_READ")).isOne();
        assertThat(jdbc.queryForObject("""
            SELECT CAST(after_json AS CHAR) FROM audit_log WHERE actor_user_id=? AND action='ADMIN_AI_SESSION_CONTEXT_READ'
            """, String.class, CONTEXT)).contains("includeContext").doesNotContain("模型输入夹具", PRIVATE_NAME);
        mvc.perform(get(ADMIN + "/{id}", 999999).header(HttpHeaders.AUTHORIZATION, admin)).andExpect(status().isNotFound());
    }

    private void appointment(long id, long pet, Long session, String state, Instant completed) {
        jdbc.update("""
            INSERT INTO appointment(id,appointment_no,user_id,pet_id,doctor_id,slot_id,scheduled_start_at,scheduled_end_at,
                initial_start_at,status,chief_complaint,confirm_deadline_at,completed_at,ai_session_id,idempotency_key,request_hash)
            VALUES (?,?,?,?,?,?,'2026-10-01 09:00:00','2026-10-01 10:00:00','2026-10-01 09:00:00',?,
                '协同夹具主诉','2026-10-01 08:00:00',?,?,?,REPEAT('a',64))
            """, id, "M1208-" + id, OWNER, pet, DOCTOR_PROFILE, SLOT, state,
            completed == null ? null : Timestamp.from(completed), session, "m1208-appointment-" + id);
    }

    private void seedReference() {
        jdbc.update("""
            INSERT INTO knowledge_document(id,title,species_code,category_code,status,creator_user_id)
            VALUES (212840,'新标题','CAT','CARE','OFFLINE',?)
            """, OWNER);
        jdbc.update("""
            INSERT INTO knowledge_version(id,document_id,version_no,content,source_title,source_url,content_hash)
            VALUES (212841,212840,1,'新正文','新来源','https://example.org/updated',REPEAT('a',64))
            """);
        jdbc.update("""
            INSERT INTO knowledge_chunk(id,knowledge_version_id,ordinal,content,content_hash,token_estimate,splitter_version)
            VALUES (212842,212841,0,'新正文',REPEAT('a',64),12,'fixture-split-v1')
            """);
        jdbc.update("""
            INSERT INTO ai_reference(id,assistant_message_id,document_id,knowledge_version_id,chunk_id,rank_no,score,title_snapshot,
                source_snapshot,content_snapshot,embedding_profile)
            VALUES (212843,?,212840,212841,212842,1,0.81,'原始标题','https://example.org/original',?,'fixture')
            """, ASSISTANT, SNAPSHOT);
    }

    private void permissions() {
        jdbc.update("""
            INSERT INTO sys_role(id,code,name,status)
            VALUES (212850,'M1208_AUDIT','问诊审计夹具','ACTIVE'),(212851,'M1208_CONTEXT','调用权限夹具','ACTIVE')
            """);
        jdbc.update("""
            INSERT INTO sys_menu(id,name,kind,permission_code,sort_no,status)
            VALUES (212852,'问诊审计','BUTTON','ai-consult:audit',1,'ACTIVE'),
                (212853,'调用记录','BUTTON','ai:call-logs:read',2,'ACTIVE')
            """);
        jdbc.update("INSERT INTO sys_role_menu(id,role_id,menu_id) VALUES (212854,212850,212852),(212855,212851,212853)");
        jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) VALUES (212856,?,212850),(212857,?,212850),(212858,?,212851)",
            AUDITOR, CONTEXT, CONTEXT);
    }

    private int countAudit(long user, String action) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM audit_log WHERE actor_user_id=? AND action=?", Integer.class, user, action);
    }

    private String bearer(long user, String audience, String role) {
        return "Bearer " + tokens.issue(user, user, 0, audience, List.of(role), Instant.now(), 1800).value();
    }

    private void actor(long user, String username, String audience, String role) {
        jdbc.update("INSERT INTO sys_user(id,username,display_name,status) VALUES (?,?,'协同用户夹具','ACTIVE')", user, username);
        jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code=?", user, user, role);
        Instant now = Instant.now();
        jdbc.update("""
            INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,family_id,expires_at,last_seen_at,created_at)
            VALUES (?,?,?,?,?,?,?,?)
            """, user, user, audience, "%064d".formatted(user), "m1208-" + user,
            Timestamp.from(now.plusSeconds(3600)), Timestamp.from(now), Timestamp.from(now));
    }
}
