package com.pethospital.identity;

import com.pethospital.identity.AuthDtos.LoginRequest;
import com.pethospital.identity.AuthDtos.LoginResult;
import com.pethospital.identity.AuthDtos.ChangePasswordRequest;
import com.pethospital.identity.AuthDtos.ChangePasswordResult;
import com.pethospital.identity.AuthDtos.LogoutResult;
import com.pethospital.identity.AuthDtos.RefreshRequest;
import com.pethospital.identity.AuthDtos.RegisterRequest;
import com.pethospital.identity.AuthDtos.TokenBundle;
import com.pethospital.identity.AuthDtos.UserView;
import com.pethospital.identity.AuthDtos.WechatLoginRequest;
import com.pethospital.identity.PasswordAuthService.ClientType;
import com.pethospital.shared.ApiResponse;
import com.pethospital.shared.BusinessException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.CookieValue;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {
    static final String WEB_REFRESH_COOKIE = "__Host-pet_refresh";
    static final String WEB_CSRF_COOKIE = "__Host-pet_csrf";
    static final String WEB_CSRF_HEADER = "X-CSRF-Token";

    private final PasswordAuthService authService;
    private final WechatAuthService wechatAuthService;
    private final CurrentIdentityProvider identities;
    private final String webOrigin;

    public AuthController(PasswordAuthService authService, WechatAuthService wechatAuthService,
        CurrentIdentityProvider identities, @Value("${identity.auth.web-origin:}") String webOrigin) {
        this.authService = authService;
        this.wechatAuthService = wechatAuthService;
        this.identities = identities;
        this.webOrigin = webOrigin.strip();
    }

    @PostMapping("/user/register")
    ResponseEntity<ApiResponse<UserView>> register(@Valid @RequestBody RegisterRequest request) {
        UserView user = authService.register(
            request.username(),
            request.password(),
            request.displayName(),
            request.privacyPolicyVersion()
        );
        return ResponseEntity.status(HttpStatus.CREATED)
            .cacheControl(CacheControl.noStore())
            .body(ApiResponse.ok(user));
    }

    @PostMapping("/user/login")
    ResponseEntity<ApiResponse<TokenBundle>> userLogin(@Valid @RequestBody LoginRequest request) {
        LoginResult result = authService.login(request.username(), request.password(), ClientType.MINI);
        return ResponseEntity.ok()
            .cacheControl(CacheControl.noStore())
            .body(ApiResponse.ok(result.miniBundle()));
    }

    @PostMapping("/wechat/login")
    ResponseEntity<ApiResponse<TokenBundle>> wechatLogin(@Valid @RequestBody WechatLoginRequest request) {
        LoginResult result = wechatAuthService.login(request.code(), request.privacyPolicyVersion());
        return ResponseEntity.ok()
            .cacheControl(CacheControl.noStore())
            .body(ApiResponse.ok(result.miniBundle()));
    }

    @PostMapping("/web/login")
    ResponseEntity<ApiResponse<TokenBundle>> webLogin(@Valid @RequestBody LoginRequest request) {
        return webSession(authService.login(request.username(), request.password(), ClientType.WEB));
    }

    @PostMapping("/refresh")
    ResponseEntity<ApiResponse<TokenBundle>> refresh(
        @Valid @RequestBody(required = false) RefreshRequest request,
        @CookieValue(name = WEB_REFRESH_COOKIE, required = false) String cookie,
        @CookieValue(name = WEB_CSRF_COOKIE, required = false) String csrfCookie,
        @RequestHeader(name = WEB_CSRF_HEADER, required = false) String csrfHeader,
        HttpServletRequest servletRequest
    ) {
        String bodyToken = request == null ? null : request.refreshToken();
        if (cookie == null) {
            return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(ApiResponse.ok(authService.refresh(bodyToken, ClientType.MINI).miniBundle()));
        }
        if (bodyToken != null) {
            throw new BusinessException(HttpStatus.BAD_REQUEST, "VALIDATION_ERROR", "刷新凭证来源不明确");
        }
        requireWebRefreshProof(servletRequest, csrfCookie, csrfHeader);
        return webSession(authService.refresh(cookie, ClientType.WEB));
    }

    @PostMapping("/logout")
    ResponseEntity<ApiResponse<LogoutResult>> logout(
        @CookieValue(name = WEB_REFRESH_COOKIE, required = false) String cookie,
        @CookieValue(name = WEB_CSRF_COOKIE, required = false) String csrfCookie,
        @RequestHeader(name = WEB_CSRF_HEADER, required = false) String csrfHeader,
        HttpServletRequest request
    ) {
        CurrentIdentity actor = identities.require();
        if ("WEB".equals(actor.clientType()) && cookie != null) {
            requireWebRefreshProof(request, csrfCookie, csrfHeader);
        }
        authService.logout(actor);
        var response = ResponseEntity.ok().cacheControl(CacheControl.noStore());
        clearWebCookies(response, actor);
        return response.body(ApiResponse.ok(new LogoutResult(true)));
    }

    private ResponseEntity<ApiResponse<TokenBundle>> webSession(LoginResult result) {
        return ResponseEntity.ok()
            .header(HttpHeaders.SET_COOKIE,
                cookie(WEB_REFRESH_COOKIE, result.refreshToken(), true, result.refreshExpiresIn()),
                cookie(WEB_CSRF_COOKIE, PasswordAuthService.randomToken(), false, result.refreshExpiresIn()))
            .cacheControl(CacheControl.noStore())
            .body(ApiResponse.ok(result.webBundle()));
    }

    static void clearWebCookies(ResponseEntity.BodyBuilder response, CurrentIdentity actor) {
        if ("WEB".equals(actor.clientType())) {
            response.header(HttpHeaders.SET_COOKIE, cookie(WEB_REFRESH_COOKIE, "", true, 0),
                cookie(WEB_CSRF_COOKIE, "", false, 0));
        }
    }

    private static String cookie(String name, String value, boolean httpOnly, long seconds) {
        return ResponseCookie.from(name, value).httpOnly(httpOnly).secure(true).sameSite("Strict").path("/")
            .maxAge(Duration.ofSeconds(seconds)).build().toString();
    }

    private void requireWebRefreshProof(HttpServletRequest request, String csrfCookie, String csrfHeader) {
        String expectedOrigin = webOrigin.isEmpty()
            ? URI.create(request.getRequestURL().toString()).resolve("/").toString().replaceFirst("/$", "")
            : webOrigin;
        if (!expectedOrigin.equals(request.getHeader(HttpHeaders.ORIGIN)) || csrfCookie == null || csrfHeader == null
            || !csrfCookie.matches("[A-Za-z0-9_-]{43}")
            || !MessageDigest.isEqual(csrfCookie.getBytes(StandardCharsets.UTF_8), csrfHeader.getBytes(StandardCharsets.UTF_8))) {
            throw new BusinessException(HttpStatus.FORBIDDEN, "CSRF_VALIDATION_FAILED", "请求来源或 CSRF 凭证无效");
        }
    }
}
