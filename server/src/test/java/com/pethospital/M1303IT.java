package com.pethospital;

import javax.sql.DataSource;

import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.pethospital.identity.Rs256AccessTokenIssuer;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.List;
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
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = {"springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true"})
@AutoConfigureMockMvc
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M1303IT {
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();
    private static final long OWNER = 133101;
    private static final long ADMIN = 133102;
    private static final long OPS = 133103;
    private static final long DOCTOR = 133110;
    private static final long PET = 133120;
    private static final LocalDateTime FROM = LocalDateTime.now(ZoneOffset.UTC).truncatedTo(ChronoUnit.SECONDS).minusDays(14);
    private static final LocalDateTime TO = FROM.plusDays(15);

    @Autowired JdbcTemplate jdbc;
    @Autowired MockMvc mvc;
    @Autowired Rs256AccessTokenIssuer tokens;

    @DynamicPropertySource
    static void databaseProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", MYSQL::jdbcUrl);
        registry.add("spring.datasource.username", MYSQL::username);
        registry.add("spring.datasource.password", MYSQL::password);
    }

    @BeforeAll
    void fixtures() {
        actor(OWNER, "MINI", "USER");
        actor(ADMIN, "WEB", "ADMIN");
        actor(OPS, "WEB", "ADMIN");
        actor(133104, "WEB", "DOCTOR");
        jdbc.update("INSERT INTO sys_role(id,code,name,status) VALUES (133105,'REPORT_OPS','报表运维','ACTIVE')");
        jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) VALUES (133106,?,133105)", OPS);
        jdbc.update("""
            INSERT INTO sys_menu(id,name,kind,permission_code,status)
            VALUES (133107,'模型日志权限','BUTTON','ai:call-logs:read','ACTIVE')
            """);
        jdbc.update("INSERT INTO sys_role_menu(id,role_id,menu_id) VALUES (133108,133105,133107)");
        jdbc.update("INSERT INTO doctor_profile(id,user_id,doctor_name,status) VALUES (?,133104,'统计医生','ACTIVE')", DOCTOR);
        jdbc.update("INSERT INTO pet(id,owner_user_id,name,species_code) VALUES (?,?,'报表宠物','CAT')", PET, OWNER);

        session(133201, FROM);
        session(133202, FROM.plusDays(1));
        session(133203, FROM.plusDays(2));
        session(133204, FROM.plusDays(13));
        session(133205, FROM.minusSeconds(1));
        session(133206, TO);
        appointment(133301, 133201L, FROM.plusHours(1));
        appointment(133302, 133201L, FROM.plusHours(2));
        appointment(133303, 133202L, FROM.plusDays(8));
        appointment(133304, 133203L, FROM.plusDays(2).minusSeconds(1));
        appointment(133305, null, FROM.plusDays(3));
        appointment(133306, 133204L, FROM.plusDays(13).plusHours(1));
        appointment(133307, 133205L, FROM.plusHours(3));

        turn(133401, 133201, 1, "COMPLETED", "EMERGENCY", FROM);
        turn(133403, 133201, 3, "COMPLETED", "ROUTINE", FROM.plusHours(2));
        turn(133405, 133202, 1, "FAILED_UNKNOWN", null, FROM.plusDays(1));
        turn(133407, 133204, 1, "QUEUED", null, FROM.plusDays(13));
        turn(133409, 133205, 1, "COMPLETED", "EMERGENCY", FROM.minusSeconds(1));
        turn(133411, 133206, 1, "COMPLETED", "EMERGENCY", TO);
        jdbc.update("""
            INSERT INTO triage_rule(id,rule_code,revision_no,species_code,title,predicate_json,risk_level,
                fixed_advice,source_url,creator_user_id)
            VALUES (133420,'REPORT_RULE',1,'CAT','报表规则',JSON_OBJECT(),'EMERGENCY','测试提示','https://example.test/rule',?)
            """, ADMIN);
        jdbc.update("""
            INSERT INTO triage_event(id,user_message_id,source,rule_id,symptom_codes_json,evidence_json,
                risk_level,final_risk_level,decision_json)
            VALUES (133421,133401,'RULE',133420,JSON_ARRAY(),JSON_ARRAY(),'EMERGENCY','EMERGENCY',JSON_OBJECT()),
                   (133422,133401,'RULE',133420,JSON_ARRAY(),JSON_ARRAY(),'EMERGENCY','EMERGENCY',JSON_OBJECT()),
                   (133423,133405,'RULE',133420,JSON_ARRAY(),JSON_ARRAY(),'EMERGENCY','EMERGENCY',JSON_OBJECT())
            """);

        call(133501, "DEEPSEEK", "test-model", "GENERATION", "COMPLETED", 10L, 20, 5, 0, FROM);
        call(133502, "DEEPSEEK", "test-model", "GENERATION", "FAILED", 100L, null, null, null, FROM.plusHours(1));
        call(133503, "DEEPSEEK", "test-model", "GENERATION", "COMPLETED", 30L, 30, 7, null, FROM.plusHours(2));
        call(133504, "DEEPSEEK", "test-model", "GENERATION", "FAILED_UNKNOWN", null, null, null, null, FROM.plusHours(3));
        call(133505, "DEEPSEEK", "test-model", "SUMMARY", "FAILED_UNKNOWN", null, null, null, null, FROM.plusHours(1));
        call(133506, "DEEPSEEK", "test-model", "GENERATION", "CALLING", null, null, null, null, null);
        call(133507, "DEEPSEEK", "test-model", "GENERATION", "COMPLETED", 900L, 900, 900, 900, TO);
        call(133508, "LOCAL", "test-model", "EMBEDDING", "COMPLETED", 20L, null, null, null, FROM.plusHours(2));
    }

    @AfterAll
    static void stopMysql(@Autowired DataSource dataSource) throws Exception {
        MYSQL.close(dataSource);
    }

    @Test
    void riskUsesFinalCompletedTurnsAndConversionUsesMatureSessionsOnce() throws Exception {
        mvc.perform(report("/ai", ADMIN, "WEB", "ADMIN", FROM, TO))
            .andExpect(status().isOk())
            .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
            .andExpect(jsonPath("$.data.usage.sessions.value").value(3))
            .andExpect(jsonPath("$.data.usage.owners.value").value(1))
            .andExpect(jsonPath("$.data.usage.turns.value").value(4))
            .andExpect(jsonPath("$.data.usage.completedTurns.value").value(2))
            .andExpect(jsonPath("$.data.emergencyRate.numerator").value(1))
            .andExpect(jsonPath("$.data.emergencyRate.denominator").value(2))
            .andExpect(jsonPath("$.data.emergencyRate.value").value(0.5))
            .andExpect(jsonPath("$.data.sevenDayAppointmentConversion.numerator").value(1))
            .andExpect(jsonPath("$.data.sevenDayAppointmentConversion.denominator").value(3));

        mvc.perform(report("/ai", ADMIN, "WEB", "ADMIN", FROM.plusDays(12), TO))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.emergencyRate.denominator").value(0))
            .andExpect(jsonPath("$.data.emergencyRate.value").value(nullValue()))
            .andExpect(jsonPath("$.data.sevenDayAppointmentConversion.denominator").value(0))
            .andExpect(jsonPath("$.data.sevenDayAppointmentConversion.value").value(nullValue()));
    }

    @Test
    void modelUsageAggregatesTerminalCallsAndPreservesUnobservedUsage() throws Exception {
        mvc.perform(report("/model-usage", OPS, "WEB", "ADMIN", FROM, TO))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.items.length()").value(3))
            .andExpect(jsonPath("$.data.items[0].callKind").value("GENERATION"))
            .andExpect(jsonPath("$.data.items[0].successRate.numerator").isNumber())
            .andExpect(jsonPath("$.data.items[0].successRate.denominator").isNumber())
            .andExpect(jsonPath("$.data.items[0].latencySamples").isNumber())
            .andExpect(jsonPath("$.data.items[0].p50LatencyMilliseconds").isNumber())
            .andExpect(jsonPath("$.data.items[0].p95LatencyMilliseconds").isNumber())
            .andExpect(jsonPath("$.data.items[0].promptTokens.total").isNumber())
            .andExpect(jsonPath("$.data.items[0].promptTokens.knownCalls").isNumber())
            .andExpect(jsonPath("$.data.items[0].successRate.numerator").value(2))
            .andExpect(jsonPath("$.data.items[0].successRate.denominator").value(4))
            .andExpect(jsonPath("$.data.items[0].latencySamples").value(3))
            .andExpect(jsonPath("$.data.items[0].p50LatencyMilliseconds").value(30))
            .andExpect(jsonPath("$.data.items[0].p95LatencyMilliseconds").value(100))
            .andExpect(jsonPath("$.data.items[0].promptTokens.total").value(50))
            .andExpect(jsonPath("$.data.items[0].promptTokens.knownCalls").value(2))
            .andExpect(jsonPath("$.data.items[0].completionTokens.total").value(12))
            .andExpect(jsonPath("$.data.items[0].cachedTokens.total").value(0))
            .andExpect(jsonPath("$.data.items[0].cachedTokens.knownCalls").value(1))
            .andExpect(jsonPath("$.data.items[1].callKind").value("SUMMARY"))
            .andExpect(jsonPath("$.data.items[1].successRate.value").value(0))
            .andExpect(jsonPath("$.data.items[1].p50LatencyMilliseconds").value(nullValue()))
            .andExpect(jsonPath("$.data.items[1].promptTokens.total").value(nullValue()))
            .andExpect(jsonPath("$.data.items[1].promptTokens.knownCalls").value(0))
            .andExpect(jsonPath("$.data.items[2].provider").value("LOCAL"))
            .andExpect(jsonPath("$.data.items[2].callKind").value("EMBEDDING"))
            .andExpect(jsonPath("$.data.items[2].cachedTokens.total").value(nullValue()));
    }

    @Test
    void reportPermissionsSeparateHospitalOverviewFromModelOperations() throws Exception {
        mvc.perform(report("/ai", OWNER, "MINI", "USER", FROM, TO)).andExpect(status().isForbidden());
        mvc.perform(report("/ai", 133104, "WEB", "DOCTOR", FROM, TO)).andExpect(status().isForbidden());
        mvc.perform(report("/model-usage", ADMIN, "WEB", "ADMIN", FROM, TO)).andExpect(status().isForbidden());
        mvc.perform(get("/api/v1/admin/reports/model-usage")).andExpect(status().isUnauthorized());
        mvc.perform(report("/model-usage", OPS, "WEB", "ADMIN", FROM, FROM.minusDays(1)))
            .andExpect(status().isBadRequest());
    }

    private MockHttpServletRequestBuilder report(String path, long user, String client, String role,
        LocalDateTime from, LocalDateTime to) {
        String token = tokens.issue(user, user, 0, client, List.of(role), Instant.now(), 1800).value();
        return get("/api/v1/admin/reports" + path).header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
            .param("from", from.atOffset(ZoneOffset.UTC).toString()).param("to", to.atOffset(ZoneOffset.UTC).toString());
    }

    private void actor(long user, String client, String role) {
        jdbc.update("INSERT INTO sys_user(id,username,display_name,status) VALUES (?,?,'报表测试账号','ACTIVE')",
            user, "m1303-" + user);
        jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code=?", user, user, role);
        Instant now = Instant.now();
        jdbc.update("""
            INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,family_id,expires_at,last_seen_at,created_at)
            VALUES (?,?,?,?,?,?,?,?)
            """, user, user, client, "%064d".formatted(user), "m1303-" + user,
            Timestamp.from(now.plusSeconds(3600)), Timestamp.from(now), Timestamp.from(now));
    }

    private void session(long id, LocalDateTime created) {
        jdbc.update("""
            INSERT INTO ai_session(id,user_id,pet_id,title,pet_snapshot_json,created_at)
            VALUES (?,?,?,'测试会话',JSON_OBJECT(),?)
            """, id, OWNER, PET, created);
    }

    private void appointment(long id, Long session, LocalDateTime created) {
        long slot = id + 1000;
        LocalDateTime start = TO.plusHours(id - 133300);
        LocalDateTime end = start.plusMinutes(30);
        jdbc.update("""
            INSERT INTO doctor_slot(id,doctor_id,slot_date,start_at,end_at,capacity,occupied_count,status)
            VALUES (?,?,?,?,?,1,1,'OPEN')
            """, slot, DOCTOR, start.toLocalDate(), start, end);
        jdbc.update("""
            INSERT INTO appointment(id,appointment_no,user_id,pet_id,doctor_id,slot_id,scheduled_start_at,
                scheduled_end_at,initial_start_at,status,chief_complaint,confirm_deadline_at,ai_session_id,
                idempotency_key,request_hash,created_at)
            VALUES (?,?,?,?,?,?,?,?,?,'PENDING','转化夹具',?,?,?,REPEAT('a',64),?)
            """, id, "M1303-" + id, OWNER, PET, DOCTOR, slot, start, end, start, start, session, "m1303-" + id, created);
    }

    private void turn(long id, long session, int seq, String state, String risk, LocalDateTime created) {
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,source,processing_status,client_message_id,request_hash,created_at)
            VALUES (?,?,?,'USER','问诊夹具','USER',?,?,REPEAT('a',64),?)
            """, id, session, seq, state, "turn-" + id, created);
        if (risk != null) {
            jdbc.update("""
                INSERT INTO ai_message(id,session_id,seq_no,role,content,reply_to_id,source,processing_status,risk_level,disclaimer,created_at)
                VALUES (?,?,?,'ASSISTANT','回复夹具',?,'RULE','COMPLETED',?,'AI 生成可能有误，请以线下诊断为主',?)
                """, id + 1, session, seq + 1, id, risk, created);
        }
    }

    private void call(long id, String provider, String model, String kind, String state, Long latency,
        Integer prompt, Integer completion, Integer cached, LocalDateTime finished) {
        LocalDateTime started = finished == null ? FROM : finished.minusSeconds(1);
        jdbc.update("""
            INSERT INTO ai_call_log(id,call_kind,business_ref,provider,model,status,prompt_tokens,completion_tokens,
                cached_tokens,latency_ms,started_at,finished_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
            """, id, kind, "M1303-" + id, provider, model, state, prompt, completion, cached, latency, started, finished);
    }
}
