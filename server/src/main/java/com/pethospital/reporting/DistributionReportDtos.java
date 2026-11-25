package com.pethospital.reporting;

import com.pethospital.reporting.ReportDtos.Metadata;
import com.pethospital.reporting.ReportDtos.Metric;
import com.pethospital.reporting.ReportDtos.TimeBucket;
import java.time.LocalDate;
import java.util.List;

public final class DistributionReportDtos {
    private DistributionReportDtos() { }

    public record CountRow(String code, Metric count) { }

    public record Pets(Metadata metadata, LocalDate snapshotDate, Metric activePets, List<CountRow> species,
        List<CountRow> ages, List<CountRow> symptoms) { }

    public record ContentTrend(TimeBucket bucket, Metric views) { }

    public record GuideRank(String guideId, String title, Metric views) { }

    public record Content(Metadata metadata, Metric totalViews, List<ContentTrend> trend, List<GuideRank> guideRanking) { }
}
