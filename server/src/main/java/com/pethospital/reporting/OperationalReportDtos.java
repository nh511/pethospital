package com.pethospital.reporting;

import com.fasterxml.jackson.databind.annotation.JsonSerialize;
import com.pethospital.shared.NumericLongSerializer;

import com.pethospital.appointment.AppointmentStateMachine.Status;
import com.pethospital.reporting.ReportDtos.Metadata;
import com.pethospital.reporting.ReportDtos.Metric;
import com.pethospital.reporting.ReportDtos.TimeBucket;
import java.util.List;

public final class OperationalReportDtos {
    private OperationalReportDtos() { }

    public record AiOverview(Metric sessions, Metric owners, Metric turns, Metric completedTurns) { }

    public record Overview(Metadata metadata, Metric newAccounts, Metric activeAccounts, Metric newPets,
        Metric newAppointments, Metric currentPendingAppointments, AiOverview ai) { }

    public record StatusCount(Status status, @JsonSerialize(using = NumericLongSerializer.class) long count) { }

    public record CreatedCohort(Metadata metadata, Metric total, Metric confirmationRate, List<StatusCount> statusCounts) { }

    public record ScheduledCohort(Metadata metadata, Metric total, Metric completionRate, Metric cancellationRate,
        Metric noShowRate, Metric unresolved, List<StatusCount> statusCounts) { }

    public record AppointmentTrend(TimeBucket bucket, @JsonSerialize(using = NumericLongSerializer.class) long createdCount, @JsonSerialize(using = NumericLongSerializer.class) long scheduledEndedCount) { }

    public record Appointments(CreatedCohort createdCohort, ScheduledCohort scheduledCohort, List<AppointmentTrend> trend) { }

    public record DoctorRow(String doctorId, String doctorName, Metric completed, Metric currentPending,
        Metric averageConfirmationMilliseconds) { }

    public record Doctors(Metadata metadata, List<DoctorRow> items) { }

    public record Workload(Metadata metadata, String doctorId, Metric completed, Metric currentPending) { }
}
