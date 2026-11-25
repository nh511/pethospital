package com.pethospital.reporting;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.appointment.AppointmentStateMachine.Status;
import com.pethospital.identity.CurrentIdentityProvider;
import com.pethospital.identity.ResourceAccessPolicy;
import com.pethospital.reporting.OperationalReportDtos.AppointmentTrend;
import com.pethospital.reporting.OperationalReportDtos.Appointments;
import com.pethospital.reporting.OperationalReportDtos.CreatedCohort;
import com.pethospital.reporting.OperationalReportDtos.DoctorRow;
import com.pethospital.reporting.OperationalReportDtos.Doctors;
import com.pethospital.reporting.OperationalReportDtos.Overview;
import com.pethospital.reporting.OperationalReportDtos.ScheduledCohort;
import com.pethospital.reporting.OperationalReportDtos.StatusCount;
import com.pethospital.reporting.OperationalReportDtos.Workload;
import com.pethospital.reporting.ReportDtos.AppointmentCohort;
import com.pethospital.reporting.ReportDtos.Metric;
import com.pethospital.reporting.ReportDtos.TimeBucket;
import com.pethospital.shared.BusinessException;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.Arrays;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.stream.IntStream;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true)
public class OperationalReportService {
    private static final DateTimeFormatter MYSQL_MILLIS = DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss.SSS");
    private static final String CREATED_WINDOW = "created_at>=:from AND created_at<:to";
    private final ObjectProvider<JdbcTemplate> templates;
    private final CurrentIdentityProvider identities;
    private final ResourceAccessPolicy access;
    private final Clock clock;
    private final ObjectMapper json;

    public OperationalReportService(ObjectProvider<JdbcTemplate> templates, CurrentIdentityProvider identities,
        ResourceAccessPolicy access, Clock clock, ObjectMapper json) {
        this.templates = templates;
        this.identities = identities;
        this.access = access;
        this.clock = clock;
        this.json = json;
    }

    public Overview overview(ReportRange range) {
        requireAdmin();
        var reportClock = snapshotClock();
        var parameters = parameters(range, reportClock.instant());
        var jdbc = jdbc();
        var ai = AiReportService.turns(jdbc, parameters).overview();
        return new Overview(range.metadata(reportClock, null),
            count(jdbc, "SELECT COUNT(*) FROM sys_user WHERE " + CREATED_WINDOW, parameters),
            count(jdbc, """
                SELECT COUNT(DISTINCT actor_user_id) FROM audit_log
                WHERE action='AUTH_LOGIN' AND result='SUCCESS' AND
                """ + CREATED_WINDOW, parameters),
            count(jdbc, "SELECT COUNT(*) FROM pet WHERE " + CREATED_WINDOW, parameters),
            count(jdbc, "SELECT COUNT(*) FROM appointment WHERE " + CREATED_WINDOW, parameters),
            count(jdbc, "SELECT COUNT(*) FROM appointment WHERE status='PENDING' AND confirm_deadline_at>:now", parameters), ai);
    }

    public Appointments appointments(ReportRange range) {
        requireAdmin();
        var reportClock = snapshotClock();
        var parameters = parameters(range, reportClock.instant());
        var jdbc = jdbc();
        Grouped created = cohort(jdbc, AppointmentCohort.CREATED, parameters);
        Grouped scheduled = cohort(jdbc, AppointmentCohort.SCHEDULED, parameters);
        var createdCohort = new CreatedCohort(range.metadata(reportClock, AppointmentCohort.CREATED),
            Metric.count(created.total()), Metric.ratio(created.confirmed(), created.total()), created.statusCounts());
        var scheduledCohort = new ScheduledCohort(range.metadata(reportClock, AppointmentCohort.SCHEDULED),
            Metric.count(scheduled.total()), Metric.ratio(scheduled.count(Status.COMPLETED), scheduled.total()),
            Metric.ratio(scheduled.count(Status.CANCELLED), scheduled.total()),
            Metric.ratio(scheduled.count(Status.NO_SHOW), scheduled.total()),
            Metric.count(scheduled.count(Status.PENDING) + scheduled.count(Status.CONFIRMED) + scheduled.count(Status.IN_CONSULTATION)),
            scheduled.statusCounts());
        List<TimeBucket> buckets = range.buckets();
        parameters.addValue("windows", encode(buckets.stream().map(bucket -> Map.of(
            "from", MYSQL_MILLIS.format(ReportQuerySupport.utcBoundary(bucket.from().toInstant())),
            "to", MYSQL_MILLIS.format(ReportQuerySupport.utcBoundary(bucket.to().toInstant())))).toList()));
        List<Long> createdTrend = trend(jdbc, AppointmentCohort.CREATED, parameters);
        List<Long> scheduledTrend = trend(jdbc, AppointmentCohort.SCHEDULED, parameters);
        return new Appointments(createdCohort, scheduledCohort, IntStream.range(0, buckets.size())
            .mapToObj(index -> new AppointmentTrend(buckets.get(index), createdTrend.get(index), scheduledTrend.get(index))).toList());
    }

    public Doctors doctors(ReportRange range) {
        requireAdmin();
        var reportClock = snapshotClock();
        return new Doctors(range.metadata(reportClock, null), doctorRows(jdbc(), parameters(range, reportClock.instant()), null));
    }

