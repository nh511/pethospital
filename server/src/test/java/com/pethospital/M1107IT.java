package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.identity.Rs256AccessTokenIssuer;
import com.pethospital.knowledge.EmbeddingIndexAdapter;
import com.pethospital.knowledge.KnowledgeVisibility;
import com.pethospital.knowledge.VectorStoreAdapter;
import com.pethospital.knowledge.VectorStoreAdapter.PointPayload;
import com.pethospital.knowledge.VectorStoreAdapter.VectorHit;
import com.pethospital.knowledge.VectorStoreAdapter.VectorPoint;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.stream.IntStream;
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
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.utility.DockerImageName;

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = {
    "springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true",
    "rag.qdrant.enabled=true", "rag.index.worker-enabled=false"
})
@AutoConfigureMockMvc
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M1107IT {
    private static final long ADMIN = 211701;
    private static final long DOCTOR = 211702;
    private static final String PROFILE = EmbeddingIndexAdapter.PROFILE;
    private static final String QDRANT_KEY = "m1107-isolated-qdrant-fixture";
    private static final String DOCUMENT = "/api/v1/staff/knowledge/documents/{id}/";
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();
    private static final GenericContainer<?> QDRANT = new GenericContainer<>(DockerImageName.parse(
        "qdrant/qdrant:v1.20.0@sha256:9bfc89f9914fc14876a88c05270685921a55b8877b254a98bcc1cc2f0a424cd2"))
        .withExposedPorts(6333).withEnv("QDRANT__SERVICE__API_KEY", QDRANT_KEY)
        .waitingFor(Wait.forHttp("/collections").withHeader("api-key", QDRANT_KEY).forStatusCode(200));

    @Autowired JdbcTemplate jdbc;
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired Rs256AccessTokenIssuer tokens;
    @Autowired VectorStoreAdapter vectors;
    @Autowired KnowledgeVisibility visibility;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        QDRANT.start();
        registry.add("spring.datasource.url", MYSQL::jdbcUrl);
        registry.add("spring.datasource.username", MYSQL::username);
        registry.add("spring.datasource.password", MYSQL::password);
        registry.add("rag.qdrant.endpoint", () -> "http://" + QDRANT.getHost() + ":" + QDRANT.getMappedPort(6333));
        registry.add("rag.qdrant.api-key", () -> QDRANT_KEY);
        registry.add("rag.qdrant.collection", () -> "knowledge_publication_m1107");
    }

    @BeforeAll
    void seedActors() {
        seedActor(ADMIN, "ADMIN");
        seedActor(DOCTOR, "DOCTOR");
        jdbc.update("INSERT INTO doctor_profile(id,user_id,doctor_name,status) VALUES (?,?,'测试医生','ACTIVE')", DOCTOR, DOCTOR);
        vectors.ensureCollection();
    }

    @AfterAll
    static void cleanup() {
        try (MYSQL; QDRANT) {
            // Both containers hold isolated fixtures.
        }
    }

    @Test
    void requiresApprovedVersionAndCurrentVerifiedIndex() throws Exception {
        long document = 211710;
        seedDocument(document);
        seedDocument(211719);
        seedVersion(document, 211711, 1, true);
        seedVersion(document, 211712, 2, false);
        seedVersion(211719, 211713, 1, true);
        assertPublishNotReady(document, 211711, "m1107-no-ready-index");
        seedIndex(211711, "previous-profile");
        assertPublishNotReady(document, 211711, "m1107-old-profile");
        seedIndex(211712, PROFILE);
        assertPublishNotReady(document, 211712, "m1107-draft-rejected");
        publish(document, 211713, 0, "m1107-foreign-version").andExpect(status().isNotFound());
        change(document, "publish", "m1107-doctor-denied", DOCTOR, "DOCTOR",
            Map.of("version", 0, "knowledgeVersionId", "211711")).andExpect(status().isForbidden());
        assertThat(documentVersion(document)).isZero();
    }

    @Test
    void switchesOnlyActiveVersionAndOfflineExcludesRetainedVectors() throws Exception {
        long document = 211720;
        seedDocument(document);
        seedReadyVersion(document, 211721, 1);
        seedReadyVersion(document, 211722, 2);
        assertThat(visible(document)).isEmpty();
        publish(document, 211721, 0, "m1107-first-publication").andExpect(status().isOk())
            .andExpect(jsonPath("$.data.status").value("PUBLISHED"))
            .andExpect(jsonPath("$.data.activeVersionId").value("211721"))
            .andExpect(jsonPath("$.data.version").value(1));
        publish(document, 211721, 0, "m1107-first-publication").andExpect(status().isOk())
            .andExpect(jsonPath("$.data.version").value(1));
        publish(document, 211722, 0, "m1107-first-publication").andExpect(status().isConflict());
        assertThat(visible(document)).containsExactly("211721");

        publish(document, 211722, 0, "m1107-stale-version").andExpect(status().isConflict());
        publish(document, 211722, 1, "m1107-switch-publication").andExpect(status().isOk())
            .andExpect(jsonPath("$.data.activeVersionId").value("211722"))
            .andExpect(jsonPath("$.data.version").value(2));
        assertThat(visible(document)).containsExactly("211722");
        assertThat(publishedAt(211721)).isNotNull();
        assertThat(publishedAt(211722)).isNotNull();
        assertThat(candidates(document)).hasSize(2);

        change(document, "offline", "m1107-empty-reason", ADMIN, "ADMIN", Map.of("version", 2, "reason", " "))
            .andExpect(status().isBadRequest());
        change(document, "offline", "m1107-offline-publication", ADMIN, "ADMIN", Map.of("version", 2, "reason", "夹具下架"))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value("OFFLINE"))
            .andExpect(jsonPath("$.data.activeVersionId").value("211722"))
            .andExpect(jsonPath("$.data.version").value(3));
        assertThat(visible(document)).isEmpty();
        assertThat(candidates(document)).hasSize(2);
        assertThat(jdbc.queryForObject("SELECT reason FROM audit_log WHERE operation_key='m1107-offline-publication'", String.class))
            .isEqualTo("夹具下架");
        assertThat(jdbc.queryForObject("""
            SELECT JSON_UNQUOTE(JSON_EXTRACT(after_json,'$.snapshot.before.status'))
            FROM audit_log WHERE operation_key='m1107-offline-publication'
            """, String.class)).isEqualTo("PUBLISHED");
    }

    @Test
    void failedAuditRollsBackNewPublicationAndKeepsOldVersionVisible() throws Exception {
        long document = 211730;
        seedDocument(document);
        seedReadyVersion(document, 211731, 1);
        seedReadyVersion(document, 211732, 2);
        publish(document, 211731, 0, "m1107-existing-publication").andExpect(status().isOk());
        jdbc.execute("""
            ALTER TABLE audit_log ADD CONSTRAINT ck_m1107_publish_fault
            CHECK (operation_key<>'m1107-publish-audit-fault' OR resource_id IS NULL)
            """);
        try {
            publish(document, 211732, 1, "m1107-publish-audit-fault").andExpect(status().isInternalServerError());
            assertThat(documentVersion(document)).isEqualTo(1);
            assertThat(publishedAt(211732)).isNull();
            assertThat(visible(document)).containsExactly("211731");
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_log WHERE operation_key='m1107-publish-audit-fault'", Integer.class))
                .isZero();
        } finally {
            jdbc.execute("ALTER TABLE audit_log DROP CHECK ck_m1107_publish_fault");
        }
        publish(document, 211732, 1, "m1107-publish-audit-fault").andExpect(status().isOk());
        assertThat(visible(document)).containsExactly("211732");
    }

    private void assertPublishNotReady(long document, long version, String key) throws Exception {
        publish(document, version, 0, key).andExpect(status().isUnprocessableEntity())
            .andExpect(jsonPath("$.code").value("KNOWLEDGE_NOT_READY"));
    }

    private ResultActions publish(long document, long version, int rowVersion, String key) throws Exception {
        return change(document, "publish", key, ADMIN, "ADMIN",
            Map.of("version", rowVersion, "knowledgeVersionId", Long.toString(version)));
    }

    private ResultActions change(long document, String action, String key, long user, String role, Map<String, ?> body)
        throws Exception {
        String bearer = tokens.issue(user, user, 0, "WEB", List.of(role), Instant.now(), 1800).value();
        return mvc.perform(post(DOCUMENT + action, document).header(HttpHeaders.AUTHORIZATION, "Bearer " + bearer)
            .header("Idempotency-Key", key).contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(body)));
    }

    private void seedActor(long user, String role) {
        jdbc.update("INSERT INTO sys_user(id,username,display_name,status) VALUES (?,?,'发布夹具账号','ACTIVE')",
            user, "m1107-" + user);
        jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code=?", user, user, role);
        Instant now = Instant.now();
        jdbc.update("""
            INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,family_id,expires_at,last_seen_at,created_at)
            VALUES (?,?,'WEB',?,?,?,?,?)
            """, user, user, "%064d".formatted(user), "m1107-" + user,
            Timestamp.from(now.plusSeconds(3600)), Timestamp.from(now), Timestamp.from(now));
    }

    private void seedDocument(long id) {
        jdbc.update("""
            INSERT INTO knowledge_document(id,title,species_code,category_code,creator_user_id)
            VALUES (?,'知识发布测试','CAT','CARE',?)
            """, id, ADMIN);
    }

    private void seedVersion(long document, long id, int number, boolean approved) {
        String content = "发布夹具正文 " + number;
        jdbc.update("""
            INSERT INTO knowledge_version(id,document_id,version_no,content,source_title,source_url,content_hash)
            VALUES (?,?,?,?,'夹具来源','https://example.org/publication',SHA2(?,256))
            """, id, document, number, content, content);
        if (approved) {
            jdbc.update("""
                UPDATE knowledge_version SET review_status='APPROVED',reviewer_user_id=?,reviewed_at=UTC_TIMESTAMP(3)
                WHERE id=?
                """, DOCTOR, id);
        }
    }

    private void seedIndex(long id, String profile) {
        jdbc.update("""
            INSERT INTO knowledge_chunk(id,knowledge_version_id,ordinal,content,content_hash,token_estimate,splitter_version)
            SELECT id+1000,id,0,content,content_hash,5,? FROM knowledge_version WHERE id=?
            """, EmbeddingIndexAdapter.SPLITTER, id);
        jdbc.update("""
            INSERT INTO knowledge_index_job(id,knowledge_version_id,embedding_profile,embedding_model,dimensions,
                distance_metric,splitter_version,status,indexed_chunks,expected_chunks,creator_user_id,idempotency_key)
            VALUES (?,?,?, ?,512,'COSINE',?,'READY',1,1,?,?)
            """, id + 2000, id, profile, EmbeddingIndexAdapter.MODEL, EmbeddingIndexAdapter.SPLITTER, ADMIN, "m1107-index-" + id);
    }

    private void seedReadyVersion(long document, long id, int number) {
        seedVersion(document, id, number, true);
        seedIndex(id, PROFILE);
        PointPayload payload = new PointPayload(Long.toString(id + 1000), Long.toString(document), Long.toString(id),
            "CAT", "CARE", PROFILE);
        vectors.upsert(List.of(new VectorPoint(payload, vector())));
    }

    private List<VectorHit> candidates(long document) {
        return vectors.search(PROFILE, List.of("CAT"), vector(), 20).stream()
            .filter(hit -> hit.payload().documentId().equals(Long.toString(document))).toList();
    }

    private List<String> visible(long document) {
        return visibility.visible(candidates(document)).stream().map(hit -> hit.chunk().versionId()).toList();
    }

    private static List<Double> vector() {
        return IntStream.range(0, VectorStoreAdapter.DIMENSION).mapToObj(index -> index == 0 ? 1.0 : 0.0).toList();
    }

    private int documentVersion(long document) {
        return jdbc.queryForObject("SELECT version FROM knowledge_document WHERE id=?", Integer.class, document);
    }

    private Timestamp publishedAt(long version) {
        return jdbc.queryForObject("SELECT published_at FROM knowledge_version WHERE id=?", Timestamp.class, version);
    }
}
