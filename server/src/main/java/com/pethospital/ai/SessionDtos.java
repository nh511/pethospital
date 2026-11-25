package com.pethospital.ai;

import com.fasterxml.jackson.databind.annotation.JsonSerialize;
import com.pethospital.shared.NumericLongSerializer;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;

public final class SessionDtos {
    private SessionDtos() { }

    public record CreateSession(@NotNull @Positive Long petId, @Size(max = 128) String title) { }

    public record CloseSession(@NotNull @Min(0) Integer version) { }

    public record PetSnapshot(
        String source, Integer petVersion, Instant capturedAt, String speciesCode, String breed,
        String sex, LocalDate birthDate, String neutered
    ) { }

    public record SessionView(
        String sessionId, String petId, String title, String status, PetSnapshot petSnapshot,
        Instant lastMessageAt, Instant summaryUpdatedAt, String riskLevel,
        int version, Instant createdAt, Instant updatedAt
    ) { }

    public record SessionPage(List<SessionView> items, int page, int pageSize, @JsonSerialize(using = NumericLongSerializer.class) long total) { }
}
