package com.pethospital;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.pethospital.identity.Rs256AccessTokenIssuer;
import com.pethospital.reporting.ReportRange;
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
class M1304IT {
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();
    private static final long OWNER = 134101;
    private static final long ADMIN = 134102;
    private static final long DOCTOR = 134103;
    private static final long SECOND_OWNER = 134104;
    private static final long CAT = 134201;
    private static final long SESSION = 134301;
    private static final long OFFLINE_GUIDE = 134601;
    private static final long PUBLISHED_GUIDE = 134602;
    private static final OffsetDateTime FROM = OffsetDateTime.parse("2026-10-01T23:30:00+08:00");
    private static final OffsetDateTime TO = OffsetDateTime.parse("2026-10-04T00:00:00+08:00");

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
        actor(DOCTOR, "WEB", "DOCTOR");
        actor(SECOND_OWNER, "MINI", "USER");
        LocalDate today = LocalDate.now(ReportRange.DISPLAY_ZONE);
        pet(CAT, "CAT", today.minusMonths(10), "ACTIVE");
        pet(CAT + 1, "CAT", today.minusYears(2), "ACTIVE");
        pet(CAT + 2, "DOG", today.minusYears(8), "ACTIVE");
        pet(CAT + 3, "UNKNOWN", null, "ACTIVE");
        pet(CAT + 4, " ", today.plusDays(2), "ACTIVE");
        pet(CAT + 5, "DOG", today.minusYears(2), "ARCHIVED");

        jdbc.update("""
            INSERT INTO ai_session(id,user_id,pet_id,title,pet_snapshot_json)
            VALUES (?,?,?,'症状分布夹具',JSON_OBJECT())
            """, SESSION, OWNER, CAT);
        message(134401, 1, FROM);
        message(134402, 2, FROM.plusHours(2));
        message(134403, 3, TO);
        message(134404, 4, FROM.minusNanos(1_000_000));
        event(134501, 134401, 0, """
            ["VOMITING","VOMITING","COUGH","X","非规范文字","lower_case",true,8,{"code":"WRAPPED"}]
            """);
        event(134502, 134401, 1, "[\"VOMITING\"]");
        event(134503, 134402, 0, "[\"VOMITING\"]");
        event(134504, 134403, 0, "[\"EXCLUSIVE_EDGE\"]");
        event(134505, 134404, 0, "[\"BEFORE_WINDOW\"]");

