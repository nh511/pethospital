package com.pethospital.ai;

import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.ai.ContextBuilder.SummaryInput;
import com.pethospital.ai.DeepSeekDtos.Completion;
import com.pethospital.ai.DeepSeekDtos.Usage;
import com.pethospital.identity.AiConsentEvaluator;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class RollingSummaryService {
    public static final String PROMPT_VERSION = "consult-summary-v1";
    private final ObjectProvider<JdbcTemplate> templates;
    private final ObjectProvider<PlatformTransactionManager> transactions;
    private final ContextBuilder context;
    private final DeepSeekAdapter deepSeek;
    private final AiConsentEvaluator consent;
    private final ObjectMapper json;
    private final long leaseSeconds;

    public RollingSummaryService(ObjectProvider<JdbcTemplate> templates, ObjectProvider<PlatformTransactionManager> transactions,
        ContextBuilder context, DeepSeekAdapter deepSeek, AiConsentEvaluator consent, ObjectMapper json,
        @Value("${ai.deepseek.read-timeout-ms:60000}") int readTimeoutMs) {
        this.templates = templates;
        this.transactions = transactions;
        this.context = context;
        this.deepSeek = deepSeek;
        this.consent = consent;
        this.json = json;
        this.leaseSeconds = Math.max(120, readTimeoutMs / 1000L + 60);
    }

    @Transactional(propagation = Propagation.NEVER)
    public Outcome summarize(long sessionId, long messageId) {
        if (!deepSeek.configured()) {
            return Outcome.SKIPPED;
        }
        JdbcTemplate jdbc = templates.getObject();
        var tx = new TransactionTemplate(transactions.getObject());
        Reservation reserved = tx.execute(status -> reserve(jdbc, sessionId, messageId));
        if (reserved == null) {
            return Outcome.SKIPPED;
        }
        long start = System.nanoTime();
        if (!consent.hasValidConsent(reserved.input().ownerId())) {
            tx.executeWithoutResult(status -> finish(jdbc, reserved.id(), "FAILED", "CONSENT_REQUIRED", null, elapsed(start)));
            return Outcome.FAILED;
        }
        Completion completion;
        try {
            completion = deepSeek.complete(reserved.input().messages());
        } catch (DeepSeekCallException failure) {
            String failureStatus = switch (failure.code()) {
                case "DEEPSEEK_TIMEOUT", "DEEPSEEK_TRANSPORT_ERROR" -> "FAILED_UNKNOWN";
                default -> "FAILED";
            };
            tx.executeWithoutResult(status -> finish(jdbc, reserved.id(), failureStatus, failure.code(), null, elapsed(start)));
            return Outcome.FAILED;
        }
        var body = completion.content();
        String result = body.size() == 1 && body.path("summary").isTextual()
            ? context.sanitizeSummary(body.path("summary").asText(), reserved.input()) : "";
        if (result.isBlank()) {
            tx.executeWithoutResult(status ->
                finish(jdbc, reserved.id(), "FAILED", "SUMMARY_INVALID_RESPONSE", completion, elapsed(start)));
            return Outcome.FAILED;
        }
        return tx.execute(status -> publish(jdbc, sessionId, reserved, result, completion, elapsed(start)));
    }

    private Reservation reserve(JdbcTemplate jdbc, long sessionId, long messageId) {
        if (!lockOpen(jdbc, sessionId)) {
            return null;
        }
        jdbc.update("""
            UPDATE ai_call_log SET status='FAILED_UNKNOWN',error_code='SUMMARY_RESULT_UNKNOWN',finished_at=UTC_TIMESTAMP(3)
            WHERE session_id=? AND call_kind='SUMMARY' AND status='CALLING'
              AND started_at<TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP(3))
            """, sessionId, -leaseSeconds);
        if (Boolean.TRUE.equals(jdbc.queryForObject("""
            SELECT EXISTS(SELECT 1 FROM ai_call_log WHERE session_id=? AND call_kind='SUMMARY' AND status='CALLING')
            """, Boolean.class, sessionId))) {
            return null;
        }
        SummaryInput input = context.summaryInput(jdbc, sessionId, messageId);
        if (input == null || !consent.hasValidConsent(input.ownerId())) {
            return null;
        }
        String businessRef = "SUMMARY:" + sessionId + ":" + input.version() + ":" + input.throughSeq();
        if (Boolean.TRUE.equals(jdbc.queryForObject("""
            SELECT EXISTS(SELECT 1 FROM ai_call_log WHERE call_kind='SUMMARY' AND business_ref=?)
            """, Boolean.class, businessRef))) {
            return null;
        }
        long id = IdWorker.getId();
        jdbc.update("""
            INSERT INTO ai_call_log(id,session_id,user_message_id,call_kind,business_ref,generation_no,provider,model,status,
                prompt_version,safety_version,input_snapshot_json,started_at)
            VALUES (?,?,?,'SUMMARY',?,?,'DEEPSEEK',?,'CALLING',?,?,CAST(? AS JSON),UTC_TIMESTAMP(3))
            """, id, sessionId, messageId, businessRef, input.generation(), deepSeek.model(), PROMPT_VERSION, ContextBuilder.SAFETY_VERSION,
            encode(Map.of("previousBoundary", input.previousBoundary(), "throughSeq", input.throughSeq(),
                "summaryVersion", input.version(), "messages", input.messages())));
        return new Reservation(id, input);
    }

    private Outcome publish(JdbcTemplate jdbc, long sessionId, Reservation reserved, String summary,
        Completion completion, long latencyMs) {
        if (!lockOpen(jdbc, sessionId) || !consent.hasValidConsent(reserved.input().ownerId())) {
            finish(jdbc, reserved.id(), "FAILED", "SUMMARY_DISCARDED", completion, latencyMs);
            return Outcome.FAILED;
        }
        if (finish(jdbc, reserved.id(), "COMPLETED", null, completion, latencyMs) != 1) {
            return Outcome.SKIPPED;
        }
        SummaryInput input = reserved.input();
        int changed = jdbc.update("""
            UPDATE ai_session SET summary_text=?,summary_through_seq=?,summary_version=summary_version+1
            WHERE id=? AND summary_through_seq=? AND summary_version=?
            """, summary, input.throughSeq(), sessionId, input.previousBoundary(), input.version());
        if (changed == 1) {
            return Outcome.SAVED;
        }
        jdbc.update("UPDATE ai_call_log SET status='FAILED',error_code='SUMMARY_BOUNDARY_CHANGED' WHERE id=?", reserved.id());
        return Outcome.FAILED;
    }

    private static boolean lockOpen(JdbcTemplate jdbc, long sessionId) {
        return Boolean.TRUE.equals(jdbc.query("SELECT status FROM ai_session WHERE id=? FOR UPDATE",
            rs -> rs.next() && "OPEN".equals(rs.getString(1)), sessionId));
    }

    private static int finish(JdbcTemplate jdbc, long id, String status, String code, Completion completion, long latencyMs) {
        Usage usage = completion == null ? new Usage(null, null, null) : completion.usage();
        String requestId = completion == null ? null : completion.providerRequestId();
        return jdbc.update("""
            UPDATE ai_call_log SET status=?,error_code=?,provider_request_id=?,prompt_tokens=?,completion_tokens=?,
                cached_tokens=?,latency_ms=?,finished_at=UTC_TIMESTAMP(3)
            WHERE id=? AND call_kind='SUMMARY' AND status='CALLING'
            """, status, code, requestId != null && requestId.matches("[A-Za-z0-9._:-]{1,128}") ? requestId : null,
            usage.promptTokens(), usage.completionTokens(), usage.cachedTokens(), latencyMs, id);
    }

    private String encode(Object input) {
        try {
            return json.writeValueAsString(input);
        } catch (JsonProcessingException failure) {
            throw new IllegalStateException("AI summary input serialization failed", failure);
        }
    }

    private static long elapsed(long start) {
        return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
    }

    public enum Outcome { SKIPPED, SAVED, FAILED }

    private record Reservation(long id, SummaryInput input) { }
}
