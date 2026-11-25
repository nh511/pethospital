package com.pethospital.knowledge;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

@Component
@ConditionalOnProperty(prefix = "rag.qdrant", name = "enabled", havingValue = "true")
public final class VectorStoreAdapter {
    public static final int DIMENSION = 512;
    private static final int MAX_BATCH = 128;
    private static final String DISTANCE = "Cosine";
    private static final List<String> KEYWORD_FIELDS = List.of(
        "chunkId", "documentId", "versionId", "speciesCode", "categoryCode", "embeddingProfile"
    );

    private final RestClient client;
    private final ObjectMapper json;
    private final String collectionPath;

    public VectorStoreAdapter(
        ObjectMapper json,
        @Value("${rag.qdrant.endpoint:http://127.0.0.1:6333}") String endpoint,
        @Value("${rag.qdrant.api-key:}") String key,
        @Value("${rag.qdrant.collection:pet_knowledge_v1}") String collection,
        @Value("${rag.qdrant.connect-timeout-ms:3000}") int connectTimeoutMs,
        @Value("${rag.qdrant.read-timeout-ms:10000}") int readTimeoutMs
    ) {
        URI address = URI.create(endpoint);
        if (!List.of("http", "https").contains(address.getScheme()) || address.getHost() == null
            || address.getUserInfo() != null || address.getQuery() != null || address.getFragment() != null
            || (address.getPath() != null && !List.of("", "/").contains(address.getPath()))) {
            throw new IllegalArgumentException("Qdrant endpoint must be an HTTP(S) origin");
        }
        if (key.isBlank() || !collection.matches("[A-Za-z0-9_-]{1,128}")) {
            throw new IllegalArgumentException("Qdrant requires an API key and a valid collection name");
        }
        HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofMillis(connectTimeoutMs))
            .followRedirects(HttpClient.Redirect.NEVER).build();
        JdkClientHttpRequestFactory factory = new JdkClientHttpRequestFactory(http);
        factory.setReadTimeout(Duration.ofMillis(readTimeoutMs));
        this.json = json;
        this.client = RestClient.builder().baseUrl(address.toString())
            .defaultHeader("api-key", key).requestFactory(factory).build();
        this.collectionPath = "/collections/" + collection;
    }

    public void ensureCollection() {
        Wire current = request(HttpMethod.GET, collectionPath, null);
        if (current.status() == 404) {
            Wire created = request(HttpMethod.PUT, collectionPath,
                Map.of("vectors", Map.of("size", DIMENSION, "distance", DISTANCE)));
            if (created.status() != 400 && created.status() != 409) {
                result(created);
            }
            current = request(HttpMethod.GET, collectionPath, null);
            if (current.status() == 404 && (created.status() == 400 || created.status() == 409)) {
                result(created);
            }
        }
        JsonNode info = result(current);
        JsonNode vectors = info.path("config").path("params").path("vectors");
        if (vectors.path("size").asInt(-1) != DIMENSION || !DISTANCE.equals(vectors.path("distance").asText())) {
            throw failure("QDRANT_SCHEMA_MISMATCH", "Qdrant collection vector configuration differs from 512-dimensional Cosine");
        }
        JsonNode schema = info.path("payload_schema");
        for (String field : KEYWORD_FIELDS) {
            JsonNode index = schema.path(field);
            if (index.isMissingNode()) {
                requireCompleted(request(HttpMethod.PUT, collectionPath + "/index?wait=true",
                    Map.of("field_name", field, "field_schema", "keyword")));
            } else if (!"keyword".equals(index.path("data_type").asText())) {
                throw failure("QDRANT_SCHEMA_MISMATCH", "Qdrant payload index has an incompatible type");
            }
        }
    }

    public void upsert(List<VectorPoint> points) {
        requireBatch(points);
        List<Map<String, Object>> values = points.stream().map(point -> {
            requireVector(point.vector());
            return Map.<String, Object>of("id", point.payload().pointId(), "vector", point.vector(), "payload", point.payload());
        }).toList();
        requireCompleted(request(HttpMethod.PUT, collectionPath + "/points?wait=true", Map.of("points", values)));
    }

    public Map<UUID, PointPayload> readPoints(List<UUID> ids) {
        requireBatch(ids);
        JsonNode points = result(request(HttpMethod.POST, collectionPath + "/points",
            Map.of("ids", ids, "with_payload", true, "with_vector", true)));
        if (!points.isArray()) {
            throw invalidResponse();
        }
        Map<UUID, PointPayload> found = new LinkedHashMap<>();
        for (JsonNode point : points) {
            UUID id = id(point);
            PointPayload payload = payload(point);
            JsonNode vector = point.path("vector");
            if (!ids.contains(id) || !id.equals(payload.pointId()) || !vector.isArray() || vector.size() != DIMENSION
                || found.putIfAbsent(id, payload) != null) {
                throw invalidResponse();
            }
        }
        return Map.copyOf(found);
    }

    public List<VectorHit> search(String profile, List<String> speciesCodes, List<Double> vector, int limit) {
        requireVector(vector);
        if (profile == null || profile.isBlank() || profile.length() > 128 || speciesCodes == null || speciesCodes.isEmpty()
            || speciesCodes.stream().anyMatch(code -> code == null || !code.matches("[A-Z0-9_]{2,32}"))
            || limit < 1 || limit > 100) {
            throw new IllegalArgumentException("Qdrant query requires a profile, species scope and bounded limit");
        }
        Map<String, Object> filter = Map.of("must", List.of(
            Map.of("key", "embeddingProfile", "match", Map.of("value", profile)),
            Map.of("key", "speciesCode", "match", Map.of("any", List.copyOf(speciesCodes)))
        ));
        JsonNode points = result(request(HttpMethod.POST, collectionPath + "/points/query", Map.of(
            "query", vector, "filter", filter, "limit", limit, "with_payload", true, "with_vector", false
        ))).path("points");
        if (!points.isArray() || points.size() > limit) {
            throw invalidResponse();
        }
        return java.util.stream.StreamSupport.stream(points.spliterator(), false).map(point -> {
            UUID id = id(point);
            PointPayload payload = payload(point);
            JsonNode score = point.path("score");
            if (!id.equals(payload.pointId()) || !profile.equals(payload.embeddingProfile())
                || !speciesCodes.contains(payload.speciesCode()) || !score.isNumber() || !Double.isFinite(score.asDouble())) {
                throw invalidResponse();
            }
            return new VectorHit(id, payload, score.asDouble());
        }).toList();
    }

    private Wire request(HttpMethod method, String path, Object body) {
        try {
            RestClient.RequestBodySpec request = client.method(method).uri(path);
            if (body != null) {
                request.contentType(MediaType.APPLICATION_JSON).body(body);
            }
            return request.exchange((sent, response) -> {
                int status = response.getStatusCode().value();
                JsonNode value = status >= 200 && status < 300 ? json.readTree(response.getBody()) : null;
                return new Wire(status, value);
            });
        } catch (RestClientException exception) {
            throw failure("QDRANT_UNAVAILABLE", "Qdrant transport failed");
        }
    }

    private static JsonNode result(Wire reply) {
        int status = reply.status();
        if (status == 401 || status == 403) {
            throw failure("QDRANT_ACCESS_DENIED", "Qdrant rejected credentials");
        }
        if (status < 200 || status >= 300) {
            throw failure(status >= 500 ? "QDRANT_UNAVAILABLE" : "QDRANT_REQUEST_REJECTED", "Qdrant request failed");
        }
        if (reply.body() == null || !"ok".equals(reply.body().path("status").asText()) || !reply.body().hasNonNull("result")) {
            throw invalidResponse();
        }
        return reply.body().get("result");
    }

    private static void requireCompleted(Wire reply) {
        if (!"completed".equals(result(reply).path("status").asText())) {
            throw invalidResponse();
        }
    }

    private static PointPayload payload(JsonNode point) {
        JsonNode data = point.path("payload");
        try {
            return new PointPayload(data.path("chunkId").textValue(), data.path("documentId").textValue(),
                data.path("versionId").textValue(), data.path("speciesCode").textValue(),
                data.path("categoryCode").textValue(), data.path("embeddingProfile").textValue());
        } catch (IllegalArgumentException malformed) {
            throw invalidResponse();
        }
    }

    private static UUID id(JsonNode point) {
        try {
            return UUID.fromString(point.path("id").asText());
        } catch (IllegalArgumentException malformed) {
            throw invalidResponse();
        }
    }

    private static void requireBatch(List<?> items) {
        if (items == null || items.isEmpty() || items.size() > MAX_BATCH || items.stream().anyMatch(Objects::isNull)) {
            throw new IllegalArgumentException("Qdrant batch must contain 1 to 128 items");
        }
    }

    private static void requireVector(List<Double> vector) {
        if (vector == null || vector.size() != DIMENSION || vector.stream().anyMatch(n -> n == null || !Double.isFinite(n))
            || vector.stream().noneMatch(n -> n != 0.0)) {
            throw failure("QDRANT_INVALID_VECTOR", "Qdrant requires 512 finite dimensions and a nonzero vector");
        }
    }

    private static VectorStoreException invalidResponse() {
        return failure("QDRANT_RESPONSE_INVALID", "Qdrant returned an unexpected response");
    }

    private static VectorStoreException failure(String code, String message) {
        return new VectorStoreException(code, message);
    }

    private record Wire(int status, JsonNode body) { }

    public record PointPayload(
        String chunkId, String documentId, String versionId, String speciesCode, String categoryCode, String embeddingProfile
    ) {
        public PointPayload {
            if (!isId(chunkId) || !isId(documentId) || !isId(versionId)
                || speciesCode == null || !speciesCode.matches("[A-Z0-9_]{2,32}")
                || categoryCode == null || !categoryCode.matches("[A-Z0-9_]{2,64}")
                || embeddingProfile == null || embeddingProfile.isBlank() || embeddingProfile.length() > 128) {
                throw new IllegalArgumentException("Invalid knowledge vector payload");
            }
        }

        public UUID pointId() {
            return UUID.nameUUIDFromBytes((chunkId + ":" + embeddingProfile).getBytes(StandardCharsets.UTF_8));
        }

        private static boolean isId(String value) {
            if (value == null || !value.matches("[1-9][0-9]{0,18}")) {
                return false;
            }
            try {
                Long.parseLong(value);
                return true;
            } catch (NumberFormatException invalid) {
                return false;
            }
        }
    }

    public record VectorPoint(PointPayload payload, List<Double> vector) { }

    public record VectorHit(UUID id, PointPayload payload, double score) { }
}
