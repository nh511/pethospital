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
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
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
class M1302IT {
    private static final long OWNER = 130210;
    private static final long ADMIN = 130211;
    private static final long DOCTOR_USER = 130212;
    private static final long OTHER_DOCTOR_USER = 130213;
    private static final long DOCTOR = 130220;
    private static final long OTHER_DOCTOR = 130221;
    private static final long PET = 130230;
    private static final ZoneOffset SHANGHAI_OFFSET = ZoneOffset.ofHours(8);
    private static final OffsetDateTime FROM = LocalDate.now(SHANGHAI_OFFSET).minusDays(3)
        .atStartOfDay().atOffset(SHANGHAI_OFFSET);
    private static final OffsetDateTime TO = FROM.plusDays(5);
    private static final LocalDateTime START = FROM.withOffsetSameInstant(ZoneOffset.UTC).toLocalDateTime();
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();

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
        actor(OWNER, "MINI", "USER", START);
        actor(ADMIN, "WEB", "ADMIN", START.minusSeconds(1));
        actor(DOCTOR_USER, "WEB", "DOCTOR", START.minusSeconds(1));
        actor(OTHER_DOCTOR_USER, "WEB", "DOCTOR", START.minusSeconds(1));
        jdbc.update("""
            INSERT INTO doctor_profile(id,user_id,doctor_name,status)
            VALUES (?,?,'统计医生甲','ACTIVE'),(?,?,'统计医生乙','ACTIVE')
            """, DOCTOR, DOCTOR_USER, OTHER_DOCTOR, OTHER_DOCTOR_USER);
        jdbc.update("INSERT INTO pet(id,owner_user_id,name,species_code,created_at) VALUES (?,?,'统计宠物','CAT',?)",
            PET, OWNER, START);

        LocalDateTime secondDay = START.plusDays(1);
        appointment(130301, DOCTOR, "COMPLETED", START, START.plusHours(2), START.plusMinutes(10));
        appointment(130302, DOCTOR, "CANCELLED", START, START.plusHours(3), START.plusMinutes(20));
        appointment(130303, OTHER_DOCTOR, "NO_SHOW", secondDay, secondDay.plusHours(2), secondDay.plusMinutes(5));
        appointment(130304, OTHER_DOCTOR, "PENDING", secondDay, secondDay.plusHours(3), null);
        appointment(130305, OTHER_DOCTOR, "REJECTED", START.minusDays(1), secondDay.plusHours(4), null);
        appointment(130306, DOCTOR, "PENDING", secondDay, START.plusDays(4), null);
        appointment(130307, DOCTOR, "PENDING", START.plusDays(5), START.plusDays(5), null);

