package com.pethospital.ai;

import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.ai.MessageDtos.AcceptedMessage;
import com.pethospital.ai.MessageDtos.MessageDetail;
import com.pethospital.ai.MessageDtos.MessagePage;
import com.pethospital.ai.MessageDtos.MessageView;
import com.pethospital.ai.MessageDtos.ReferenceView;
import com.pethospital.ai.MessageDtos.RetryMessage;
import com.pethospital.ai.MessageDtos.SendMessage;
import com.pethospital.identity.AiConsentEvaluator;
import com.pethospital.pet.PetMapper;
import com.pethospital.shared.AuditDtos.ActorType;
import com.pethospital.shared.AuditDtos.IdempotencyCommand;
import com.pethospital.shared.AuditDtos.IdempotentResult;
import com.pethospital.shared.BusinessException;
import com.pethospital.shared.IdempotencyService;
import com.pethospital.shared.RequestHasher;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
public class MessageService {
    private static final String BASE = "/api/v1/ai/sessions";
    private static final String MESSAGE_COLUMNS = """
        m.id,m.session_id,m.seq_no,m.role,m.source,m.content,m.processing_status,m.generation_no,
        m.version,m.reply_to_id,m.risk_level,m.disclaimer,m.error_code,m.created_at,m.updated_at,
        CAST(m.answer_json AS CHAR) AS answer_json
        """;
    private final ObjectProvider<JdbcTemplate> templates;
    private final SessionService sessions;
    private final PetMapper pets;
    private final AiConsentEvaluator consent;
    private final IdempotencyService idempotency;
    private final RequestHasher hashes;
    private final ObjectMapper json;
    private final AnswerValidator validator;