    public Workload workload(ReportRange range) {
        var scope = access.requireDoctorScope();
        var reportClock = Clock.fixed(scope.now(), ZoneOffset.UTC);
        var rows = doctorRows(jdbc(), parameters(range, reportClock.instant()), scope.doctorId());
        DoctorRow self = rows.getFirst();
        return new Workload(range.metadata(reportClock, null), self.doctorId(), self.completed(), self.currentPending());
    }

    private static Grouped cohort(NamedParameterJdbcTemplate jdbc, AppointmentCohort basis, MapSqlParameterSource parameters) {
        String column = basis.column();
        var counts = new EnumMap<Status, Long>(Status.class);
        List<Long> confirmations = jdbc.query("""
            SELECT status,COUNT(*) AS total,SUM(confirmed_at IS NOT NULL) AS confirmed FROM appointment
            WHERE %s>=:from AND %s<:to%s GROUP BY status
            """.formatted(column, column, endedCondition(basis)), parameters, (rs, row) -> {
                counts.put(Status.valueOf(rs.getString("status")), rs.getLong("total"));
                return rs.getLong("confirmed");
            });
        return new Grouped(counts, confirmations.stream().mapToLong(Long::longValue).sum());
    }

    private static List<Long> trend(NamedParameterJdbcTemplate jdbc, AppointmentCohort basis, MapSqlParameterSource parameters) {
        String column = basis.column();
        String ended = basis == AppointmentCohort.SCHEDULED ? " AND a.scheduled_end_at<=:now" : "";
        return jdbc.queryForList("""
            SELECT COUNT(a.id) FROM JSON_TABLE(CAST(:windows AS JSON), '$[*]' COLUMNS(
                bucket_no FOR ORDINALITY, start_at DATETIME(3) PATH '$.from', end_at DATETIME(3) PATH '$.to'
            )) b LEFT JOIN appointment a ON a.%s>=b.start_at AND a.%s<b.end_at%s
            GROUP BY b.bucket_no ORDER BY b.bucket_no
            """.formatted(column, column, ended), parameters, Long.class);
    }

    private static List<DoctorRow> doctorRows(NamedParameterJdbcTemplate jdbc, MapSqlParameterSource parameters, Long doctorId) {
        parameters.addValue("doctorId", doctorId);
        return jdbc.query("""
            SELECT d.id,d.doctor_name,
                COALESCE(SUM(a.status='COMPLETED' AND a.completed_at>=:from AND a.completed_at<:to),0) AS completed,
                COALESCE(SUM(a.status='PENDING' AND a.confirm_deadline_at>:now),0) AS pending,
                COALESCE(SUM(a.confirmed_at>=:from AND a.confirmed_at<:to AND a.confirmed_at>=a.created_at),0) AS confirmations,
                COALESCE(SUM(CASE WHEN a.confirmed_at>=:from AND a.confirmed_at<:to AND a.confirmed_at>=a.created_at
                    THEN TIMESTAMPDIFF(MICROSECOND,a.created_at,a.confirmed_at) DIV 1000 ELSE 0 END),0) AS confirmation_ms
            FROM doctor_profile d LEFT JOIN appointment a ON a.doctor_id=d.id AND (
                (a.status='COMPLETED' AND a.completed_at>=:from AND a.completed_at<:to)
                OR (a.status='PENDING' AND a.confirm_deadline_at>:now)
                OR (a.confirmed_at>=:from AND a.confirmed_at<:to AND a.confirmed_at>=a.created_at))
            WHERE (:doctorId IS NULL OR d.id=:doctorId)
            GROUP BY d.id,d.doctor_name ORDER BY completed DESC,d.id
            """, parameters, (rs, row) -> new DoctorRow(rs.getString("id"), rs.getString("doctor_name"),
                Metric.count(rs.getLong("completed")), Metric.count(rs.getLong("pending")),
                Metric.ratio(rs.getLong("confirmation_ms"), rs.getLong("confirmations"))));
    }

    private static Metric count(NamedParameterJdbcTemplate jdbc, String sql, MapSqlParameterSource parameters) {
        return Metric.count(jdbc.queryForObject(sql, parameters, Long.class));
    }

    private static String endedCondition(AppointmentCohort basis) {
        return basis == AppointmentCohort.SCHEDULED ? " AND scheduled_end_at<=:now" : "";
    }

    private void requireAdmin() {
        var actor = identities.require();
        if (!"WEB".equals(actor.clientType()) || !actor.authorities().contains("ROLE_ADMIN")) {
            throw new BusinessException(HttpStatus.FORBIDDEN, "FORBIDDEN", "仅后台管理员可读取全院报表");
        }
    }

    private NamedParameterJdbcTemplate jdbc() {
        return new NamedParameterJdbcTemplate(templates.getObject());
    }

    private Clock snapshotClock() {
        return Clock.fixed(clock.instant(), ZoneOffset.UTC);
    }

    private static MapSqlParameterSource parameters(ReportRange range, Instant now) {
        return ReportQuerySupport.utcWindow(range)
            .addValue("now", LocalDateTime.ofInstant(now.truncatedTo(ChronoUnit.MILLIS), ZoneOffset.UTC));
    }

    private String encode(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (JsonProcessingException failure) {
            throw new IllegalStateException("Report bucket serialization failed", failure);
        }
    }

    private record Grouped(Map<Status, Long> counts, long confirmed) {
        long count(Status status) { return counts.getOrDefault(status, 0L); }
        long total() { return counts.values().stream().mapToLong(Long::longValue).sum(); }
        List<StatusCount> statusCounts() {
            return Arrays.stream(Status.values()).map(status -> new StatusCount(status, count(status))).toList();
        }
    }
}
