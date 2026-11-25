package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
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
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = { "springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true" })
@AutoConfigureMockMvc
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M1201IT {
    private static final String BASE = "/api/v1/ai/sessions";
    private static final long OWNER = 212101;
    private static final long OTHER = 212102;
    private static final long ADMIN = 212103;
    private static final long CAT = 212111;
    private static final long DOG = 212112;
    private static final long FOREIGN_PET = 212113;
    private static final long ARCHIVED = 212114;
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();

    @Autowired JdbcTemplate jdbc;
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired Rs256AccessTokenIssuer tokens;

    @DynamicPropertySource
    static void mysql(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", MYSQL::jdbcUrl);
        registry.add("spring.datasource.username", MYSQL::username);
        registry.add("spring.datasource.password", MYSQL::password);
    }

    @BeforeAll
    void seed() {
        seedActor(OWNER, "USER", "MINI");
        seedActor(OTHER, "USER", "MINI");
        seedActor(ADMIN, "ADMIN", "WEB");
        jdbc.update("""
            INSERT INTO pet(id,owner_user_id,name,species_code,breed,sex,birth_date,neutered,owner_health_notes,version)
            VALUES (?,?,'会话夹具猫','CAT','夹具品种','FEMALE','2021-01-01','YES','原始备注夹具',2)
            """, CAT, OWNER);
        jdbc.update("""
            INSERT INTO pet(id,owner_user_id,name,species_code,status)
            VALUES (?,?,'会话夹具犬','DOG','ACTIVE'),(?,?,'其他主人犬','DOG','ACTIVE'),(?,?,'归档夹具犬','DOG','ARCHIVED')
            """, DOG, OWNER, FOREIGN_PET, OTHER, ARCHIVED, OWNER);
    }

    @AfterAll
    static void cleanup() {
        MYSQL.close();
    }

    @Test
    void createsFrozenProfileSnapshotAndReplaysOnlyWithinSameOwner() throws Exception {
        var result = create(CAT, "m1201-create-cat-snapshot", "会话标题夹具").andExpect(status().isCreated())
            .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
            .andExpect(jsonPath("$.data.status").value("OPEN"))
            .andExpect(jsonPath("$.data.petSnapshot.source").value("PET_PROFILE"))
            .andExpect(jsonPath("$.data.petSnapshot.petVersion").value(2))
            .andExpect(jsonPath("$.data.petSnapshot.birthDate").value("2021-01-01"))
            .andExpect(jsonPath("$.data.petSnapshot.capturedAt").isString())
            .andExpect(jsonPath("$.data.petSnapshot.ownerHealthNotes").doesNotExist()).andReturn();
        long id = json.readTree(result.getResponse().getContentAsString()).path("data").path("sessionId").asLong();
        assertThat(id).isPositive();
        create(CAT, "m1201-create-cat-snapshot", "会话标题夹具").andExpect(status().isCreated())
            .andExpect(jsonPath("$.data.sessionId").value(Long.toString(id)));
        create(DOG, "m1201-create-cat-snapshot", "会话标题夹具").andExpect(status().isConflict());
        jdbc.update("UPDATE pet SET breed='新夹具品种',version=version+1 WHERE id=?", CAT);
        mvc.perform(get(BASE + "/{id}", id).header(HttpHeaders.AUTHORIZATION, owner()))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.petSnapshot.breed").value("夹具品种"))
            .andExpect(jsonPath("$.data.petSnapshot.petVersion").value(2));
        assertThat(jdbc.queryForObject("""
            SELECT CAST(after_json AS CHAR) FROM audit_log WHERE operation_key='m1201-create-cat-snapshot'
            """, String.class)).doesNotContain("会话标题夹具", "原始备注夹具", "夹具品种");
        mvc.perform(get(BASE + "/{id}", id).header(HttpHeaders.AUTHORIZATION, bearer(OTHER, "USER", "MINI")))
            .andExpect(status().isNotFound());
    }

    @Test
    void enforcesOwnerAndPetScopeAndReadsLegacySnapshots() throws Exception {
        create(FOREIGN_PET, "m1201-foreign-pet-create", null).andExpect(status().isNotFound());
        create(ARCHIVED, "m1201-archived-pet-create", null).andExpect(status().isConflict())
            .andExpect(jsonPath("$.code").value("PET_ARCHIVED"));
        mvc.perform(get(BASE).param("petId", Long.toString(FOREIGN_PET)).header(HttpHeaders.AUTHORIZATION, owner()))
            .andExpect(status().isNotFound());
        mvc.perform(get(BASE).header(HttpHeaders.AUTHORIZATION, bearer(ADMIN, "ADMIN", "WEB")))
            .andExpect(status().isForbidden());
        jdbc.update("""
            INSERT INTO ai_session(id,user_id,pet_id,title,pet_snapshot_json)
            VALUES (212118,?,?,'旧会话夹具',JSON_OBJECT('name','旧夹具宠物','speciesCode','DOG'))
            """, OTHER, FOREIGN_PET);
        mvc.perform(get(BASE).param("petId", Long.toString(FOREIGN_PET))
            .header(HttpHeaders.AUTHORIZATION, bearer(OTHER, "USER", "MINI")))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.total").value(1))
            .andExpect(jsonPath("$.data.items[0].sessionId").value("212118"))
            .andExpect(jsonPath("$.data.items[0].petSnapshot.source").value("LEGACY_SNAPSHOT"))
            .andExpect(jsonPath("$.data.items[0].petSnapshot.speciesCode").value("DOG"));
        mvc.perform(get(BASE).header(HttpHeaders.AUTHORIZATION, owner()))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.items[?(@.sessionId == '212118')]").isEmpty());
    }

    @Test
    void blocksBusyCloseAndAllowsOnlyOneConcurrentWriter() throws Exception {
        long id = createdId(DOG, "m1201-create-close-race");
        assertThat(id).isPositive();
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,source,processing_status,client_message_id,request_hash)
            VALUES (212119,?,1,'USER','消息夹具','USER','QUEUED','m1201-processing-fixture',SHA2('fixture',256))
            """, id);
        close(id, 0, "m1201-queued-close-guard").andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("AI_SESSION_BUSY"));
        jdbc.update("UPDATE ai_message SET processing_status='PROCESSING' WHERE id=212119");
        close(id, 0, "m1201-processing-close-guard").andExpect(status().isConflict())
            .andExpect(jsonPath("$.code").value("AI_SESSION_BUSY"));
        jdbc.update("UPDATE ai_message SET processing_status='COMPLETED' WHERE id=212119");
        close(id, 1, "m1201-stale-close-version").andExpect(status().isConflict())
            .andExpect(jsonPath("$.code").value("VERSION_CONFLICT"));

        CountDownLatch start = new CountDownLatch(1);
        try (var threads = Executors.newVirtualThreadPerTaskExecutor()) {
            var first = threads.submit(() -> {
                start.await();
                return close(id, 0, "m1201-concurrent-close-first").andReturn().getResponse().getStatus();
            });
            var second = threads.submit(() -> {
                start.await();
                return close(id, 0, "m1201-concurrent-close-second").andReturn().getResponse().getStatus();
            });
            start.countDown();
            int firstStatus = first.get(10, TimeUnit.SECONDS);
            int secondStatus = second.get(10, TimeUnit.SECONDS);
            assertThat(List.of(firstStatus, secondStatus)).containsExactlyInAnyOrder(200, 409);
            String winner = firstStatus == 200 ? "m1201-concurrent-close-first" : "m1201-concurrent-close-second";
            close(id, 0, winner).andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value("CLOSED"))
                .andExpect(jsonPath("$.data.version").value(1));
        }
        close(id, 1, "m1201-already-closed-guard").andExpect(status().isConflict())
            .andExpect(jsonPath("$.code").value("AI_SESSION_CLOSED"));
        assertThat(jdbc.queryForObject("SELECT version FROM ai_session WHERE id=?", Integer.class, id)).isOne();
    }

    private long createdId(long petId, String key) throws Exception {
        var result = create(petId, key, null).andExpect(status().isCreated()).andReturn();
        return json.readTree(result.getResponse().getContentAsString()).path("data").path("sessionId").asLong();
    }

    private ResultActions create(long petId, String key, String title) throws Exception {
        Map<String, String> body = title == null ? Map.of("petId", Long.toString(petId))
            : Map.of("petId", Long.toString(petId), "title", title);
        return mvc.perform(post(BASE).header(HttpHeaders.AUTHORIZATION, owner()).header("Idempotency-Key", key)
            .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(body)));
    }

    private ResultActions close(long id, int version, String key) throws Exception {
        return mvc.perform(post(BASE + "/{id}/close", id).header(HttpHeaders.AUTHORIZATION, owner())
            .header("Idempotency-Key", key).contentType(MediaType.APPLICATION_JSON)
            .content(json.writeValueAsString(Map.of("version", version))));
    }

    private String owner() {
        return bearer(OWNER, "USER", "MINI");
    }

    private String bearer(long userId, String role, String client) {
        return "Bearer " + tokens.issue(userId, userId, 0, client, List.of(role), Instant.now(), 1800).value();
    }

    private void seedActor(long id, String role, String client) {
        jdbc.update("INSERT INTO sys_user(id,username,display_name,status) VALUES (?,?,'会话测试夹具','ACTIVE')",
            id, "m1201-" + id);
        jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code=?", id, id, role);
        Instant now = Instant.now();
        jdbc.update("""
            INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,family_id,expires_at,last_seen_at,created_at)
            VALUES (?,?,?,?,?,?,?,?)
            """, id, id, client, "%064d".formatted(id), "m1201-" + id,
            Timestamp.from(now.plusSeconds(3600)), Timestamp.from(now), Timestamp.from(now));
    }
}
