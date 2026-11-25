package com.pethospital.ai;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.ai.ConsultationReadDtos.CallSummary;
import com.pethospital.ai.ConsultationReadDtos.SessionAuditDetail;
import com.pethospital.ai.ConsultationReadDtos.SessionAuditPage;
import com.pethospital.ai.ConsultationReadDtos.SessionSummary;
import com.pethospital.ai.ConsultationReadDtos.Transcript;
import com.pethospital.ai.ConsultationReadDtos.TranscriptReference;
import com.pethospital.ai.MessageDtos.MessagePage;
import com.pethospital.ai.MessageDtos.MessageView;
import com.pethospital.ai.MessageDtos.ReferenceView;
import com.pethospital.identity.AdminPermissionEvaluator;
import com.pethospital.identity.BackendPermissionCatalog;
import com.pethospital.identity.CurrentIdentity;
import com.pethospital.identity.CurrentIdentityProvider;
import com.pethospital.identity.ResourceAccessPolicy;
import com.pethospital.shared.AuditDtos.ActorType;
import com.pethospital.shared.AuditDtos.AuditEvent;
import com.pethospital.shared.AuditDtos.AuditResult;
import com.pethospital.shared.AuditDtos.ResourceReference;
import com.pethospital.shared.AuditService;
import com.pethospital.shared.BusinessException;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class ConsultationReadService {
    private static final int CALL_LIMIT = 100;
    private static final String SESSION_COLUMNS = "s.id,s.pet_id,s.status,s.created_at,s.last_message_at,s.version";
    private static final String SESSION_SCOPE = " FROM ai_session s JOIN pet p ON p.id=s.pet_id AND p.owner_user_id=s.user_id";
    private final ObjectProvider<JdbcTemplate> templates;
    private final CurrentIdentityProvider identities;
    private final ResourceAccessPolicy access;
    private final AdminPermissionEvaluator permissions;
    private final MessageService messages;
    private final ContextBuilder privacy;
    private final AuditService audits;
    private final ObjectMapper json;

    public ConsultationReadService(ObjectProvider<JdbcTemplate> templates, CurrentIdentityProvider identities, ResourceAccessPolicy access,
        AdminPermissionEvaluator permissions, MessageService messages, ContextBuilder privacy, AuditService audits, ObjectMapper json) {
        this.templates = templates;
        this.identities = identities;
        this.access = access;
        this.permissions = permissions;
        this.messages = messages;
        this.privacy = privacy;
        this.audits = audits;
        this.json = json;
    }

    @Transactional
    public Transcript doctorTranscript(long appointmentId, int afterSeq, int limit) {
        CurrentIdentity actor = identities.require();
        var doctor = access.requireDoctorScope();
        JdbcTemplate jdbc = templates.getObject();
        Long session = jdbc.query("""
            SELECT s.id FROM (
                SELECT ai_session_id,user_id,pet_id FROM appointment WHERE id=? AND doctor_id=? AND %s
            ) a JOIN ai_session s ON s.id=a.ai_session_id AND s.user_id=a.user_id AND s.pet_id=a.pet_id
            JOIN pet p ON p.id=s.pet_id AND p.owner_user_id=s.user_id
            """.formatted(ResourceAccessPolicy.DOCTOR_APPOINTMENT_WINDOW),
            rs -> rs.next() ? rs.getLong(1) : null, appointmentId, doctor.doctorId(),
            LocalDateTime.ofInstant(doctor.completedSince(), ZoneOffset.UTC));
        if (session == null) {
            throw missing();
        }
        var transcript = transcript(jdbc, requireSession(jdbc, session), afterSeq, limit, null);
        audit(actor, ActorType.DOCTOR, "DOCTOR_AI_SESSION_READ", session,
            Map.of("appointmentId", Long.toString(appointmentId), "afterSeq", afterSeq, "limit", limit));
        return transcript;
    }

    @Transactional
    public SessionAuditPage adminList(int page, int pageSize) {
        CurrentIdentity actor = requireAdmin(false);
        JdbcTemplate jdbc = templates.getObject();
        List<SessionSummary> items = jdbc.query("SELECT " + SESSION_COLUMNS + SESSION_SCOPE
            + " ORDER BY s.updated_at DESC,s.id DESC LIMIT ? OFFSET ?", ConsultationReadService::summary,
            pageSize, (long) (page - 1) * pageSize);
        long total = jdbc.queryForObject("SELECT COUNT(*)" + SESSION_SCOPE, Long.class);
        audit(actor, ActorType.ADMIN, "ADMIN_AI_SESSION_LIST", null,
            Map.of("page", page, "pageSize", pageSize, "resultCount", items.size()));
        return new SessionAuditPage(items, page, pageSize, total);
    }

    @Transactional
    public SessionAuditDetail adminDetail(long sessionId, int afterSeq, int limit, boolean includeContext) {
        CurrentIdentity actor = requireAdmin(includeContext);
        JdbcTemplate jdbc = templates.getObject();
        SessionSummary session = requireSession(jdbc, sessionId);
        List<String> identifiers = jdbc.query("""
            SELECT p.name,u.username,u.display_name FROM ai_session s JOIN pet p ON p.id=s.pet_id
            JOIN sys_user u ON u.id=s.user_id WHERE s.id=?
            """, rs -> rs.next() ? ContextBuilder.identifiers(rs.getString(1), rs.getString(2), rs.getString(3)) : List.of(), sessionId);
        Transcript transcript = transcript(jdbc, session, afterSeq, limit, identifiers);
        String column = includeContext ? "CAST(input_snapshot_json AS CHAR)" : "NULL";
        List<CallSummary> calls = jdbc.query("""
            SELECT id,call_kind,provider,model,status,generation_no,prompt_tokens,completion_tokens,cached_tokens,
                latency_ms,started_at,finished_at,error_code,
            """ + column + """
                 AS input_snapshot FROM ai_call_log WHERE session_id=? ORDER BY created_at DESC,id DESC LIMIT ?
            """, (rs, row) -> new CallSummary(rs.getString("id"), rs.getString("call_kind"), rs.getString("provider"),
                rs.getString("model"), rs.getString("status"), rs.getInt("generation_no"),
                rs.getObject("prompt_tokens", Integer.class), rs.getObject("completion_tokens", Integer.class),
                rs.getObject("cached_tokens", Integer.class), rs.getObject("latency_ms", Long.class),
                instant(rs, "started_at"), instant(rs, "finished_at"), rs.getString("error_code"),
                snapshot(rs.getString("input_snapshot"), identifiers)), sessionId, CALL_LIMIT + 1);
        audit(actor, ActorType.ADMIN, includeContext ? "ADMIN_AI_SESSION_CONTEXT_READ" : "ADMIN_AI_SESSION_READ",
            sessionId, Map.of("afterSeq", afterSeq, "limit", limit, "includeContext", includeContext));
        boolean hasMoreCalls = calls.size() > CALL_LIMIT;
        return new SessionAuditDetail(transcript, hasMoreCalls ? List.copyOf(calls.subList(0, CALL_LIMIT)) : calls, hasMoreCalls);
    }

    private Transcript transcript(JdbcTemplate jdbc, SessionSummary session, int afterSeq, int limit, List<String> identifiers) {
        long sessionId = Long.parseLong(session.sessionId());
        MessagePage page = messages.readPage(jdbc, sessionId, afterSeq, limit);
        if (identifiers != null) {
            page = new MessagePage(page.items().stream().map(message -> redactUserMessage(message, identifiers)).toList(),
                page.nextAfterSeq(), page.hasMore());
        }
        List<TranscriptReference> references = jdbc.query("""
            SELECT m.id AS assistant_id,r.id,r.document_id,r.knowledge_version_id,r.chunk_id,r.rank_no,r.score,
                r.title_snapshot,r.source_snapshot,r.content_snapshot
            FROM ai_reference r JOIN ai_message m ON m.id=r.assistant_message_id
            WHERE m.session_id=? AND m.role='ASSISTANT' AND m.seq_no>? AND m.seq_no<=?
            ORDER BY m.seq_no,r.rank_no
            """, (rs, row) -> new TranscriptReference(rs.getString("assistant_id"),
                new ReferenceView(rs.getString("id"), rs.getString("document_id"), rs.getString("knowledge_version_id"),
                    rs.getString("chunk_id"), rs.getInt("rank_no"), rs.getBigDecimal("score"), rs.getString("title_snapshot"),
                    rs.getString("source_snapshot"), rs.getString("content_snapshot"))),
            sessionId, afterSeq, page.nextAfterSeq());
        return new Transcript(session, page, references);
    }

    private MessageView redactUserMessage(MessageView message, List<String> identifiers) {
        if (!"USER".equals(message.role())) {
            return message;
        }
        return new MessageView(message.id(), message.sessionId(), message.seqNo(), message.role(), message.source(),
            privacy.scrub(message.content(), identifiers), message.processingStatus(), message.generationNo(), message.version(),
            message.replyToId(), message.riskLevel(), message.disclaimer(), message.errorCode(), message.createdAt(),
            message.updatedAt(), message.answer());
    }

    private JsonNode snapshot(String value, List<String> identifiers) {
        if (value == null) {
            return null;
        }
        try {
            JsonNode stored = json.readTree(value);
            if (stored == null || !stored.isObject()) {
                return null;
            }
            var output = json.createObjectNode();
            for (String name : List.of("summaryThroughSeq", "previousBoundary", "throughSeq", "summaryVersion")) {
                if (nonnegativeInt(stored.path(name))) {
                    output.set(name, stored.path(name));
                }
            }
            if (stored.path("messages").isArray()) {
                var entries = output.putArray("messages");
                for (JsonNode item : stored.path("messages")) {
                    String role = item.path("role").asText("");
                    if (Set.of("system", "user", "assistant").contains(role) && item.path("content").isTextual()) {
                        entries.addObject().put("role", role).put("content", privacy.scrub(item.path("content").textValue(), identifiers));
                    }
                }
            }
            JsonNode retrieval = stored.path("retrieval");
            if (retrieval.isObject()) {
                var details = output.putObject("retrieval");
                String status = retrieval.path("status").asText("");
                if (Set.of("FOUND", "INSUFFICIENT", "UNAVAILABLE").contains(status)) {
                    details.put("status", status);
                }
                String fingerprint = retrieval.path("fingerprint").asText("");
                if (fingerprint.matches("[0-9a-f]{64}")) {
                    details.put("fingerprint", fingerprint);
                }
                for (String name : List.of("sourceLength", "queryLength")) {
                    if (nonnegativeInt(retrieval.path(name))) {
                        details.set(name, retrieval.path(name));
                    }
                }
                if (retrieval.path("shortened").isBoolean()) {
                    details.set("shortened", retrieval.path("shortened"));
                }
            }
            if (stored.path("referenceChunkIds").isArray()) {
                var ids = output.putArray("referenceChunkIds");
                stored.path("referenceChunkIds").forEach(id -> {
                    if (id.isTextual() && id.textValue().matches("[1-9][0-9]{0,18}")) {
                        ids.add(id);
                    }
                });
            }
            return output;
        } catch (JsonProcessingException invalid) {
            return null;
        }
    }

    private static boolean nonnegativeInt(JsonNode value) {
        return value.isIntegralNumber() && value.canConvertToInt() && value.intValue() >= 0;
    }

    private CurrentIdentity requireAdmin(boolean includeContext) {
        var authentication = SecurityContextHolder.getContext().getAuthentication();
        if (!permissions.decide(authentication, BackendPermissionCatalog.AI_CONSULT_AUDIT).isGranted()
            || includeContext && !permissions.decide(authentication, BackendPermissionCatalog.AI_CALL_LOG_READ).isGranted()) {
            throw new BusinessException(HttpStatus.FORBIDDEN, "FORBIDDEN", "无权读取此问诊审计数据");
        }
        return identities.require();
    }

    private static SessionSummary requireSession(JdbcTemplate jdbc, long id) {
        var session = jdbc.query("SELECT " + SESSION_COLUMNS + SESSION_SCOPE + " WHERE s.id=?",
            rs -> rs.next() ? summary(rs, 0) : null, id);
        if (session == null) {
            throw missing();
        }
        return session;
    }

    private static SessionSummary summary(ResultSet rs, int row) throws SQLException {
        return new SessionSummary(rs.getString("id"), rs.getString("pet_id"), rs.getString("status"),
            instant(rs, "created_at"), instant(rs, "last_message_at"), rs.getInt("version"));
    }

    private static Instant instant(ResultSet rs, String column) throws SQLException {
        var value = rs.getObject(column, LocalDateTime.class);
        return value == null ? null : value.toInstant(ZoneOffset.UTC);
    }

    private void audit(CurrentIdentity actor, ActorType type, String action, Long sessionId, Map<String, ?> metadata) {
        audits.append(new AuditEvent(actor.userId(), type, action, new ResourceReference("AI_SESSION", sessionId),
            null, json.valueToTree(metadata), null, null, null, AuditResult.SUCCESS, null));
    }

    private static BusinessException missing() {
        return new BusinessException(HttpStatus.NOT_FOUND, "AI_SESSION_NOT_FOUND", "问诊会话不存在");
    }
}
