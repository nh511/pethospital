package com.pethospital.reporting;

import com.pethospital.reporting.DistributionReportDtos.Content;
import com.pethospital.reporting.DistributionReportDtos.ContentTrend;
import com.pethospital.reporting.DistributionReportDtos.CountRow;
import com.pethospital.reporting.DistributionReportDtos.GuideRank;
import com.pethospital.reporting.DistributionReportDtos.Pets;
import com.pethospital.reporting.ReportDtos.Metric;
import com.pethospital.reporting.ReportDtos.TimeBucket;
import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true)
public class DistributionReportService {
    private static final String UNKNOWN = "UNKNOWN";
    private static final List<String> AGE_BANDS = List.of("UNDER_1_YEAR", "1_TO_6_YEARS", "7_YEARS_AND_OVER", UNKNOWN);
    private static final String VIEW_WINDOW = """
        v.view_date>=:firstDay AND v.view_date<=:lastDay AND v.created_at>=:from AND v.created_at<:to
        """;
    static final String DAILY_GUIDE_VIEWS_SQL = """
        SELECT v.view_date,COUNT(*) AS views FROM guide_view_event v WHERE
        """ + VIEW_WINDOW + "GROUP BY v.view_date";
    static final String SYMPTOM_COUNTS_SQL = """
        SELECT symptom.code,COUNT(DISTINCT m.id) AS turns
        FROM ai_message m JOIN triage_event e ON e.user_message_id=m.id
        CROSS JOIN JSON_TABLE(e.symptom_codes_json,'$[*]' COLUMNS(
            code VARCHAR(512) PATH '$' NULL ON ERROR
        )) symptom
        WHERE m.role='USER' AND m.created_at>=:from AND m.created_at<:to
          AND JSON_TYPE(e.symptom_codes_json)='ARRAY'
          AND REGEXP_LIKE(symptom.code,'^[A-Z][A-Z0-9_]{0,63}$','c')
        GROUP BY symptom.code ORDER BY turns DESC,symptom.code LIMIT :limit
        """;

    private final ObjectProvider<JdbcTemplate> templates;
    private final Clock clock;

    public DistributionReportService(ObjectProvider<JdbcTemplate> templates, Clock clock) {
        this.templates = templates;
        this.clock = clock;
    }

    public Pets pets(ReportRange range, int limit) {
        Clock snapshot = Clock.fixed(clock.instant(), ZoneOffset.UTC);
        LocalDate today = LocalDate.ofInstant(snapshot.instant(), ReportRange.DISPLAY_ZONE);
        var jdbc = new NamedParameterJdbcTemplate(templates.getObject());
        var params = ReportQuerySupport.utcWindow(range).addValue("today", today).addValue("limit", limit);
        var species = new ArrayList<>(jdbc.query("""
            SELECT COALESCE(NULLIF(UPPER(TRIM(species_code)),''),'UNKNOWN') AS code,COUNT(*) AS total
            FROM pet WHERE status='ACTIVE' GROUP BY code ORDER BY code='UNKNOWN',code
            """, params, (rs, row) -> countRow(rs.getString("code"), rs.getLong("total"))));
        if (species.stream().noneMatch(item -> UNKNOWN.equals(item.code()))) {
            species.add(countRow(UNKNOWN, 0));
        }
        long activePets = species.stream().mapToLong(item -> item.count().numerator()).sum();
        var ageCounts = new HashMap<String, Long>();
        jdbc.query("""
            SELECT CASE WHEN birth_date IS NULL OR birth_date>:today THEN 'UNKNOWN'
                WHEN TIMESTAMPDIFF(MONTH,birth_date,:today)<12 THEN 'UNDER_1_YEAR'
                WHEN TIMESTAMPDIFF(MONTH,birth_date,:today)<84 THEN '1_TO_6_YEARS'
                ELSE '7_YEARS_AND_OVER' END AS code,COUNT(*) AS total
            FROM pet WHERE status='ACTIVE' GROUP BY code
            """, params, rs -> { ageCounts.put(rs.getString("code"), rs.getLong("total")); });
        var ages = AGE_BANDS.stream().map(code -> countRow(code, ageCounts.getOrDefault(code, 0L))).toList();
        var symptoms = jdbc.query(SYMPTOM_COUNTS_SQL, params,
            (rs, row) -> countRow(rs.getString("code"), rs.getLong("turns")));
        return new Pets(range.metadata(snapshot, null), today, Metric.count(activePets), List.copyOf(species), ages, symptoms);
    }

    public Content content(ReportRange range, int limit) {
        Clock snapshot = Clock.fixed(clock.instant(), ZoneOffset.UTC);
        var jdbc = new NamedParameterJdbcTemplate(templates.getObject());
        var params = ReportQuerySupport.utcWindow(range).addValue("firstDay", range.displayFrom().toLocalDate())
            .addValue("lastDay", range.displayTo().minusNanos(1).toLocalDate()).addValue("limit", limit);
        var days = new HashMap<LocalDate, Long>();
        jdbc.query(DAILY_GUIDE_VIEWS_SQL, params,
            rs -> { days.put(rs.getObject("view_date", LocalDate.class), rs.getLong("views")); });
        var trend = range.buckets().stream().map(bucket -> new ContentTrend(bucket, Metric.count(viewsIn(bucket, days)))).toList();
        var ranking = jdbc.query("""
            SELECT v.guide_id,g.title,COUNT(*) AS views
            FROM guide_view_event v JOIN health_guide g ON g.id=v.guide_id WHERE
            """ + VIEW_WINDOW + "GROUP BY v.guide_id,g.title ORDER BY views DESC,v.guide_id LIMIT :limit",
            params, (rs, row) -> new GuideRank(rs.getString("guide_id"), rs.getString("title"), Metric.count(rs.getLong("views"))));
        return new Content(range.metadata(snapshot, null), Metric.count(days.values().stream().mapToLong(Long::longValue).sum()),
            trend, ranking);
    }

    private static long viewsIn(TimeBucket bucket, Map<LocalDate, Long> days) {
        long count = 0;
        LocalDate last = bucket.to().minusNanos(1).toLocalDate();
        for (LocalDate day = bucket.from().toLocalDate(); !day.isAfter(last); day = day.plusDays(1)) {
            count += days.getOrDefault(day, 0L);
        }
        return count;
    }

    private static CountRow countRow(String code, long count) {
        return new CountRow(code, Metric.count(count));
    }
}
