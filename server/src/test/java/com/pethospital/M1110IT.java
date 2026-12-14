package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.identity.Rs256AccessTokenIssuer;
import com.pethospital.knowledge.EmbeddingIndexAdapter;
import com.pethospital.knowledge.KnowledgeIndexWorker;
import com.pethospital.knowledge.RagRetriever;
import com.pethospital.knowledge.RagRetriever.Candidate;
import com.pethospital.knowledge.VectorStoreAdapter;
import com.pethospital.knowledge.VectorStoreAdapter.PointPayload;
import com.pethospital.knowledge.VectorStoreAdapter.VectorPoint;
import com.pethospital.shared.BusinessException;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import javax.sql.DataSource;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.testcontainers.containers.BindMode;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.startupcheck.OneShotStartupCheckStrategy;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.utility.DockerImageName;

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = {
    "springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true",
    "rag.embedding.enabled=true", "rag.qdrant.enabled=true", "rag.index.worker-enabled=false", "rag.qdrant.read-timeout-ms=1500"
})
@AutoConfigureMockMvc
class M1110IT {
    private static final long ADMIN = 212001;
    private static final long REVIEWER = 212002;
    private static final long DOCUMENT = 212010;
    private static final long LEGACY = 212011;
    private static final long CURRENT = 212012;
    private static final long LEGACY_CHUNK = 212013;
    private static final long REFERENCE = 212018;
    private static final String LEGACY_PROFILE = "a".repeat(64);
    private static final String LEGACY_TEXT = "旧版饮水护理：给猫提供干净的水碗，及时更换饮水。";
    private static final String CURRENT_TEXT = "猫的饮水护理：准备多个干净水碗，每天换水，可以尝试宠物饮水机或增加湿粮比例来补充水分。";
    private static final String QUERY = "如何鼓励猫咪多喝水？";
    private static final String QDRANT_KEY = "m1110-isolated-qdrant-fixture";
    private static final String EMBEDDING_TOKEN = "m1110-isolated-embedding-fixture";
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();
    private static final GenericContainer<?> QDRANT = new GenericContainer<>(DockerImageName.parse(
        "qdrant/qdrant:v1.20.0@sha256:9bfc89f9914fc14876a88c05270685921a55b8877b254a98bcc1cc2f0a424cd2"))
        .withExposedPorts(6333).withEnv("QDRANT__SERVICE__API_KEY", QDRANT_KEY)
        .waitingFor(Wait.forHttp("/collections").withHeader("api-key", QDRANT_KEY).forStatusCode(200));
    private static final GenericContainer<?> EMBEDDING = embeddingImage()
        .withFileSystemBind(modelRoot(), "/models", BindMode.READ_ONLY).withEnv("EMBEDDING_CACHE_DIR", "/models")
        .withEnv("EMBEDDING_INTERNAL_TOKEN", EMBEDDING_TOKEN).withExposedPorts(8188)
        .waitingFor(Wait.forHttp("/internal/health").withHeader("Authorization", "Bearer " + EMBEDDING_TOKEN)
            .forStatusCode(200).withStartupTimeout(Duration.ofSeconds(90)));

