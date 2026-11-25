package com.pethospital.ai;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.ai.ContextBuilder.Prepared;
import com.pethospital.knowledge.RagRetriever.Candidate;
import com.pethospital.triage.TriageRiskPolicy;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.io.IOException;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.Resource;
import org.springframework.stereotype.Component;

@Component
public final class AnswerValidator {
    private static final List<String> ANSWER_FIELDS = List.of("riskReasons", "possibleCauses", "followupQuestions",
        "careAdvice", "avoidActions", "appointmentRecommended");
    private static final List<String> CONTACT_FIELDS = List.of("name", "address", "phone", "businessHours");
    private final ContextBuilder context;
    private final TriageRiskPolicy risks;
    private final ObjectMapper json;
    private final JsonNode schema;

    public AnswerValidator(ContextBuilder context, TriageRiskPolicy risks, ObjectMapper json,
        @Value("classpath:ai/consultation-answer.schema.json") Resource schema) throws IOException {
        this.context = context;
        this.risks = risks;
        this.json = json;
        try (var stream = schema.getInputStream()) {
            this.schema = json.readTree(stream);
        }
    }

    Validated validate(JsonNode value, Prepared prepared, List<Candidate> available, String ruleRisk) {
        if (!matches(value, schema)) {
            throw invalid();
        }
        List<String> reasons = texts(value, "riskReasons", prepared);
        List<String> causes = texts(value, "possibleCauses", prepared);
        List<String> questions = texts(value, "followupQuestions", prepared);
        List<String> care = texts(value, "careAdvice", prepared);
        List<String> avoid = texts(value, "avoidActions", prepared);
        List<Candidate> references = citations(value.path("referenceIds"), available);
        String risk = risks.highest(ruleRisk, value.path("riskLevel").asText());
        boolean visit = value.path("appointmentRecommended").asBoolean() || "EMERGENCY".equals(risk) || "URGENT".equals(risk);
        if (references.isEmpty()) {
            reasons = List.of("当前资料不足，无法确认病因。");
            causes = List.of();
            questions = List.of("症状持续多久？精神、饮水和进食是否有变化？");
            care = List.of();
            avoid = List.of("请勿自行给宠物使用人用药物。");
        }
        return new Validated(risk, new Answer(reasons, causes, questions, care, avoid, visit), references);
    }

    private List<String> texts(JsonNode value, String name, Prepared prepared) {
        JsonNode list = value.path(name);
        List<String> texts = new ArrayList<>();
        for (JsonNode item : list) {
            String safe = context.sanitizeModelText(item.textValue().strip(), prepared);
            texts.add(safe.codePointCount(0, safe.length()) <= 400 ? safe : safe.substring(0, safe.offsetByCodePoints(0, 399)) + "…");
        }
        return List.copyOf(texts);
    }

    private static List<Candidate> citations(JsonNode list, List<Candidate> available) {
        List<Candidate> result = new ArrayList<>();
        for (JsonNode item : list) {
            String reference = item.textValue();
            int index = reference.charAt(1) - '1';
            if (index >= available.size()) {
                throw invalid();
            }
            result.add(available.get(index));
        }
        return List.copyOf(result);
    }

    JsonNode readPersisted(String source, String encoded) {
        if (encoded == null) {
            return null;
        }
        try {
            JsonNode answer = json.readTree(encoded);
            if (answer == null || !answer.isObject()) {
                return null;
            }
            if ("RULE".equals(source)) {
                JsonNode contact = answer.path("hospitalContact");
                return answer.size() == 3 && answer.path("fixedAdvice").isTextual()
                    && answer.path("appointmentRecommended").isBoolean() && contact.isObject()
                    && contact.size() == CONTACT_FIELDS.size() && CONTACT_FIELDS.stream().allMatch(name -> contact.path(name).isTextual())
                    ? answer : null;
            }
            return Set.of("MODEL", "FALLBACK").contains(source) && answer.size() == ANSWER_FIELDS.size()
                && ANSWER_FIELDS.stream().allMatch(name -> matches(answer.path(name), schema.path("properties").path(name)))
                ? answer : null;
        } catch (IOException invalid) {
            return null;
        }
    }

    private static boolean matches(JsonNode value, JsonNode rule) {
        return switch (rule.path("type").asText()) {
            case "object" -> matchesObject(value, rule);
            case "array" -> matchesArray(value, rule);
            case "string" -> value.isTextual() && matchesString(value, rule);
            case "boolean" -> value.isBoolean();
            default -> throw new IllegalStateException("Unsupported consultation schema keyword");
        };
    }

    private static boolean matchesObject(JsonNode value, JsonNode rule) {
        if (!value.isObject()) {
            return false;
        }
        for (JsonNode name : rule.path("required")) {
            if (!value.has(name.asText())) {
                return false;
            }
        }
        for (var field : value.properties()) {
            JsonNode child = rule.path("properties").get(field.getKey());
            if (child == null ? !rule.path("additionalProperties").asBoolean(true) : !matches(field.getValue(), child)) {
                return false;
            }
        }
        return true;
    }

    private static boolean matchesArray(JsonNode value, JsonNode rule) {
        if (!value.isArray() || value.size() > rule.path("maxItems").asInt(Integer.MAX_VALUE)) {
            return false;
        }
        Set<JsonNode> unique = new HashSet<>();
        for (JsonNode item : value) {
            if (!matches(item, rule.path("items")) || rule.path("uniqueItems").asBoolean() && !unique.add(item)) {
                return false;
            }
        }
        return true;
    }

    private static boolean matchesString(JsonNode value, JsonNode rule) {
        String text = value.textValue();
        int length = text.codePointCount(0, text.length());
        if (length < rule.path("minLength").asInt(0) || length > rule.path("maxLength").asInt(Integer.MAX_VALUE)) {
            return false;
        }
        JsonNode allowed = rule.get("enum");
        if (allowed != null && java.util.stream.StreamSupport.stream(allowed.spliterator(), false).noneMatch(value::equals)) {
            return false;
        }
        JsonNode pattern = rule.get("pattern");
        return pattern == null || Pattern.compile(pattern.asText(), Pattern.UNICODE_CHARACTER_CLASS).matcher(text).find();
    }

    private static IllegalArgumentException invalid() {
        return new IllegalArgumentException("Invalid consultation answer");
    }

    record Validated(String risk, Answer answer, List<Candidate> references) { }

    record Answer(List<String> riskReasons, List<String> possibleCauses, List<String> followupQuestions,
        List<String> careAdvice, List<String> avoidActions, boolean appointmentRecommended) { }
}
