package com.pethospital.reporting;

import com.pethospital.reporting.AiReportDtos.ModelUsage;
import com.pethospital.reporting.AiReportDtos.Usage;
import com.pethospital.reporting.DistributionReportDtos.Content;
import com.pethospital.reporting.DistributionReportDtos.Pets;
import com.pethospital.reporting.OperationalReportDtos.Appointments;
import com.pethospital.reporting.OperationalReportDtos.Doctors;
import com.pethospital.reporting.OperationalReportDtos.Overview;
import com.pethospital.reporting.OperationalReportDtos.Workload;
import com.pethospital.shared.ApiResponse;
import com.pethospital.shared.BusinessException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1")
public class OperationalReportController {
    private final OperationalReportService reports;
    private final AiReportService aiReports;
    private final DistributionReportService distributions;

    public OperationalReportController(OperationalReportService reports, AiReportService aiReports,
        DistributionReportService distributions) {
        this.reports = reports;
        this.aiReports = aiReports;
        this.distributions = distributions;
    }

    @GetMapping("/admin/reports/overview")
    ResponseEntity<ApiResponse<Overview>> overview(@RequestParam String from, @RequestParam String to,
        @RequestParam(defaultValue = "DAY") String granularity) {
        return respond(reports.overview(ReportRange.parse(from, to, granularity)));
    }

    @GetMapping("/admin/reports/appointments")
    ResponseEntity<ApiResponse<Appointments>> appointments(@RequestParam String from, @RequestParam String to,
        @RequestParam(defaultValue = "DAY") String granularity) {
        return respond(reports.appointments(ReportRange.parse(from, to, granularity)));
    }

    @GetMapping("/admin/reports/doctors")
    ResponseEntity<ApiResponse<Doctors>> doctors(@RequestParam String from, @RequestParam String to,
        @RequestParam(defaultValue = "DAY") String granularity) {
        return respond(reports.doctors(ReportRange.parse(from, to, granularity)));
    }

    @GetMapping("/admin/reports/ai")
    ResponseEntity<ApiResponse<Usage>> ai(@RequestParam String from, @RequestParam String to,
        @RequestParam(defaultValue = "DAY") String granularity) {
        return respond(aiReports.usage(ReportRange.parse(from, to, granularity)));
    }

    @GetMapping("/admin/reports/model-usage")
    ResponseEntity<ApiResponse<ModelUsage>> modelUsage(@RequestParam String from, @RequestParam String to,
        @RequestParam(defaultValue = "DAY") String granularity) {
        return respond(aiReports.modelUsage(ReportRange.parse(from, to, granularity)));
    }

    @GetMapping("/admin/reports/pets")
    ResponseEntity<ApiResponse<Pets>> pets(@RequestParam String from, @RequestParam String to,
        @RequestParam(defaultValue = "DAY") String granularity, @RequestParam(defaultValue = "20") @Min(1) @Max(20) int limit) {
        return respond(distributions.pets(ReportRange.parse(from, to, granularity), limit));
    }

    @GetMapping("/admin/reports/content")
    ResponseEntity<ApiResponse<Content>> content(@RequestParam String from, @RequestParam String to,
        @RequestParam(defaultValue = "DAY") String granularity, @RequestParam(defaultValue = "20") @Min(1) @Max(20) int limit) {
        return respond(distributions.content(ReportRange.parse(from, to, granularity), limit));
    }

    @GetMapping("/staff/reports/workload")
    ResponseEntity<ApiResponse<Workload>> workload(@RequestParam String from, @RequestParam String to,
        @RequestParam(defaultValue = "DAY") String granularity, HttpServletRequest request) {
        if (request.getParameterMap().containsKey("doctorId")) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, "VALIDATION_ERROR", "个人工作量由当前医生身份确定");
        }
        return respond(reports.workload(ReportRange.parse(from, to, granularity)));
    }

    private static <T> ResponseEntity<ApiResponse<T>> respond(T data) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(ApiResponse.ok(data));
    }
}
