package com.pethospital.knowledge;

import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

@Component
@ConditionalOnProperty(prefix = "rag.index", name = "worker-enabled", havingValue = "true")
public final class KnowledgeIndexScheduler {
    private static final Logger log = LoggerFactory.getLogger(KnowledgeIndexScheduler.class);
    private final ScheduledExecutorService executor = Executors.newSingleThreadScheduledExecutor(
        Thread.ofPlatform().daemon().name("knowledge-index-worker").factory());
    private final KnowledgeIndexWorker worker;
    private final long intervalMs;

    public KnowledgeIndexScheduler(KnowledgeIndexWorker worker, @Value("${rag.index.interval-ms:2000}") long intervalMs) {
        if (intervalMs < 100) {
            throw new IllegalArgumentException("Index interval must be at least 100 milliseconds");
        }
        this.worker = worker;
        this.intervalMs = intervalMs;
    }

    @PostConstruct
    void start() {
        executor.scheduleWithFixedDelay(() -> {
            try {
                worker.runOnce();
            } catch (RuntimeException failure) {
                log.warn("Knowledge index poll failed: type={}", failure.getClass().getSimpleName());
            }
        }, intervalMs, intervalMs, TimeUnit.MILLISECONDS);
    }

    @PreDestroy
    void stop() {
        executor.shutdownNow();
    }
}