        jdbc.update("""
            INSERT INTO audit_log(id,actor_user_id,actor_type,action,resource_type,trace_id,result,created_at)
            VALUES (130401,?,'USER','AUTH_LOGIN','SESSION','m1302-first','SUCCESS',?),
                   (130402,?,'USER','AUTH_LOGIN','SESSION','m1302-second','SUCCESS',?),
                   (130403,?,'USER','AUTH_LOGIN','SESSION','m1302-failed','FAILURE',?),
                   (130404,?,'USER','AUTH_LOGIN','SESSION','m1302-exclusive','SUCCESS',?)
            """, OWNER, START, OWNER, secondDay, DOCTOR_USER, START, OTHER_DOCTOR_USER, START.plusDays(5));
        jdbc.update("""
            INSERT INTO ai_session(id,user_id,pet_id,title,pet_snapshot_json,created_at)
            VALUES (130450,?,?,'统计会话甲',JSON_OBJECT(),?),(130451,?,?,'统计会话乙',JSON_OBJECT(),?)
            """, OWNER, PET, START.minusDays(1), OWNER, PET, START);
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,source,processing_status,client_message_id,request_hash,created_at)
            VALUES (130460,130450,1,'USER','测试输入','USER','COMPLETED','turn-one',REPEAT('a',64),?),
                   (130462,130450,3,'USER','测试输入','USER','COMPLETED','turn-two',REPEAT('a',64),?),
                   (130463,130451,1,'USER','测试输入','USER','FAILED','turn-three',REPEAT('a',64),?)
            """, START, START, secondDay);
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,reply_to_id,source,processing_status,disclaimer,created_at)
            VALUES (130461,130450,2,'ASSISTANT','测试回复',130460,'RULE','COMPLETED','AI 生成可能有误，请以线下诊断为主',?)
            """, START);
    }

    @AfterAll
    static void stopMysql(@Autowired DataSource dataSource) throws Exception {
        MYSQL.close(dataSource);
    }

    @Test
    void overviewCountsDistinctSuccessfulLoginsAndPersistedAiReplies() throws Exception {
        mvc.perform(report("/admin/reports/overview", ADMIN, "WEB", "ADMIN"))
            .andExpect(status().isOk())
            .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
            .andExpect(jsonPath("$.data.metadata.timezone").value("Asia/Shanghai"))
            .andExpect(jsonPath("$.data.newAccounts.value").value(1))
            .andExpect(jsonPath("$.data.activeAccounts.value").value(1))
            .andExpect(jsonPath("$.data.newPets.value").value(1))
            .andExpect(jsonPath("$.data.newAppointments.value").value(5))
            .andExpect(jsonPath("$.data.currentPendingAppointments.value").value(2))
            .andExpect(jsonPath("$.data.ai.sessions.value").value(2))
            .andExpect(jsonPath("$.data.ai.owners.value").value(1))
            .andExpect(jsonPath("$.data.ai.turns.value").value(3))
            .andExpect(jsonPath("$.data.ai.completedTurns.value").value(1));
    }

    @Test
    void appointmentCohortsAndTrendRespectDifferentClocksAndBoundaries() throws Exception {
        mvc.perform(report("/admin/reports/appointments", ADMIN, "WEB", "ADMIN"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.createdCohort.metadata.cohortBasis").value("CREATED"))
            .andExpect(jsonPath("$.data.createdCohort.total.value").value(5))
            .andExpect(jsonPath("$.data.createdCohort.total.numerator").isNumber())
            .andExpect(jsonPath("$.data.createdCohort.confirmationRate.denominator").isNumber())
            .andExpect(jsonPath("$.data.createdCohort.confirmationRate.numerator").value(3))
            .andExpect(jsonPath("$.data.createdCohort.confirmationRate.denominator").value(5))
            .andExpect(jsonPath("$.data.createdCohort.confirmationRate.value").value(0.6))
            .andExpect(jsonPath("$.data.createdCohort.statusCounts.length()").value(7))
            .andExpect(jsonPath("$.data.scheduledCohort.metadata.cohortBasis").value("SCHEDULED"))
            .andExpect(jsonPath("$.data.scheduledCohort.total.value").value(5))
            .andExpect(jsonPath("$.data.scheduledCohort.completionRate.value").value(0.2))
            .andExpect(jsonPath("$.data.scheduledCohort.cancellationRate.value").value(0.2))
            .andExpect(jsonPath("$.data.scheduledCohort.noShowRate.value").value(0.2))
            .andExpect(jsonPath("$.data.scheduledCohort.unresolved.value").value(1))
            .andExpect(jsonPath("$.data.trend.length()").value(5))
            .andExpect(jsonPath("$.data.trend[0].createdCount").isNumber())
            .andExpect(jsonPath("$.data.trend[0].scheduledEndedCount").isNumber())
            .andExpect(jsonPath("$.data.trend[0].bucket.label").value(FROM.toLocalDate().toString()))
            .andExpect(jsonPath("$.data.trend[0].createdCount").value(2))
            .andExpect(jsonPath("$.data.trend[1].createdCount").value(3))
            .andExpect(jsonPath("$.data.trend[1].scheduledEndedCount").value(3))
            .andExpect(jsonPath("$.data.trend[4].scheduledEndedCount").value(0));
    }

    @Test
    void doctorRowsUseCompletionAndConfirmationTimesAndWorkloadIsSelfOnly() throws Exception {
        mvc.perform(report("/admin/reports/doctors", ADMIN, "WEB", "ADMIN"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.items.length()").value(2))
            .andExpect(jsonPath("$.data.items[0].doctorId").value(Long.toString(DOCTOR)))
            .andExpect(jsonPath("$.data.items[0].completed.value").value(1))
            .andExpect(jsonPath("$.data.items[0].currentPending.value").value(2))
            .andExpect(jsonPath("$.data.items[0].averageConfirmationMilliseconds.numerator").value(1_800_000))
            .andExpect(jsonPath("$.data.items[0].averageConfirmationMilliseconds.denominator").value(2))
            .andExpect(jsonPath("$.data.items[0].averageConfirmationMilliseconds.value").value(900_000))
            .andExpect(jsonPath("$.data.items[1].completed.value").value(0))
            .andExpect(jsonPath("$.data.items[1].currentPending.value").value(0))
            .andExpect(jsonPath("$.data.items[1].averageConfirmationMilliseconds.value").value(300_000));

        mvc.perform(report("/staff/reports/workload", DOCTOR_USER, "WEB", "DOCTOR"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.doctorId").value(Long.toString(DOCTOR)))
            .andExpect(jsonPath("$.data.completed.value").value(1))
            .andExpect(jsonPath("$.data.currentPending.value").value(2));
        mvc.perform(report("/staff/reports/workload", DOCTOR_USER, "WEB", "DOCTOR")
                .param("doctorId", Long.toString(OTHER_DOCTOR)))
            .andExpect(status().isBadRequest());
        mvc.perform(report("/staff/reports/workload", ADMIN, "WEB", "ADMIN"))
            .andExpect(status().isForbidden());
        mvc.perform(report("/admin/reports/doctors", DOCTOR_USER, "WEB", "DOCTOR"))
            .andExpect(status().isForbidden());
        mvc.perform(report("/admin/reports/overview", OWNER, "MINI", "USER"))
            .andExpect(status().isForbidden());
    }

    @Test
    void emptyWindowUsesNullRatiosAndKeepsSnapshotPendingCount() throws Exception {
        mvc.perform(report("/admin/reports/appointments", ADMIN, "WEB", "ADMIN", FROM.minusDays(5), FROM.minusDays(4)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.createdCohort.confirmationRate.denominator").value(0))
            .andExpect(jsonPath("$.data.createdCohort.confirmationRate.value").value(nullValue()))
            .andExpect(jsonPath("$.data.scheduledCohort.noShowRate.value").value(nullValue()))
            .andExpect(jsonPath("$.data.trend[0].createdCount").value(0));
        mvc.perform(report("/staff/reports/workload", DOCTOR_USER, "WEB", "DOCTOR", FROM.minusDays(5), FROM.minusDays(4)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.completed.value").value(0))
            .andExpect(jsonPath("$.data.currentPending.value").value(2));
    }

    private MockHttpServletRequestBuilder report(String path, long user, String client, String role) {
        return report(path, user, client, role, FROM, TO);
    }

    private MockHttpServletRequestBuilder report(String path, long user, String client, String role,
        OffsetDateTime from, OffsetDateTime to) {
        String token = tokens.issue(user, user, 0, client, List.of(role), Instant.now(), 1800).value();
        return get("/api/v1" + path).header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
            .param("from", from.toString()).param("to", to.toString());
    }

    private void actor(long user, String client, String role, LocalDateTime created) {
        jdbc.update("INSERT INTO sys_user(id,username,display_name,status,created_at) VALUES (?,?,'统计用户','ACTIVE',?)",
            user, "m1302-" + user, created);
        jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code=?", user, user, role);
        Instant now = Instant.now();
        jdbc.update("""
            INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,family_id,expires_at,last_seen_at,created_at)
            VALUES (?,?,?,?,?,?,?,?)
            """, user, user, client, "%064d".formatted(user), "m1302-" + user,
            Timestamp.from(now.plusSeconds(3600)), Timestamp.from(now), Timestamp.from(now));
    }

    private void appointment(long id, long doctor, String status, LocalDateTime created, LocalDateTime scheduled,
        LocalDateTime confirmed) {
        long slot = id + 1000;
        LocalDateTime end = scheduled.plusMinutes(30);
        jdbc.update("""
            INSERT INTO doctor_slot(id,doctor_id,slot_date,start_at,end_at,capacity,occupied_count,status)
            VALUES (?,?,?,?,?,1,1,'OPEN')
            """, slot, doctor, scheduled.toLocalDate(), scheduled, end);
        boolean cancelled = "CANCELLED".equals(status);
        jdbc.update("""
            INSERT INTO appointment(id,appointment_no,user_id,pet_id,doctor_id,slot_id,scheduled_start_at,
                scheduled_end_at,initial_start_at,status,chief_complaint,confirm_deadline_at,confirmed_at,
                completed_at,cancelled_by,cancelled_at,terminal_reason,idempotency_key,request_hash,created_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,'统计预约夹具',?,?,?,?,?,?,?,REPEAT('a',64),?)
            """, id, "M1302-" + id, OWNER, PET, doctor, slot, scheduled, end, scheduled, status,
            scheduled, confirmed, "COMPLETED".equals(status) ? end : null, cancelled ? "USER" : null,
            cancelled ? confirmed.plusMinutes(5) : null, List.of("CANCELLED", "REJECTED", "NO_SHOW").contains(status)
                ? "终止统计夹具" : null, "m1302-" + id, created);
    }
}
