package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.ai.ConsultationWorker;
import com.pethospital.identity.ConsentPurpose;
import com.pethospital.identity.PolicyCatalog;
import com.pethospital.knowledge.EmbeddingIndexAdapter;
import com.pethospital.knowledge.RagRetriever;
import com.pethospital.knowledge.VectorStoreAdapter;
import com.pethospital.knowledge.VectorStoreAdapter.PointPayload;
import com.pethospital.knowledge.VectorStoreAdapter.VectorPoint;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.stream.StreamSupport;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.BindMode;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.utility.DockerImageName;

@Tag(TestTags.REAL_SERVICE)
@SpringBootTest(properties = {"springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true",
    "rag.embedding.enabled=true", "rag.qdrant.enabled=true", "rag.index.worker-enabled=false",
    "ai.consultation.worker-enabled=false"})
class M1209IT {
    private static final long OWNER = 212901;
    private static final long PET = 212902;
    private static final long SESSION = 212903;
    private static final long DOCUMENT = 212910;
    private static final long VERSION = 212911;
    private static final long CHUNK = 212912;
    private static final String VECTOR_KEY = "m1209-isolated-vector-fixture";
    private static final String EMBEDDING_TOKEN = "m1209-isolated-embedding-fixture";
    private static final String ENDPOINT = "https://api.deepseek.com";
    private static MySqlTestContainer mysql;
    private static GenericContainer<?> vectors;
    private static GenericContainer<?> embeddings;

    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper json;
    @Autowired PolicyCatalog policies;
    @Autowired ConsultationWorker worker;
    @Autowired EmbeddingIndexAdapter embedding;
    @Autowired VectorStoreAdapter vectorStore;
    @Autowired RagRetriever retriever;

    @DynamicPropertySource
    static void environment(DynamicPropertyRegistry registry) {
        if (!"true".equalsIgnoreCase(System.getenv("RUN_DEEPSEEK_LIVE"))
            || System.getenv("DEEPSEEK_API_KEY") == null || System.getenv("DEEPSEEK_API_KEY").isBlank()) {
            throw new IllegalStateException("M1209IT requires RUN_DEEPSEEK_LIVE=true and a real DEEPSEEK_API_KEY");
        }
        mysql = MySqlTestContainer.start();
        vectors = new GenericContainer<>(DockerImageName.parse(
            "qdrant/qdrant:v1.20.0@sha256:9bfc89f9914fc14876a88c05270685921a55b8877b254a98bcc1cc2f0a424cd2"))
            .withExposedPorts(6333).withEnv("QDRANT__SERVICE__API_KEY", VECTOR_KEY)
            .waitingFor(Wait.forHttp("/collections").withHeader("api-key", VECTOR_KEY).forStatusCode(200));
        embeddings = new GenericContainer<>(DockerImageName.parse("pet-hospital-embedding:m1104"))
            .withFileSystemBind(Path.of("..", ".local", "embedding", "models").toAbsolutePath().normalize().toString(),
                "/models", BindMode.READ_ONLY)
            .withEnv("EMBEDDING_CACHE_DIR", "/models").withEnv("HF_HUB_OFFLINE", "1").withEnv("OMP_NUM_THREADS", "2")
            .withEnv("EMBEDDING_INTERNAL_TOKEN", EMBEDDING_TOKEN).withExposedPorts(8188)
            .waitingFor(Wait.forHttp("/internal/health").withHeader("Authorization", "Bearer " + EMBEDDING_TOKEN)
                .forStatusCode(200).withStartupTimeout(Duration.ofSeconds(90)));
        vectors.start();
        embeddings.start();
        registry.add("spring.datasource.url", mysql::jdbcUrl);
        registry.add("spring.datasource.username", mysql::username);
        registry.add("spring.datasource.password", mysql::password);
        registry.add("rag.qdrant.endpoint", () -> endpoint(vectors, 6333));
        registry.add("rag.qdrant.api-key", () -> VECTOR_KEY);
        registry.add("rag.qdrant.collection", () -> "consultation_live_m1209");
        registry.add("rag.embedding.endpoint", () -> endpoint(embeddings, 8188));
        registry.add("rag.embedding.token", () -> EMBEDDING_TOKEN);
        registry.add("ai.deepseek.endpoint", () -> ENDPOINT);
    }