    public MessageService(ObjectProvider<JdbcTemplate> templates, SessionService sessions, PetMapper pets,
        AiConsentEvaluator consent, IdempotencyService idempotency, RequestHasher hashes, ObjectMapper json,
        AnswerValidator validator) {
        this.templates = templates;
        this.sessions = sessions;
        this.pets = pets;
        this.consent = consent;
        this.idempotency = idempotency;
        this.hashes = hashes;
        this.json = json;
        this.validator = validator;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public AcceptedMessage send(long sessionId, SendMessage request, String key) {
        long ownerId = sessions.requireOwner().userId();
        var normalized = new SendMessage(request.clientMessageId().strip(), request.content().strip(),
            request.screeningAnswers() == null ? Map.of() : Map.copyOf(request.screeningAnswers()));
        String path = BASE + "/" + sessionId + "/messages";
        String hash = hashes.hash("POST", path, normalized);
        var command = new IdempotencyCommand(ownerId, ActorType.USER, "AI_MESSAGE_SEND", "AI_MESSAGE",
            "POST", path, key, normalized, null, null, null);
        return idempotency.execute(command, AcceptedMessage.class,
            () -> enqueue(templates.getObject(), sessionId, ownerId, normalized, hash));
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public AcceptedMessage retry(long messageId, RetryMessage request, String key) {
        long ownerId = sessions.requireOwner().userId();
        var command = new IdempotencyCommand(ownerId, ActorType.USER, "AI_MESSAGE_RETRY", "AI_MESSAGE",
            "POST", "/api/v1/ai/messages/" + messageId + "/retry", key, request, null, null, null);
        return idempotency.execute(command, AcceptedMessage.class,
            () -> requeue(templates.getObject(), messageId, ownerId, request.version()));
    }

    private IdempotentResult<AcceptedMessage> requeue(JdbcTemplate jdbc, long messageId, long ownerId, int version) {
        RetryLocation location = jdbc.query("""
            SELECT s.id,s.pet_id FROM ai_message m JOIN ai_session s ON s.id=m.session_id
            JOIN pet p ON p.id=s.pet_id AND p.owner_user_id=s.user_id
            WHERE m.id=? AND m.role='USER' AND s.user_id=?
            """, rs -> rs.next() ? new RetryLocation(rs.getLong("id"), rs.getLong("pet_id")) : null, messageId, ownerId);
        if (location == null) {
            throw missingMessage();
        }
        var pet = pets.findOwnedRow(location.petId(), ownerId, true);
        if (pet == null) {
            throw missingMessage();
        }
        SessionService.requireOpen(sessions.lockOwnedSession(jdbc, ownerId, location.sessionId()));
        if (!"ACTIVE".equals(pet.status())) {
            throw conflict("PET_ARCHIVED", "归档宠物无法继续问诊");
        }
        RetryState previous = jdbc.query("""
            SELECT processing_status,generation_no,version FROM ai_message
            WHERE id=? AND session_id=? AND role='USER' FOR UPDATE
            """, rs -> rs.next() ? new RetryState(rs.getString("processing_status"), rs.getInt("generation_no"),
                rs.getInt("version")) : null, messageId, location.sessionId());
        if (previous == null) {
            throw missingMessage();
        }
        if (previous.version() != version) {
            throw conflict("VERSION_CONFLICT", "问诊消息已更新");
        }
        if (!"FAILED".equals(previous.status()) && !"FAILED_UNKNOWN".equals(previous.status())
            || Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM ai_message WHERE reply_to_id=?)",
                Boolean.class, messageId))) {
            throw conflict("AI_RETRY_NOT_ALLOWED", "只有未成功的失败消息可以重试");
        }
        consent.requireValidConsent(ownerId);
        requireNoActiveTurn(jdbc, location.sessionId());
        int generation = Math.incrementExact(previous.generation());
        jdbc.update("""
            UPDATE ai_message SET processing_status='QUEUED',generation_no=?,processing_token=NULL,
                lease_until=NULL,error_code=NULL,version=version+1 WHERE id=?
            """, generation, messageId);
        return accepted(messageId, generation);
    }

    @Transactional(readOnly = true)
    public MessagePage list(long sessionId, int afterSeq, int limit) {
        long ownerId = sessions.requireOwner().userId();
        JdbcTemplate jdbc = templates.getObject();
        requireOwnedSession(jdbc, sessionId, ownerId);
        return readPage(jdbc, sessionId, afterSeq, limit);
    }

    MessagePage readPage(JdbcTemplate jdbc, long sessionId, int afterSeq, int limit) {
        List<MessageView> rows = jdbc.query("SELECT " + MESSAGE_COLUMNS + """
            FROM ai_message m WHERE m.session_id=? AND m.seq_no>? ORDER BY m.seq_no LIMIT ?
            """, this::view, sessionId, afterSeq, limit + 1);
        boolean hasMore = rows.size() > limit;
        List<MessageView> visible = hasMore ? List.copyOf(rows.subList(0, limit)) : rows;
        return new MessagePage(visible, visible.isEmpty() ? afterSeq : visible.getLast().seqNo(), hasMore);
    }

    @Transactional(readOnly = true)
    public MessageDetail detail(long messageId) {
        long ownerId = sessions.requireOwner().userId();
        JdbcTemplate jdbc = templates.getObject();
        MessageView message = jdbc.query("SELECT " + MESSAGE_COLUMNS + """
            FROM ai_message m JOIN ai_session s ON s.id=m.session_id
            JOIN pet p ON p.id=s.pet_id AND p.owner_user_id=s.user_id
            WHERE m.id=? AND s.user_id=?
            """, rs -> rs.next() ? view(rs, 0) : null, messageId, ownerId);
        if (message == null) {
            throw missingMessage();
        }
        MessageView reply = "ASSISTANT".equals(message.role()) ? message : jdbc.query("SELECT " + MESSAGE_COLUMNS + """
            FROM ai_message m WHERE m.session_id=? AND m.reply_to_id=? AND m.role='ASSISTANT' AND m.processing_status='COMPLETED'
            """, rs -> rs.next() ? view(rs, 0) : null, Long.parseLong(message.sessionId()), messageId);
        List<ReferenceView> references = reply == null ? List.of() : jdbc.query("""
            SELECT id,document_id,knowledge_version_id,chunk_id,rank_no,score,title_snapshot,source_snapshot,content_snapshot
            FROM ai_reference WHERE assistant_message_id=? ORDER BY rank_no
            """, (rs, row) -> new ReferenceView(rs.getString("id"), rs.getString("document_id"), rs.getString("knowledge_version_id"),
                rs.getString("chunk_id"), rs.getInt("rank_no"), rs.getBigDecimal("score"),
                rs.getString("title_snapshot"), rs.getString("source_snapshot"), rs.getString("content_snapshot")),
            Long.parseLong(reply.id()));
        return new MessageDetail(message.id(), message.sessionId(), message.processingStatus(), message.generationNo(),
            message.version(), message.errorCode(), failureMessage(message.processingStatus()), reply, references);
    }

    @Transactional(readOnly = true)
    public List<ReferenceView> references(long messageId) {
        return detail(messageId).references();
    }

    private IdempotentResult<AcceptedMessage> enqueue(JdbcTemplate jdbc, long sessionId, long ownerId,
        SendMessage request, String hash) {
        long petId = requireOwnedSession(jdbc, sessionId, ownerId);
        var pet = pets.findOwnedRow(petId, ownerId, true);
        if (pet == null) {
            throw missingSession();
        }
        var locked = sessions.lockOwnedSession(jdbc, ownerId, sessionId);
        var previous = jdbc.query("""
            SELECT id,request_hash FROM ai_message WHERE session_id=? AND client_message_id=?
            """, rs -> rs.next() ? new PriorMessage(rs.getLong("id"), rs.getString("request_hash")) : null,
            sessionId, request.clientMessageId());
        if (previous != null) {
            if (!hash.equals(previous.hash())) {
                throw conflict("IDEMPOTENCY_CONFLICT", "消息编号已用于不同内容");
            }
            return accepted(previous.id(), 0);
        }
        SessionService.requireOpen(locked);
        if (!"ACTIVE".equals(pet.status())) {
            throw conflict("PET_ARCHIVED", "归档宠物无法继续问诊");
        }
        consent.requireValidConsent(ownerId);
        requireNoActiveTurn(jdbc, sessionId);
        int sequence = jdbc.queryForObject("SELECT COALESCE(MAX(seq_no),0)+1 FROM ai_message WHERE session_id=?",
            Integer.class, sessionId);
        long id = IdWorker.getId();
        jdbc.update("""
            INSERT INTO ai_message(id,session_id,seq_no,role,content,user_input_json,source,processing_status,
                client_message_id,request_hash)
            VALUES (?,?,?,'USER',?,CAST(? AS JSON),'USER','QUEUED',?,?)
            """, id, sessionId, sequence, request.content(), encodeAnswers(request.screeningAnswers()), request.clientMessageId(), hash);
        jdbc.update("UPDATE ai_session SET last_message_at=UTC_TIMESTAMP(3),version=version+1 WHERE id=?", sessionId);
        return accepted(id, 0);
    }

    private static void requireNoActiveTurn(JdbcTemplate jdbc, long sessionId) {
        if (Boolean.TRUE.equals(jdbc.queryForObject("""
            SELECT EXISTS(SELECT 1 FROM ai_message
                WHERE session_id=? AND processing_status IN ('QUEUED','PROCESSING'))
            """, Boolean.class, sessionId))) {
            throw conflict("AI_TURN_IN_PROGRESS", "当前会话已有未结束的消息");
        }
    }

    private static long requireOwnedSession(JdbcTemplate jdbc, long sessionId, long ownerId) {
        Long petId = jdbc.query("""
            SELECT s.pet_id FROM ai_session s JOIN pet p ON p.id=s.pet_id AND p.owner_user_id=s.user_id
            WHERE s.id=? AND s.user_id=?
            """, rs -> rs.next() ? rs.getLong(1) : null, sessionId, ownerId);
        if (petId == null) {
            throw missingSession();
        }
        return petId;
    }

    private String encodeAnswers(Map<String, String> answers) {
        try {
            return json.writeValueAsString(Map.of("screeningAnswers", answers));
        } catch (JsonProcessingException failure) {
            throw new IllegalStateException("AI message answers could not be saved", failure);
        }
    }

    private MessageView view(ResultSet rs, int row) throws SQLException {
        String source = rs.getString("source");
        return new MessageView(rs.getString("id"), rs.getString("session_id"), rs.getInt("seq_no"), rs.getString("role"),
            source, rs.getString("content"), rs.getString("processing_status"), rs.getInt("generation_no"),
            rs.getInt("version"), rs.getString("reply_to_id"), rs.getString("risk_level"), rs.getString("disclaimer"),
            rs.getString("error_code"), instant(rs, "created_at"), instant(rs, "updated_at"),
            validator.readPersisted(source, rs.getString("answer_json")));
    }

    private static Instant instant(ResultSet rs, String field) throws SQLException {
        return rs.getObject(field, LocalDateTime.class).toInstant(ZoneOffset.UTC);
    }

    private static IdempotentResult<AcceptedMessage> accepted(long id, int generation) {
        return new IdempotentResult<>(new AcceptedMessage(Long.toString(id), "QUEUED", generation, 1000), id, null);
    }

    private static String failureMessage(String status) {
        return switch (status) {
            case "FAILED_UNKNOWN" -> "结果未能保存，重新生成可能再次产生模型调用。";
            case "FAILED" -> "本轮问诊未完成，请检查授权后重试。";
            default -> null;
        };
    }

    private static BusinessException missingMessage() {
        return new BusinessException(HttpStatus.NOT_FOUND, "AI_MESSAGE_NOT_FOUND", "问诊消息不存在");
    }

    private static BusinessException missingSession() {
        return new BusinessException(HttpStatus.NOT_FOUND, "AI_SESSION_NOT_FOUND", "问诊会话不存在");
    }

    private static BusinessException conflict(String code, String message) {
        return new BusinessException(HttpStatus.CONFLICT, code, message);
    }

    private record PriorMessage(long id, String hash) { }

    private record RetryLocation(long sessionId, long petId) { }

    private record RetryState(String status, int generation, int version) { }
}
