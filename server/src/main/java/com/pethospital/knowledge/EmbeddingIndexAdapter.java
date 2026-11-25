package com.pethospital.knowledge;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

@Component
@ConditionalOnProperty(prefix = "rag.embedding", name = "enabled", havingValue = "true")
public final class EmbeddingIndexAdapter {
    public static final String PROFILE = "282583d976e07fd471f4701e15d20d0b15420790d84a3540bbc190686f3e1307";
    public static final String MODEL = "BAAI/bge-small-zh-v1.5";
    public static final String REVISION = "7999e1d3359715c523056ef9478215996d62a620";
    public static final String SPLITTER = "bge-offset-window-v1";
    private static final int MAX_TOKENS = 512;

    private final ObjectMapper json;
    private final RestClient client;

    public EmbeddingIndexAdapter(
        ObjectMapper json,
        @Value("${rag.embedding.endpoint:http://127.0.0.1:8188}") String endpoint,
        @Value("${rag.embedding.token:}") String token,
        @Value("${rag.embedding.read-timeout-ms:45000}") int readTimeoutMs
    ) {
        URI address = URI.create(endpoint);
        if (!List.of("http", "https").contains(address.getScheme()) || address.getHost() == null
            || address.getUserInfo() != null || address.getQuery() != null || address.getFragment() != null
            || (address.getPath() != null && !List.of("", "/").contains(address.getPath())) || token.length() < 16) {
            throw new IllegalArgumentException("Embedding requires an HTTP(S) origin and an internal token");
        }
        HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3))
            .followRedirects(HttpClient.Redirect.NEVER).build();
        JdkClientHttpRequestFactory factory = new JdkClientHttpRequestFactory(http);
        factory.setReadTimeout(Duration.ofMillis(readTimeoutMs));
        this.json = json;
        this.client = RestClient.builder().baseUrl(address.toString()).requestFactory(factory)
            .defaultHeaders(headers -> headers.setBearerAuth(token)).build();
    }

    public List<ChunkDraft> split(String source) {
        JsonNode response = post("/internal/chunks", Map.of("content", source));
        JsonNode profile = response.path("profile");
        validateModel(profile);
        if (!PROFILE.equals(profile.path("fingerprint").asText())
            || !SPLITTER.equals(profile.path("splitterVersion").asText()) || !profile.path("normalizeL2").asBoolean()) {
            throw failure("EMBEDDING_PROFILE_MISMATCH", "Embedding splitter profile differs from the index configuration");
        }
        JsonNode items = response.path("chunks");
        if (!items.isArray() || items.isEmpty()) {
            throw invalidResponse();
        }

        int length = source.codePointCount(0, source.length());
        int covered = 0;
        List<ChunkDraft> chunks = new ArrayList<>(items.size());
        for (JsonNode item : items) {
            int ordinal = number(item, "ordinal");
            int from = number(item, "startOffset");
            int to = number(item, "endOffset");
            int tokens = number(item, "tokenCount");
            String content = item.path("content").textValue();
            String hash = item.path("contentHash").textValue();
            if (ordinal != chunks.size() || from < 0 || from > covered || to <= covered || to > length
                || content == null || tokens < 1 || tokens > MAX_TOKENS
                || !content.equals(source.substring(source.offsetByCodePoints(0, from), source.offsetByCodePoints(0, to)))
                || !KnowledgeService.contentHash(content).equals(hash)) {
                throw invalidResponse();
            }
            chunks.add(new ChunkDraft(ordinal, content, hash, tokens));
            covered = to;
        }
        if (covered != length) {
            throw invalidResponse();
        }
        return List.copyOf(chunks);
    }

    public List<List<Double>> embedPassages(List<String> input) {
        return embed("passages", input);
    }

    public List<Double> embedQuery(String query) {
        return embed("query", List.of(query)).getFirst();
    }

    private List<List<Double>> embed(String mode, List<String> input) {
        JsonNode response = post("/internal/embeddings", Map.of("mode", mode, "inputs", input));
        validateModel(response);
        JsonNode vectors = response.path("vectors");
        if (!mode.equals(response.path("mode").asText()) || !vectors.isArray() || vectors.size() != input.size()) {
            throw invalidResponse();
        }
        List<List<Double>> output = new ArrayList<>(vectors.size());
        for (JsonNode vector : vectors) {
            if (!vector.isArray() || vector.size() != VectorStoreAdapter.DIMENSION) {
                throw invalidResponse();
            }
            List<Double> values = new ArrayList<>(vector.size());
            for (JsonNode value : vector) {
                if (!value.isNumber() || !Float.isFinite(value.floatValue())) {
                    throw invalidResponse();
                }
                values.add(value.asDouble());
            }
            output.add(List.copyOf(values));
        }
        return List.copyOf(output);
    }

    private JsonNode post(String path, Object request) {
        try {
            return client.post().uri(path).contentType(MediaType.APPLICATION_JSON).body(request).exchange((sent, reply) -> {
                int status = reply.getStatusCode().value();
                if (status < 200 || status >= 300) {
                    throw failure(status >= 500 ? "EMBEDDING_UNAVAILABLE" : "EMBEDDING_REQUEST_REJECTED",
                        "Embedding request failed");
                }
                JsonNode body = json.readTree(reply.getBody());
                if (body == null || !body.isObject()) {
                    throw invalidResponse();
                }
                return body;
            });
        } catch (RestClientException exception) {
            throw failure("EMBEDDING_UNAVAILABLE", "Embedding transport failed");
        }
    }

    private static void validateModel(JsonNode model) {
        if (!MODEL.equals(model.path("modelId").asText()) || !REVISION.equals(model.path("revision").asText())
            || number(model, "dimension") != VectorStoreAdapter.DIMENSION || number(model, "maxTokens") != MAX_TOKENS) {
            throw failure("EMBEDDING_PROFILE_MISMATCH", "Embedding model differs from the index configuration");
        }
    }

    private static int number(JsonNode data, String field) {
        JsonNode value = data.path(field);
        return value.isIntegralNumber() && value.canConvertToInt() ? value.intValue() : -1;
    }

    private static KnowledgeIndexException invalidResponse() {
        return failure("EMBEDDING_RESPONSE_INVALID", "Embedding returned an unexpected result");
    }

    private static KnowledgeIndexException failure(String code, String message) {
        return new KnowledgeIndexException(code, message);
    }

    public record ChunkDraft(int ordinal, String content, String hash, int tokens) { }
}
