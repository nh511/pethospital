package com.pethospital.knowledge;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import java.time.Instant;

public final class KnowledgeIndexDtos {
    private KnowledgeIndexDtos() { }

    public record CreateRequest(
        @NotNull @Min(0) Integer version,
        @NotNull @Pattern(regexp = "[0-9a-f]{64}") String embeddingProfile
    ) { }

    public record Receipt(String jobId) { }

    public record JobView(
        String jobId, String knowledgeVersionId, String embeddingProfile, String status,
        int expectedChunks, int indexedChunks, int attemptNo, String errorCode, Instant startedAt, Instant finishedAt
    ) { }
}