    @Autowired JdbcTemplate jdbc;
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired Rs256AccessTokenIssuer tokens;
    @Autowired KnowledgeIndexWorker worker;
    @Autowired EmbeddingIndexAdapter embedding;
    @Autowired VectorStoreAdapter vectors;
    @Autowired RagRetriever retriever;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        QDRANT.start();
        EMBEDDING.start();
        registry.add("spring.datasource.url", MYSQL::jdbcUrl);
        registry.add("spring.datasource.username", MYSQL::username);
        registry.add("spring.datasource.password", MYSQL::password);
        registry.add("rag.qdrant.endpoint", () -> endpoint(QDRANT, 6333));
        registry.add("rag.qdrant.api-key", () -> QDRANT_KEY);
        registry.add("rag.qdrant.collection", () -> "knowledge_recovery_m1110");
        registry.add("rag.embedding.endpoint", () -> endpoint(EMBEDDING, 8188));
        registry.add("rag.embedding.token", () -> EMBEDDING_TOKEN);
    }

    @AfterAll
    static void cleanup(@Autowired DataSource dataSource) throws Exception {
        try {
            MYSQL.close(dataSource);
        } finally {
            try (QDRANT; EMBEDDING) {
                // Containers hold only test fixtures.
            }
        }
    }

    @Test
    void pinnedCacheProducesNormalizedEmbeddingsWithNetworkDisabledAndMissingCacheFails() {
        try (var cached = oneShot("/models", """
            import math
            from embedding.model import load_model, QUERY_PREFIX
            vector = load_model().encode([QUERY_PREFIX + "猫砂盆怎么摆放？"], normalize_embeddings=True)[0]
            assert len(vector) == 512 and all(math.isfinite(value) for value in vector)
            assert abs(math.sqrt(sum(float(value) ** 2 for value in vector)) - 1) < 1e-5
            print("pinned-offline-model-ready")
            """).withFileSystemBind(modelRoot(), "/models", BindMode.READ_ONLY)) {
            cached.start();
            assertThat(cached.getLogs()).contains("pinned-offline-model-ready");
        }
        try (var missing = oneShot("/not-mounted", """
            from embedding.model import load_model
            try:
                load_model()
            except RuntimeError as failure:
                assert "缺少固定版本模型权重" in str(failure)
                print("missing-cache-rejected")
            else:
                raise AssertionError("model loaded from a missing cache")
            """)) {
            missing.start();
            assertThat(missing.getLogs()).contains("missing-cache-rejected");
        }
    }

    @Test
    void rebuildsCurrentProfileAndRecoversFromActualQdrantPauseWithoutChangingOldReference() throws Exception {
        seedLegacyPublication();
        var oldReference = citation();
        assertThat(oldReference).isEqualTo(Map.of(
            "knowledge_version_id", LEGACY, "chunk_id", LEGACY_CHUNK, "embedding_profile", LEGACY_PROFILE,
            "title_snapshot", "旧饮水护理", "source_snapshot", "https://example.org/legacy-water", "content_snapshot", LEGACY_TEXT));
        assertThat(retriever.retrieve(QUERY, "CAT", 5).status()).isEqualTo(RagRetriever.Status.INSUFFICIENT);

        var queue = request("/api/v1/staff/knowledge/versions/{id}/index-jobs", CURRENT, "m1110-current-profile-index",
            Map.of("version", 1, "embeddingProfile", EmbeddingIndexAdapter.PROFILE))
            .andExpect(status().isAccepted()).andReturn();
        long job = json.readTree(queue.getResponse().getContentAsString()).path("data").path("jobId").asLong();
        assertThat(worker.runOnce()).isTrue();
        assertThat(jdbc.queryForObject("SELECT status FROM knowledge_index_job WHERE id=?", String.class, job)).isEqualTo("READY");
        request("/api/v1/staff/knowledge/documents/{id}/publish", DOCUMENT, "m1110-current-profile-publish",
            Map.of("version", 1, "knowledgeVersionId", Long.toString(CURRENT)))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.activeVersionId").value(Long.toString(CURRENT)));
        assertCurrentSearch();

        var docker = QDRANT.getDockerClient();
        String container = QDRANT.getContainerId();
        docker.pauseContainerCmd(container).exec();
        try {
            assertThatThrownBy(() -> retriever.retrieve(QUERY, "CAT", 5))
                .isInstanceOfSatisfying(BusinessException.class, failure -> {
                    assertThat(failure.status).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
                    assertThat(failure.code).isEqualTo("KNOWLEDGE_SEARCH_UNAVAILABLE");
                });
        } finally {
            docker.unpauseContainerCmd(container).exec();
        }
        assertCurrentSearch();
        assertThat(citation()).isEqualTo(oldReference);
        var legacy = new PointPayload(Long.toString(LEGACY_CHUNK), Long.toString(DOCUMENT), Long.toString(LEGACY),
            "CAT", "CARE", LEGACY_PROFILE);
        assertThat(vectors.readPoints(List.of(legacy.pointId()))).containsEntry(legacy.pointId(), legacy);
    }

    private void assertCurrentSearch() {
        assertThat(retriever.retrieve(QUERY, "CAT", 5).candidates()).extracting(Candidate::knowledgeVersionId)
            .containsExactly(Long.toString(CURRENT));
    }

    private Map<String, Object> citation() {
        return jdbc.queryForMap("""
            SELECT r.knowledge_version_id,r.chunk_id,r.embedding_profile,r.title_snapshot,r.source_snapshot,r.content_snapshot
            FROM ai_reference r JOIN knowledge_version v ON v.id=r.knowledge_version_id AND v.document_id=r.document_id
            JOIN knowledge_chunk c ON c.id=r.chunk_id AND c.knowledge_version_id=v.id
            WHERE r.id=?
            """, REFERENCE);
    }

    private void seedLegacyPublication() {
        jdbc.update("INSERT INTO sys_user(id,username,display_name,status) VALUES (?,?,'恢复夹具','ACTIVE')", ADMIN, "m1110-admin");
        jdbc.update("INSERT INTO sys_user(id,username,display_name,status) VALUES (?,?,'恢复夹具','ACTIVE')", REVIEWER, "m1110-reviewer");
        jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code='ADMIN'", ADMIN, ADMIN);
        Instant now = Instant.now();
        jdbc.update("""
            INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,family_id,expires_at,last_seen_at,created_at)
            VALUES (?,?,'WEB',?,?,?,?,?)
            """, ADMIN, ADMIN, "%064d".formatted(ADMIN), "m1110-admin-session",
            Timestamp.from(now.plusSeconds(3600)), Timestamp.from(now), Timestamp.from(now));
        jdbc.update("""
            INSERT INTO knowledge_document(id,title,species_code,category_code,creator_user_id)
            VALUES (?,'饮水护理','CAT','CARE',?)
            """, DOCUMENT, ADMIN);
        seedApprovedVersion(LEGACY, 1, LEGACY_TEXT);
        seedApprovedVersion(CURRENT, 2, CURRENT_TEXT);
        jdbc.update("UPDATE knowledge_version SET published_at=UTC_TIMESTAMP(3),version=2 WHERE id=?", LEGACY);
        jdbc.update("UPDATE knowledge_document SET status='PUBLISHED',active_version_id=?,version=1 WHERE id=?", LEGACY, DOCUMENT);
        jdbc.update("""
            INSERT INTO knowledge_chunk(id,knowledge_version_id,ordinal,content,content_hash,token_estimate,splitter_version)
            VALUES (?,?,0,?,SHA2(?,256),25,?)
            """, LEGACY_CHUNK, LEGACY, LEGACY_TEXT, LEGACY_TEXT, EmbeddingIndexAdapter.SPLITTER);
        jdbc.update("""
            INSERT INTO knowledge_index_job(id,knowledge_version_id,embedding_profile,embedding_model,dimensions,
                distance_metric,splitter_version,status,indexed_chunks,expected_chunks,creator_user_id,idempotency_key)
            VALUES (212019,?,?,?,512,'COSINE',?,'READY',1,1,?,'m1110-legacy-profile-index')
            """, LEGACY, LEGACY_PROFILE, EmbeddingIndexAdapter.MODEL, EmbeddingIndexAdapter.SPLITTER, ADMIN);
        vectors.ensureCollection();
        var payload = new PointPayload(Long.toString(LEGACY_CHUNK), Long.toString(DOCUMENT), Long.toString(LEGACY),
            "CAT", "CARE", LEGACY_PROFILE);
        vectors.upsert(List.of(new VectorPoint(payload, embedding.embedPassages(List.of(LEGACY_TEXT)).getFirst())));
        seedReference();
    }

    private void seedApprovedVersion(long version, int number, String content) {
        jdbc.update("""
            INSERT INTO knowledge_version(id,document_id,version_no,content,source_title,source_url,content_hash,
                review_status,reviewer_user_id,reviewed_at,version)
            VALUES (?,?,?,?,'恢复夹具来源','https://example.org/legacy-water',SHA2(?,256),'APPROVED',?,UTC_TIMESTAMP(3),1)
            """, version, DOCUMENT, number, content, content, REVIEWER);
    }

    private void seedReference() {
        jdbc.update("INSERT INTO pet(id,owner_user_id,name,species_code) VALUES (212014,?,'恢复夹具宠物','CAT')", REVIEWER);
        jdbc.update("""
            INSERT INTO ai_session(id,user_id,pet_id,title,pet_snapshot_json)
            VALUES (212015,?,212014,'恢复夹具会话',JSON_OBJECT('speciesCode','CAT'))
            """, REVIEWER);
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,source,processing_status,client_message_id,request_hash)
            VALUES (212016,212015,1,'USER','饮水护理','USER','COMPLETED','m1110-reference-input',SHA2('fixture',256))
            """);
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,reply_to_id,source,processing_status,disclaimer)
            VALUES (212017,212015,2,'ASSISTANT','旧回答夹具',212016,'MODEL','COMPLETED','AI 生成可能有误，请以线下诊断为主')
            """);
        jdbc.update("""
            INSERT INTO ai_reference(id,assistant_message_id,document_id,knowledge_version_id,chunk_id,rank_no,
                score,title_snapshot,source_snapshot,content_snapshot,embedding_profile)
            VALUES (?,212017,?,?,?,1,0.770000,'旧饮水护理','https://example.org/legacy-water',?,?)
            """, REFERENCE, DOCUMENT, LEGACY, LEGACY_CHUNK, LEGACY_TEXT, LEGACY_PROFILE);
    }

    private ResultActions request(String path, long id, String key, Map<String, ?> request) throws Exception {
        String bearer = tokens.issue(ADMIN, ADMIN, 0, "WEB", List.of("ADMIN"), Instant.now(), 1800).value();
        return mvc.perform(post(path, id).header(HttpHeaders.AUTHORIZATION, "Bearer " + bearer)
            .header("Idempotency-Key", key).contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(request)));
    }

    private static GenericContainer<?> oneShot(String cache, String script) {
        return embeddingImage().withNetworkMode("none").withEnv("EMBEDDING_CACHE_DIR", cache)
            .withCommand("python", "-c", script).withStartupCheckStrategy(new OneShotStartupCheckStrategy());
    }

    private static GenericContainer<?> embeddingImage() {
        return new GenericContainer<>(DockerImageName.parse("pet-hospital-embedding:m1104"))
            .withEnv("HF_HUB_OFFLINE", "1").withEnv("OMP_NUM_THREADS", "2");
    }

    private static String modelRoot() {
        return Path.of("..", ".local", "embedding", "models").toAbsolutePath().normalize().toString();
    }

    private static String endpoint(GenericContainer<?> container, int port) {
        return "http://" + container.getHost() + ":" + container.getMappedPort(port);
    }
}
