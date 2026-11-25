package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.pethospital.identity.Rs256AccessTokenIssuer;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.autoconfigure.web.servlet.MockMvcPrint;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = { "springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true" })
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
class M1501IT {
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();
    private static final long OWNER = 1_501_001;
    private static final long OTHER = 1_501_002;
    private static final long WEB = 1_501_003;
    private static final long PET = 1_501_011;
    private static final long LOG = 1_501_012;
    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired Rs256AccessTokenIssuer tokens;

    @DynamicPropertySource
    static void database(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", () -> MYSQL.jdbcUrl()
            + "?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true");
        registry.add("spring.datasource.username", MYSQL::username);
        registry.add("spring.datasource.password", MYSQL::password);
    }
    @AfterAll static void stop() { MYSQL.close(); }

    @BeforeEach
    void fixtures() {
        jdbc.update("DELETE FROM audit_log WHERE actor_user_id>=1501000");
        jdbc.update("DELETE FROM pet_health_log WHERE id>=1501000");
        jdbc.update("DELETE FROM pet WHERE id>=1501000");
        jdbc.update("DELETE FROM auth_session WHERE user_id>=1501000");
        jdbc.update("DELETE FROM sys_user_role WHERE user_id>=1501000");
        jdbc.update("DELETE FROM sys_user WHERE id>=1501000");
        for (long user : List.of(OWNER, OTHER, WEB)) {
            jdbc.update("INSERT INTO sys_user(id,username,display_name,status,token_version,version) VALUES (?,?,?,'ACTIVE',0,0)",
                user, "m1501-" + user, "fixture-owner");
            Long role = jdbc.queryForObject("SELECT id FROM sys_role WHERE code=?", Long.class, "USER");
            jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) VALUES (?,?,?)", user, user, role);
            jdbc.update("""
                INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,family_id,expires_at,last_seen_at,created_at,updated_at)
                VALUES (?,?,?,?,?,DATE_ADD(UTC_TIMESTAMP(6),INTERVAL 1 DAY),UTC_TIMESTAMP(6),UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))
                """, user, user, user == WEB ? "WEB" : "MINI", "%064d".formatted(user), "m1501-" + user);
        }
        jdbc.update("""
            INSERT INTO pet(id,owner_user_id,name,species_code,sex,neutered,status,version)
            VALUES (?,?,'原名','CAT','UNKNOWN','UNKNOWN','ACTIVE',0)
            """, PET, OWNER);
        jdbc.update("""
            INSERT INTO pet_health_log(id,pet_id,author_user_id,observed_at,weight_kg,version)
            VALUES (?,?,?,UTC_TIMESTAMP(),4.1,0)
            """, LOG, PET, OWNER);
    }
    private String bearer(long user) {
        return "Bearer " + tokens.issue(user, user, 0, user == WEB ? "WEB" : "MINI",
            List.of("USER"), Instant.now(), 1800).value();
    }
    private MockHttpServletRequestBuilder edit(String path, long user, String body) {
        return post(path).header("Authorization", bearer(user)).header("X-HTTP-Method-Override", "PATCH")
            .contentType(MediaType.APPLICATION_JSON).content(body);
    }
    private static String petPatch(int version) {
        return """
            {"name":"更新宠物","speciesCode":"CAT","sex":"UNKNOWN","neutered":"UNKNOWN","version":%d}
            """.formatted(version);
    }

    @Test void profileAndPetAndHealthLogPersistThroughCanonicalPatch() throws Exception {
        mvc.perform(edit("/api/v1/me", OWNER, "{\"displayName\":\"更新主人\",\"version\":0}"))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.displayName").value("更新主人"));
        mvc.perform(edit("/api/v1/pets/" + PET, OWNER, petPatch(0)))
            .andExpect(status().isOk());
        mvc.perform(edit("/api/v1/pets/" + PET + "/health-logs/" + LOG, OWNER,
                "{\"observedAt\":\"2026-11-19T01:00:00Z\",\"weightKg\":4.8,\"attachmentIds\":[],\"version\":0}"))
            .andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT name FROM pet WHERE id=?", String.class, PET)).isEqualTo("更新宠物");
        assertThat(jdbc.queryForObject("SELECT weight_kg FROM pet_health_log WHERE id=?", Double.class, LOG)).isEqualTo(4.8);
        assertThat(jdbc.queryForObject("SELECT version FROM pet WHERE id=?", Integer.class, PET)).isEqualTo(1);
    }
    @Test void ownerIsolationAndWebAudienceRemainEnforced() throws Exception {
        mvc.perform(edit("/api/v1/pets/" + PET, OTHER, petPatch(0)))
            .andExpect(status().isNotFound());
        mvc.perform(edit("/api/v1/pets/" + PET, WEB, petPatch(0)))
            .andExpect(status().isForbidden());
        mvc.perform(post("/api/v1/pets/" + PET).header("X-HTTP-Method-Override", "PATCH")
                .contentType(MediaType.APPLICATION_JSON).content("{\"version\":0}"))
            .andExpect(status().isForbidden());
        mvc.perform(post("/api/v1/pets/" + PET).header("X-HTTP-Method-Override", "PATCH")
                .header("Authorization", "Bearer invalid-fixture-token")
                .contentType(MediaType.APPLICATION_JSON).content("{\"version\":0}"))
            .andExpect(status().isUnauthorized());
        assertThat(jdbc.queryForObject("SELECT version FROM pet WHERE id=?", Integer.class, PET)).isZero();
    }
    @Test void versionConflictAndClinicalFieldInjectionStillFail() throws Exception {
        mvc.perform(edit("/api/v1/pets/" + PET, OWNER, petPatch(9)))
            .andExpect(status().isConflict());
        mvc.perform(edit("/api/v1/pets/" + PET, OWNER, petPatch(0).replace("\"version\":0", "\"version\":0,\"diagnosis\":\"伪造诊断\"")))
            .andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject("SELECT name FROM pet WHERE id=?", String.class, PET)).isEqualTo("原名");
    }
    @Test void overrideCannotTargetBackendRoutesOrOtherMethods() throws Exception {
        for (String path : List.of("/api/v1/admin/users/1", "/api/v1/staff/doctor-profile", "/api/v1/appointments/1/cancel")) {
            mvc.perform(edit(path, OWNER, "{\"version\":0}")).andExpect(status().isBadRequest());
        }
        mvc.perform(post("/api/v1/me").header("X-HTTP-Method-Override", "DELETE"))
            .andExpect(status().isBadRequest());
        mvc.perform(post("/api/v1/me").header("X-HTTP-Method-Override", "PATCH", "DELETE"))
            .andExpect(status().isBadRequest());
        mvc.perform(get("/api/v1/me").header("X-HTTP-Method-Override", "PATCH"))
            .andExpect(status().isBadRequest());
        mvc.perform(get("/api/v1/hospital")).andExpect(status().isOk());
    }
}
