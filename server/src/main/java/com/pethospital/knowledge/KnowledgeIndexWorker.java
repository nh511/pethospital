package com.pethospital.knowledge;

import com.pethospital.knowledge.KnowledgeIndexService.Lease;
import com.pethospital.knowledge.KnowledgeIndexService.Source;
import com.pethospital.knowledge.KnowledgeIndexService.StoredChunk;
import com.pethospital.knowledge.VectorStoreAdapter.PointPayload;
import com.pethospital.knowledge.VectorStoreAdapter.VectorPoint;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public final class KnowledgeIndexWorker {
    private static final Logger log = LoggerFactory.getLogger(KnowledgeIndexWorker.class);
    private final KnowledgeIndexService jobs;
    private final ObjectProvider<EmbeddingIndexAdapter> embeddingProvider;
    private final ObjectProvider<VectorStoreAdapter> vectorProvider;
    private final int batchSize;

    public KnowledgeIndexWorker(
        KnowledgeIndexService jobs, ObjectProvider<EmbeddingIndexAdapter> embeddingProvider,
        ObjectProvider<VectorStoreAdapter> vectorProvider,
        @Value("${rag.index.batch-size:16}") int batchSize
    ) {
        if (batchSize < 1 || batchSize > 32) {
            throw new IllegalArgumentException("Index batch size must be between 1 and 32");
        }
        this.jobs = jobs;
        this.embeddingProvider = embeddingProvider;
        this.vectorProvider = vectorProvider;
        this.batchSize = batchSize;
    }

    public boolean runOnce() {
        EmbeddingIndexAdapter embedding = embeddingProvider.getIfAvailable();
        VectorStoreAdapter vectors = vectorProvider.getIfAvailable();
        if (embedding == null || vectors == null) {
            return false;
        }
        Lease job = jobs.claim();
        if (job == null) {
            return false;
        }
        try {
            run(job, embedding, vectors);
        } catch (KnowledgeIndexException failure) {
            jobs.fail(job, failure.code());
        } catch (VectorStoreException failure) {
            jobs.fail(job, failure.code());
        } catch (RuntimeException failure) {
            log.warn("Knowledge index job failed: type={}", failure.getClass().getSimpleName());
            jobs.fail(job, "INDEX_WORKER_ERROR");
        }
        return true;
    }

    private void run(Lease job, EmbeddingIndexAdapter embedding, VectorStoreAdapter vectors) {
        if (!EmbeddingIndexAdapter.PROFILE.equals(job.profile())) {
            throw new KnowledgeIndexException("INDEX_PROFILE_UNSUPPORTED", "Index job profile differs from the current model");
        }
        Source source = jobs.source(job);
        jobs.renew(job);
        List<StoredChunk> chunks = jobs.storeChunks(job, embedding.split(source.content()));
        vectors.ensureCollection();
        for (int start = 0; start < chunks.size(); start += batchSize) {
            int end = Math.min(start + batchSize, chunks.size());
            List<StoredChunk> batch = chunks.subList(start, end);
            List<List<Double>> encoded = embed(job, start / batchSize, batch, embedding);
            List<VectorPoint> points = new ArrayList<>(batch.size());
            for (int position = 0; position < batch.size(); position++) {
                points.add(new VectorPoint(payload(job, source, batch.get(position)), encoded.get(position)));
            }
            jobs.renew(job);
            vectors.upsert(points);
            jobs.progress(job, end);
        }

        for (int start = 0; start < chunks.size(); start += batchSize) {
            int end = Math.min(start + batchSize, chunks.size());
            Map<UUID, PointPayload> expected = new LinkedHashMap<>();
            for (StoredChunk chunk : chunks.subList(start, end)) {
                PointPayload payload = payload(job, source, chunk);
                expected.put(payload.pointId(), payload);
            }
            jobs.renew(job);
            if (!vectors.readPoints(List.copyOf(expected.keySet())).equals(expected)) {
                throw new KnowledgeIndexException("INDEX_VECTOR_VERIFICATION_FAILED", "Qdrant point verification failed");
            }
        }
        jobs.complete(job);
    }

    private List<List<Double>> embed(
        Lease job, int batchOrdinal, List<StoredChunk> batch, EmbeddingIndexAdapter embedding
    ) {
        int tokens = batch.stream().mapToInt(chunk -> chunk.draft().tokens()).sum();
        long call = jobs.beginCall(job, batchOrdinal, tokens);
        long started = System.nanoTime();
        List<List<Double>> vectors;
        try {
            vectors = embedding.embedPassages(batch.stream().map(chunk -> chunk.draft().content()).toList());
        } catch (KnowledgeIndexException failure) {
            jobs.finishCall(call, TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started), failure.code());
            throw failure;
        }
        jobs.finishCall(call, TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started), null);
        return vectors;
    }

    private static PointPayload payload(Lease job, Source source, StoredChunk chunk) {
        return new PointPayload(chunk.id(), source.documentId(), Long.toString(job.versionId()),
            source.speciesCode(), source.categoryCode(), job.profile());
    }
}
