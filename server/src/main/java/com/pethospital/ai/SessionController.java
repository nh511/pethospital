package com.pethospital.ai;

import com.pethospital.ai.SessionDtos.CloseSession;
import com.pethospital.ai.SessionDtos.CreateSession;
import com.pethospital.ai.SessionDtos.SessionPage;
import com.pethospital.ai.SessionDtos.SessionView;
import com.pethospital.shared.ApiResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@Validated
@RestController
@RequestMapping("/api/v1/ai/sessions")
public class SessionController {
    private final SessionService sessions;

    public SessionController(SessionService sessions) {
        this.sessions = sessions;
    }

    @GetMapping
    ResponseEntity<ApiResponse<SessionPage>> list(
        @RequestParam(required = false) @Positive Long petId,
        @RequestParam(defaultValue = "1") @Min(1) int page,
        @RequestParam(defaultValue = "20") @Min(1) @Max(100) int pageSize
    ) {
        return respond(HttpStatus.OK, sessions.list(petId, page, pageSize));
    }

    @PostMapping
    ResponseEntity<ApiResponse<SessionView>> create(
        @RequestHeader("Idempotency-Key") @Size(min = 16, max = 64) String key,
        @Valid @RequestBody CreateSession request
    ) {
        return respond(HttpStatus.CREATED, sessions.create(request, key));
    }

    @GetMapping("/{sessionId}")
    ResponseEntity<ApiResponse<SessionView>> detail(@PathVariable @Positive long sessionId) {
        return respond(HttpStatus.OK, sessions.detail(sessionId));
    }

    @PostMapping("/{sessionId}/close")
    ResponseEntity<ApiResponse<SessionView>> close(
        @PathVariable @Positive long sessionId,
        @RequestHeader("Idempotency-Key") @Size(min = 16, max = 64) String key,
        @Valid @RequestBody CloseSession request
    ) {
        return respond(HttpStatus.OK, sessions.close(sessionId, request, key));
    }

    private static <T> ResponseEntity<ApiResponse<T>> respond(HttpStatus status, T data) {
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore()).body(ApiResponse.ok(data));
    }
}
