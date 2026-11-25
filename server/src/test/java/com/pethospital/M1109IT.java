package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.knowledge.EmbeddingIndexAdapter;
import com.pethospital.knowledge.RagRetriever;
import com.pethospital.knowledge.VectorStoreAdapter;
import com.pethospital.knowledge.VectorStoreAdapter.PointPayload;
import com.pethospital.knowledge.VectorStoreAdapter.VectorPoint;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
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

@Tag(TestTags.MYSQL_IT)
@SpringBootTest(properties = {
    "springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true",
    "rag.embedding.enabled=true", "rag.qdrant.enabled=true", "rag.index.worker-enabled=false"
})
class M1109IT {
    private static final long CREATOR = 211901;
    private static final long REVIEWER = 211902;
    private static final long FIRST_DOCUMENT = 211920;
    private static final String PROFILE = EmbeddingIndexAdapter.PROFILE;
    private static final String QDRANT_KEY = "m1109-isolated-qdrant-fixture";
    private static final String EMBEDDING_TOKEN = "m1109-isolated-embedding-fixture";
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
    @Autowired ObjectMapper json;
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
        registry.add("rag.qdrant.collection", () -> "knowledge_evaluation_m1109");
        registry.add("rag.embedding.endpoint", () -> endpoint(EMBEDDING, 8188));
        registry.add("rag.embedding.token", () -> EMBEDDING_TOKEN);
    }

    @AfterAll
    static void cleanup() {
        try (MYSQL; QDRANT; EMBEDDING) {
            // Containers hold only test fixtures.
        }
    }

    @Test
    void scoresLabeledCorpusWithProductionRetrieverAndNoVisibilityLeaks() throws IOException {
        Fixture fixture;
        try (InputStream data = getClass().getResourceAsStream("/knowledge/m11-09-evaluation-v1.json")) {
            assertThat(data).isNotNull();
            fixture = json.readValue(data, Fixture.class);
        }
        seedActors();
        Map<String, String> chunkLabels = seedCorpus(fixture.documents());
        assertThat(chunkLabels.values()).doesNotHaveDuplicates();
        assertThat(fixture.queries()).extracting(Query::id).doesNotHaveDuplicates();
        assertThat(fixture.queries()).flatExtracting(Query::relevantChunks).allMatch(chunkLabels.values()::contains);
        List<CaseResult> cases = fixture.queries().stream().map(query -> evaluate(query, chunkLabels)).toList();
        var positive = cases.stream().filter(row -> !row.relevantChunks().isEmpty()).toList();
        var negative = cases.stream().filter(row -> row.relevantChunks().isEmpty()).toList();
        double recall = positive.stream().mapToDouble(CaseResult::recall).average().orElseThrow();
        int speciesLeaks = cases.stream().mapToInt(CaseResult::wrongSpecies).sum();
        int unpublishedLeaks = cases.stream().mapToInt(CaseResult::unpublished).sum();
        Path report = Path.of("target", "rag-evaluation", "M1109.json");
        Files.createDirectories(report.getParent());
        json.writerWithDefaultPrettyPrinter().writeValue(report.toFile(), Map.of(
            "modelRevision", EmbeddingIndexAdapter.REVISION, "embeddingProfile", PROFILE,
            "minScore", RagRetriever.MIN_SCORE, "topK", RagRetriever.DEFAULT_TOP_K, "recallAt5", recall,
            "wrongSpecies", speciesLeaks, "unpublished", unpublishedLeaks,
            "positiveCases", positive.size(), "negativeCases", negative.size(), "cases", cases));
        assertThat(positive).hasSizeGreaterThanOrEqualTo(20);
        assertThat(negative).hasSizeGreaterThanOrEqualTo(2).allMatch(row -> row.results().isEmpty());
        assertThat(recall).isGreaterThanOrEqualTo(0.80);
        assertThat(speciesLeaks).isZero();
        assertThat(unpublishedLeaks).isZero();
    }

    private CaseResult evaluate(Query query, Map<String, String> chunkLabels) {
        var candidates = retriever.retrieve(query.query(), query.species(), RagRetriever.DEFAULT_TOP_K).candidates();
        int wrongSpecies = (int) candidates.stream()
            .filter(result -> !query.species().equals(result.speciesCode()) && !"COMMON".equals(result.speciesCode())).count();
        int unpublished = (int) candidates.stream().filter(result -> !chunkLabels.containsKey(result.chunkId())).count();
        List<RankedChunk> results = candidates.stream().map(candidate ->
            new RankedChunk(chunkLabels.getOrDefault(candidate.chunkId(), "out-of-corpus#" + candidate.chunkId()), candidate.score())).toList();
        Set<String> relevant = new HashSet<>(query.relevantChunks());
        long matched = results.stream().map(RankedChunk::chunk).distinct().filter(relevant::contains).count();
        double recall = relevant.isEmpty() ? 0.0 : (double) matched / relevant.size();
        return new CaseResult(query.id(), query.species(), query.relevantChunks(), results, recall, wrongSpecies, unpublished);
    }

    private Map<String, String> seedCorpus(List<Document> documents) {
        vectors.ensureCollection();
        assertThat(documents).extracting(Document::key).doesNotHaveDuplicates();
        List<List<Double>> passageVectors = embedding.embedPassages(documents.stream().map(Document::content).toList());
        List<VectorPoint> points = new ArrayList<>();
        Map<String, String> chunkLabels = new HashMap<>();
        for (int index = 0; index < documents.size(); index++) {
            var document = documents.get(index);
            long id = FIRST_DOCUMENT + index;
            var chunk = embedding.split(document.content()).getFirst();
            assertThat(chunk.content()).isEqualTo(document.content());
            VectorPoint point = insert(id, document, chunk, "PUBLISHED", passageVectors.get(index));
            points.add(point);
            chunkLabels.put(point.payload().chunkId(), document.key() + "#" + chunk.ordinal());
        }
        var original = documents.getFirst();
        var chunk = embedding.split(original.content()).getFirst();
        var originalVector = passageVectors.getFirst();
        var offline = insert(FIRST_DOCUMENT + 60, original, chunk, "OFFLINE", originalVector);
        var draft = insert(FIRST_DOCUMENT + 61, original, chunk, "DRAFT", originalVector);
        var wrongSpecies = new Document("wrong-species-canary", "RABBIT", original.title(), original.content(),
            original.sourceTitle(), original.sourceUrl());
        var wrong = insert(FIRST_DOCUMENT + 62, wrongSpecies, chunk, "PUBLISHED", originalVector);
        chunkLabels.put(wrong.payload().chunkId(), wrongSpecies.key() + "#0");
        points.addAll(List.of(offline, draft, wrong));
        vectors.upsert(points);
        assertThat(vectors.search(PROFILE, List.of("CAT", "DOG", "COMMON", "RABBIT"), originalVector, 20))
            .extracting(hit -> hit.id()).contains(offline.payload().pointId(), draft.payload().pointId(), wrong.payload().pointId());
        return chunkLabels;
    }

    private VectorPoint insert(long id, Document document, EmbeddingIndexAdapter.ChunkDraft chunk,
        String status, List<Double> vector) {
        long versionId = id + 100;
        long chunkId = id + 200;
        jdbc.update("""
            INSERT INTO knowledge_document(id,title,species_code,category_code,creator_user_id)
            VALUES (?,?,?,'CARE',?)
            """, id, document.title(), document.species(), CREATOR);
        jdbc.update("""
            INSERT INTO knowledge_version(id,document_id,version_no,content,source_title,source_url,content_hash)
            VALUES (?,?,1,?,?,?,?)
            """, versionId, id, document.content(), document.sourceTitle(), document.sourceUrl(), chunk.hash());
        jdbc.update("""
            INSERT INTO knowledge_chunk(id,knowledge_version_id,ordinal,content,content_hash,token_estimate,splitter_version)
            VALUES (?,?,?,?,?,?,?)
            """, chunkId, versionId, chunk.ordinal(), chunk.content(), chunk.hash(), chunk.tokens(), EmbeddingIndexAdapter.SPLITTER);
        if (!"DRAFT".equals(status)) {
            jdbc.update("""
                UPDATE knowledge_version SET review_status='APPROVED',reviewer_user_id=?,reviewed_at=UTC_TIMESTAMP(3),
                    published_at=UTC_TIMESTAMP(3) WHERE id=?
                """, REVIEWER, versionId);
            jdbc.update("""
                INSERT INTO knowledge_index_job(id,knowledge_version_id,embedding_profile,embedding_model,dimensions,
                    distance_metric,splitter_version,status,indexed_chunks,expected_chunks,creator_user_id,idempotency_key)
                VALUES (?,?,?,?,?,'COSINE',?,'READY',1,1,?,?)
                """, id + 300, versionId, PROFILE, EmbeddingIndexAdapter.MODEL, VectorStoreAdapter.DIMENSION,
                EmbeddingIndexAdapter.SPLITTER, CREATOR, "m1109-evaluation-" + id);
            jdbc.update("UPDATE knowledge_document SET status=?,active_version_id=? WHERE id=?", status, versionId, id);
        }
        return new VectorPoint(new PointPayload(Long.toString(chunkId), Long.toString(id), Long.toString(versionId),
            document.species(), "CARE", PROFILE), vector);
    }

    private void seedActors() {
        jdbc.update("INSERT INTO sys_user(id,username,display_name,status) VALUES (?,?,'离线评估夹具','ACTIVE')",
            CREATOR, "m1109-creator");
        jdbc.update("INSERT INTO sys_user(id,username,display_name,status) VALUES (?,?,'离线评估夹具','ACTIVE')",
            REVIEWER, "m1109-reviewer");
    }

    private static String endpoint(GenericContainer<?> container, int port) {
        return "http://" + container.getHost() + ":" + container.getMappedPort(port);
    }

    record Fixture(List<Document> documents, List<Query> queries) { }
    record Document(String key, String species, String title, String content, String sourceTitle, String sourceUrl) { }
    record Query(String id, String species, String query, List<String> relevantChunks) { }
    record RankedChunk(String chunk, double score) { }
    record CaseResult(String id, String species, List<String> relevantChunks, List<RankedChunk> results,
        double recall, int wrongSpecies, int unpublished) { }
}
