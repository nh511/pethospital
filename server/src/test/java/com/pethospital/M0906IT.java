package com.pethospital;

import javax.sql.DataSource;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.pethospital.health.GuideViewDate;
import com.pethospital.identity.Rs256AccessTokenIssuer;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.convention.TestBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = {"springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true"})
@AutoConfigureMockMvc
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M0906IT {
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();
    private static final String GUIDES = "/api/v1/health/guides";
    private static final String STANDARDS = "/api/v1/health/standards";
    private static final String STAFF_GUIDES = "/api/v1/staff/health/guides";
    private static final String STAFF_STANDARDS = "/api/v1/staff/health/standards";
    private static final long CAT_COVER = 96_210;
    private static final long DOG_COVER = 96_211;
    private static final long DOCTOR_PROFILE = 96_220;

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper json;
    @Autowired Rs256AccessTokenIssuer tokens;

    @TestBean(enforceOverride = true)
    GuideViewDate guideViewDate;

    static GuideViewDate guideViewDate() {
        return new GuideViewDate(() -> Instant.parse("2026-11-11T02:00:00Z"));
    }

    private enum Actor {
        ADMIN(96001, "WEB", "ADMIN"),
        DOCTOR(96002, "WEB", "DOCTOR"),
        OWNER(96003, "MINI", "USER"),
        SECOND_OWNER(96004, "MINI", "USER");

        final long id;
        final String audience;
        final String role;

        Actor(long id, String audience, String role) {
            this.id = id;
            this.audience = audience;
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
                actor.id, "m0906-" + actor.id, "内容契约夹具");
            jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code=?",
                actor.id, actor.id, actor.role);
            Instant now = Instant.now();
            jdbc.update("""
                INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,family_id,expires_at,last_seen_at,created_at)
                VALUES (?,?,?,?,?,?,?,?)
                """, actor.id, actor.id, actor.audience, "%064d".formatted(actor.id), "m0906-" + actor.id,
                Timestamp.from(now.plusSeconds(3600)), Timestamp.from(now), Timestamp.from(now));
        }
        jdbc.update("INSERT INTO doctor_profile(id,user_id,doctor_name,status) VALUES (?,?,'内容维护医生','ACTIVE')",
            DOCTOR_PROFILE, Actor.DOCTOR.id);
        for (long id : List.of(CAT_COVER, DOG_COVER)) {
            jdbc.update("""
                INSERT INTO file_object(id,uploader_user_id,object_key,original_name,mime_type,size_bytes,sha256,
                    purpose,status,validated_at)
                VALUES (?,?,?,'cover.png','image/png',128,?,'GUIDE','READY',UTC_TIMESTAMP(3))
                """, id, Actor.ADMIN.id, "m0906/" + id + ".png", "%064x".formatted(id));
        }
    }

    @AfterAll
    static void stopMysql(@Autowired DataSource dataSource) throws Exception {
        MYSQL.close(dataSource);
    }

    @Test
    void guideLifecyclePreservesPublicSourcesPagesAndDailyViewCounts() throws Exception {
        String cat = data(write(HttpMethod.POST, STAFF_GUIDES, Actor.ADMIN, guideBody("CAT", CAT_COVER))
            .andExpect(status().isCreated())).path("guideId").asText();
        String dog = data(write(HttpMethod.POST, STAFF_GUIDES, Actor.ADMIN, guideBody("DOG", DOG_COVER))
            .andExpect(status().isCreated())).path("guideId").asText();
        mvc.perform(as(get(STAFF_GUIDES).param("status", "DRAFT").param("pageSize", "1"), Actor.DOCTOR))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.total").isNumber()).andExpect(jsonPath("$.data.total").value(2))
            .andExpect(jsonPath("$.data.items.length()").value(1));
        mvc.perform(as(get(STAFF_GUIDES + "/" + cat), Actor.DOCTOR))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.sourceNote").value("指南来源 CAT"));
        mvc.perform(as(get(GUIDES), Actor.OWNER))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.items").isEmpty());
        mvc.perform(as(get(GUIDES + "/" + cat), Actor.OWNER)).andExpect(status().isNotFound());

        write(HttpMethod.PATCH, STAFF_GUIDES + "/" + cat, Actor.ADMIN,
            Map.of("version", 0, "sourceNote", "复核后的猫指南来源"))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.version").value(1));
        transition(STAFF_GUIDES, cat, "publish", 1).andExpect(status().isOk());
        transition(STAFF_GUIDES, dog, "publish", 0).andExpect(status().isOk());
        jdbc.update("UPDATE health_guide SET published_at='2026-11-01 00:00:00' WHERE id IN (?,?)",
            Long.parseLong(cat), Long.parseLong(dog));

        String first = data(mvc.perform(as(get(GUIDES).param("pageSize", "1"), Actor.OWNER))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.total").isNumber()).andExpect(jsonPath("$.data.total").value(2))
            .andExpect(jsonPath("$.data.items[0].body").doesNotExist()))
            .path("items").path(0).path("guideId").asText();
        String second = data(mvc.perform(as(get(GUIDES).param("page", "2").param("pageSize", "1"), Actor.OWNER))
            .andExpect(status().isOk())).path("items").path(0).path("guideId").asText();
        assertThat(List.of(Long.parseLong(first), Long.parseLong(second)))
            .containsExactly(Math.max(Long.parseLong(cat), Long.parseLong(dog)), Math.min(Long.parseLong(cat), Long.parseLong(dog)));

        assertThat(viewCount(cat)).isZero();
        for (Actor viewer : List.of(Actor.OWNER, Actor.OWNER, Actor.SECOND_OWNER)) {
            mvc.perform(as(get(GUIDES + "/" + cat), viewer))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.sourceNote").value("复核后的猫指南来源"))
                .andExpect(jsonPath("$.data.body").value("<p>指南正文</p>"))
                .andExpect(jsonPath("$.data.status").doesNotExist())
                .andExpect(jsonPath("$.data.version").doesNotExist())
                .andExpect(jsonPath("$.data.editorUserId").doesNotExist())
                .andExpect(jsonPath("$.data.objectKey").doesNotExist());
        }
        assertThat(viewCount(cat)).isEqualTo(2);
        assertThat(jdbc.queryForList("""
            SELECT user_id FROM guide_view_event WHERE guide_id=? AND view_date=? ORDER BY user_id
            """, Long.class, Long.parseLong(cat), LocalDate.of(2026, 11, 11)))
            .containsExactly(Actor.OWNER.id, Actor.SECOND_OWNER.id);

        transition(STAFF_GUIDES, cat, "offline", 2).andExpect(status().isOk());
        mvc.perform(as(get(GUIDES + "/" + cat), Actor.OWNER)).andExpect(status().isNotFound());
        mvc.perform(as(get(GUIDES), Actor.OWNER))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.total").isNumber()).andExpect(jsonPath("$.data.total").value(1))
            .andExpect(jsonPath("$.data.items[0].guideId").value(dog));
        assertThat(viewCount(cat)).isEqualTo(2);
    }

    @Test
    void standardsLifecycleKeepsSpeciesUnknownAgeAndStaffFieldsSeparate() throws Exception {
        String cat = createStandard("CAT", "猫通用参考", null);
        String adultCat = createStandard("CAT", "成年猫参考", 12);
        String draft = createStandard("CAT", "待复核参考", null);
        String dog = createStandard("DOG", "犬通用参考", null);
        var edit = standardBody("CAT", "修订后的猫通用参考", null).put("version", 0);
        write(HttpMethod.PATCH, STAFF_STANDARDS + "/" + cat, Actor.DOCTOR, edit)
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value("DRAFT"))
            .andExpect(jsonPath("$.data.version").value(1));
        mvc.perform(as(get(STAFF_STANDARDS).param("speciesCode", "CAT").param("page", "2").param("pageSize", "1"), Actor.ADMIN))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.total").isNumber()).andExpect(jsonPath("$.data.total").value(3))
            .andExpect(jsonPath("$.data.items.length()").value(1));
        mvc.perform(as(get(STAFF_STANDARDS + "/" + draft), Actor.DOCTOR))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value("DRAFT"));
        transition(STAFF_STANDARDS, cat, "publish", 1).andExpect(status().isOk());
        transition(STAFF_STANDARDS, adultCat, "publish", 0).andExpect(status().isOk());
        transition(STAFF_STANDARDS, dog, "publish", 0).andExpect(status().isOk());

        mvc.perform(as(standardQuery("CAT"), Actor.OWNER))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.length()").value(1))
            .andExpect(jsonPath("$.data[0].standardId").value(cat))
            .andExpect(jsonPath("$.data[0].sourceNote").value("标准来源 CAT"))
            .andExpect(jsonPath("$.data[0].status").doesNotExist())
            .andExpect(jsonPath("$.data[0].version").doesNotExist())
            .andExpect(jsonPath("$.data[0].editorDoctorId").doesNotExist());
        JsonNode known = data(mvc.perform(as(standardQuery("CAT").param("ageMonths", "24"), Actor.OWNER))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.length()").value(2)));
        assertThat(List.of(known.path(0).path("standardId").asText(), known.path(1).path("standardId").asText()))
            .containsExactlyInAnyOrder(cat, adultCat);
        mvc.perform(as(standardQuery("DOG"), Actor.OWNER))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.length()").value(1))
            .andExpect(jsonPath("$.data[0].standardId").value(dog));

        transition(STAFF_STANDARDS, cat, "offline", 2).andExpect(status().isOk());
        mvc.perform(as(standardQuery("CAT"), Actor.OWNER))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data").isEmpty());
    }

    @Test
    void audienceAndStaffWriteRolesAreEnforced() throws Exception {
        mvc.perform(get(GUIDES)).andExpect(status().isUnauthorized());
        mvc.perform(as(get(GUIDES), Actor.ADMIN)).andExpect(status().isForbidden());
        mvc.perform(as(standardQuery("CAT"), Actor.DOCTOR)).andExpect(status().isForbidden());
        for (String path : List.of(STAFF_GUIDES, STAFF_GUIDES + "/1", STAFF_STANDARDS, STAFF_STANDARDS + "/1")) {
            mvc.perform(as(get(path), Actor.OWNER)).andExpect(status().isForbidden());
        }
        write(HttpMethod.POST, STAFF_GUIDES, Actor.DOCTOR, guideBody("CAT", CAT_COVER))
            .andExpect(status().isForbidden());
        write(HttpMethod.PATCH, STAFF_GUIDES + "/1", Actor.DOCTOR, Map.of("version", 0, "title", "医生编辑"))
            .andExpect(status().isForbidden());
        write(HttpMethod.POST, STAFF_GUIDES + "/1/publish", Actor.DOCTOR, Map.of("version", 0))
            .andExpect(status().isForbidden());
        write(HttpMethod.POST, STAFF_GUIDES + "/1/offline", Actor.DOCTOR, Map.of("version", 0, "reason", "复核"))
            .andExpect(status().isForbidden());
        write(HttpMethod.POST, STAFF_STANDARDS, Actor.ADMIN, standardBody("CAT", "管理员编辑", null))
            .andExpect(status().isForbidden());
        write(HttpMethod.PATCH, STAFF_STANDARDS + "/1", Actor.ADMIN,
            standardBody("CAT", "管理员编辑", null).put("version", 0)).andExpect(status().isForbidden());
        write(HttpMethod.POST, STAFF_STANDARDS + "/1/publish", Actor.DOCTOR, Map.of("version", 0))
            .andExpect(status().isForbidden());
        write(HttpMethod.POST, STAFF_STANDARDS + "/1/offline", Actor.DOCTOR, Map.of("version", 0, "reason", "复核"))
            .andExpect(status().isForbidden());
    }

    private ResultActions transition(String path, String id, String action, int version) throws Exception {
        Map<String, Object> body = action.equals("offline") ? Map.of("version", version, "reason", "更新来源")
            : Map.of("version", version);
        return write(HttpMethod.POST, path + "/" + id + "/" + action, Actor.ADMIN, body);
    }

    private String createStandard(String species, String name, Integer minimumAge) throws Exception {
        return data(write(HttpMethod.POST, STAFF_STANDARDS, Actor.DOCTOR, standardBody(species, name, minimumAge))
            .andExpect(status().isCreated())).path("standardId").asText();
    }

    private Map<String, Object> guideBody(String species, long cover) {
        return Map.of("title", species + " 护理指南", "speciesCode", species, "categoryCode", "DAILY_CARE",
            "sourceNote", "指南来源 " + species, "coverFileId", Long.toString(cover),
            "body", "<p onclick='bad()'>指南正文</p><script>bad()</script>");
    }

    private ObjectNode standardBody(String species, String name, Integer minimumAge) {
        var body = json.createObjectNode().put("speciesCode", species).put("name", name)
            .put("metricCode", "BEHAVIOR").put("sourceNote", "标准来源 " + species)
            .put("description", "观察活动与进食").put("conditionsNote", "日常健康观察");
        if (minimumAge != null) {
            body.put("ageMinMonths", minimumAge).put("ageMaxMonths", 120);
        }
        return body;
    }

    private MockHttpServletRequestBuilder standardQuery(String species) {
        return get(STANDARDS).param("speciesCode", species).param("metricCode", "BEHAVIOR");
    }

    private ResultActions write(HttpMethod method, String path, Actor actor, Object body) throws Exception {
        return mvc.perform(as(request(method, path), actor)
            .header("Idempotency-Key", "m0906-" + UUID.randomUUID())
            .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(body)));
    }

    private MockHttpServletRequestBuilder as(MockHttpServletRequestBuilder request, Actor actor) {
        String token = tokens.issue(actor.id, actor.id, 0, actor.audience, List.of(actor.role), Instant.now(), 1800).value();
        return request.header(HttpHeaders.AUTHORIZATION, "Bearer " + token);
    }

    private JsonNode data(ResultActions result) throws Exception {
        return json.readTree(result.andReturn().getResponse().getContentAsByteArray()).path("data");
    }

    private long viewCount(String guideId) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM guide_view_event WHERE guide_id=?", Long.class, Long.parseLong(guideId));
    }
}
