package com.pethospital.reporting;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.identity.Rs256AccessTokenIssuer;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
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
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = {"springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true"})
@AutoConfigureMockMvc
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M1305IT {
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();
    private static final String FROM = "2026-10-08T00:00:00+08:00";
    private static final String TO = "2026-10-15T00:00:00+08:00";
    private static final String ADMIN_PREFIX = "/api/v1/admin/reports/";
    private static final String WORKLOAD = "/api/v1/staff/reports/workload";
    private static final List<String> ADMIN_REPORTS = List.of("overview", "appointments", "doctors", "ai",
        "model-usage", "pets", "content");
    private static final int FIXTURE_COUNT = 512;
    private static final String NUMBERS = """
        WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<512)
        """;
    private static final String PRIVATE_TEXT = "m1305-private-fixture";
    private static final int SAMPLES = 20;
    private static final long P95_LIMIT_MILLIS = 1000;
    private static final long DOCTOR_A = 135101;
    private static final long DOCTOR_B = 135102;

    @Autowired JdbcTemplate jdbc;
    @Autowired MockMvc mvc;
    @Autowired Rs256AccessTokenIssuer tokens;
    @Autowired ObjectMapper json;

    private enum Actor {
        OWNER(135001, "MINI", "USER"),
        ADMIN(135002, "WEB", "ADMIN"),
        OPS(135003, "WEB", "ADMIN"),
        DOCTOR_A(135004, "WEB", "DOCTOR"),
        DOCTOR_B(135005, "WEB", "DOCTOR");

        final long id;
        final String client;
        final String role;

        Actor(long id, String client, String role) {
            this.id = id;
            this.client = client;
            this.role = role;
        }
    }

    @DynamicPropertySource
    static void databaseProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", MYSQL::jdbcUrl);
        registry.add("spring.datasource.username", MYSQL::username);
        registry.add("spring.datasource.password", MYSQL::password);
    }

    @BeforeAll
    void fixtures() {
        for (Actor actor : Actor.values()) {
            jdbc.update("INSERT INTO sys_user(id,username,display_name,status) VALUES (?,?,?,'ACTIVE')",
                actor.id, "m1305-" + actor.id, PRIVATE_TEXT);
            jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code=?",
                actor.id, actor.id, actor.role);
            Instant now = Instant.now();
            jdbc.update("""
                INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,family_id,expires_at,last_seen_at,created_at)
                VALUES (?,?,?,?,?,?,?,?)
                """, actor.id, actor.id, actor.client, "%064d".formatted(actor.id), "m1305-" + actor.id,
                Timestamp.from(now.plusSeconds(3600)), Timestamp.from(now), Timestamp.from(now));
        }
        jdbc.update("INSERT INTO sys_role(id,code,name,status) VALUES (135010,'REPORT_BENCH_OPS','模型报表运维','ACTIVE')");
        jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) VALUES (135011,?,135010)", Actor.OPS.id);
        jdbc.update("""
            INSERT INTO sys_menu(id,name,kind,permission_code,status)
            VALUES (135012,'模型日志权限','BUTTON','ai:call-logs:read','ACTIVE')
            """);
        jdbc.update("INSERT INTO sys_role_menu(id,role_id,menu_id) VALUES (135013,135010,135012)");
        jdbc.update("""
            INSERT INTO doctor_profile(id,user_id,doctor_name,status)
            VALUES (?,?,'基线医生甲','ACTIVE'),(?,?,'基线医生乙','ACTIVE')
            """, DOCTOR_A, Actor.DOCTOR_A.id, DOCTOR_B, Actor.DOCTOR_B.id);
        jdbc.update("""
            INSERT INTO pet(id,owner_user_id,name,species_code,birth_date,created_at)
            """ + NUMBERS + """
            SELECT 136000+n,?,?,IF(MOD(n,2)=0,'CAT','DOG'),IF(MOD(n,4)=0,NULL,'2024-01-01'),
                DATE_ADD('2026-10-01 00:00:00',INTERVAL n HOUR) FROM numbers
            """, Actor.OWNER.id, PRIVATE_TEXT);
        appointments();
        aiHistory();
        guideHistory();
    }

    @AfterAll
    static void stopMysql() {
        MYSQL.close();
    }

    @Test
    void eightEndpointsEnforceRoleAndRespondWithoutPrivateDetails() throws Exception {
        for (String name : ADMIN_REPORTS) {
            String path = ADMIN_PREFIX + name;
            Actor reader = name.equals("model-usage") ? Actor.OPS : Actor.ADMIN;
            String response = mvc.perform(report(path, bearer(reader)))
                .andExpect(status().isOk()).andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
                .andExpect(jsonPath("$.data").exists()).andReturn().getResponse().getContentAsString();
            assertThat(response).doesNotContain(PRIVATE_TEXT, "chiefComplaint", "ownerUserId", "inputSnapshot");
            mvc.perform(report(path, bearer(Actor.DOCTOR_A))).andExpect(status().isForbidden());
            mvc.perform(report(path, bearer(Actor.OWNER))).andExpect(status().isForbidden());
        }
        mvc.perform(report(ADMIN_PREFIX + "model-usage", bearer(Actor.ADMIN))).andExpect(status().isForbidden());
        mvc.perform(report(WORKLOAD, bearer(Actor.ADMIN))).andExpect(status().isForbidden());
        mvc.perform(report(WORKLOAD, bearer(Actor.OWNER))).andExpect(status().isForbidden());

        String doctorA = bearer(Actor.DOCTOR_A);
        String own = mvc.perform(report(WORKLOAD, doctorA))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.doctorId").value(Long.toString(DOCTOR_A)))
            .andExpect(jsonPath("$.data.completed.value").value(84))
            .andExpect(jsonPath("$.data.currentPending.value").value(1))
            .andExpect(jsonPath("$.data.doctorName").doesNotExist())
            .andReturn().getResponse().getContentAsString();
        assertThat(own).doesNotContain(PRIVATE_TEXT, "基线医生乙");
        mvc.perform(report(WORKLOAD, bearer(Actor.DOCTOR_B)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.doctorId").value(Long.toString(DOCTOR_B)))
            .andExpect(jsonPath("$.data.completed.value").value(84))
            .andExpect(jsonPath("$.data.currentPending.value").value(2));
        mvc.perform(report(WORKLOAD, doctorA).param("doctorId", Long.toString(DOCTOR_B)))
            .andExpect(status().isBadRequest());
    }

    @Test
    void capturesMysqlPlansAndMeasuresEightReportResponses() throws Exception {
        var statistics = jdbc.queryForList("ANALYZE TABLE guide_view_event,triage_event,ai_message");
        assertThat(statistics).hasSize(3).allSatisfy(row -> assertThat(row.get("Msg_text")).isEqualTo("OK"));
        var database = new NamedParameterJdbcTemplate(jdbc);
        ReportRange day = ReportRange.parse(FROM, "2026-10-09T00:00:00+08:00", "DAY");
        var params = ReportQuerySupport.utcWindow(day).addValue("firstDay", LocalDate.of(2026, 10, 8))
            .addValue("lastDay", LocalDate.of(2026, 10, 8)).addValue("limit", 20);
        var guidePlan = database.queryForList("EXPLAIN " + DistributionReportService.DAILY_GUIDE_VIEWS_SQL, params);
        var symptomPlan = database.queryForList("EXPLAIN " + DistributionReportService.SYMPTOM_COUNTS_SQL, params);
        assertThat(guidePlan).anySatisfy(step -> {
            assertThat(step.get("table")).isEqualTo("v");
            assertThat(step.get("key")).isEqualTo("ix_guide_view_date_guide");
        });
        assertThat(symptomPlan).anySatisfy(step -> {
            assertThat(step.get("table")).isEqualTo("e");
            assertThat(String.valueOf(step.get("possible_keys"))).contains("ix_triage_event_message_generation");
        });

        Map<String, Timing> timings = new LinkedHashMap<>();
        for (String name : ADMIN_REPORTS) {
            Actor actor = name.equals("model-usage") ? Actor.OPS : Actor.ADMIN;
            timings.put(name, time(ADMIN_PREFIX + name, bearer(actor)));
        }
        timings.put("workload", time(WORKLOAD, bearer(Actor.DOCTOR_A)));
        assertThat(timings).hasSize(8);

        var tableCounts = new LinkedHashMap<String, Integer>();
        for (String table : List.of("pet", "appointment", "ai_session", "ai_message", "triage_event", "ai_call_log",
            "health_guide", "guide_view_event")) {
            tableCounts.put(table, jdbc.queryForObject("SELECT COUNT(*) FROM " + table, Integer.class));
        }
        assertThat(tableCounts).containsEntry("appointment", FIXTURE_COUNT).containsEntry("guide_view_event", FIXTURE_COUNT);
        Path evidence = Path.of("target", "report-contract", "M1305.json");
        Files.createDirectories(evidence.getParent());
        json.writerWithDefaultPrettyPrinter().writeValue(evidence.toFile(), Map.of(
            "databaseVersion", jdbc.queryForObject("SELECT VERSION()", String.class), "rows", tableCounts,
            "samplesPerEndpoint", SAMPLES, "warmupsPerEndpoint", 3, "p95LimitMillis", P95_LIMIT_MILLIS,
            "from", FROM, "to", TO, "responses", timings, "dailyGuidePlan", guidePlan, "symptomPlan", symptomPlan));
        assertThat(timings.entrySet()).allSatisfy(entry -> assertThat(entry.getValue().p95Micros())
            .as("local p95 %s in microseconds", entry.getKey()).isLessThan(TimeUnit.MILLISECONDS.toMicros(P95_LIMIT_MILLIS)));
    }

    private record Timing(long p50Micros, long p95Micros, long maxMicros) { }

    private Timing time(String path, String bearer) throws Exception {
        for (int i = 0; i < 3; i++) {
            mvc.perform(report(path, bearer)).andExpect(status().isOk());
        }
        long[] micros = new long[SAMPLES];
        for (int i = 0; i < micros.length; i++) {
            long started = System.nanoTime();
            mvc.perform(report(path, bearer)).andExpect(status().isOk());
            micros[i] = TimeUnit.NANOSECONDS.toMicros(System.nanoTime() - started);
        }
        Arrays.sort(micros);
        return new Timing(micros[(SAMPLES / 2) - 1], micros[(int) Math.ceil(SAMPLES * 0.95) - 1], micros[SAMPLES - 1]);
    }

    private MockHttpServletRequestBuilder report(String path, String token) {
        return get(path).header(HttpHeaders.AUTHORIZATION, token).param("from", FROM).param("to", TO);
    }

    private String bearer(Actor actor) {
        return "Bearer " + tokens.issue(actor.id, actor.id, 0, actor.client, List.of(actor.role), Instant.now(), 1800).value();
    }

    private void appointments() {
        jdbc.update("""
            INSERT INTO doctor_slot(id,doctor_id,slot_date,start_at,end_at,capacity,occupied_count,status)
            """ + NUMBERS + """
            SELECT 137000+n,doctor_id,DATE(start_at),start_at,DATE_ADD(start_at,INTERVAL 30 MINUTE),1,1,'OPEN'
            FROM (
                SELECT n,IF(n=1 OR (n>3 AND MOD(n,2)=0),?,?) AS doctor_id,
                    IF(n<=3,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL n DAY),
                        DATE_ADD('2026-10-01 00:00:00',INTERVAL n HOUR)) AS start_at
                FROM numbers
            ) schedule
            """, DOCTOR_A, DOCTOR_B);
        jdbc.update("""
            INSERT INTO appointment(id,appointment_no,user_id,pet_id,doctor_id,slot_id,scheduled_start_at,scheduled_end_at,
                initial_start_at,status,chief_complaint,confirm_deadline_at,confirmed_at,completed_at,
                idempotency_key,request_hash,created_at)
            SELECT s.id+1000,CONCAT('M1305-',s.id),?,s.id-1000,s.doctor_id,s.id,s.start_at,s.end_at,s.start_at,
                IF(s.id<=137003,'PENDING','COMPLETED'),?,DATE_SUB(s.start_at,INTERVAL 1 HOUR),
                IF(s.id<=137003,NULL,DATE_SUB(s.start_at,INTERVAL 90 MINUTE)),IF(s.id<=137003,NULL,s.end_at),
                CONCAT('m1305-',s.id),REPEAT('a',64),DATE_SUB(s.start_at,INTERVAL 2 HOUR)
            FROM doctor_slot s
            """, Actor.OWNER.id, PRIVATE_TEXT);
    }

    private void aiHistory() {
        jdbc.update("""
            INSERT INTO ai_session(id,user_id,pet_id,title,pet_snapshot_json,created_at)
            """ + NUMBERS + """
            SELECT 139000+n,?,136000+n,?,JSON_OBJECT(),DATE_ADD('2026-10-01 00:00:00',INTERVAL n HOUR) FROM numbers
            """, Actor.OWNER.id, PRIVATE_TEXT);
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,source,processing_status,client_message_id,request_hash,created_at)
            SELECT id+1000,id,1,'USER',?,'USER','COMPLETED','first',REPEAT('a',64),created_at FROM ai_session
            """, PRIVATE_TEXT);
        jdbc.update("""
            INSERT INTO triage_event(id,user_message_id,source,symptom_codes_json,evidence_json,risk_level,final_risk_level,
                decision_json,created_at)
            SELECT id+1000,id,'MODEL',JSON_ARRAY('COUGH','COUGH'),JSON_ARRAY(),'ROUTINE','ROUTINE',JSON_OBJECT(),created_at
            FROM ai_message
            """);
        jdbc.update("""
            INSERT INTO ai_call_log(id,session_id,user_message_id,call_kind,business_ref,provider,model,status,
                input_snapshot_json,prompt_tokens,completion_tokens,latency_ms,started_at,finished_at)
            SELECT id+2000,session_id,id,'GENERATION',CONCAT('m1305-',id),'FIXTURE','bench',
                IF(MOD(id,8)=0,'FAILED_UNKNOWN','COMPLETED'),JSON_OBJECT('private',?),
                IF(MOD(id,8)=0,NULL,30),IF(MOD(id,8)=0,NULL,8),40+MOD(id,120),
                created_at,DATE_ADD(created_at,INTERVAL 1 SECOND) FROM ai_message
            """, PRIVATE_TEXT);
    }

    private void guideHistory() {
        jdbc.update("""
            INSERT INTO health_guide(id,title,species_code,category_code,body,source_note,status,published_at,editor_user_id)
            """ + NUMBERS + """
            SELECT 143000+n,CONCAT('基线指南 ',n),'CAT','DAILY_CARE','<p>示例</p>','公开来源','PUBLISHED',
                '2026-09-25 00:00:00',? FROM numbers WHERE n<=32
            """, Actor.ADMIN.id);
        jdbc.update("""
            INSERT INTO guide_view_event(id,guide_id,user_id,view_date,created_at)
            """ + NUMBERS + """
            SELECT 144000+n,143001+MOD(n-1,32),?,
                DATE_ADD('2026-10-01',INTERVAL ((n-1) DIV 32) DAY),
                DATE_ADD('2026-10-01 04:00:00',INTERVAL ((n-1) DIV 32) DAY) FROM numbers
            """, Actor.OWNER.id);
    }
}
