package com.pethospital.reporting;

import com.fasterxml.jackson.databind.annotation.JsonSerialize;
import com.pethospital.shared.NumericLongSerializer;

import com.pethospital.reporting.OperationalReportDtos.AiOverview;
import com.pethospital.reporting.ReportDtos.Metadata;
import com.pethospital.reporting.ReportDtos.Metric;
import java.util.List;

public final class AiReportDtos {
    private AiReportDtos() { }

    public record Usage(Metadata metadata, AiOverview usage, Metric emergencyRate, Metric sevenDayAppointmentConversion) { }

    public record TokenTotal(@JsonSerialize(as = Number.class) Long total, @JsonSerialize(using = NumericLongSerializer.class) long knownCalls) { }

    public record ModelRow(String provider, String model, String callKind, Metric successRate, @JsonSerialize(using = NumericLongSerializer.class) long latencySamples,
        @JsonSerialize(as = Number.class) Long p50LatencyMilliseconds, @JsonSerialize(as = Number.class) Long p95LatencyMilliseconds, TokenTotal promptTokens, TokenTotal completionTokens,
        TokenTotal cachedTokens) { }

    public record ModelUsage(Metadata metadata, List<ModelRow> items) { }
}
