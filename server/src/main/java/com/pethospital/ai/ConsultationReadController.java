package com.pethospital.ai;

import com.pethospital.ai.ConsultationReadDtos.SessionAuditDetail;
import com.pethospital.ai.ConsultationReadDtos.SessionAuditPage;
import com.pethospital.ai.ConsultationReadDtos.Transcript;
import com.pethospital.shared.ApiResponse;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Positive;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@Validated
@RestController
@RequestMapping("/api/v1")
public class ConsultationReadController {
    private final ConsultationReadService read;

    public ConsultationReadController(ConsultationReadService read) {
        this.read = read;
    }

    @GetMapping("/staff/appointments/{appointmentId}/ai-session")
    ResponseEntity<ApiResponse<Transcript>> doctorTranscript(
        @PathVariable @Positive long appointmentId,
        @RequestParam(defaultValue = "0") @Min(0) int afterSeq,
        @RequestParam(defaultValue = "50") @Min(1) @Max(100) int limit
    ) {
        return respond(read.doctorTranscript(appointmentId, afterSeq, limit));
    }

    @GetMapping("/admin/ai/sessions")
    ResponseEntity<ApiResponse<SessionAuditPage>> adminList(
        @RequestParam(defaultValue = "1") @Min(1) int page,
        @RequestParam(defaultValue = "20") @Min(1) @Max(100) int pageSize
    ) {
        return respond(read.adminList(page, pageSize));
    }

    @GetMapping("/admin/ai/sessions/{sessionId}")
    ResponseEntity<ApiResponse<SessionAuditDetail>> adminDetail(
        @PathVariable @Positive long sessionId,
        @RequestParam(defaultValue = "0") @Min(0) int afterSeq,
        @RequestParam(defaultValue = "50") @Min(1) @Max(100) int limit,
        @RequestParam(defaultValue = "false") boolean includeContext
    ) {
        return respond(read.adminDetail(sessionId, afterSeq, limit, includeContext));
    }

    private static <T> ResponseEntity<ApiResponse<T>> respond(T data) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(ApiResponse.ok(data));
    }
}
