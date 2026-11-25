package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.knowledge.VectorStoreAdapter;
import com.pethospital.knowledge.VectorStoreAdapter.PointPayload;
import com.pethospital.knowledge.VectorStoreAdapter.VectorHit;
import com.pethospital.knowledge.VectorStoreAdapter.VectorPoint;
import com.pethospital.knowledge.VectorStoreException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.utility.DockerImageName;

@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M1105IT {
    private static final String KEY = "m1105-isolated-qdrant-fixture";
    private static final String COLLECTION = "pet_knowledge_m1105";
    private static final String WRONG_COLLECTION = "pet_knowledge_wrong_dimension";
    private final ObjectMapper json = new ObjectMapper();
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private final GenericContainer<?> qdrant = new GenericContainer<>(DockerImageName.parse(
        "qdrant/qdrant:v1.20.0@sha256:9bfc89f9914fc14876a88c05270685921a55b8877b254a98bcc1cc2f0a424cd2"))
        .withExposedPorts(6333)
        .withEnv("QDRANT__SERVICE__API_KEY", KEY)
        .waitingFor(Wait.forHttp("/collections").withHeader("api-key", KEY).forStatusCode(200)
            .withStartupTimeout(Duration.ofSeconds(90)));
    private String endpoint;
    private VectorStoreAdapter adapter;

    @BeforeAll
    void startIsolatedQdrant() {
        qdrant.start();
        endpoint = "http://" + qdrant.getHost() + ":" + qdrant.getMappedPort(6333);
        adapter = adapter(KEY, COLLECTION);
        adapter.ensureCollection();
    }

    @AfterAll
    void closeQdrant() {
        try {
            qdrant.close();
        } finally {
            http.close();
        }
    }

    @Test
    void createsCosineCollectionAndKeywordIndexesIdempotently() throws Exception {
        adapter.ensureCollection();
        var reply = get("/collections/" + COLLECTION, KEY);
        assertThat(reply.statusCode()).isEqualTo(200);
        JsonNode info = json.readTree(reply.body()).path("result");
        JsonNode vectors = info.path("config").path("params").path("vectors");
        assertThat(vectors.path("size").asInt()).isEqualTo(512);
        assertThat(vectors.path("distance").asText()).isEqualTo("Cosine");
        JsonNode schema = info.path("payload_schema");
        for (String field : List.of("chunkId", "documentId", "versionId", "speciesCode", "categoryCode", "embeddingProfile")) {
            assertThat(schema.path(field).path("data_type").asText()).as(field).isEqualTo("keyword");
        }
    }

    @Test
    void repeatedUpsertUsesOnePointAndFiltersProfileAndSpeciesInsideQdrant() {
        PointPayload cat = payload("9223372036854775807", "CAT", "profile-one");
        PointPayload dog = payload("102", "DOG", "profile-one");
        PointPayload common = payload("103", "COMMON", "profile-one");
        PointPayload otherProfile = payload(cat.chunkId(), "CAT", "profile-two");
        assertThat(cat.pointId()).isEqualTo(payload(cat.chunkId(), "CAT", "profile-one").pointId())
            .isNotEqualTo(otherProfile.pointId());
        VectorPoint first = new VectorPoint(cat, vector(0));
        adapter.upsert(List.of(first, new VectorPoint(dog, vector(0)), new VectorPoint(common, vector(1)),
            new VectorPoint(otherProfile, vector(0))));
        adapter.upsert(List.of(first));

        List<VectorHit> onlyCats = adapter.search("profile-one", List.of("CAT"), vector(0), 10);
        assertThat(onlyCats).extracting(VectorHit::id).containsExactly(cat.pointId());
        assertThat(onlyCats.getFirst().score()).isGreaterThan(0.99);
        assertThat(adapter.search("profile-one", List.of("CAT", "COMMON"), vector(0), 10))
            .extracting(VectorHit::id).containsExactly(cat.pointId(), common.pointId());
        assertThat(adapter.search("profile-one", List.of("DOG"), vector(0), 10))
            .extracting(VectorHit::id).containsExactly(dog.pointId());
        assertThat(adapter.search("profile-two", List.of("CAT"), vector(0), 10))
            .extracting(VectorHit::id).containsExactly(otherProfile.pointId());
        assertThat(adapter.readPoints(List.of(cat.pointId(), otherProfile.pointId(), UUID.randomUUID())))
            .isEqualTo(Map.of(cat.pointId(), cat, otherProfile.pointId(), otherProfile));
    }

    @Test
    void badDimensionRejectsTheWholeBatchAndExistingSchemaIsProtected() throws Exception {
        PointPayload valid = payload("204", "CAT", "profile-dimension");
        PointPayload invalid = payload("205", "CAT", "profile-dimension");
        assertThatThrownBy(() -> adapter.upsert(List.of(new VectorPoint(valid, vector(0)),
            new VectorPoint(invalid, List.of(1.0)))))
            .isInstanceOfSatisfying(VectorStoreException.class, failure ->
                assertThat(failure.code()).isEqualTo("QDRANT_INVALID_VECTOR"));
        assertThat(adapter.readPoints(List.of(valid.pointId(), invalid.pointId()))).isEmpty();
        assertThatThrownBy(() -> adapter.search("profile-dimension", List.of("CAT"), List.of(Double.NaN), 5))
            .isInstanceOfSatisfying(VectorStoreException.class, failure ->
                assertThat(failure.code()).isEqualTo("QDRANT_INVALID_VECTOR"));
        HttpRequest wrong = HttpRequest.newBuilder(URI.create(endpoint + "/collections/" + WRONG_COLLECTION))
            .timeout(Duration.ofSeconds(10)).header("api-key", KEY).header("Content-Type", "application/json")
            .PUT(HttpRequest.BodyPublishers.ofString("{\"vectors\":{\"size\":384,\"distance\":\"Cosine\"}}")).build();
        assertThat(http.send(wrong, HttpResponse.BodyHandlers.discarding()).statusCode()).isEqualTo(200);
        assertThatThrownBy(() -> adapter(KEY, WRONG_COLLECTION).ensureCollection())
            .isInstanceOfSatisfying(VectorStoreException.class, failure ->
                assertThat(failure.code()).isEqualTo("QDRANT_SCHEMA_MISMATCH"));
        assertThat(json.readTree(get("/collections/" + WRONG_COLLECTION, KEY).body())
            .path("result").path("config").path("params").path("vectors").path("size").asInt()).isEqualTo(384);
    }

    @Test
    void serverRequiresApiKeyAndAdapterUsesSafeErrors() throws Exception {
        assertThat(get("/collections/" + COLLECTION, null).statusCode()).isIn(401, 403);
        assertThatThrownBy(() -> adapter("m1105-invalid-fixture", COLLECTION).ensureCollection())
            .isInstanceOfSatisfying(VectorStoreException.class, failure -> {
                assertThat(failure.code()).isEqualTo("QDRANT_ACCESS_DENIED");
                assertThat(failure.getMessage()).doesNotContain("m1105-invalid-fixture");
            });
    }

    private HttpResponse<String> get(String path, String key) throws Exception {
        HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(endpoint + path)).timeout(Duration.ofSeconds(10));
        if (key != null) {
            request.header("api-key", key);
        }
        return http.send(request.GET().build(), HttpResponse.BodyHandlers.ofString());
    }

    private VectorStoreAdapter adapter(String key, String collection) {
        return new VectorStoreAdapter(json, endpoint, key, collection, 3000, 10000);
    }

    private static PointPayload payload(String id, String species, String profile) {
        return new PointPayload(id, "1001", "1002", species, "CARE", profile);
    }

    private static List<Double> vector(int axis) {
        List<Double> values = new ArrayList<>(Collections.nCopies(VectorStoreAdapter.DIMENSION, 0.0));
        values.set(axis, 1.0);
        return values;
    }
}
