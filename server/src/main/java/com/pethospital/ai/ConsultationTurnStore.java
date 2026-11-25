package com.pethospital.ai;

import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.ai.DeepSeekDtos.Completion;
import com.pethospital.ai.DeepSeekDtos.Usage;
import com.pethospital.identity.AiConsentEvaluator;
import com.pethospital.knowledge.EmbeddingIndexAdapter;
import com.pethospital.knowledge.RagRetriever.Candidate;
import com.pethospital.triage.TriageServiceDtos.RiskDecision;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class ConsultationTurnStore {
    private static final String DISCLAIMER = "AI 生成可能有误，请以线下诊断为主";
    private final ObjectProvider<JdbcTemplate> templates;
    private final AiConsentEvaluator consent;
    private final ObjectMapper json;
    private final long leaseSeconds;

    public ConsultationTurnStore(ObjectProvider<JdbcTemplate> templates, AiConsentEvaluator consent, ObjectMapper json,
        @Value("${ai.deepseek.read-timeout-ms:60000}") int readTimeoutMs) {
        this.templates = templates;
        this.consent = consent;
        this.json = json;
        this.leaseSeconds = Math.max(240, readTimeoutMs / 1000L * 2 + 120);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Claim claim() {
        JdbcTemplate jdbc = templates.getObject();
        Row row = jdbc.query("""
            SELECT id,session_id,generation_no,content,CAST(user_input_json AS CHAR) AS input_json
            FROM ai_message WHERE role='USER' AND processing_status='QUEUED'
            ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED
            """, rs -> rs.next() ? new Row(rs.getLong("id"), rs.getLong("session_id"), rs.getInt("generation_no"),
                rs.getString("content"), rs.getString("input_json")) : null);
        if (row == null) {
            return null;
        }
        Account account = jdbc.query("""
            SELECT s.user_id,COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(s.pet_snapshot_json,'$.speciesCode')),'null'),
                p.species_code) AS species
            FROM ai_session s JOIN pet p ON p.id=s.pet_id AND p.owner_user_id=s.user_id
            WHERE s.id=?
            """, rs -> rs.next() ? new Account(rs.getLong("user_id"), rs.getString("species")) : null, row.sessionId());
        String token = UUID.randomUUID().toString();
        jdbc.update("""
            UPDATE ai_message SET processing_status='PROCESSING',processing_token=?,
                lease_until=TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP(3)),error_code=NULL,version=version+1
            WHERE id=?
            """, token, leaseSeconds, row.id());
        return new Claim(row.id(), row.sessionId(), row.generation(), token, row.content(), row.inputJson(),
            account == null ? null : account.ownerId(), account == null ? null : account.species());
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public int recoverExpired() {
        JdbcTemplate jdbc = templates.getObject();
        List<Expired> expired = jdbc.query("""
            SELECT id,generation_no FROM ai_message WHERE role='USER' AND processing_status='PROCESSING'
              AND (lease_until IS NULL OR lease_until<=UTC_TIMESTAMP(3))
            ORDER BY lease_until,id LIMIT 100 FOR UPDATE SKIP LOCKED
            """, (rs, row) -> new Expired(rs.getLong("id"), rs.getInt("generation_no")));
        for (Expired turn : expired) {
            recover(jdbc, turn);
        }
        return expired.size();
    }

    private static void recover(JdbcTemplate jdbc, Expired turn) {
        boolean completed = Boolean.TRUE.equals(jdbc.queryForObject("""
            SELECT EXISTS(SELECT 1 FROM ai_message WHERE reply_to_id=? AND role='ASSISTANT' AND processing_status='COMPLETED')
            """, Boolean.class, turn.id()));
        boolean uncertain = Boolean.TRUE.equals(jdbc.queryForObject("""
            SELECT EXISTS(SELECT 1 FROM ai_call_log WHERE user_message_id=? AND generation_no=?
              AND (call_kind='GENERATION' OR (call_kind='SUMMARY' AND status IN ('CALLING','FAILED_UNKNOWN'))))
            """, Boolean.class, turn.id(), turn.generation()));
        if (uncertain) {
            jdbc.update("""
                UPDATE ai_call_log SET status='FAILED_UNKNOWN',error_code='AI_RESULT_NOT_SAVED',finished_at=UTC_TIMESTAMP(3)
                WHERE user_message_id=? AND generation_no=? AND call_kind IN ('GENERATION','SUMMARY') AND status='CALLING'
                """, turn.id(), turn.generation());
        }
        String status = completed ? "COMPLETED" : uncertain ? "FAILED_UNKNOWN" : "QUEUED";
        jdbc.update("""
            UPDATE ai_message SET processing_status=?,error_code=?,processing_token=NULL,lease_until=NULL,version=version+1
            WHERE id=? AND generation_no=? AND processing_status='PROCESSING'
            """, status, "FAILED_UNKNOWN".equals(status) ? "AI_RESULT_NOT_SAVED" : null, turn.id(), turn.generation());
    }

    @Transactional(readOnly = true)
    public boolean eligible(Claim claim) {
        return eligible(templates.getObject(), claim);
    }

    private boolean eligible(JdbcTemplate jdbc, Claim claim) {
        return claim.ownerId() != null && Boolean.TRUE.equals(jdbc.queryForObject("""
            SELECT EXISTS(SELECT 1 FROM ai_message m JOIN ai_session s ON s.id=m.session_id
                JOIN pet p ON p.id=s.pet_id AND p.owner_user_id=s.user_id JOIN sys_user u ON u.id=s.user_id
                WHERE m.id=? AND m.session_id=? AND s.user_id=? AND m.processing_status='PROCESSING'
                  AND m.processing_token=? AND m.generation_no=? AND m.lease_until>UTC_TIMESTAMP(3)
                  AND s.status='OPEN' AND p.status='ACTIVE' AND u.status='ACTIVE')
            """, Boolean.class, claim.id(), claim.sessionId(), claim.ownerId(), claim.token(), claim.generation()))
            && consent.hasValidConsent(claim.ownerId());
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public Long reserveCall(Claim claim, String model, Map<String, ?> snapshot) {
        JdbcTemplate jdbc = templates.getObject();
        jdbc.queryForObject("SELECT id FROM ai_session WHERE id=? FOR UPDATE", Long.class, claim.sessionId());
        if (!lockClaim(jdbc, claim) || !eligible(jdbc, claim)) {
            return null;
        }
        long id = IdWorker.getId();
        jdbc.update("""
            INSERT INTO ai_call_log(id,session_id,user_message_id,call_kind,business_ref,generation_no,provider,model,status,
                prompt_version,safety_version,input_snapshot_json,started_at)
            VALUES (?,?,?,'GENERATION',?,?,'DEEPSEEK',?,'CALLING',?,?,CAST(? AS JSON),UTC_TIMESTAMP(3))
            """, id, claim.sessionId(), claim.id(), "TURN:" + claim.id(), claim.generation(), model,
            ContextBuilder.PROMPT_VERSION, ContextBuilder.SAFETY_VERSION, encode(snapshot));
        return id;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public boolean complete(Claim claim, Reply reply, RiskDecision rule, CallResult call) {
        JdbcTemplate jdbc = templates.getObject();
        jdbc.queryForObject("SELECT id FROM ai_session WHERE id=? FOR UPDATE", Long.class, claim.sessionId());
        if (!lockClaim(jdbc, claim)) {
            return false;
        }
        if (!eligible(jdbc, claim)) {
            finishCall(jdbc, call, "FAILED", "CONSENT_REQUIRED");
            updateState(jdbc, claim, "FAILED", "CONSENT_REQUIRED");
            return false;
        }
        int sequence = jdbc.queryForObject("SELECT COALESCE(MAX(seq_no),0)+1 FROM ai_message WHERE session_id=?",
            Integer.class, claim.sessionId());
        long replyId = IdWorker.getId();
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,reply_to_id,source,processing_status,answer_json,
                risk_level,disclaimer,generation_no)
            VALUES (?,?,?,'ASSISTANT',?,?,?,'COMPLETED',CAST(? AS JSON),?,?,?)
            """, replyId, claim.sessionId(), sequence, reply.content(), claim.id(), reply.source(),
            encode(reply.answer()), reply.risk(), DISCLAIMER, claim.generation());
        for (int i = 0; i < reply.references().size(); i++) {
            insertReference(jdbc, replyId, i + 1, reply.references().get(i));
        }
        recordDecision(jdbc, claim, reply, rule);
        finishCall(jdbc, call, call == null || call.errorCode() == null ? "COMPLETED" : "FAILED",
            call == null ? null : call.errorCode());
        updateState(jdbc, claim, "COMPLETED", null);
        jdbc.update("UPDATE ai_session SET last_message_at=UTC_TIMESTAMP(3),version=version+1 WHERE id=?", claim.sessionId());
        return true;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public void fail(Claim claim, String status, String code, CallResult call) {
        JdbcTemplate jdbc = templates.getObject();
        if (lockClaim(jdbc, claim)) {
            finishCall(jdbc, call, status, code);
            updateState(jdbc, claim, status, code);
        }
    }

    private static boolean lockClaim(JdbcTemplate jdbc, Claim claim) {
        return Boolean.TRUE.equals(jdbc.query("""
            SELECT id FROM ai_message WHERE id=? AND session_id=? AND processing_status='PROCESSING'
              AND processing_token=? AND generation_no=? AND lease_until>UTC_TIMESTAMP(3) FOR UPDATE
            """, rs -> { return rs.next(); }, claim.id(), claim.sessionId(), claim.token(), claim.generation()));
    }

    private static void insertReference(JdbcTemplate jdbc, long replyId, int rank, Candidate reference) {
        int inserted = jdbc.update("""
            INSERT INTO ai_reference(id,assistant_message_id,document_id,knowledge_version_id,chunk_id,rank_no,
                score,title_snapshot,source_snapshot,content_snapshot,embedding_profile)
            SELECT ?,?,d.id,v.id,c.id,?,?,?,?,?,?
            FROM knowledge_chunk c JOIN knowledge_version v ON v.id=c.knowledge_version_id
            JOIN knowledge_document d ON d.id=v.document_id
            WHERE c.id=? AND v.id=? AND d.id=?
            """, IdWorker.getId(), replyId, rank, reference.score(), reference.title(), reference.sourceUrl(),
            reference.content(), EmbeddingIndexAdapter.PROFILE, Long.parseLong(reference.chunkId()),
            Long.parseLong(reference.knowledgeVersionId()), Long.parseLong(reference.documentId()));
        if (inserted != 1) {
            throw new IllegalStateException("Consultation reference relation is invalid");
        }
    }

    private void recordDecision(JdbcTemplate jdbc, Claim claim, Reply reply, RiskDecision rule) {
        if (rule == null || rule.matchedRules().isEmpty() && !"MODEL".equals(reply.source())) {
            return;
        }
        var matched = rule.matchedRules().isEmpty() ? null : rule.matchedRules().getFirst();
        jdbc.update("""
            INSERT INTO triage_event(id,user_message_id,source,rule_id,generation_no,symptom_codes_json,evidence_json,
                risk_level,final_risk_level,rule_version_snapshot,decision_json)
            VALUES (?,?,?,?,?,CAST(? AS JSON),CAST(? AS JSON),?,?,?,CAST(? AS JSON))
            """, IdWorker.getId(), claim.id(), matched == null ? "MODEL" : "RULE",
            matched == null ? null : Long.parseLong(matched.ruleId()), claim.generation(), encode(rule.symptomCodes()),
            encode(matched == null ? List.of() : matched.evidence().stream().map(evidence -> Map.of(
                "fact", evidence.fact(), "code", evidence.code(), "operator", evidence.operator(),
                "observedState", evidence.observedState(), "result", evidence.result().name())).toList()),
            matched == null ? reply.risk() : rule.riskLevel(), reply.risk(),
            matched == null ? null : matched.ruleCode() + ":" + matched.revisionNo(),
            encode(Map.of("source", reply.source(), "riskLevel", reply.risk(), "coverageLimited", rule.coverageLimited())));
    }

    private static void updateState(JdbcTemplate jdbc, Claim claim, String status, String code) {
        jdbc.update("""
            UPDATE ai_message SET processing_status=?,error_code=?,processing_token=NULL,lease_until=NULL,version=version+1
            WHERE id=? AND processing_token=? AND generation_no=?
            """, status, code, claim.id(), claim.token(), claim.generation());
    }

    private static void finishCall(JdbcTemplate jdbc, CallResult call, String status, String code) {
        if (call == null) {
            return;
        }
        Completion completion = call.completion();
        Usage usage = completion == null ? new Usage(null, null, null) : completion.usage();
        String requestId = completion == null ? null : completion.providerRequestId();
        jdbc.update("""
            UPDATE ai_call_log SET status=?,error_code=?,provider_request_id=?,prompt_tokens=?,completion_tokens=?,
                cached_tokens=?,latency_ms=?,finished_at=UTC_TIMESTAMP(3)
            WHERE id=? AND call_kind='GENERATION' AND status='CALLING'
            """, status, code, requestId != null && requestId.matches("[A-Za-z0-9._:-]{1,128}") ? requestId : null,
            usage.promptTokens(), usage.completionTokens(), usage.cachedTokens(), call.latencyMs(), call.id());
    }

    private String encode(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (JsonProcessingException failure) {
            throw new IllegalStateException("Consultation data serialization failed", failure);
        }
    }

    record Claim(long id, long sessionId, int generation, String token, String rawContent, String inputJson,
        Long ownerId, String speciesCode) { }

    record Reply(String source, String risk, String content, JsonNode answer, List<Candidate> references) { }

    record CallResult(long id, Completion completion, long latencyMs, String errorCode) { }

    private record Row(long id, long sessionId, int generation, String content, String inputJson) { }

    private record Account(long ownerId, String species) { }

    private record Expired(long id, int generation) { }
}
