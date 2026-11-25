package com.pethospital.ai;

import com.fasterxml.jackson.databind.annotation.JsonSerialize;
import com.pethospital.shared.NumericLongSerializer;

import com.fasterxml.jackson.databind.JsonNode;
import com.pethospital.ai.MessageDtos.MessagePage;
import com.pethospital.ai.MessageDtos.ReferenceView;
import java.time.Instant;
import java.util.List;

public final class ConsultationReadDtos {
    private ConsultationReadDtos() { }

    public record SessionSummary(String sessionId, String petId, String status, Instant createdAt, Instant lastMessageAt, int version) { }

    public record SessionAuditPage(List<SessionSummary> items, int page, int pageSize, @JsonSerialize(using = NumericLongSerializer.class) long total) { }

    public record TranscriptReference(String assistantMessageId, ReferenceView reference) { }

    public record Transcript(SessionSummary session, MessagePage messages, List<TranscriptReference> references) { }

    public record CallSummary(String id, String kind, String provider, String model, String status, int generationNo,
        Integer promptTokens, Integer completionTokens, Integer cachedTokens, @JsonSerialize(as = Number.class) Long latencyMs,
        Instant startedAt, Instant finishedAt, String errorCode, JsonNode inputSnapshot) { }

    public record SessionAuditDetail(Transcript transcript, List<CallSummary> calls, boolean hasMoreCalls) { }
}
