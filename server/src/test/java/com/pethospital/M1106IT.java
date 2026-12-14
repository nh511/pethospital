package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.identity.Rs256AccessTokenIssuer;
import com.pethospital.knowledge.EmbeddingIndexAdapter;
import com.pethospital.knowledge.KnowledgeIndexException;
import com.pethospital.knowledge.KnowledgeIndexService;
import com.pethospital.knowledge.KnowledgeIndexWorker;
import com.pethospital.knowledge.VectorStoreAdapter;
import com.pethospital.knowledge.VectorStoreAdapter.PointPayload;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import javax.sql.DataSource;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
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
    "springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true", "rag.index.batch-size=2",
    "rag.embedding.enabled=true", "rag.qdrant.enabled=true", "rag.index.worker-enabled=false"
})
@AutoConfigureMockMvc
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M1106IT {
    private static final String QDRANT_KEY = "m1106-qdrant-test-fixture";
    private static final String EMBEDDING_TOKEN = "m1106-embedding-test-fixture";
    private static final String CREATE = "/api/v1/staff/knowledge/versions/{id}/index-jobs";
    private static final String JOB = "/api/v1/staff/knowledge/index-jobs/{id}";
    private static final long ADMIN = 211601;
    private static final long DOCTOR = 211602;
    private static final String PROFILE = EmbeddingIndexAdapter.PROFILE;
    private static final AtomicInteger FAIL_EMBEDDING_BATCH = new AtomicInteger();
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();
    private static final GenericContainer<?> QDRANT = new GenericContainer<>(DockerImageName.parse(
        "qdrant/qdrant:v1.20.0@sha256:9bfc89f9914fc14876a88c05270685921a55b8877b254a98bcc1cc2f0a424cd2"))
        .withExposedPorts(6333).withEnv("QDRANT__SERVICE__API_KEY", QDRANT_KEY)
        .waitingFor(Wait.forHttp("/collections").withHeader("api-key", QDRANT_KEY).forStatusCode(200));
    private static final GenericContainer<?> EMBEDDING = new GenericContainer<>(DockerImageName.parse(
        "pet-hospital-embedding:m1104"))
        .withFileSystemBind(modelRoot().toString(), "/models", BindMode.READ_ONLY)
        .withEnv("EMBEDDING_CACHE_DIR", "/models").withEnv("HF_HUB_OFFLINE", "1").withEnv("OMP_NUM_THREADS", "2")
        .withEnv("EMBEDDING_INTERNAL_TOKEN", EMBEDDING_TOKEN).withExposedPorts(8188)
        .waitingFor(Wait.forHttp("/internal/health").withHeader("Authorization", "Bearer " + EMBEDDING_TOKEN)
            .forStatusCode(200).withStartupTimeout(Duration.ofSeconds(90)));
    private static final ExecutorService RELAY_THREADS = Executors.newVirtualThreadPerTaskExecutor();
    private static final HttpClient RELAY_HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
    private static HttpServer relay;

    @Autowired JdbcTemplate jdbc;
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired Rs256AccessTokenIssuer tokens;
    @Autowired KnowledgeIndexService jobs;
    @Autowired KnowledgeIndexWorker worker;
    @Autowired VectorStoreAdapter vectors;

    @DynamicPropertySource
    static void databaseAndGateways(DynamicPropertyRegistry registry) throws IOException {
        QDRANT.start();
        EMBEDDING.start();
        relay = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        relay.setExecutor(RELAY_THREADS);
        relay.createContext("/internal", M1106IT::relayEmbedding);
        relay.start();
        registry.add("spring.datasource.url", MYSQL::jdbcUrl);
        registry.add("spring.datasource.username", MYSQL::username);
        registry.add("spring.datasource.password", MYSQL::password);
        registry.add("rag.qdrant.endpoint", () -> endpoint(QDRANT, 6333));
        registry.add("rag.qdrant.api-key", () -> QDRANT_KEY);
        registry.add("rag.qdrant.collection", () -> "knowledge_index_m1106");
        registry.add("rag.embedding.endpoint", () -> "http://127.0.0.1:" + relay.getAddress().getPort());
        registry.add("rag.embedding.token", () -> EMBEDDING_TOKEN);
    }

    @BeforeAll
    void seedActors() {
        seedActor(ADMIN, "ADMIN");
        seedActor(DOCTOR, "DOCTOR");
        jdbc.update("INSERT INTO doctor_profile(id,user_id,doctor_name,status) VALUES (?,?,'测试医生','ACTIVE')", DOCTOR, DOCTOR);
    }

    @AfterAll
    static void cleanup(@Autowired DataSource dataSource) throws Exception {
        if (relay != null) {
            relay.stop(0);
        }
        RELAY_THREADS.close();
        RELAY_HTTP.close();
        try {
            MYSQL.close(dataSource);
        } finally {
            try (QDRANT; EMBEDDING) {
                // Containers hold only the isolated fixtures.
            }
        }
    }

    @Test
    void approvedVersionQueuesOnceAndRealWorkerVerifiesVectorsBeforeReady() throws Exception {
        long version = 211611;
        long draft = 211612;
        seedVersion(version, true, "a ".repeat(900));
        seedVersion(draft, false, "未审核夹具");
        queue(draft, "m1106-draft-rejected", admin()).andExpect(status().isConflict())
            .andExpect(jsonPath("$.code").value("KNOWLEDGE_VERSION_NOT_APPROVED"));
        queue(version, "m1106-doctor-rejected", doctor()).andExpect(status().isForbidden());

        CountDownLatch start = new CountDownLatch(1);
        String token = admin();
        String first = "m1106-job-race-first";
        long job;
        try (var threads = Executors.newFixedThreadPool(2)) {
            var left = threads.submit(() -> awaitAndQueue(start, version, first, token));
            var right = threads.submit(() -> awaitAndQueue(start, version, "m1106-job-race-second", token));
            start.countDown();
            job = left.get(20, TimeUnit.SECONDS);
            assertThat(right.get(20, TimeUnit.SECONDS)).isEqualTo(job);
        }
        assertThat(jobId(queue(version, first, token).andExpect(status().isAccepted()))).isEqualTo(job);
        assertThat(count("SELECT COUNT(*) FROM knowledge_index_job WHERE knowledge_version_id=?", version)).isOne();
        mvc.perform(get(JOB, job).header(HttpHeaders.AUTHORIZATION, doctor())).andExpect(status().isOk())
            .andExpect(jsonPath("$.data.status").value("QUEUED"));
        mvc.perform(patch("/api/v1/staff/knowledge/documents/{id}", documentId(version))
                .header(HttpHeaders.AUTHORIZATION, admin()).contentType(MediaType.APPLICATION_JSON)
                .content("{\"version\":0,\"speciesCode\":\"DOG\"}"))
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("KNOWLEDGE_INDEX_LABELS_FROZEN"));
        assertThat(worker.runOnce()).isTrue();
        assertReady(job, version);
    }

    @Test
    void secondEmbeddingBatchFailureKeepsJobFailedAndRetryReusesImmutableChunks() throws Exception {
        long version = 211621;
        seedVersion(version, true, "a ".repeat(900));
        long failed = jobId(queue(version, "m1106-fault-first-job", admin()).andExpect(status().isAccepted()));
        FAIL_EMBEDDING_BATCH.set(2);
        try {
            assertThat(worker.runOnce()).isTrue();
        } finally {
            FAIL_EMBEDDING_BATCH.set(0);
        }
        mvc.perform(get(JOB, failed).header(HttpHeaders.AUTHORIZATION, admin())).andExpect(status().isOk())
            .andExpect(jsonPath("$.data.status").value("FAILED"))
            .andExpect(jsonPath("$.data.indexedChunks").value(2))
            .andExpect(jsonPath("$.data.errorCode").value("EMBEDDING_UNAVAILABLE"));
        assertThat(count("""
            SELECT COUNT(*) FROM ai_call_log WHERE business_ref=? AND status='FAILED'
              AND error_code='EMBEDDING_UNAVAILABLE' AND input_snapshot_json IS NULL
            """, "INDEX_JOB:" + failed)).isOne();
        List<String> before = chunkIds(version);
        assertThat(before.size()).isGreaterThan(2);
        assertThat(pointCount(version)).isEqualTo(2);

        long retry = jobId(queue(version, "m1106-fault-retry-job", admin()).andExpect(status().isAccepted()));
        assertThat(retry).isNotEqualTo(failed);
        assertThat(worker.runOnce()).isTrue();
        assertReady(retry, version);
        assertThat(chunkIds(version)).containsExactlyElementsOf(before);
        assertThat(pointCount(version)).isEqualTo(before.size());
        assertThat(count("SELECT attempt_no FROM knowledge_index_job WHERE id=?", retry)).isEqualTo(2);
    }

    @Test
    void staleWorkerCannotFinishAndRecoveryCompletesTheSameJob() throws Exception {
        long version = 211631;
        seedVersion(version, true, "a ".repeat(350));
        long job = jobId(queue(version, "m1106-lease-recovery", admin()).andExpect(status().isAccepted()));
        var stale = jobs.claim();
        assertThat(stale.jobId()).isEqualTo(job);
        long call = jobs.beginCall(stale, 0, 2);
        expire(job);
        var replacement = jobs.claim();
        assertThat(replacement.jobId()).isEqualTo(job);
        assertThat(replacement.token()).isNotEqualTo(stale.token());
        jobs.finishCall(call, 2, null);
        assertThat(jdbc.queryForObject("SELECT status FROM ai_call_log WHERE id=?", String.class, call))
            .isEqualTo("FAILED_UNKNOWN");
        assertThatThrownBy(() -> jobs.complete(stale)).isInstanceOfSatisfying(KnowledgeIndexException.class,
            failure -> assertThat(failure.code()).isEqualTo("INDEX_LEASE_LOST"));
        jobs.fail(stale, "STALE_WORKER");
        assertThat(jdbc.queryForObject("SELECT worker_token FROM knowledge_index_job WHERE id=?", String.class, job))
            .isEqualTo(replacement.token());
        expire(job);
        assertThat(worker.runOnce()).isTrue();
        assertReady(job, version);
    }

    @Test
    void aDifferentHistoricalSplitterCannotOverwriteStoredChunks() throws Exception {
        long version = 211641;
        seedVersion(version, true, "当前正文夹具");
        jdbc.update("""
            INSERT INTO knowledge_chunk(id,knowledge_version_id,ordinal,content,content_hash,token_estimate,splitter_version)
            VALUES (211642,?,0,'历史片段',SHA2('历史片段',256),6,'legacy-splitter')
            """, version);
        long job = jobId(queue(version, "m1106-history-splitter", admin()).andExpect(status().isAccepted()));
        assertThat(worker.runOnce()).isTrue();
        mvc.perform(get(JOB, job).header(HttpHeaders.AUTHORIZATION, admin())).andExpect(status().isOk())
            .andExpect(jsonPath("$.data.status").value("FAILED"))
            .andExpect(jsonPath("$.data.errorCode").value("INDEX_CHUNKS_IMMUTABLE"));
        assertThat(jdbc.queryForObject("SELECT content FROM knowledge_chunk WHERE id=211642", String.class))
            .isEqualTo("历史片段");
        assertThat(count("SELECT COUNT(*) FROM ai_call_log WHERE business_ref=?", "INDEX_JOB:" + job)).isZero();
    }

    private void assertReady(long job, long version) throws Exception {
        List<String> chunks = chunkIds(version);
        assertThat(chunks).isNotEmpty();
        mvc.perform(get(JOB, job).header(HttpHeaders.AUTHORIZATION, doctor())).andExpect(status().isOk())
            .andExpect(jsonPath("$.data.status").value("READY"))
            .andExpect(jsonPath("$.data.expectedChunks").value(chunks.size()))
            .andExpect(jsonPath("$.data.indexedChunks").value(chunks.size()));
        assertThat(count("""
            SELECT COUNT(*) FROM knowledge_index_job WHERE id=? AND active_guard IS NULL
              AND worker_token IS NULL AND lease_until IS NULL AND finished_at IS NOT NULL
            """, job)).isOne();
        var ids = chunks.stream().map(chunk -> new PointPayload(chunk, Long.toString(documentId(version)),
            Long.toString(version), "CAT", "CARE", PROFILE).pointId()).toList();
        assertThat(vectors.readPoints(ids)).hasSize(chunks.size());
        assertThat(count("""
            SELECT COUNT(*) FROM ai_call_log WHERE business_ref=? AND status='COMPLETED'
              AND input_snapshot_json IS NULL AND prompt_tokens>0 AND latency_ms>=0
            """, "INDEX_JOB:" + job)).isEqualTo((chunks.size() + 1) / 2);
    }

    private long awaitAndQueue(CountDownLatch start, long version, String key, String auth) throws Exception {
        if (!start.await(10, TimeUnit.SECONDS)) {
            throw new IllegalStateException("未同步启动排队请求");
        }
        return jobId(queue(version, key, auth).andExpect(status().isAccepted()));
    }

    private ResultActions queue(long version, String key, String auth) throws Exception {
        return mvc.perform(post(CREATE, version).header(HttpHeaders.AUTHORIZATION, auth).header("Idempotency-Key", key)
            .contentType(MediaType.APPLICATION_JSON).content("""
                {"version":0,"embeddingProfile":"%s"}
                """.formatted(PROFILE)));
    }

    private long jobId(ResultActions result) throws Exception {
        return json.readTree(result.andReturn().getResponse().getContentAsString()).path("data").path("jobId").asLong();
    }

    private List<String> chunkIds(long version) {
        return jdbc.queryForList("SELECT CAST(id AS CHAR) FROM knowledge_chunk WHERE knowledge_version_id=? ORDER BY ordinal",
            String.class, version);
    }

    private int pointCount(long version) throws Exception {
        Map<String, Object> criteria = Map.of("exact", true, "filter", Map.of("must", List.of(
            Map.of("key", "versionId", "match", Map.of("value", Long.toString(version))),
            Map.of("key", "embeddingProfile", "match", Map.of("value", PROFILE)))));
        var request = HttpRequest.newBuilder(URI.create(endpoint(QDRANT, 6333)
            + "/collections/knowledge_index_m1106/points/count"))
            .timeout(Duration.ofSeconds(10)).header("api-key", QDRANT_KEY).header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(criteria))).build();
        var reply = RELAY_HTTP.send(request, HttpResponse.BodyHandlers.ofString());
        assertThat(reply.statusCode()).isEqualTo(200);
        return json.readTree(reply.body()).path("result").path("count").asInt(-1);
    }

    private int count(String sql, Object... args) {
        return jdbc.queryForObject(sql, Integer.class, args);
    }

    private void expire(long job) {
        jdbc.update("UPDATE knowledge_index_job SET lease_until=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE id=?", job);
    }

    private void seedVersion(long id, boolean approved, String content) {
        jdbc.update("""
            INSERT INTO knowledge_document(id,title,species_code,category_code,creator_user_id)
            VALUES (?,'知识索引测试','CAT','CARE',?)
            """, documentId(id), ADMIN);
        jdbc.update("""
            INSERT INTO knowledge_version(id,document_id,version_no,content,source_title,source_url,content_hash)
            VALUES (?,?,1,?,'夹具来源','https://example.org/index',SHA2(?,256))
            """, id, documentId(id), content, content);
        if (approved) {
            jdbc.update("""
                UPDATE knowledge_version SET review_status='APPROVED',reviewer_user_id=?,reviewed_at=UTC_TIMESTAMP(3)
                WHERE id=?
                """, DOCTOR, id);
        }
    }

    private static long documentId(long version) {
        return version + 100;
    }

    private void seedActor(long user, String role) {
        jdbc.update("INSERT INTO sys_user(id,username,display_name,status) VALUES (?,?,'索引夹具账号','ACTIVE')",
            user, "m1106-" + user);
        jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code=?", user, user, role);
        Instant now = Instant.now();
        jdbc.update("""
            INSERT INTO auth_session(id,user_id,client_type,refresh_token_hash,family_id,expires_at,last_seen_at,created_at)
            VALUES (?,?,'WEB',?,?,?,?,?)
            """, user, user, "%064d".formatted(user), "m1106-" + user,
            Timestamp.from(now.plusSeconds(3600)), Timestamp.from(now), Timestamp.from(now));
    }

    private String admin() {
        return bearer(ADMIN, "ADMIN");
    }

    private String doctor() {
        return bearer(DOCTOR, "DOCTOR");
    }

    private String bearer(long user, String role) {
        return "Bearer " + tokens.issue(user, user, 0, "WEB", List.of(role), Instant.now(), 1800).value();
    }

    private static Path modelRoot() {
        Path root = Path.of("..", ".local", "embedding", "models").toAbsolutePath().normalize();
        if (!Files.isRegularFile(root.resolve(EmbeddingIndexAdapter.REVISION).resolve("model.safetensors"))) {
            throw new IllegalStateException("Prepare the pinned model with embedding/README.md before M1106IT");
        }
        return root;
    }

    private static String endpoint(GenericContainer<?> container, int port) {
        return "http://" + container.getHost() + ":" + container.getMappedPort(port);
    }

    private static void relayEmbedding(HttpExchange exchange) throws IOException {
        try {
            String path = exchange.getRequestURI().getPath();
            if ("/internal/embeddings".equals(path) && FAIL_EMBEDDING_BATCH.getAndUpdate(value -> Math.max(value - 1, 0)) == 1) {
                exchange.sendResponseHeaders(503, -1);
                return;
            }
            HttpRequest request = HttpRequest.newBuilder(URI.create(endpoint(EMBEDDING, 8188) + path))
                .timeout(Duration.ofSeconds(35)).header("Authorization", "Bearer " + EMBEDDING_TOKEN)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofByteArray(exchange.getRequestBody().readAllBytes())).build();
            var response = RELAY_HTTP.send(request, HttpResponse.BodyHandlers.ofByteArray());
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(response.statusCode(), response.body().length);
            exchange.getResponseBody().write(response.body());
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            exchange.sendResponseHeaders(503, -1);
        } finally {
            exchange.close();
        }
    }
}
