package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.identity.AuthDtos;
import com.pethospital.identity.RbacDtos;
import com.pethospital.reporting.AiReportDtos;
import com.pethospital.reporting.OperationalReportDtos;
import com.pethospital.reporting.ReportDtos;
import java.lang.reflect.RecordComponent;
import java.util.Arrays;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

@SpringBootTest(properties = {
    "spring.autoconfigure.exclude=org.springframework.boot.autoconfigure.jdbc.DataSourceAutoConfiguration,org.springframework.boot.autoconfigure.flyway.FlywayAutoConfiguration",
    "identity.jwt.allow-ephemeral=true"
})
class NumericJsonContractTest {
    @Autowired ObjectMapper mapper;

    @TestFactory Stream<DynamicTest> pageTotalsUseJsonNumbers() {
        return Stream.of(
            "clinical.MedicalReadDtos$Page", "health.HealthStandardDtos$StandardPage",
            "ai.ConsultationReadDtos$SessionAuditPage", "identity.RbacDtos$RolePage",
            "triage.TriageRuleDtos$RulePage", "doctor.DoctorDtos$DoctorProfilePage",
            "doctor.DoctorDtos$PublicDoctorPage", "health.HealthGuideDtos$GuidePage",
            "health.HealthGuideDtos$PublicGuidePage", "ai.SessionDtos$SessionPage",
            "pet.PetDtos$PetPage", "pet.AdminPetDtos$AdminPetPage", "knowledge.KnowledgeDtos$Page",
            "identity.AdminUserDtos$AdminUserPage", "shared.OperationsLogDtos$AuditLogPage",
            "shared.OperationsLogDtos$AiCallLogPage", "shared.NoticeDtos$NoticePage",
            "appointment.AppointmentReadDtos$AppointmentPage", "appointment.AppointmentChangeDtos$HistoryPage",
            "pet.StaffWorkspaceDtos$StaffPetPage", "pet.PetHealthLogDtos$HealthLogPage"
        ).map(name -> DynamicTest.dynamicTest(name, () -> {
            Class<?> type = Class.forName("com.pethospital." + name);
            RecordComponent[] components = type.getRecordComponents();
            Object[] arguments = Arrays.stream(components).map(component -> {
                if (component.getType() == List.class) return List.of();
                if (component.getType() == int.class) return 1;
                if (component.getType() == long.class || component.getType() == Long.class) return 37L;
                throw new IllegalStateException(component.toString());
            }).toArray();
            Object page = type.getConstructor(Arrays.stream(components).map(RecordComponent::getType).toArray(Class<?>[]::new))
                .newInstance(arguments);
            JsonNode json = json(page);
            integer(json, "total", 37);
            assertThat(json.get("page").isIntegralNumber()).isTrue();
        }));
    }

    @Test void ratiosCountsAndOptionalTokenTotalsPreserveNumbersAndNull() throws Exception {
        JsonNode ratio = json(ReportDtos.Metric.ratio(2, 3));
        integer(ratio, "numerator", 2);
        integer(ratio, "denominator", 3);
        assertThat(ratio.get("value").isNumber()).isTrue();
        assertThat(json(ReportDtos.Metric.ratio(0, 0)).get("value").isNull()).isTrue();
        assertThat(json(ReportDtos.Metric.count(5)).get("denominator").isNull()).isTrue();
        JsonNode tokens = json(new AiReportDtos.TokenTotal(244L, 1));
        integer(tokens, "total", 244);
        integer(tokens, "knownCalls", 1);
        assertThat(json(new AiReportDtos.TokenTotal(null, 0)).get("total").isNull()).isTrue();
        JsonNode model = json(new AiReportDtos.ModelRow("DEEPSEEK", "test-model", "GENERATION",
            ReportDtos.Metric.ratio(1, 1), 1, 2389L, null, null, null, null));
        integer(model, "latencySamples", 1);
        integer(model, "p50LatencyMilliseconds", 2389);
        assertThat(model.get("p95LatencyMilliseconds").isNull()).isTrue();
        JsonNode trend = json(new OperationalReportDtos.AppointmentTrend(null, 5, 4));
        integer(trend, "createdCount", 5);
        integer(trend, "scheduledEndedCount", 4);
        integer(json(new OperationalReportDtos.StatusCount(null, 7)), "count", 7);
    }

    @Test void sessionExpiryIsNumericWhileLargeAndBuiltinIdentifiersStayStrings() throws Exception {
        String largeId = "9007199254740993";
        JsonNode bundle = json(new AuthDtos.TokenBundle("synthetic-access", null, 900,
            largeId, new AuthDtos.UserView(largeId, "test-owner", "测试", List.of("USER"))));
        integer(bundle, "expiresIn", 900);
        assertThat(bundle.get("sessionId").isTextual()).isTrue();
        assertThat(bundle.get("user").get("id").textValue()).isEqualTo(largeId);
        JsonNode roles = json(new RbacDtos.UserRolesView(9007199254740993L, List.of(-1L, 9007199254740993L), 0));
        assertThat(roles.get("userId").isTextual()).isTrue();
        assertThat(roles.get("roleIds").get(0).textValue()).isEqualTo("-1");
        assertThat(roles.get("roleIds").get(1).textValue()).isEqualTo(largeId);
    }

    @TestFactory Stream<DynamicTest> optionalCallLatenciesUseNumbersAndPreserveUnknownNull() {
        return Stream.of("ai.ConsultationReadDtos$CallSummary", "shared.OperationsLogDtos$AiCallLogView")
            .map(name -> DynamicTest.dynamicTest(name, () -> {
                Class<?> type = Class.forName("com.pethospital." + name);
                RecordComponent[] components = type.getRecordComponents();
                Class<?>[] types = Arrays.stream(components).map(RecordComponent::getType).toArray(Class<?>[]::new);
                for (Long latency : new Long[] {2389L, null}) {
                    Object[] arguments = Arrays.stream(components).map(component -> {
                        if (component.getName().equals("latencyMs")) return latency;
                        if (component.getType() == int.class) return 0;
                        return null;
                    }).toArray();
                    JsonNode call = json(type.getConstructor(types).newInstance(arguments));
                    if (latency == null) assertThat(call.get("latencyMs").isNull()).isTrue();
                    else integer(call, "latencyMs", latency);
                }
            }));
    }

    private JsonNode json(Object value) throws Exception {
        return mapper.readTree(mapper.writeValueAsBytes(value));
    }

    private static void integer(JsonNode object, String field, long expected) {
        JsonNode value = object.get(field);
        assertThat(value).as(field).isNotNull();
        assertThat(value.isIntegralNumber()).as(field + " must be a JSON integer").isTrue();
        assertThat(value.longValue()).as(field).isEqualTo(expected);
    }
}
