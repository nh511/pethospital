package com.pethospital.knowledge;

import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.identity.CurrentIdentity;
import com.pethospital.identity.CurrentIdentityProvider;
import com.pethospital.identity.ResourceAccessPolicy;
import com.pethospital.knowledge.EmbeddingIndexAdapter.ChunkDraft;
import com.pethospital.knowledge.KnowledgeIndexDtos.CreateRequest;
import com.pethospital.knowledge.KnowledgeIndexDtos.JobView;
import com.pethospital.knowledge.KnowledgeIndexDtos.Receipt;
import com.pethospital.shared.AuditDtos.ActorType;
import com.pethospital.shared.AuditDtos.IdempotencyCommand;
import com.pethospital.shared.AuditDtos.IdempotentResult;
import com.pethospital.shared.BusinessException;
import com.pethospital.shared.IdempotencyService;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class KnowledgeIndexService {
    private static final String LIVE_LEASE = """
        WHERE id=? AND status='RUNNING' AND worker_token=? AND lease_until>UTC_TIMESTAMP(3)
        """;
    private final ObjectProvider<JdbcTemplate> templates;
    private final CurrentIdentityProvider identities;
    private final ResourceAccessPolicy access;
    private final IdempotencyService idempotency;
    private final ObjectMapper json;
    private final int leaseSeconds;

    public KnowledgeIndexService(
        ObjectProvider<JdbcTemplate> templates, CurrentIdentityProvider identities, ResourceAccessPolicy access,
        IdempotencyService idempotency, ObjectMapper json,
        @Value("${rag.index.lease-seconds:120}") int leaseSeconds
    ) {
        if (leaseSeconds < 5 || leaseSeconds > 3600) {
            throw new IllegalArgumentException("Index lease must be between 5 and 3600 seconds");
        }
        this.templates = templates;
        this.identities = identities;
        this.access = access;
        this.idempotency = idempotency;
        this.json = json;
        this.leaseSeconds = leaseSeconds;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Receipt create(long versionId, CreateRequest request, String key) {
        CurrentIdentity actor = identities.require();
        if (!isAdmin(actor)) {
            throw new BusinessException(HttpStatus.FORBIDDEN, "FORBIDDEN", "仅管理员可创建知识索引任务");
        }
        if (!EmbeddingIndexAdapter.PROFILE.equals(request.embeddingProfile())) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, "INDEX_PROFILE_UNSUPPORTED", "索引 profile 与本机配置不符");
        }
        String path = KnowledgeController.BASE + "/versions/" + versionId + "/index-jobs";
        var command = new IdempotencyCommand(actor.userId(), ActorType.ADMIN, "KNOWLEDGE_INDEX_CREATE", "KNOWLEDGE_INDEX_JOB",
            "POST", path, key, request, null, null, null);
        return idempotency.execute(command, Receipt.class, () -> enqueue(versionId, request, key.strip(), actor.userId()));
    }

    private IdempotentResult<Receipt> enqueue(long versionId, CreateRequest request, String key, long actorId) {
        JdbcTemplate jdbc = jdbc();
        Long documentId = jdbc.query("SELECT document_id FROM knowledge_version WHERE id=?",
            rs -> rs.next() ? rs.getLong(1) : null, versionId);
        if (documentId == null) {
            throw new BusinessException(HttpStatus.NOT_FOUND, "KNOWLEDGE_VERSION_NOT_FOUND", "知识版本不存在");
        }
        jdbc.queryForObject("SELECT id FROM knowledge_document WHERE id=? FOR UPDATE", Long.class, documentId);
        VersionRow version = jdbc.query("SELECT review_status,version FROM knowledge_version WHERE id=? FOR UPDATE",
            rs -> rs.next() ? new VersionRow(rs.getString(1), rs.getInt(2)) : null, versionId);
        if (version == null) {
            throw new BusinessException(HttpStatus.NOT_FOUND, "KNOWLEDGE_VERSION_NOT_FOUND", "知识版本不存在");
        }
        if (version.version() != request.version()) {
            throw new BusinessException(HttpStatus.CONFLICT, "VERSION_CONFLICT", "知识版本已更新");
        }
        if (!"APPROVED".equals(version.status())) {
            throw new BusinessException(HttpStatus.CONFLICT, "KNOWLEDGE_VERSION_NOT_APPROVED", "仅批准版本可创建索引");
        }
        Long activeId = jdbc.query("""
            SELECT id FROM knowledge_index_job WHERE knowledge_version_id=? AND embedding_profile=? AND active_guard=1
            FOR UPDATE
            """, rs -> rs.next() ? rs.getLong(1) : null, versionId, request.embeddingProfile());
        long jobId = activeId == null ? IdWorker.getId() : activeId;
        if (activeId == null) {
            int attempt = jdbc.queryForObject("""
                SELECT COALESCE(MAX(attempt_no),0)+1 FROM knowledge_index_job
                WHERE knowledge_version_id=? AND embedding_profile=?
                """, Integer.class, versionId, request.embeddingProfile());
            jdbc.update("""
                INSERT INTO knowledge_index_job(id,knowledge_version_id,embedding_profile,embedding_model,dimensions,
                    distance_metric,splitter_version,active_guard,attempt_no,creator_user_id,idempotency_key)
                VALUES (?,?,?,?,?,'COSINE',?,1,?,?,?)
                """, jobId, versionId, request.embeddingProfile(), EmbeddingIndexAdapter.MODEL, VectorStoreAdapter.DIMENSION,
                EmbeddingIndexAdapter.SPLITTER, attempt, actorId, key);
        }
        Receipt result = new Receipt(Long.toString(jobId));
        return new IdempotentResult<>(result, jobId, json.valueToTree(result));
    }

    @Transactional(readOnly = true)
    public JobView get(long id) {
        if (!isAdmin(identities.require())) {
            access.requireDoctorScope();
        }
        JobView result = jdbc().query("""
            SELECT id,knowledge_version_id,embedding_profile,status,expected_chunks,indexed_chunks,attempt_no,error_code,
                started_at,finished_at FROM knowledge_index_job WHERE id=?
            """, rs -> rs.next() ? new JobView(rs.getString("id"), rs.getString("knowledge_version_id"),
                rs.getString("embedding_profile"), rs.getString("status"), rs.getInt("expected_chunks"),
                rs.getInt("indexed_chunks"), rs.getInt("attempt_no"), rs.getString("error_code"),
                instant(rs, "started_at"), instant(rs, "finished_at")) : null, id);
        if (result == null) {
            throw new BusinessException(HttpStatus.NOT_FOUND, "KNOWLEDGE_INDEX_JOB_NOT_FOUND", "知识索引任务不存在");
        }
        return result;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Lease claim() {
        JdbcTemplate jdbc = jdbc();
        String token = UUID.randomUUID().toString();
        Lease job = jdbc.query("""
            SELECT id,knowledge_version_id,embedding_profile FROM knowledge_index_job
            WHERE status='QUEUED' OR (status='RUNNING' AND lease_until<=UTC_TIMESTAMP(3))
            ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
            """, rs -> rs.next() ? new Lease(rs.getLong("id"), rs.getLong("knowledge_version_id"),
                rs.getString("embedding_profile"), token) : null);
        if (job == null) {
            return null;
        }
        jdbc.update("""
            UPDATE knowledge_index_job SET status='RUNNING',worker_token=?,indexed_chunks=0,
                started_at=COALESCE(started_at,UTC_TIMESTAMP(3)),lease_until=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL ? SECOND)
            WHERE id=?
            """, token, leaseSeconds, job.jobId());
        jdbc.update("""
            UPDATE ai_call_log SET status='FAILED_UNKNOWN',error_code='INDEX_LEASE_EXPIRED',finished_at=UTC_TIMESTAMP(3)
            WHERE call_kind='EMBEDDING' AND business_ref=? AND status='CALLING'
            """, businessRef(job));
        return job;
    }

    @Transactional(readOnly = true)
    public Source source(Lease job) {
        Source source = jdbc().query("""
            SELECT d.id,d.species_code,d.category_code,v.content,v.content_hash FROM knowledge_version v
            JOIN knowledge_document d ON d.id=v.document_id
            WHERE v.id=? AND v.review_status='APPROVED'
            """, rs -> rs.next() ? new Source(rs.getString("id"), rs.getString("species_code"),
                rs.getString("category_code"), rs.getString("content"), rs.getString("content_hash")) : null, job.versionId());
        if (source == null || !KnowledgeService.contentHash(source.content()).equals(source.hash())) {
            throw new KnowledgeIndexException("INDEX_SOURCE_INVALID", "Approved index source is unavailable or has changed");
        }
        return source;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public List<StoredChunk> storeChunks(Lease job, List<ChunkDraft> drafts) {
        JdbcTemplate jdbc = jdbc();
        jdbc.queryForObject("SELECT id FROM knowledge_version WHERE id=? FOR UPDATE", Long.class, job.versionId());
        requireLive(jdbc.update("""
            UPDATE knowledge_index_job SET expected_chunks=?,lease_until=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL ? SECOND)
            """ + LIVE_LEASE, drafts.size(), leaseSeconds, job.jobId(), job.token()));
        List<StoredChunk> existing = jdbc.query("""
            SELECT id,ordinal,content,content_hash,token_estimate,splitter_version FROM knowledge_chunk
            WHERE knowledge_version_id=? ORDER BY ordinal
            """, (rs, row) -> new StoredChunk(rs.getString("id"),
                new ChunkDraft(rs.getInt("ordinal"), rs.getString("content"), rs.getString("content_hash"),
                    rs.getInt("token_estimate")), rs.getString("splitter_version")), job.versionId());
        if (!existing.isEmpty()) {
            if (!existing.stream().map(StoredChunk::draft).toList().equals(drafts)
                || existing.stream().anyMatch(chunk -> !EmbeddingIndexAdapter.SPLITTER.equals(chunk.splitter()))) {
                throw new KnowledgeIndexException("INDEX_CHUNKS_IMMUTABLE", "Existing knowledge chunks differ from the current splitter");
            }
            return existing;
        }
        List<StoredChunk> chunks = new ArrayList<>(drafts.size());
        for (ChunkDraft part : drafts) {
            chunks.add(new StoredChunk(Long.toString(IdWorker.getId()), part, EmbeddingIndexAdapter.SPLITTER));
        }
        jdbc.batchUpdate("""
            INSERT INTO knowledge_chunk(id,knowledge_version_id,ordinal,content,content_hash,token_estimate,splitter_version)
            VALUES (?,?,?,?,?,?,?)
            """, chunks.stream().map(chunk -> new Object[] {Long.parseLong(chunk.id()), job.versionId(),
                chunk.draft().ordinal(), chunk.draft().content(), chunk.draft().hash(), chunk.draft().tokens(), chunk.splitter()})
                .toList());
        return List.copyOf(chunks);
    }

    @Transactional
    public void renew(Lease job) {
        requireLive(jdbc().update("""
            UPDATE knowledge_index_job SET lease_until=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL ? SECOND)
            """ + LIVE_LEASE, leaseSeconds, job.jobId(), job.token()));
    }

    @Transactional
    public long beginCall(Lease job, int batch, int tokens) {
        JdbcTemplate jdbc = jdbc();
        renew(job);
        int attempt = jdbc.queryForObject("""
            SELECT COALESCE(MAX(attempt_no),0)+1 FROM ai_call_log
            WHERE call_kind='EMBEDDING' AND business_ref=? AND generation_no=?
            """, Integer.class, businessRef(job), batch);
        long id = IdWorker.getId();
        jdbc.update("""
            INSERT INTO ai_call_log(id,call_kind,business_ref,generation_no,attempt_no,provider,model,status,
                prompt_tokens,started_at)
            VALUES (?,'EMBEDDING',?,?,?,'LOCAL_BGE',?,'CALLING',?,UTC_TIMESTAMP(3))
            """, id, businessRef(job), batch, attempt, EmbeddingIndexAdapter.MODEL, tokens);
        return id;
    }

    @Transactional
    public void finishCall(long call, long latencyMs, String errorCode) {
        jdbc().update("""
            UPDATE ai_call_log SET status=?,latency_ms=?,error_code=?,finished_at=UTC_TIMESTAMP(3)
            WHERE id=? AND call_kind='EMBEDDING' AND status='CALLING'
            """, errorCode == null ? "COMPLETED" : "FAILED", latencyMs, errorCode, call);
    }

    @Transactional
    public void progress(Lease job, int indexed) {
        requireLive(jdbc().update("""
            UPDATE knowledge_index_job SET indexed_chunks=?,lease_until=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL ? SECOND)
            """ + LIVE_LEASE, indexed, leaseSeconds, job.jobId(), job.token()));
    }

    @Transactional
    public void complete(Lease job) {
        requireLive(jdbc().update("""
            UPDATE knowledge_index_job SET status='READY',active_guard=NULL,worker_token=NULL,lease_until=NULL,
                finished_at=UTC_TIMESTAMP(3),error_code=NULL
            """ + LIVE_LEASE + " AND expected_chunks>0 AND indexed_chunks=expected_chunks", job.jobId(), job.token()));
    }

    @Transactional
    public void fail(Lease job, String errorCode) {
        JdbcTemplate jdbc = jdbc();
        if (jdbc.update("""
            UPDATE knowledge_index_job SET status='FAILED',active_guard=NULL,worker_token=NULL,lease_until=NULL,
                finished_at=UTC_TIMESTAMP(3),error_code=?
            """ + LIVE_LEASE, errorCode, job.jobId(), job.token()) == 1) {
            jdbc.update("""
                UPDATE ai_call_log SET status='FAILED_UNKNOWN',error_code=?,finished_at=UTC_TIMESTAMP(3)
                WHERE call_kind='EMBEDDING' AND business_ref=? AND status='CALLING'
                """, errorCode, businessRef(job));
        }
    }

    private JdbcTemplate jdbc() {
        return templates.getObject();
    }

    private static boolean isAdmin(CurrentIdentity actor) {
        return "WEB".equals(actor.clientType()) && actor.authorities().contains("ROLE_ADMIN");
    }

    private static void requireLive(int changed) {
        if (changed != 1) {
            throw new KnowledgeIndexException("INDEX_LEASE_LOST", "Index lease is no longer owned by this worker");
        }
    }

    private static String businessRef(Lease job) {
        return "INDEX_JOB:" + job.jobId();
    }

    private static Instant instant(ResultSet rs, String column) throws SQLException {
        LocalDateTime value = rs.getObject(column, LocalDateTime.class);
        return value == null ? null : value.toInstant(ZoneOffset.UTC);
    }

    private record VersionRow(String status, int version) { }

    public record Lease(long jobId, long versionId, String profile, String token) { }

    public record Source(String documentId, String speciesCode, String categoryCode, String content, String hash) { }

    public record StoredChunk(String id, ChunkDraft draft, String splitter) { }
}
