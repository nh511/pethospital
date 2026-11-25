package com.pethospital.knowledge;

import com.pethospital.knowledge.KnowledgeVisibility.VisibleHit;
import com.pethospital.knowledge.VectorStoreAdapter.VectorHit;
import com.pethospital.shared.BusinessException;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class RagRetriever {
    public static final int DEFAULT_TOP_K = 5;
    public static final int MAX_TOP_K = 10;
    public static final int MAX_QUERY_LENGTH = 480;
    public static final double MIN_SCORE = 0.60;
    private static final int INITIAL_CANDIDATES = 20;
    private static final int MAX_CANDIDATES = 100;
    private static final String COMMON = "COMMON";

    private final ObjectProvider<EmbeddingIndexAdapter> embeddings;
    private final ObjectProvider<VectorStoreAdapter> vectors;
    private final KnowledgeVisibility visibility;

    public RagRetriever(
        ObjectProvider<EmbeddingIndexAdapter> embeddings, ObjectProvider<VectorStoreAdapter> vectors, KnowledgeVisibility visibility
    ) {
        this.embeddings = embeddings;
        this.vectors = vectors;
        this.visibility = visibility;
    }

    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public Retrieval retrieve(String query, String speciesCode, int topK) {
        if (query == null || query.isBlank() || query.length() > MAX_QUERY_LENGTH
            || speciesCode == null || !speciesCode.matches("[A-Za-z0-9_]{2,32}") || topK < 1 || topK > MAX_TOP_K) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, "VALIDATION_ERROR", "检索参数无效");
        }
        EmbeddingIndexAdapter embedding = embeddings.getIfAvailable();
        VectorStoreAdapter store = vectors.getIfAvailable();
        if (embedding == null || store == null) {
            throw unavailable();
        }
        String species = speciesCode.toUpperCase(Locale.ROOT);
        List<String> scope = COMMON.equals(species) ? List.of(COMMON) : List.of(species, COMMON);
        try {
            return search(store, scope, embedding.embedQuery(query.strip()), topK);
        } catch (KnowledgeIndexException | VectorStoreException failure) {
            throw unavailable();
        }
    }

    private Retrieval search(VectorStoreAdapter store, List<String> scope, List<Double> query, int topK) {
        int limit = INITIAL_CANDIDATES;
        while (true) {
            List<VectorHit> candidates = store.search(EmbeddingIndexAdapter.PROFILE, scope, query, limit);
            List<Candidate> usable = visibility.visible(candidates.stream().filter(hit -> hit.score() >= MIN_SCORE).toList())
                .stream().sorted(Comparator.comparingDouble(VisibleHit::score).reversed()
                    .thenComparingLong(hit -> Long.parseLong(hit.chunk().chunkId())))
                .limit(topK).map(RagRetriever::candidate).toList();
            if (usable.size() == topK || candidates.size() < limit || limit == MAX_CANDIDATES) {
                return usable.isEmpty()
                    ? new Retrieval(Status.INSUFFICIENT, "知识库资料不足", usable)
                    : new Retrieval(Status.FOUND, null, usable);
            }
            limit = Math.min(MAX_CANDIDATES, limit * 2);
        }
    }

    private static Candidate candidate(VisibleHit hit) {
        var chunk = hit.chunk();
        return new Candidate(chunk.chunkId(), chunk.documentId(), chunk.versionId(), chunk.title(),
            chunk.speciesCode(), chunk.categoryCode(), chunk.sourceTitle(), chunk.sourceUrl(), chunk.sourceFileId(),
            chunk.content(), Math.min(1.0, hit.score()));
    }

    private static BusinessException unavailable() {
        return new BusinessException(HttpStatus.SERVICE_UNAVAILABLE, "KNOWLEDGE_SEARCH_UNAVAILABLE", "知识检索暂不可用");
    }

    public enum Status { FOUND, INSUFFICIENT }

    public record Retrieval(Status status, String message, List<Candidate> candidates) { }

    public record Candidate(
        String chunkId, String documentId, String knowledgeVersionId, String title, String speciesCode, String categoryCode,
        String sourceTitle, String sourceUrl, String sourceFileId, String content, double score
    ) { }
}
