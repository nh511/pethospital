package com.pethospital.ai;

import com.pethospital.ai.MessageDtos.AcceptedMessage;
import com.pethospital.ai.MessageDtos.MessageDetail;
import com.pethospital.ai.MessageDtos.MessagePage;
import com.pethospital.ai.MessageDtos.ReferenceView;
import com.pethospital.ai.MessageDtos.RetryMessage;
import com.pethospital.ai.MessageDtos.SendMessage;
import com.pethospital.shared.ApiResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import java.util.List;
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
@RequestMapping("/api/v1/ai")
public class MessageController {
    private final MessageService messages;

    public MessageController(MessageService messages) {
        this.messages = messages;
    }

    @PostMapping("/sessions/{sessionId}/messages")
    ResponseEntity<ApiResponse<AcceptedMessage>> send(
        @PathVariable @Positive long sessionId,
        @RequestHeader("Idempotency-Key") @Size(min = 16, max = 64) String key,
        @Valid @RequestBody SendMessage request
    ) {
        return respond(HttpStatus.ACCEPTED, messages.send(sessionId, request, key));
    }

    @GetMapping("/sessions/{sessionId}/messages")
    ResponseEntity<ApiResponse<MessagePage>> list(
        @PathVariable @Positive long sessionId,
        @RequestParam(defaultValue = "0") @Min(0) int afterSeq,
        @RequestParam(defaultValue = "50") @Min(1) @Max(100) int limit
    ) {
        return respond(HttpStatus.OK, messages.list(sessionId, afterSeq, limit));
    }

    @GetMapping("/messages/{messageId}")
    ResponseEntity<ApiResponse<MessageDetail>> detail(@PathVariable @Positive long messageId) {
        return respond(HttpStatus.OK, messages.detail(messageId));
    }

    @PostMapping("/messages/{messageId}/retry")
    ResponseEntity<ApiResponse<AcceptedMessage>> retry(
        @PathVariable @Positive long messageId,
        @RequestHeader("Idempotency-Key") @Size(min = 16, max = 64) String key,
        @Valid @RequestBody RetryMessage request
    ) {
        return respond(HttpStatus.ACCEPTED, messages.retry(messageId, request, key));
    }

    @GetMapping("/messages/{messageId}/references")
    ResponseEntity<ApiResponse<List<ReferenceView>>> references(@PathVariable @Positive long messageId) {
        return respond(HttpStatus.OK, messages.references(messageId));
    }

    private static <T> ResponseEntity<ApiResponse<T>> respond(HttpStatus status, T data) {
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore()).body(ApiResponse.ok(data));
    }
}