    @AfterAll
    static void cleanup() {
        if (embeddings != null) {
            embeddings.close();
        }
        if (vectors != null) {
            vectors.close();
        }
        if (mysql != null) {
            mysql.close();
        }
    }

    @Test
    void twoRealRoundsUsePriorContextAndCitationsAndEmergencySkipsModel() throws Exception {
        JsonNode fixture;
        try (var input = Objects.requireNonNull(getClass().getResourceAsStream("/knowledge/m11-09-evaluation-v1.json"))) {
            fixture = json.readTree(input);
        }
        var source = find(fixture.path("documents"), "key", "cat-water");
        String first = find(fixture.path("queries"), "id", "Q01").path("query").asText();
        String second = find(fixture.path("queries"), "id", "Q02").path("query").asText();
        seed(source);
        assertThat(retriever.retrieve(first, "CAT", 5).status()).isEqualTo(RagRetriever.Status.FOUND);
        assertThat(retriever.retrieve(second, "CAT", 5).status()).isEqualTo(RagRetriever.Status.FOUND);

        submit(212920, 1, first);
        assertModelReply(212920);
        submit(212921, 3, second);
        assertModelReply(212921);
        JsonNode secondInput = json.readTree(jdbc.queryForObject("""
            SELECT CAST(input_snapshot_json AS CHAR) FROM ai_call_log WHERE user_message_id=212921 AND call_kind='GENERATION'
            """, String.class));
        assertThat(StreamSupport.stream(secondInput.path("messages").spliterator(), false)
            .anyMatch(message -> "user".equals(message.path("role").asText()) && first.equals(message.path("content").asText())))
            .isTrue();
        assertThat(StreamSupport.stream(secondInput.path("messages").spliterator(), false)
            .anyMatch(message -> "assistant".equals(message.path("role").asText()) && !message.path("content").asText().isBlank()))
            .isTrue();
        assertThat(jdbc.queryForObject("""
            SELECT COUNT(*) FROM ai_reference r JOIN ai_message m ON m.id=r.assistant_message_id
            WHERE m.session_id=? AND r.chunk_id=?
            """, Integer.class, SESSION, CHUNK)).isPositive();

        submit(212922, 5, "猫咪现在正在抽搐");
        assertThat(jdbc.queryForMap("SELECT source,risk_level,disclaimer FROM ai_message WHERE reply_to_id=212922"))
            .containsEntry("source", "RULE").containsEntry("risk_level", "EMERGENCY")
            .containsEntry("disclaimer", "AI 生成可能有误，请以线下诊断为主");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM ai_call_log WHERE user_message_id=212922", Integer.class)).isZero();
        List<Map<String, Object>> calls = jdbc.queryForList("""
            SELECT generation_no,provider,model,provider_request_id,prompt_tokens,completion_tokens,cached_tokens,latency_ms
            FROM ai_call_log WHERE session_id=? AND call_kind='GENERATION' AND status='COMPLETED' ORDER BY id
            """, SESSION);
        assertThat(calls).hasSize(2).allSatisfy(call -> assertThat((String) call.get("provider_request_id")).isNotBlank());
        Path output = Path.of("target", "deepseek-live", "m1209.json");
        Files.createDirectories(output.getParent());
        json.writerWithDefaultPrettyPrinter().writeValue(output.toFile(), Map.of(
            "endpoint", ENDPOINT, "rounds", calls, "emergencyExternalCalls", 0, "billingAmountAvailable", false));
    }

