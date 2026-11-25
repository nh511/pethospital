package com.pethospital.ai;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.databind.JsonNode;
import jakarta.validation.constraints.AssertTrue;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;

public final class MessageDtos {
    private MessageDtos() { }

    public record SendMessage(
        @NotBlank @Size(max = 64) String clientMessageId,
        @NotBlank @Size(max = 4000) String content,
        @Size(max = 50) Map<@NotBlank @Size(max = 64) String, @NotBlank @Size(max = 64) String> screeningAnswers
    ) {
        @JsonIgnore
        @AssertTrue(message = "标准筛查项取值无效")
        public boolean isScreeningAnswersValid() {
            if (screeningAnswers == null) {
                return true;
            }
            return List.of("breathingDifficulty", "uncontrolledBleeding", "suspectedPoisoning").stream()
                .allMatch(key -> !screeningAnswers.containsKey(key)
                    || screeningAnswers.get(key) != null && Set.of("YES", "NO", "UNKNOWN").contains(screeningAnswers.get(key)));
        }
    }

    public record AcceptedMessage(String userMessageId, String processingStatus, int generationNo, int pollAfterMs) { }

    public record RetryMessage(@NotNull @Min(0) Integer version) { }

    public record MessageView(
        String id, String sessionId, int seqNo, String role, String source, String content,
        String processingStatus, int generationNo, int version, String replyToId, String riskLevel,
        String disclaimer, String errorCode, Instant createdAt, Instant updatedAt, JsonNode answer
    ) { }

    public record MessagePage(List<MessageView> items, int nextAfterSeq, boolean hasMore) { }

    public record ReferenceView(
        String id, String documentId, String knowledgeVersionId, String chunkId, int rank,
        BigDecimal score, String title, String source, String content
    ) { }

    public record MessageDetail(
        String messageId, String sessionId, String processingStatus, int generationNo, int version, String errorCode, String userMessage,
        MessageView reply, List<ReferenceView> references
    ) { }
}
