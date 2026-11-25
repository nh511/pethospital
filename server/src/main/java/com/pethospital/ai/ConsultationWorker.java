package com.pethospital.ai;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.ai.AnswerValidator.Answer;
import com.pethospital.ai.ConsultationTurnStore.CallResult;
import com.pethospital.ai.ConsultationTurnStore.Claim;
import com.pethospital.ai.ConsultationTurnStore.Reply;
import com.pethospital.ai.DeepSeekDtos.Completion;
import com.pethospital.knowledge.RagRetriever;
import com.pethospital.knowledge.RagRetriever.Candidate;
import com.pethospital.shared.BusinessException;
import com.pethospital.triage.TriageService;
import com.pethospital.triage.TriageServiceDtos.RiskDecision;
import com.pethospital.triage.TriageServiceDtos.TriageRequest;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import org.springframework.stereotype.Service;

@Service
public class ConsultationWorker {
    private final ConsultationTurnStore turns;
    private final TriageService triage;
    private final ContextBuilder context;
    private final RollingSummaryService summaries;
    private final RagRetriever rag;
    private final DeepSeekAdapter deepSeek;
    private final AnswerValidator validator;
    private final ObjectMapper json;

    public ConsultationWorker(ConsultationTurnStore turns, TriageService triage, ContextBuilder context,
        RollingSummaryService summaries, RagRetriever rag, DeepSeekAdapter deepSeek, AnswerValidator validator, ObjectMapper json) {
        this.turns = turns;
        this.triage = triage;
        this.context = context;
        this.summaries = summaries;
        this.rag = rag;
        this.deepSeek = deepSeek;
        this.validator = validator;
        this.json = json;
    }

    public boolean runOnce() {
        turns.recoverExpired();
        Claim claim = turns.claim();
        if (claim == null) {
            return false;
        }
        try {
            process(claim);
        } catch (RuntimeException failure) {
            turns.fail(claim, "FAILED", "AI_WORKER_ERROR", null);
        }
        return true;
    }

    private void process(Claim claim) {
        if (!eligible(claim)) {
            return;
        }
        if (claim.speciesCode() == null || !Set.of("CAT", "DOG").contains(claim.speciesCode())) {
            turns.complete(claim, fallback("UNKNOWN", "此物种的分诊规则覆盖有限，请联系有相关经验的宠物医院。"), null, null);
            return;
        }
        RiskDecision decision = triage.triage(new TriageRequest(claim.speciesCode(), claim.rawContent(), answers(claim.inputJson())));
        if (decision.shortCircuitExternalServices()) {
            JsonNode answer = json.valueToTree(Map.of("fixedAdvice", decision.fixedAdvice(),
                "hospitalContact", decision.hospitalContact(), "appointmentRecommended", true));
            turns.complete(claim, new Reply("RULE", decision.riskLevel(), decision.visibleContent(), answer, List.of()), decision, null);
            return;
        }
        if (!eligible(claim)) {
            return;
        }
        var prepared = context.prepare(claim.sessionId(), claim.id());
        var retrieval = retrieve(prepared);
        if (!eligible(claim)) {
            return;
        }
        if (!deepSeek.configured()) {
            turns.complete(claim, fallback(decision.riskLevel(), "当前问诊资料不足，请补充症状持续时间并联系宠物医院。"),
                decision, null);
            return;
        }
        if (summaries.summarize(claim.sessionId(), claim.id()) == RollingSummaryService.Outcome.SAVED) {
            prepared = context.prepare(claim.sessionId(), claim.id());
        }
        if (!eligible(claim)) {
            return;
        }
        var prompt = generationPrompt(prepared, retrieval.candidates());
        if (prompt == null) {
            turns.complete(claim, fallback(decision.riskLevel(), "临床资料较多，请携带既往记录联系宠物医院。"), decision, null);
            return;
        }
        var query = prepared.retrieval();
        Long callId = turns.reserveCall(claim, deepSeek.model(), Map.of("messages", prompt.messages(),
            "summaryThroughSeq", prepared.summaryThroughSeq(), "retrieval", Map.of(
                "status", retrieval.status(), "fingerprint", query.fingerprint(), "sourceLength", query.sourceLength(),
                "queryLength", query.queryLength(), "shortened", query.shortened()),
            "referenceChunkIds", prompt.references().stream().map(Candidate::chunkId).toList()));
        if (callId == null) {
            eligible(claim);
            return;
        }
        generate(claim, decision, prepared, prompt, callId);
    }