    private void submit(long message, int seq, String content) {
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,source,processing_status,client_message_id,request_hash)
            VALUES (?,?,?,'USER',?,'USER','QUEUED',?,SHA2(?,256))
            """, message, SESSION, seq, content, "m1209-live-" + message, content);
        assertThat(worker.runOnce()).isTrue();
        assertThat(jdbc.queryForObject("SELECT processing_status FROM ai_message WHERE id=?", String.class, message))
            .isEqualTo("COMPLETED");
    }

    private void assertModelReply(long message) {
        assertThat(jdbc.queryForMap("SELECT source,disclaimer FROM ai_message WHERE reply_to_id=?", message))
            .containsEntry("source", "MODEL").containsEntry("disclaimer", "AI 生成可能有误，请以线下诊断为主");
    }

    private void seed(JsonNode source) {
        String content = source.path("content").asText();
        jdbc.update("""
            INSERT INTO sys_user(id,username,display_name,status) VALUES (?,'live-synthetic-owner','虚构问诊主人','ACTIVE'),
                (212904,'live-synthetic-reviewer','虚构审核员','ACTIVE')
            """, OWNER);
        jdbc.update("INSERT INTO pet(id,owner_user_id,name,species_code) VALUES (?,?,'虚构猫咪','CAT')", PET, OWNER);
        jdbc.update("INSERT INTO ai_session(id,user_id,pet_id,title,pet_snapshot_json) VALUES (?,?,?,'受控真实验收',JSON_OBJECT('speciesCode','CAT'))",
            SESSION, OWNER, PET);
        var policy = policies.current(ConsentPurpose.AI_SERVICE);
        jdbc.update("""
            INSERT INTO consent_record(id,user_id,purpose,policy_version,action,notice_hash,idempotency_key)
            VALUES (212905,?,'AI_SERVICE',?,'ACCEPT',?,'m1209-live-consent')
            """, OWNER, policy.policyVersion(), policy.noticeHash());
        jdbc.update("""
            INSERT INTO triage_rule(id,rule_code,revision_no,species_code,title,predicate_json,risk_level,fixed_advice,source_url,
                review_status,enabled,creator_user_id,reviewer_user_id,reviewed_at)
            VALUES (212906,'LIVE_EMERGENCY_FIXTURE',1,'CAT','急症验收规则',CAST(? AS JSON),'EMERGENCY','保持安全并立即就医',
                'https://example.org/live-fixture','APPROVED',TRUE,?,212904,UTC_TIMESTAMP(3))
            """, """
            {"schemaVersion":"1","applicableSpecies":["CAT"],
             "expression":{"fact":"SYMPTOM","code":"SEIZURE","operator":"IS_PRESENT"}}
            """, OWNER);
        jdbc.update("INSERT INTO knowledge_document(id,title,species_code,category_code,creator_user_id) VALUES (?,?,'CAT','CARE',?)",
            DOCUMENT, source.path("title").asText(), OWNER);
        jdbc.update("""
            INSERT INTO knowledge_version(id,document_id,version_no,content,source_title,source_url,content_hash,review_status,
                reviewer_user_id,reviewed_at,published_at)
            VALUES (?,?,1,?,?,?,SHA2(?,256),'APPROVED',212904,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))
            """, VERSION, DOCUMENT, content, source.path("sourceTitle").asText(), source.path("sourceUrl").asText(), content);
        jdbc.update("""
            INSERT INTO knowledge_chunk(id,knowledge_version_id,ordinal,content,content_hash,token_estimate,splitter_version)
            VALUES (?,?,0,?,SHA2(?,256),90,?)
            """, CHUNK, VERSION, content, content, EmbeddingIndexAdapter.SPLITTER);
        jdbc.update("""
            INSERT INTO knowledge_index_job(id,knowledge_version_id,embedding_profile,embedding_model,dimensions,
                distance_metric,splitter_version,status,indexed_chunks,expected_chunks,creator_user_id,idempotency_key)
            VALUES (212913,?,?,?,512,'COSINE',?,'READY',1,1,?,'m1209-live-index')
            """, VERSION, EmbeddingIndexAdapter.PROFILE, EmbeddingIndexAdapter.MODEL, EmbeddingIndexAdapter.SPLITTER, OWNER);
        vectorStore.ensureCollection();
        var point = new PointPayload(Long.toString(CHUNK), Long.toString(DOCUMENT), Long.toString(VERSION), "CAT", "CARE",
            EmbeddingIndexAdapter.PROFILE);
        vectorStore.upsert(List.of(new VectorPoint(point, embedding.embedPassages(List.of(content)).getFirst())));
        jdbc.update("UPDATE knowledge_document SET status='PUBLISHED',active_version_id=? WHERE id=?", VERSION, DOCUMENT);
    }

    private static JsonNode find(JsonNode rows, String field, String value) {
        return StreamSupport.stream(rows.spliterator(), false).filter(row -> value.equals(row.path(field).asText()))
            .findFirst().orElseThrow();
    }

    private static String endpoint(GenericContainer<?> container, int port) {
        return "http://" + container.getHost() + ":" + container.getMappedPort(port);
    }
}
