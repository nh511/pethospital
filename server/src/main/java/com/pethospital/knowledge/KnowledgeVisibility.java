package com.pethospital.knowledge;

import com.pethospital.knowledge.VectorStoreAdapter.PointPayload;
import com.pethospital.knowledge.VectorStoreAdapter.VectorHit;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true)
public class KnowledgeVisibility {
    private static final String READY_INDEX = """
        EXISTS (SELECT 1 FROM knowledge_index_job j
            WHERE j.knowledge_version_id=v.id AND j.embedding_profile=:profile AND j.status='READY'
              AND j.embedding_model=:model AND j.dimensions=:dimensions AND j.distance_metric='COSINE'
              AND j.splitter_version=:splitter AND j.indexed_chunks=j.expected_chunks AND j.expected_chunks>0
              AND j.expected_chunks=(SELECT COUNT(*) FROM knowledge_chunk c WHERE c.knowledge_version_id=v.id)
              AND NOT EXISTS (SELECT 1 FROM knowledge_chunk c
                  WHERE c.knowledge_version_id=v.id AND c.splitter_version<>:splitter))
        """;
    private final ObjectProvider<JdbcTemplate> templates;

    public KnowledgeVisibility(ObjectProvider<JdbcTemplate> templates) {
        this.templates = templates;
    }

    public boolean hasReadyIndex(long versionId) {
        return Boolean.TRUE.equals(jdbc().queryForObject("""
            SELECT EXISTS(SELECT 1 FROM knowledge_version v WHERE v.id=:versionId AND v.review_status='APPROVED' AND
            """ + READY_INDEX + ")", profile().addValue("versionId", versionId), Boolean.class));
    }

    public List<VisibleHit> visible(List<VectorHit> candidates) {
        if (candidates.isEmpty()) {
            return List.of();
        }
        List<Long> ids = candidates.stream().map(hit -> Long.valueOf(hit.payload().chunkId())).distinct().toList();
        List<PublishedChunk> current = jdbc().query("""
            SELECT c.id AS chunk_id,d.id AS document_id,v.id AS version_id,d.title,d.species_code,d.category_code,
                v.source_title,v.source_url,v.source_file_id,c.content
            FROM knowledge_chunk c JOIN knowledge_version v ON v.id=c.knowledge_version_id
            JOIN knowledge_document d ON d.id=v.document_id AND d.active_version_id=v.id
            WHERE c.id IN (:ids) AND d.status='PUBLISHED' AND v.review_status='APPROVED' AND v.published_at IS NOT NULL
              AND
            """ + READY_INDEX, profile().addValue("ids", ids), (rs, row) ->
            new PublishedChunk(rs.getString("chunk_id"), rs.getString("document_id"), rs.getString("version_id"),
                rs.getString("title"), rs.getString("species_code"), rs.getString("category_code"),
                rs.getString("source_title"), rs.getString("source_url"), rs.getString("source_file_id"), rs.getString("content")));
        Map<String, PublishedChunk> byId = current.stream().collect(Collectors.toMap(PublishedChunk::chunkId, Function.identity()));
        return candidates.stream()
            .filter(hit -> matches(byId.get(hit.payload().chunkId()), hit.payload()))
            .map(hit -> new VisibleHit(byId.get(hit.payload().chunkId()), hit.score()))
            .toList();
    }

    private static boolean matches(PublishedChunk chunk, PointPayload payload) {
        return chunk != null && EmbeddingIndexAdapter.PROFILE.equals(payload.embeddingProfile())
            && chunk.documentId().equals(payload.documentId()) && chunk.versionId().equals(payload.versionId())
            && chunk.speciesCode().equals(payload.speciesCode()) && chunk.categoryCode().equals(payload.categoryCode());
    }

    private static MapSqlParameterSource profile() {
        return new MapSqlParameterSource()
            .addValue("profile", EmbeddingIndexAdapter.PROFILE)
            .addValue("model", EmbeddingIndexAdapter.MODEL)
            .addValue("dimensions", VectorStoreAdapter.DIMENSION)
            .addValue("splitter", EmbeddingIndexAdapter.SPLITTER);
    }

    private NamedParameterJdbcTemplate jdbc() {
        return new NamedParameterJdbcTemplate(templates.getObject());
    }

    public record PublishedChunk(
        String chunkId, String documentId, String versionId, String title, String speciesCode, String categoryCode,
        String sourceTitle, String sourceUrl, String sourceFileId, String content
    ) { }

    public record VisibleHit(PublishedChunk chunk, double score) { }
}
