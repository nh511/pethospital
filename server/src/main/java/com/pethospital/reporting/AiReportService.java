package com.pethospital.reporting;

import com.pethospital.reporting.AiReportDtos.ModelRow;
import com.pethospital.reporting.AiReportDtos.ModelUsage;
import com.pethospital.reporting.AiReportDtos.TokenTotal;
import com.pethospital.reporting.AiReportDtos.Usage;
import com.pethospital.reporting.OperationalReportDtos.AiOverview;
import com.pethospital.reporting.ReportDtos.Metric;
import java.time.Clock;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true)
public class AiReportService {
    private final ObjectProvider<JdbcTemplate> templates;
    private final Clock clock;

    public AiReportService(ObjectProvider<JdbcTemplate> templates, Clock clock) {
        this.templates = templates;
        this.clock = clock;
    }

    public Usage usage(ReportRange range) {
        var snapshot = Clock.fixed(clock.instant(), ZoneOffset.UTC);
        var jdbc = new NamedParameterJdbcTemplate(templates.getObject());
        var parameters = ReportQuerySupport.utcWindow(range);
        TurnCounts turns = turns(jdbc, parameters);
        parameters.addValue("matureThrough", LocalDateTime.ofInstant(
            snapshot.instant().minus(7, ChronoUnit.DAYS).truncatedTo(ChronoUnit.MILLIS), ZoneOffset.UTC));
        Metric conversion = jdbc.queryForObject("""
            SELECT COUNT(*) AS mature, COALESCE(SUM(EXISTS(
                SELECT 1 FROM appointment a
                WHERE a.ai_session_id=s.id AND a.user_id=s.user_id AND a.pet_id=s.pet_id
                  AND a.created_at>=s.created_at AND a.created_at<DATE_ADD(s.created_at,INTERVAL 7 DAY)
            )),0) AS converted
            FROM ai_session s WHERE s.created_at>=:from AND s.created_at<:to AND s.created_at<=:matureThrough
            """, parameters, (rs, row) -> Metric.ratio(rs.getLong("converted"), rs.getLong("mature")));
        return new Usage(range.metadata(snapshot, null), turns.overview(),
            Metric.ratio(turns.emergencies(), turns.riskAssessed()), conversion);
    }

    public ModelUsage modelUsage(ReportRange range) {
        var snapshot = Clock.fixed(clock.instant(), ZoneOffset.UTC);
        var jdbc = new NamedParameterJdbcTemplate(templates.getObject());
        var parameters = ReportQuerySupport.utcWindow(range);
        var items = jdbc.query("""
            WITH calls AS (
                SELECT provider,model,call_kind,status,latency_ms,prompt_tokens,completion_tokens,cached_tokens
                FROM ai_call_log
                WHERE finished_at>=:from AND finished_at<:to AND status IN ('COMPLETED','FAILED','FAILED_UNKNOWN')
            ), totals AS (
                SELECT provider,model,call_kind,COUNT(*) AS ended,SUM(status='COMPLETED') AS succeeded,
                    COUNT(latency_ms) AS latency_samples,
                    SUM(prompt_tokens) AS prompt_total,COUNT(prompt_tokens) AS prompt_known,
                    SUM(completion_tokens) AS completion_total,COUNT(completion_tokens) AS completion_known,
                    SUM(cached_tokens) AS cached_total,COUNT(cached_tokens) AS cached_known
                FROM calls GROUP BY provider,model,call_kind
            ), ranked AS (
                SELECT provider,model,call_kind,latency_ms,
                    ROW_NUMBER() OVER(PARTITION BY provider,model,call_kind ORDER BY latency_ms) AS sample_rank
                FROM calls WHERE latency_ms IS NOT NULL
            )
            SELECT t.*,p50.latency_ms AS p50_ms,p95.latency_ms AS p95_ms
            FROM totals t
            LEFT JOIN ranked p50 ON p50.provider=t.provider AND p50.model=t.model AND p50.call_kind=t.call_kind
                AND p50.sample_rank=CEIL(t.latency_samples*0.50)
            LEFT JOIN ranked p95 ON p95.provider=t.provider AND p95.model=t.model AND p95.call_kind=t.call_kind
                AND p95.sample_rank=CEIL(t.latency_samples*0.95)
            ORDER BY t.provider,t.model,t.call_kind
            """, parameters, (rs, row) -> new ModelRow(rs.getString("provider"), rs.getString("model"),
                rs.getString("call_kind"), Metric.ratio(rs.getLong("succeeded"), rs.getLong("ended")),
                rs.getLong("latency_samples"), rs.getObject("p50_ms", Long.class), rs.getObject("p95_ms", Long.class),
                new TokenTotal(rs.getObject("prompt_total", Long.class), rs.getLong("prompt_known")),
                new TokenTotal(rs.getObject("completion_total", Long.class), rs.getLong("completion_known")),
                new TokenTotal(rs.getObject("cached_total", Long.class), rs.getLong("cached_known"))));
        return new ModelUsage(range.metadata(snapshot, null), items);
    }

    static TurnCounts turns(NamedParameterJdbcTemplate jdbc, MapSqlParameterSource parameters) {
        return jdbc.queryForObject("""
            SELECT COUNT(DISTINCT m.session_id) AS sessions,COUNT(DISTINCT s.user_id) AS owners,COUNT(*) AS turns,
                COUNT(reply.id) AS completed,COUNT(reply.risk_level) AS assessed,
                COALESCE(SUM(reply.risk_level='EMERGENCY'),0) AS emergencies
            FROM ai_message m JOIN ai_session s ON s.id=m.session_id
            LEFT JOIN ai_message reply ON reply.reply_to_id=m.id AND reply.session_id=m.session_id
                AND reply.role='ASSISTANT' AND reply.processing_status='COMPLETED' AND m.processing_status='COMPLETED'
            WHERE m.role='USER' AND m.created_at>=:from AND m.created_at<:to
            """, parameters, (rs, row) -> new TurnCounts(
                new AiOverview(Metric.count(rs.getLong("sessions")), Metric.count(rs.getLong("owners")),
                    Metric.count(rs.getLong("turns")), Metric.count(rs.getLong("completed"))),
                rs.getLong("assessed"), rs.getLong("emergencies")));
    }

    record TurnCounts(AiOverview overview, long riskAssessed, long emergencies) { }
}