    private void generate(Claim claim, RiskDecision decision, ContextBuilder.Prepared prepared,
        ContextBuilder.GenerationPrompt prompt, long callId) {
        long started = System.nanoTime();
        if (!turns.eligible(claim)) {
            turns.fail(claim, "FAILED", "CONSENT_REQUIRED", new CallResult(callId, null, 0, "CONSENT_REQUIRED"));
            return;
        }
        Completion completion;
        try {
            completion = deepSeek.complete(prompt.messages());
        } catch (DeepSeekCallException failure) {
            String status = Set.of("DEEPSEEK_TIMEOUT", "DEEPSEEK_TRANSPORT_ERROR").contains(failure.code())
                ? "FAILED_UNKNOWN" : "FAILED";
            turns.fail(claim, status, failure.code(), new CallResult(callId, null, elapsed(started), failure.code()));
            return;
        }
        try {
            Reply reply;
            String errorCode = null;
            try {
                var result = validator.validate(completion.content(), prepared, prompt.references(), decision.riskLevel());
                reply = new Reply("MODEL", result.risk(), visible(result.answer(), result.risk()),
                    json.valueToTree(result.answer()), result.references());
            } catch (IllegalArgumentException invalid) {
                reply = fallback(decision.riskLevel(), "暂时无法生成可靠的建议，请联系宠物医院。");
                errorCode = "AI_ANSWER_INVALID";
            }
            turns.complete(claim, reply, decision, new CallResult(callId, completion, elapsed(started), errorCode));
        } catch (RuntimeException failure) {
            turns.fail(claim, "FAILED_UNKNOWN", "AI_RESULT_NOT_SAVED",
                new CallResult(callId, completion, elapsed(started), "AI_RESULT_NOT_SAVED"));
        }
    }

    private boolean eligible(Claim claim) {
        if (turns.eligible(claim)) {
            return true;
        }
        turns.fail(claim, "FAILED", "CONSENT_REQUIRED", null);
        return false;
    }

    private Retrieval retrieve(ContextBuilder.Prepared prepared) {
        try {
            var result = rag.retrieve(prepared.retrieval().query(), prepared.speciesCode(), RagRetriever.DEFAULT_TOP_K);
            return new Retrieval(result.status().name(), result.candidates());
        } catch (BusinessException unavailable) {
            return new Retrieval("UNAVAILABLE", List.of());
        }
    }

    private ContextBuilder.GenerationPrompt generationPrompt(ContextBuilder.Prepared prepared, List<Candidate> candidates) {
        try {
            return context.generationPrompt(prepared, candidates);
        } catch (BusinessException limit) {
            if (!"AI_CLINICAL_CONTEXT_TOO_LARGE".equals(limit.code)) {
                throw limit;
            }
            return null;
        }
    }

    private Map<String, String> answers(String inputJson) {
        if (inputJson == null) {
            return Map.of();
        }
        try {
            var answers = json.readTree(inputJson).path("screeningAnswers");
            return answers.isObject() ? json.convertValue(answers, new TypeReference<>() { }) : Map.of();
        } catch (JsonProcessingException invalid) {
            throw new IllegalStateException("Invalid stored screening answers", invalid);
        }
    }

    private Reply fallback(String risk, String advice) {
        Answer answer = new Answer(List.of(advice), List.of(), List.of(), List.of(),
            List.of("请勿自行给宠物使用人用药物。"), true);
        return new Reply("FALLBACK", risk, visible(answer, risk), json.valueToTree(answer), List.of());
    }

    private static String visible(Answer answer, String risk) {
        var content = new StringBuilder();
        if ("URGENT".equals(risk) || "EMERGENCY".equals(risk)) {
            content.append("请尽快联系宠物医院。\n");
        }
        append(content, "", answer.riskReasons());
        append(content, "可能性", answer.possibleCauses());
        append(content, "请补充", answer.followupQuestions());
        append(content, "护理建议", answer.careAdvice());
        append(content, "应避免", answer.avoidActions());
        return content.isEmpty() ? "请联系宠物医院进一步评估。" : content.toString().strip();
    }

    private static void append(StringBuilder content, String label, List<String> items) {
        if (!items.isEmpty()) {
            if (!label.isEmpty()) {
                content.append(label).append("：");
            }
            content.append(String.join("；", items)).append('\n');
        }
    }

    private static long elapsed(long started) {
        return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
    }

    private record Retrieval(String status, List<Candidate> candidates) { }
}
