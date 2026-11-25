package com.pethospital.identity;

import com.pethospital.identity.AuthDtos.ChangePasswordRequest;
import com.pethospital.identity.AuthDtos.ChangePasswordResult;
import com.pethospital.shared.ApiResponse;
import jakarta.validation.Valid;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class ChangePasswordController {
    private final PasswordAuthService auth;
    private final CurrentIdentityProvider identities;

    public ChangePasswordController(PasswordAuthService auth, CurrentIdentityProvider identities) {
        this.auth = auth;
        this.identities = identities;
    }

    @PostMapping("/api/v1/me/change-password")
    ResponseEntity<ApiResponse<ChangePasswordResult>> change(@Valid @RequestBody ChangePasswordRequest request) {
        CurrentIdentity actor = identities.require();
        auth.changePassword(actor, request);
        var response = ResponseEntity.ok().cacheControl(CacheControl.noStore());
        AuthController.clearWebCookies(response, actor);
        return response.body(ApiResponse.ok(new ChangePasswordResult(true)));
    }
}
