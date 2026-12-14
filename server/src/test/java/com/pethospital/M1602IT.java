package com.pethospital;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.request;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.shared.ObjectStorageAdapter;
import com.pethospital.testing.MySqlTestContainer;
import com.pethospital.testing.TestTags;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.HexFormat;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.autoconfigure.web.servlet.MockMvcPrint;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

@Tag(TestTags.MYSQL_IT)
@Tag("real-s3")
@SpringBootTest(properties = {
    "springdoc.api-docs.enabled=false", "identity.jwt.allow-ephemeral=true", "storage.s3.enabled=true",
    "identity.auth.web-origin=http://127.0.0.1:5173", "ai.consultation.worker-enabled=false",
    "rag.index.worker-enabled=false"
})
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M1602IT {
    private static final MySqlTestContainer MYSQL = MySqlTestContainer.start();
    private static final long OWNER = 162001;
    private static final long DOCTOR = 162002;
    private static final long STRANGER = 162003;
    private static final long PROFILE = 162011;
    private static final String ORIGIN = "http://127.0.0.1:5173";
    private final String password = "fixture-m1602-" + UUID.randomUUID();
    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper json;
    @Autowired MockMvc mvc;
    @Autowired PasswordEncoder passwords;
    @Autowired ObjectStorageAdapter storage;

    @DynamicPropertySource
    static void database(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", MYSQL::jdbcUrl);
        registry.add("spring.datasource.username", MYSQL::username);
        registry.add("spring.datasource.password", MYSQL::password);
    }

    @BeforeAll void actors() {
        for (long id : new long[] {OWNER, DOCTOR, STRANGER}) {
            jdbc.update("INSERT INTO sys_user(id,username,password_hash,display_name,status) VALUES (?,?,?,'虚构闭环账号','ACTIVE')",
                id, "m1602-" + id, passwords.encode(password));
            jdbc.update("INSERT INTO sys_user_role(id,user_id,role_id) SELECT ?,?,id FROM sys_role WHERE code=?",
                id, id, id == DOCTOR ? "DOCTOR" : "USER");
        }
        jdbc.update("INSERT INTO doctor_profile(id,user_id,doctor_name,status) VALUES (?,?,'虚构闭环医生','ACTIVE')", PROFILE, DOCTOR);
    }

    @AfterAll void cleanup() throws Exception {
        try {
            if (jdbc != null && storage != null) {
                for (String key : jdbc.queryForList("SELECT object_key FROM file_object WHERE uploader_user_id=?", String.class, DOCTOR)) {
                    storage.delete(key);
                }
            }
        } finally {
            MYSQL.close(jdbc == null ? null : jdbc.getDataSource());
        }
    }

    @Test void realClinicJourneyMovesCapacityRollsBackFailureAndPreservesOriginalAttachment() throws Exception {
        String owner = login(OWNER, false);
        String doctor = login(DOCTOR, true);
        String stranger = login(STRANGER, false);
        JsonNode doctors = call("GET", "/doctors?page=1&pageSize=20", owner, null, null, 200);
        assertThat(doctors.path("total").asLong()).isOne();
        assertThat(doctors.toString()).contains(Long.toString(PROFILE));
        call("GET", "/doctors/" + PROFILE, owner, null, null, 200);
        String pet = call("POST", "/pets", owner, Map.of("name", "虚构M16闭环猫", "speciesCode", "CAT",
            "sex", "UNKNOWN", "neutered", "UNKNOWN", "ownerHealthNotes", "纯虚构毕设验收资料"), key(), 201).path("id").asText();
        assertThat(pet).matches("[1-9][0-9]*");
        Instant oldStart = Instant.now().truncatedTo(ChronoUnit.SECONDS).plusSeconds(300);
        Instant newStart = oldStart.plusSeconds(300);
        String oldSlot = slot(doctor, oldStart, oldStart.plusSeconds(180));
        String newSlot = slot(doctor, newStart, newStart.plusSeconds(1800));
        String from = oldStart.atZone(ZoneId.of("Asia/Shanghai")).toLocalDate().toString();
        String to = newStart.atZone(ZoneId.of("Asia/Shanghai")).toLocalDate().toString();
        JsonNode available = call("GET", "/doctors/" + PROFILE + "/slots?fromDate=" + from + "&toDate=" + to,
            owner, null, null, 200);
        assertThat(available.path("items").findValuesAsText("id")).contains(oldSlot, newSlot);
        Map<String, Object> booking = Map.of("petId", pet, "doctorId", Long.toString(PROFILE), "slotId", oldSlot,
            "chiefComplaint", "虚构资料，用于完整预约临床流程验收");
        String bookingKey = key();
        JsonNode created = call("POST", "/appointments", owner, booking, bookingKey, 201);
        String appointment = created.path("id").asText();
        assertThat(appointment).matches("[1-9][0-9]*");
        assertThat(call("POST", "/appointments", owner, booking, bookingKey, 201).path("id").asText()).isEqualTo(appointment);
        assertThat(count("SELECT occupied_count FROM doctor_slot WHERE id=?", oldSlot)).isOne();
        assertThat(count("SELECT COUNT(*) FROM appointment WHERE pet_id=?", pet)).isOne();
        call("GET", "/appointments/" + appointment, stranger, null, null, 404);
        call("GET", "/staff/pets/" + pet, doctor, null, null, 404);
        JsonNode confirmed = call("POST", "/staff/appointments/" + appointment + "/confirm", doctor,
            Map.of("version", created.path("version").asInt()), key(), 200);
        assertThat(confirmed.path("status").asText()).isEqualTo("CONFIRMED");
        call("GET", "/staff/pets/" + pet, doctor, null, null, 200);
        JsonNode proposal = call("POST", "/appointments/" + appointment + "/change-requests", owner,
            Map.of("version", confirmed.path("version").asInt(), "newSlotId", newSlot, "reason", "虚构流程改期"), key(), 201);
        String acceptPath = "/change-requests/" + proposal.path("id").asText() + "/accept";
        Map<String, Object> accept = Map.of("version", proposal.path("version").asInt());
        call("POST", acceptPath, owner, accept, key(), 403);
        String acceptKey = key();
        JsonNode accepted = call("POST", acceptPath, doctor, accept, acceptKey, 200);
        assertThat(call("POST", acceptPath, doctor, accept, acceptKey, 200)).isEqualTo(accepted);
        assertThat(accepted.path("status").asText()).isEqualTo("ACCEPTED");
        assertThat(count("SELECT occupied_count FROM doctor_slot WHERE id=?", oldSlot)).isZero();
        assertThat(count("SELECT occupied_count FROM doctor_slot WHERE id=?", newSlot)).isOne();
        assertThat(count("SELECT COUNT(*) FROM appointment WHERE id=? AND slot_id=? AND status='CONFIRMED'", appointment, newSlot)).isOne();
        assertThat(jdbc.queryForObject("SELECT initial_start_at FROM appointment WHERE id=?", LocalDateTime.class, appointment))
            .isEqualTo(LocalDateTime.ofInstant(oldStart, ZoneOffset.UTC));
        JsonNode started = call("POST", "/staff/appointments/" + appointment + "/start", doctor,
            Map.of("version", accepted.path("appointmentVersion").asInt()), key(), 200);
        assertThat(started.path("status").asText()).isEqualTo("IN_CONSULTATION");

        byte[] originalPdf = pdf();
        var upload = multipart("/api/v1/files").file(new MockMultipartFile("file", "m1602-fictional.pdf", "application/pdf", originalPdf))
            .file(new MockMultipartFile("purpose", "", "text/plain", "MEDICAL".getBytes(StandardCharsets.UTF_8)))
            .header(HttpHeaders.AUTHORIZATION, "Bearer " + doctor).header("Idempotency-Key", key());
        String file = result(upload, 201).path("id").asText();
        assertThat(file).matches("[1-9][0-9]*");
        assertThat(jdbc.queryForObject("SELECT status FROM file_object WHERE id=?", String.class, file)).isEqualTo("READY");
        Map<String, Object> firstContent = medical("虚构首次记录，不构成真实诊断");
        String draftPath = "/staff/appointments/" + appointment + "/medical-draft";
        JsonNode saved = call("PUT", draftPath, doctor, Map.of("version", 0, "medicalRecord", firstContent,
            "attachmentIds", List.of(file)), null, 200).path("draft");
        JsonNode reloaded = call("GET", draftPath, doctor, null, null, 200).path("draft");
        assertThat(reloaded).isEqualTo(saved);
        String record = saved.path("id").asText();
        assertThat(record).matches("[1-9][0-9]*");
        assertThat(call("GET", "/pets/" + pet + "/medical-records", owner, null, null, 200).path("total").asLong()).isZero();
        Map<String, Object> complete = Map.of("version", started.path("version").asInt(), "recordVersion", saved.path("version").asInt(),
            "medicalRecord", firstContent, "attachmentIds", List.of(file));
        String completePath = "/staff/appointments/" + appointment + "/complete";
        String completeKey = key();
        long noticesBefore = count("SELECT COUNT(*) FROM user_notice");
        jdbc.execute("ALTER TABLE user_notice ADD CONSTRAINT ck_m1602_notice_fault CHECK (notice_type<>'MEDICAL_COMPLETED')");
        try {
            call("POST", completePath, doctor, complete, completeKey, 500);
        } finally {
            jdbc.execute("ALTER TABLE user_notice DROP CHECK ck_m1602_notice_fault");
        }
        assertThat(count("SELECT COUNT(*) FROM user_notice")).isEqualTo(noticesBefore);
        assertThat(count("SELECT COUNT(*) FROM appointment WHERE id=? AND status='IN_CONSULTATION' AND version=?",
            appointment, started.path("version").asInt())).isOne();
        assertThat(count("SELECT COUNT(*) FROM medical_record WHERE id=? AND status='DRAFT' AND version=?", record, saved.path("version").asInt())).isOne();
        assertThat(count("SELECT COUNT(*) FROM medical_record_version WHERE record_id=?", record)).isZero();
        assertThat(count("SELECT COUNT(*) FROM file_binding WHERE business_type='MEDICAL_DRAFT' AND business_id=? AND file_id=?", record, file)).isOne();
        assertThat(count("SELECT COUNT(*) FROM audit_log WHERE operation_key=?", completeKey)).isZero();
        JsonNode completed = call("POST", completePath, doctor, complete, completeKey, 200);
        assertThat(completed.path("medicalRecordId").asText()).isEqualTo(record);
        assertThat(completed.path("appointment").path("status").asText()).isEqualTo("COMPLETED");
        long noticesAfter = count("SELECT COUNT(*) FROM user_notice");
        assertThat(call("POST", completePath, doctor, complete, completeKey, 200)).isEqualTo(completed);
        assertThat(count("SELECT COUNT(*) FROM user_notice")).isEqualTo(noticesAfter);
        assertThat(count("SELECT COUNT(*) FROM appointment_status_log WHERE appointment_id=? AND to_status='COMPLETED'", appointment)).isOne();
        assertThat(count("SELECT COUNT(*) FROM user_notice WHERE resource_id=? AND recipient_user_id=? AND notice_type='MEDICAL_COMPLETED'", record, OWNER)).isOne();
        assertThat(count("SELECT COUNT(*) FROM audit_log WHERE resource_id=? AND action='APPOINTMENT_COMPLETE'", appointment)).isOne();
        JsonNode formal = call("GET", "/medical-records/" + record, owner, null, null, 200);
        assertThat(formal.path("content").path("medicalRecord").path("diagnosis").asText()).isEqualTo(firstContent.get("diagnosis"));
        call("GET", "/medical-records/" + record, stranger, null, null, 404);
        JsonNode firstHistory = call("GET", "/medical-records/" + record + "/versions?page=1&pageSize=20", owner, null, null, 200);
        String firstVersion = firstHistory.path("items").get(0).path("id").asText();
        String originalSnapshot = jdbc.queryForObject("SELECT after_content_json FROM medical_record_version WHERE id=?", String.class, firstVersion);
        Map<String, Object> revision = Map.of("version", formal.path("record").path("version").asInt(), "reason", "虚构更正，验证不可变历史",
            "medicalRecord", medical("虚构修订记录，不构成真实诊断"), "attachmentIds", List.of());
        String reviseKey = key();
        JsonNode revised = call("POST", "/staff/medical-records/" + record + "/revisions", doctor, revision, reviseKey, 200);
        assertThat(call("POST", "/staff/medical-records/" + record + "/revisions", doctor, revision, reviseKey, 200)).isEqualTo(revised);
        assertThat(revised.path("revisionNo").asInt()).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT after_content_json FROM medical_record_version WHERE id=?", String.class, firstVersion)).isEqualTo(originalSnapshot);
        JsonNode history = call("GET", "/medical-records/" + record + "/versions?page=1&pageSize=20", owner, null, null, 200);
        assertThat(history.path("total").asLong()).isEqualTo(2);
        assertThat(call("GET", "/medical-records/" + record, owner, null, null, 200).path("content").path("attachmentIds").size()).isZero();
        JsonNode ticket = call("POST", "/files/" + file + "/download-ticket", owner,
            Map.of("businessType", "MEDICAL_VERSION", "businessId", firstVersion), key(), 200);
        HttpResponse<byte[]> downloaded = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build().send(
            HttpRequest.newBuilder(URI.create(ticket.path("url").asText())).timeout(Duration.ofSeconds(15)).GET().build(),
            HttpResponse.BodyHandlers.ofByteArray());
        assertThat(downloaded.statusCode()).isEqualTo(200);
        assertThat(hash(downloaded.body())).isEqualTo(hash(originalPdf));
        JsonNode denied = call("POST", "/files/" + file + "/download-ticket", stranger,
            Map.of("businessType", "MEDICAL_VERSION", "businessId", firstVersion), key(), 403);
        assertThat(denied.path("code").asText()).isEqualTo("FILE_ACCESS_DENIED");
        assertThat(count("SELECT occupied_count FROM doctor_slot WHERE id=?", oldSlot)).isZero();
        assertThat(count("SELECT occupied_count FROM doctor_slot WHERE id=?", newSlot)).isOne();
        assertThat(count("SELECT COUNT(*) FROM ai_call_log")).isZero();
        var report = json.createObjectNode().put("verified", true).put("mode", "隔离真实MySQL及真实S3，Spring MockMvc完整控制器链，无业务Bean替身")
            .put("appointmentId", appointment).put("petId", pet).put("recordId", record).put("fileId", file)
            .put("oldSlotOccupied", 0).put("newSlotOccupied", 1).put("versions", 2).put("noticeFailureRolledBack", true)
            .put("originalFileSha256", hash(downloaded.body())).put("status", "COMPLETED").put("fictional", true);
        Files.createDirectories(Path.of("target", "m1602"));
        Files.writeString(Path.of("target", "m1602", "result.json"), json.writerWithDefaultPrettyPrinter().writeValueAsString(report));
    }

    private String login(long id, boolean web) throws Exception {
        return call("POST", web ? "/auth/web/login" : "/auth/user/login", null,
            Map.of("username", "m1602-" + id, "password", password), null, 200).path("accessToken").asText();
    }
    private String slot(String doctor, Instant start, Instant end) throws Exception {
        return call("POST", "/staff/slots", doctor, Map.of("doctorId", Long.toString(PROFILE),
            "date", start.atZone(ZoneId.of("Asia/Shanghai")).toLocalDate().toString(), "startAt", start.toString(),
            "endAt", end.toString(), "capacity", 2), key(), 201).path("slotId").asText();
    }
    private JsonNode call(String method, String uri, String token, Object body, String key, int status) throws Exception {
        MockHttpServletRequestBuilder builder = request(HttpMethod.valueOf(method), "/api/v1" + uri).header(HttpHeaders.ORIGIN, ORIGIN);
        if (token != null) builder.header(HttpHeaders.AUTHORIZATION, "Bearer " + token);
        if (key != null) builder.header("Idempotency-Key", key);
        if (body != null) builder.contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(body));
        return result(builder, status);
    }
    private JsonNode result(MockHttpServletRequestBuilder builder, int expected) throws Exception {
        var result = mvc.perform(builder).andReturn();
        var response = result.getResponse();
        JsonNode envelope = json.readTree(response.getContentAsByteArray());
        assertThat(response.getStatus()).as("%s %s HTTP状态/code=%s", result.getRequest().getMethod(), result.getRequest().getRequestURI(),
            envelope.path("code").asText()).isEqualTo(expected);
        if (expected < 400) assertThat(envelope.path("code").asText()).isEqualTo("OK");
        return expected < 400 ? envelope.path("data") : envelope;
    }
    private long count(String sql, Object... arguments) { return jdbc.queryForObject(sql, Long.class, arguments); }
    private static String key() { return "m1602-" + UUID.randomUUID(); }
    private static Map<String, Object> medical(String diagnosis) {
        return Map.of("chiefComplaint", "虚构流程主诉", "examination", "虚构检查结果", "diagnosis", diagnosis,
            "treatment", "仅作系统流程展示", "medications", List.of(), "allergies", List.of(), "chronicConditions", List.of());
    }
    private static String hash(byte[] bytes) throws Exception { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes)); }
    private static byte[] pdf() {
        String text = "BT /F1 12 Tf 24 150 Td (Fictional graduation clinic workflow attachment.) Tj ET";
        List<String> objects = List.of("<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", "<< /Length " + text.length() + " >>\nstream\n" + text + "\nendstream");
        StringBuilder document = new StringBuilder("%PDF-1.4\n");
        List<Integer> offsets = new ArrayList<>();
        for (int index = 0; index < objects.size(); index++) {
            offsets.add(document.length());
            document.append(index + 1).append(" 0 obj\n").append(objects.get(index)).append("\nendobj\n");
        }
        int xref = document.length();
        document.append("xref\n0 6\n0000000000 65535 f \n");
        for (int offset : offsets) document.append("%010d 00000 n \n".formatted(offset));
        document.append("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n").append(xref).append("\n%%EOF\n");
        return document.toString().getBytes(StandardCharsets.US_ASCII);
    }
}
