package com.pethospital.testing;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

public final class LocalDeepSeekStub implements AutoCloseable {
    private final HttpServer server;
    private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
    private final ObjectMapper json = new ObjectMapper();
    private final AtomicReference<Response> response = new AtomicReference<>(new Response(200, "{}", null, null));
    private final AtomicInteger requests = new AtomicInteger();

    private LocalDeepSeekStub(HttpServer server) {
        this.server = server;
    }

    public static LocalDeepSeekStub start() {
        try {
            var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            var stub = new LocalDeepSeekStub(server);
            server.setExecutor(stub.executor);
            server.createContext("/chat/completions", stub::handle);
            server.start();
            return stub;
        } catch (IOException failure) {
            throw new IllegalStateException("Could not start local model stub", failure);
        }
    }

    public String endpoint() {
        return "http://127.0.0.1:" + server.getAddress().getPort();
    }

    public int requests() {
        return requests.get();
    }

    public void respond(int status, String content) {
        response.set(new Response(status, content, null, null));
    }

    public void hold(String content, CountDownLatch arrived, CountDownLatch release) {
        response.set(new Response(200, content, arrived, release));
    }

    private void handle(HttpExchange exchange) throws IOException {
        try (exchange) {
            requests.incrementAndGet();
            exchange.getRequestBody().readAllBytes();
            Response value = response.get();
            if (value.arrived() != null) {
                value.arrived().countDown();
                if (!await(value.release())) {
                    exchange.sendResponseHeaders(503, -1);
                    return;
                }
            }
            if (value.status() != 200) {
                exchange.sendResponseHeaders(value.status(), -1);
                return;
            }
            byte[] body = json.writeValueAsBytes(Map.of("id", "local-model-fixture", "choices",
                List.of(Map.of("message", Map.of("content", value.content(), "reasoning_content", "隐式推理夹具"))),
                "usage", Map.of("prompt_tokens", 31, "completion_tokens", 12)));
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
        }
    }

    private static boolean await(CountDownLatch release) {
        try {
            return release.await(10, TimeUnit.SECONDS);
        } catch (InterruptedException failure) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    @Override
    public void close() {
        server.stop(0);
        executor.shutdownNow();
    }

    private record Response(int status, String content, CountDownLatch arrived, CountDownLatch release) { }
}