        guide(OFFLINE_GUIDE, "历史下架指南", "OFFLINE");
        guide(PUBLISHED_GUIDE, "当前指南", "PUBLISHED");
        view(134701, OFFLINE_GUIDE, OWNER, FROM);
        view(134702, OFFLINE_GUIDE, OWNER, FROM.plusMinutes(30));
        view(134703, OFFLINE_GUIDE, SECOND_OWNER, FROM.plusHours(2));
        view(134704, PUBLISHED_GUIDE, OWNER, FROM.plusHours(3));
        view(134705, PUBLISHED_GUIDE, SECOND_OWNER, FROM.minusNanos(1_000_000));
        view(134706, PUBLISHED_GUIDE, OWNER, TO);
    }

    @AfterAll
    static void stopMysql() {
        MYSQL.close();
    }

    @Test
    void petSnapshotExcludesArchivedAndKeepsUnknownAgeAndSpeciesSeparate() throws Exception {
        mvc.perform(report("/pets", ADMIN, "WEB", "ADMIN"))
            .andExpect(status().isOk())
            .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
            .andExpect(jsonPath("$.data.metadata.timezone").value("Asia/Shanghai"))
            .andExpect(jsonPath("$.data.activePets.value").value(5))
            .andExpect(jsonPath("$.data.species.length()").value(3))
            .andExpect(jsonPath("$.data.species[0].code").value("CAT"))
            .andExpect(jsonPath("$.data.species[0].count.value").value(2))
            .andExpect(jsonPath("$.data.species[1].code").value("DOG"))
            .andExpect(jsonPath("$.data.species[1].count.value").value(1))
            .andExpect(jsonPath("$.data.species[2].code").value("UNKNOWN"))
            .andExpect(jsonPath("$.data.species[2].count.value").value(2))
            .andExpect(jsonPath("$.data.ages[0].code").value("UNDER_1_YEAR"))
            .andExpect(jsonPath("$.data.ages[0].count.value").value(1))
            .andExpect(jsonPath("$.data.ages[1].count.value").value(1))
            .andExpect(jsonPath("$.data.ages[2].count.value").value(1))
            .andExpect(jsonPath("$.data.ages[3].code").value("UNKNOWN"))
            .andExpect(jsonPath("$.data.ages[3].count.value").value(2))
            .andExpect(jsonPath("$.data.ownerUserId").doesNotExist())
            .andExpect(jsonPath("$.data.petId").doesNotExist());
    }

    @Test
    void symptomsAreCanonicalDistinctPerTurnAndRangeBounded() throws Exception {
        mvc.perform(report("/pets", ADMIN, "WEB", "ADMIN"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.symptoms.length()").value(3))
            .andExpect(jsonPath("$.data.symptoms[0].code").value("VOMITING"))
            .andExpect(jsonPath("$.data.symptoms[0].count.value").value(2))
            .andExpect(jsonPath("$.data.symptoms[1].code").value("COUGH"))
            .andExpect(jsonPath("$.data.symptoms[1].count.value").value(1))
            .andExpect(jsonPath("$.data.symptoms[2].code").value("X"))
            .andExpect(jsonPath("$.data.symptoms[2].count.value").value(1));
        mvc.perform(report("/pets", ADMIN, "WEB", "ADMIN").param("limit", "1"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.symptoms.length()").value(1))
            .andExpect(jsonPath("$.data.species.length()").value(3));
    }

    @Test
    void contentTrendAndRankingMatchDeduplicatedEventsAndKeepOfflineHistory() throws Exception {
        mvc.perform(report("/content", ADMIN, "WEB", "ADMIN").param("limit", "1"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.totalViews.value").value(4))
            .andExpect(jsonPath("$.data.trend.length()").value(3))
            .andExpect(jsonPath("$.data.trend[0].bucket.label").value("2026-10-01"))
            .andExpect(jsonPath("$.data.trend[0].views.value").value(1))
            .andExpect(jsonPath("$.data.trend[1].views.value").value(3))
            .andExpect(jsonPath("$.data.trend[2].views.value").value(0))
            .andExpect(jsonPath("$.data.guideRanking.length()").value(1))
            .andExpect(jsonPath("$.data.guideRanking[0].guideId").value(Long.toString(OFFLINE_GUIDE)))
            .andExpect(jsonPath("$.data.guideRanking[0].title").value("历史下架指南"))
            .andExpect(jsonPath("$.data.guideRanking[0].views.value").value(3))
            .andExpect(jsonPath("$.data.guideRanking[0].userId").doesNotExist());
        mvc.perform(report("/content", ADMIN, "WEB", "ADMIN").param("granularity", "WEEK"))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.data.trend.length()").value(1))
            .andExpect(jsonPath("$.data.trend[0].views.value").value(4))
            .andExpect(jsonPath("$.data.guideRanking[1].views.value").value(1));
    }

    @Test
    void reportsRequireWebAdminAndValidateRankingLimit() throws Exception {
        for (String path : List.of("/pets", "/content")) {
            mvc.perform(report(path, DOCTOR, "WEB", "DOCTOR")).andExpect(status().isForbidden());
            mvc.perform(report(path, OWNER, "MINI", "USER")).andExpect(status().isForbidden());
            mvc.perform(report(path, ADMIN, "WEB", "ADMIN").param("limit", "21")).andExpect(status().isBadRequest());
        }
    }

    private MockHttpServletRequestBuilder report(String path, long user, String client, String role) {
        String token = tokens.issue(user, user, 0, client, List.of(role), Instant.now(), 1800).value();
        return get("/api/v1/admin/reports" + path).header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
            .param("from", FROM.toString()).param("to", TO.toString());
    }

    private void actor(long user, String client, String role) {
        jdbc.update("INSERT INTO sys_user(id,username,display_name,status) VALUES (?,?,'分布报表账号','ACTIVE')",
            user, "m1304-" + user);
        jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code=?", user, user, role);
        Instant now = Instant.now();
        jdbc.update("""
            INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,family_id,expires_at,last_seen_at,created_at)
            VALUES (?,?,?,?,?,?,?,?)
            """, user, user, client, "%064d".formatted(user), "m1304-" + user,
            Timestamp.from(now.plusSeconds(3600)), Timestamp.from(now), Timestamp.from(now));
    }

    private void pet(long id, String species, LocalDate birth, String state) {
        jdbc.update("INSERT INTO pet(id,owner_user_id,name,species_code,birth_date,status) VALUES (?,?,'测试宠物',?,?,?)",
            id, OWNER, species, birth, state);
    }

    private void message(long id, int seq, OffsetDateTime created) {
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,source,processing_status,client_message_id,request_hash,created_at)
            VALUES (?,?,?,'USER','私有测试文本','USER','COMPLETED',?,REPEAT('a',64),?)
            """, id, SESSION, seq, "m1304-turn-" + id, utc(created));
    }

    private void event(long id, long message, int generation, String codes) {
        jdbc.update("""
            INSERT INTO triage_event(id,user_message_id,source,generation_no,symptom_codes_json,evidence_json,
                risk_level,final_risk_level,decision_json)
            VALUES (?,?,'MODEL',?,CAST(? AS JSON),JSON_ARRAY(),'ROUTINE','ROUTINE',
                JSON_OBJECT('suspectedDisease','HYPOTHETICAL_DISEASE'))
            """, id, message, generation, codes);
    }

    private void guide(long id, String title, String state) {
        jdbc.update("""
            INSERT INTO health_guide(id,title,species_code,category_code,body,source_note,status,published_at,editor_user_id)
            VALUES (?,?,'CAT','DAILY_CARE','<p>示例</p>','公开夹具',?,'2026-09-29 00:00:00',?)
            """, id, title, state, ADMIN);
    }

    private void view(long id, long guide, long user, OffsetDateTime time) {
        jdbc.update("INSERT INTO guide_view_event(id,guide_id,user_id,view_date,created_at) VALUES (?,?,?,?,?)",
            id, guide, user, time.toLocalDate(), utc(time));
    }

    private static LocalDateTime utc(OffsetDateTime time) {
        return time.withOffsetSameInstant(ZoneOffset.UTC).toLocalDateTime();
    }
}
