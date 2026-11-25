package com.pethospital.reporting;

import com.pethospital.reporting.ReportDtos.AppointmentCohort;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.Objects;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.stereotype.Component;

@Component
public final class ReportQuerySupport {
    static MapSqlParameterSource utcWindow(ReportRange range) {
        return new MapSqlParameterSource()
            .addValue("from", utcBoundary(range.fromInclusive()))
            .addValue("to", utcBoundary(range.toExclusive()));
    }

    static LocalDateTime utcBoundary(Instant instant) {
        // MySQL stores whole milliseconds. Ceiling keeps each half-open comparison exact.
        Instant millis = instant.truncatedTo(ChronoUnit.MILLIS);
        return LocalDateTime.ofInstant(millis.equals(instant) ? millis : millis.plusMillis(1), ZoneOffset.UTC);
    }

    public QueryWindow appointmentWindow(ReportRange range, AppointmentCohort cohort) {
        Objects.requireNonNull(range, "range");
        Objects.requireNonNull(cohort, "cohort");
        return new QueryWindow(
            cohort.column(),
            Timestamp.from(range.fromInclusive()),
            Timestamp.from(range.toExclusive())
        );
    }

    public record QueryWindow(String column, Timestamp fromInclusive, Timestamp toExclusive) {
        public QueryWindow {
            Objects.requireNonNull(column, "column");
            Objects.requireNonNull(fromInclusive, "fromInclusive");
            Objects.requireNonNull(toExclusive, "toExclusive");
        }

        public String predicate(String trustedAlias) {
            if (trustedAlias == null || !trustedAlias.matches("[A-Za-z][A-Za-z0-9_]{0,30}")) {
                throw new IllegalArgumentException("invalid trusted SQL alias");
            }
            return "%s.%s >= ? AND %s.%s < ?".formatted(
                trustedAlias, column, trustedAlias, column
            );
        }

        public Object[] parameters() {
            return new Object[] {fromInclusive, toExclusive};
        }
    }
}
