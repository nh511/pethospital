package com.pethospital.shared;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletRequestWrapper;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Collections;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/** WeChat transport compatibility. Security and controllers still see the canonical PATCH. */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 20)
public class MiniPatchTransportFilter extends OncePerRequestFilter {
    private final ObjectMapper mapper;

    public MiniPatchTransportFilter(ObjectMapper mapper) {
        this.mapper = mapper;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
        throws IOException, ServletException {
        var overrides = Collections.list(request.getHeaders("X-HTTP-Method-Override"));
        if (overrides.isEmpty()) {
            chain.doFilter(request, response);
            return;
        }
        String path = request.getRequestURI().substring(request.getContextPath().length());
        boolean allowedPath = path.equals("/api/v1/me")
            || path.matches("/api/v1/pets/[1-9][0-9]*")
            || path.matches("/api/v1/pets/[1-9][0-9]*/health-logs/[1-9][0-9]*");
        if (!request.getMethod().equals("POST") || overrides.size() != 1
            || !overrides.getFirst().equals("PATCH") || !allowedPath) {
            response.setStatus(400);
            response.setContentType("application/json;charset=UTF-8");
            response.setHeader("Cache-Control", "no-store");
            mapper.writeValue(response.getOutputStream(),
                ApiResponse.error("VALIDATION_ERROR", "不支持的请求方法转换", null));
            return;
        }
        chain.doFilter(new HttpServletRequestWrapper(request) {
            @Override
            public String getMethod() { return "PATCH"; }
        }, response);
    }
}
