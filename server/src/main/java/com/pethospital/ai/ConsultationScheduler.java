package com.pethospital.ai;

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
@ConditionalOnProperty(prefix = "ai.consultation", name = "worker-enabled", havingValue = "true")
public final class ConsultationScheduler {
    private static final Logger log = LoggerFactory.getLogger(ConsultationScheduler.class);
    private final ScheduledExecutorService executor = Executors.newSingleThreadScheduledExecutor(
        Thread.ofPlatform().daemon().name("consultation-worker").factory());
    private final ConsultationWorker worker;
    private final long intervalMs;

    public ConsultationScheduler(ConsultationWorker worker, @Value("${ai.consultation.interval-ms:1000}") long intervalMs) {
        if (intervalMs < 100) {
            throw new IllegalArgumentException("Consultation poll interval must be at least 100 milliseconds");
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
                log.warn("Consultation worker poll failed: type={}", failure.getClass().getSimpleName());
            }
        }, intervalMs, intervalMs, TimeUnit.MILLISECONDS);
    }

    @PreDestroy
    void stop() {
        executor.shutdownNow();
    }
}
