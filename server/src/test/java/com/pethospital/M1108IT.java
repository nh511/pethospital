package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.identity.Rs256AccessTokenIssuer;
import com.pethospital.knowledge.EmbeddingIndexAdapter;
import com.pethospital.knowledge.RagRetriever;
import com.pethospital.knowledge.RagRetriever.Candidate;
import com.pethospital.knowledge.VectorStoreAdapter;
import com.pethospital.knowledge.VectorStoreAdapter.PointPayload;
import com.pethospital.knowledge.VectorStoreAdapter.VectorPoint;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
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
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.testcontainers.containers.BindMode;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.utility.DockerImageName;

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = {
    "springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true",
    "rag.embedding.enabled=true", "rag.qdrant.enabled=true", "rag.index.worker-enabled=false"
})
@AutoConfigureMockMvc
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M1108IT {
    private static final long ADMIN = 211801;
    private static final long DOCTOR = 211802;
    private static final long OWNER = 211803;
    private static final long INACTIVE_DOCTOR = 211804;
    private static final String PREVIEW = "/api/v1/staff/knowledge/search-preview";
    private static final String QUERY = "如何鼓励猫咪多喝水？";
    private static final String UNRELATED = "怎样给相机更换镜头？";
    private static final String DRINKING = "猫的饮水护理：准备多个干净水碗，每天换水，可以尝试宠物饮水机或增加湿粮比例来补充水分。";
    private static final String GROOMING = "猫咪日常梳毛：用柔软的梳子轻轻清理浮毛，梳理时留意皮肤是否异常。";
    private static final String PROFILE = EmbeddingIndexAdapter.PROFILE;
    private static final String QDRANT_KEY = "m1108-isolated-qdrant-fixture";
    private static final String EMBEDDING_TOKEN = "m1108-isolated-embedding-fixture";
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();
    private static final GenericContainer<?> QDRANT = new GenericContainer<>(DockerImageName.parse(
        "qdrant/qdrant:v1.20.0@sha256:9bfc89f9914fc14876a88c05270685921a55b8877b254a98bcc1cc2f0a424cd2"))
        .withExposedPorts(6333).withEnv("QDRANT__SERVICE__API_KEY", QDRANT_KEY)
        .waitingFor(Wait.forHttp("/collections").withHeader("api-key", QDRANT_KEY).forStatusCode(200));
    private static final GenericContainer<?> EMBEDDING = new GenericContainer<>(DockerImageName.parse("pet-hospital-embedding:m1104"))
        .withFileSystemBind(Path.of("..", ".local", "embedding", "models").toAbsolutePath().normalize().toString(),
            "/models", BindMode.READ_ONLY)
        .withEnv("EMBEDDING_CACHE_DIR", "/models").withEnv("HF_HUB_OFFLINE", "1").withEnv("OMP_NUM_THREADS", "2")
        .withEnv("EMBEDDING_INTERNAL_TOKEN", EMBEDDING_TOKEN).withExposedPorts(8188)
        .waitingFor(Wait.forHttp("/internal/health").withHeader("Authorization", "Bearer " + EMBEDDING_TOKEN)
            .forStatusCode(200).withStartupTimeout(Duration.ofSeconds(90)));

    @Autowired JdbcTemplate jdbc;
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired Rs256AccessTokenIssuer tokens;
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
        registry.add("rag.qdrant.collection", () -> "knowledge_retrieval_m1108");
        registry.add("rag.embedding.endpoint", () -> endpoint(EMBEDDING, 8188));
        registry.add("rag.embedding.token", () -> EMBEDDING_TOKEN);
    }

    @BeforeAll
    void fixtures() {
        seedActor(ADMIN, "ADMIN", "WEB");
        seedActor(DOCTOR, "DOCTOR", "WEB");
        seedActor(OWNER, "USER", "MINI");
        seedActor(INACTIVE_DOCTOR, "DOCTOR", "WEB");
        jdbc.update("INSERT INTO doctor_profile(id,user_id,doctor_name,status) VALUES (?,?,'测试医生','ACTIVE')", DOCTOR, DOCTOR);
        vectors.ensureCollection();
        var passages = embedding.embedPassages(List.of(DRINKING, GROOMING));
        var drinkVector = passages.getFirst();
        var exactQueryVector = embedding.embedQuery(QUERY);
        List<VectorPoint> points = new ArrayList<>();

        seedDocument(211810, "CAT");
        seedDocument(211811, "COMMON");
        seedDocument(211812, "DOG");
        points.add(seedVersion(211810, 211821, 1, "CAT", DRINKING, true, PROFILE, 512, drinkVector));
        points.add(seedVersion(211811, 211822, 1, "COMMON", DRINKING, true, PROFILE, 512, drinkVector));
        points.add(seedVersion(211812, 211823, 1, "DOG", DRINKING, true, PROFILE, 512, exactQueryVector));
        setPointer(211810, 211821, "PUBLISHED");
        setPointer(211811, 211822, "PUBLISHED");
        setPointer(211812, 211823, "PUBLISHED");

        seedDocument(211813, "CAT");
        points.add(seedVersion(211813, 211824, 1, "CAT", DRINKING, true, PROFILE, 512, exactQueryVector));
        setPointer(211813, 211824, "OFFLINE");
        seedDocument(211814, "CAT");
        points.add(seedVersion(211814, 211825, 1, "CAT", DRINKING, true, PROFILE, 512, exactQueryVector));
        points.add(seedVersion(211814, 211826, 2, "CAT", GROOMING, true, PROFILE, 512, passages.get(1)));
        setPointer(211814, 211826, "PUBLISHED");
        seedDocument(211815, "CAT");
        points.add(seedVersion(211815, 211827, 1, "CAT", DRINKING, false, PROFILE, 512, exactQueryVector));
        setPointer(211815, 211827, "PUBLISHED");
        seedDocument(211816, "CAT");
        points.add(seedVersion(211816, 211828, 1, "CAT", DRINKING, true, PROFILE, 384, exactQueryVector));
        setPointer(211816, 211828, "PUBLISHED");
        seedDocument(211817, "CAT");
        points.add(seedVersion(211817, 211829, 1, "CAT", DRINKING, true, "previous-profile", 512, exactQueryVector));
        setPointer(211817, 211829, "PUBLISHED");

        for (int index = 0; index < 21; index++) {
            points.add(point(210000 + index, 210100 + index, 210200 + index, "CAT", PROFILE, exactQueryVector));
        }
        vectors.upsert(points);
    }

    @AfterAll
    static void cleanup() {
        try (MYSQL; QDRANT; EMBEDDING) {
            // Containers hold only test fixtures.
        }
    }

    @Test
    void widensInitialSearchAndReturnsOnlyCurrentApprovedMatchingSpeciesAndProfile() throws Exception {
        var queryVector = embedding.embedQuery(QUERY);
        var initial = vectors.search(PROFILE, List.of("CAT", "COMMON"), queryVector, 20);
        assertThat(initial).hasSize(20).noneMatch(hit -> List.of("211821", "211822").contains(hit.payload().versionId()));
        var raw = vectors.search(PROFILE, List.of("CAT", "COMMON"), queryVector, 100);
        assertThat(raw).extracting(hit -> hit.payload().versionId())
            .contains("211821", "211822", "211824", "211825", "211827", "211828").doesNotContain("211823", "211829");

        preview(ADMIN, "ADMIN", "WEB", Map.of("query", QUERY, "speciesCode", "cat", "topK", 5))
            .andExpect(status().isOk()).andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"))
            .andExpect(jsonPath("$.data.status").value("FOUND")).andExpect(jsonPath("$.data.candidates.length()").value(2))
            .andExpect(jsonPath("$.data.candidates[0].knowledgeVersionId").value("211821"))
            .andExpect(jsonPath("$.data.candidates[0].sourceTitle").value("检索夹具来源"))
            .andExpect(jsonPath("$.data.candidates[0].content").value(DRINKING))
            .andExpect(jsonPath("$.data.candidates[1].speciesCode").value("COMMON"));
        var shared = retriever.retrieve(QUERY, "CAT", 5);
        assertThat(shared.status()).isEqualTo(RagRetriever.Status.FOUND);
        assertThat(shared.candidates()).extracting(Candidate::knowledgeVersionId).containsExactly("211821", "211822");
        assertThat(shared.candidates()).allSatisfy(candidate -> assertThat(candidate.score()).isBetween(0.70, 0.74));
    }

    @Test
    void distinguishesInsufficientEvidenceFromSuccessfulResultsAndAppliesTopK() throws Exception {
        preview(DOCTOR, "DOCTOR", "WEB", Map.of("query", UNRELATED, "speciesCode", "CAT"))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value("INSUFFICIENT"))
            .andExpect(jsonPath("$.data.message").value("知识库资料不足"))
            .andExpect(jsonPath("$.data.candidates").isEmpty());
        preview(DOCTOR, "DOCTOR", "WEB", Map.of("query", QUERY, "speciesCode", "CAT", "topK", 1))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.candidates.length()").value(1));
        assertThat(retriever.retrieve(QUERY, "COMMON", 5).candidates()).extracting(Candidate::speciesCode)
            .containsExactly("COMMON");
    }

    @Test
    void checksStaffIdentityAndRejectsMalformedInput() throws Exception {
        var body = Map.of("query", QUERY, "speciesCode", "CAT");
        preview(OWNER, "USER", "MINI", body).andExpect(status().isForbidden());
        preview(INACTIVE_DOCTOR, "DOCTOR", "WEB", body).andExpect(status().isForbidden());
        preview(ADMIN, "ADMIN", "WEB", Map.of("query", QUERY, "speciesCode", "CAT", "topK", 11))
            .andExpect(status().isBadRequest());
        preview(ADMIN, "ADMIN", "WEB", Map.of("query", QUERY, "speciesCode", "CAT", "embeddingProfile", PROFILE))
            .andExpect(status().isBadRequest());
    }

    private ResultActions preview(long user, String role, String client, Map<String, ?> body) throws Exception {
        String bearer = tokens.issue(user, user, 0, client, List.of(role), Instant.now(), 1800).value();
        return mvc.perform(post(PREVIEW).header(HttpHeaders.AUTHORIZATION, "Bearer " + bearer)
            .header("Idempotency-Key", "m1108-preview-fixture").contentType(MediaType.APPLICATION_JSON)
            .content(json.writeValueAsString(body)));
    }

    private void seedActor(long user, String role, String client) {
        jdbc.update("INSERT INTO sys_user(id,username,display_name,status) VALUES (?,?,'检索夹具账号','ACTIVE')",
            user, "m1108-" + user);
        jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code=?", user, user, role);
        Instant now = Instant.now();
        jdbc.update("""
            INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,family_id,expires_at,last_seen_at,created_at)
            VALUES (?,?,?,?,?,?,?,?)
            """, user, user, client, "%064d".formatted(user), "m1108-" + user,
            Timestamp.from(now.plusSeconds(3600)), Timestamp.from(now), Timestamp.from(now));
    }

    private void seedDocument(long id, String species) {
        jdbc.update("""
            INSERT INTO knowledge_document(id,title,species_code,category_code,creator_user_id)
            VALUES (?,'检索夹具标题',?,'CARE',?)
            """, id, species, ADMIN);
    }

    private VectorPoint seedVersion(long document, long id, int number, String species, String content, boolean approved,
        String profile, int dimension, List<Double> vector) {
        jdbc.update("""
            INSERT INTO knowledge_version(id,document_id,version_no,content,source_title,source_url,content_hash)
            VALUES (?,?,?,?,'检索夹具来源','https://example.org/retrieval',SHA2(?,256))
            """, id, document, number, content, content);
        if (approved) {
            jdbc.update("""
                UPDATE knowledge_version SET review_status='APPROVED',reviewer_user_id=?,reviewed_at=UTC_TIMESTAMP(3),
                    published_at=UTC_TIMESTAMP(3) WHERE id=?
                """, DOCTOR, id);
        }
        jdbc.update("""
            INSERT INTO knowledge_chunk(id,knowledge_version_id,ordinal,content,content_hash,token_estimate,splitter_version)
            VALUES (?,?,0,?,SHA2(?,256),90,?)
            """, id + 1000, id, content, content, EmbeddingIndexAdapter.SPLITTER);
        jdbc.update("""
            INSERT INTO knowledge_index_job(id,knowledge_version_id,embedding_profile,embedding_model,dimensions,
                distance_metric,splitter_version,status,indexed_chunks,expected_chunks,creator_user_id,idempotency_key)
            VALUES (?,?,?,?,?,'COSINE',?,'READY',1,1,?,?)
            """, id + 2000, id, profile, EmbeddingIndexAdapter.MODEL, dimension, EmbeddingIndexAdapter.SPLITTER,
            ADMIN, "m1108-index-" + id);
        return point(id + 1000, document, id, species, profile, vector);
    }

    private void setPointer(long document, long version, String status) {
        jdbc.update("UPDATE knowledge_document SET status=?,active_version_id=? WHERE id=?", status, version, document);
    }

    private static VectorPoint point(long chunk, long document, long version, String species, String profile, List<Double> vector) {
        return new VectorPoint(new PointPayload(Long.toString(chunk), Long.toString(document), Long.toString(version), species,
            "CARE", profile), vector);
    }

    private static String endpoint(GenericContainer<?> container, int port) {
        return "http://" + container.getHost() + ":" + container.getMappedPort(port);
    }
}
