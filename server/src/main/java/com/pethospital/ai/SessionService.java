package com.pethospital.ai;

import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pethospital.ai.SessionDtos.CloseSession;
import com.pethospital.ai.SessionDtos.CreateSession;
import com.pethospital.ai.SessionDtos.PetSnapshot;
import com.pethospital.ai.SessionDtos.SessionPage;
import com.pethospital.ai.SessionDtos.SessionView;
import com.pethospital.identity.CurrentIdentity;
import com.pethospital.identity.CurrentIdentityProvider;
import com.pethospital.pet.PetMapper;
import com.pethospital.pet.PetMapper.PetRow;
import com.pethospital.shared.AuditDtos.ActorType;
import com.pethospital.shared.AuditDtos.IdempotencyCommand;
import com.pethospital.shared.AuditDtos.IdempotentResult;
import com.pethospital.shared.BusinessException;
import com.pethospital.shared.IdempotencyService;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true)
public class SessionService {
    private static final String BASE = "/api/v1/ai/sessions";
    private static final String DEFAULT_TITLE = "宠物问诊";
    private static final String VIEW_COLUMNS = """
        s.id,s.pet_id,s.title,s.status,CAST(s.pet_snapshot_json AS CHAR) AS pet_snapshot_json,
        s.last_message_at,s.version,s.created_at,s.updated_at,
        CASE WHEN s.summary_version>0 THEN (SELECT MAX(l.finished_at) FROM ai_call_log l
            WHERE l.session_id=s.id AND l.call_kind='SUMMARY' AND l.status='COMPLETED') END AS summary_updated_at,
        (SELECT m.risk_level FROM ai_message m WHERE m.session_id=s.id AND m.role='ASSISTANT'
            AND m.processing_status='COMPLETED' AND m.risk_level IS NOT NULL ORDER BY m.seq_no DESC LIMIT 1) AS risk_level
        """;
    private static final String OWNER_SCOPE = """
        FROM ai_session s JOIN pet p ON p.id=s.pet_id AND p.owner_user_id=s.user_id WHERE s.user_id=?
        """;

    private final ObjectProvider<JdbcTemplate> templates;
    private final CurrentIdentityProvider identities;
    private final PetMapper pets;
    private final IdempotencyService idempotency;
    private final ObjectMapper json;
    private final Clock clock;

    public SessionService(ObjectProvider<JdbcTemplate> templates, CurrentIdentityProvider identities,
        PetMapper pets, IdempotencyService idempotency, ObjectMapper json, Clock clock) {
        this.templates = templates;
        this.identities = identities;
        this.pets = pets;
        this.idempotency = idempotency;
        this.json = json;
        this.clock = clock;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public SessionView create(CreateSession request, String key) {
        long ownerId = requireOwner().userId();
        String title = request.title() == null || request.title().isBlank() ? DEFAULT_TITLE : request.title().strip();
        var normalized = new CreateSession(request.petId(), title);
        JdbcTemplate jdbc = templates.getObject();
        var command = command(ownerId, "AI_SESSION_CREATE", BASE, key, normalized);
        WriteReceipt receipt = idempotency.execute(command, WriteReceipt.class, () -> {
            PetRow pet = ownedPet(request.petId(), ownerId, true);
            if (!"ACTIVE".equals(pet.status())) {
                throw conflict("PET_ARCHIVED", "归档宠物无法开启问诊");
            }
            long id = IdWorker.getId();
            var snapshot = new PetSnapshot("PET_PROFILE", pet.version(), clock.instant(), pet.speciesCode(),
                pet.breed(), pet.sex(), pet.birthDate(), pet.neutered());
            jdbc.update("""
                INSERT INTO ai_session(id,user_id,pet_id,title,pet_snapshot_json)
                VALUES (?,?,?,?,CAST(? AS JSON))
                """, id, ownerId, pet.id(), title, encode(snapshot));
            return new IdempotentResult<>(new WriteReceipt(Long.toString(id)), id, null);
        });
        return view(jdbc, ownerId, Long.parseLong(receipt.sessionId()));
    }

    public SessionPage list(Long petId, int page, int pageSize) {
        long ownerId = requireOwner().userId();
        if (petId != null) {
            ownedPet(petId, ownerId, false);
        }
        JdbcTemplate jdbc = templates.getObject();
        String scope = OWNER_SCOPE + (petId == null ? "" : " AND s.pet_id=?");
        Object[] filters = petId == null ? new Object[] { ownerId } : new Object[] { ownerId, petId };
        Object[] arguments = java.util.Arrays.copyOf(filters, filters.length + 2);
        arguments[filters.length] = pageSize;
        arguments[filters.length + 1] = (page - 1L) * pageSize;
        List<SessionView> items = jdbc.query("SELECT " + VIEW_COLUMNS + scope
            + " ORDER BY COALESCE(s.last_message_at,s.created_at) DESC,s.id DESC LIMIT ? OFFSET ?", this::view, arguments);
        long total = jdbc.queryForObject("SELECT COUNT(*) " + scope, Long.class, filters);
        return new SessionPage(items, page, pageSize, total);
    }

    public SessionView detail(long id) {
        return view(templates.getObject(), requireOwner().userId(), id);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public SessionView close(long id, CloseSession request, String key) {
        long ownerId = requireOwner().userId();
        JdbcTemplate jdbc = templates.getObject();
        var command = command(ownerId, "AI_SESSION_CLOSE", BASE + "/" + id + "/close", key, request);
        idempotency.execute(command, WriteReceipt.class, () -> {
            LockedSession locked = lockOwnedSession(jdbc, ownerId, id);
            requireOpen(locked);
            int version = locked.version();
            if (version != request.version()) {
                throw conflict("VERSION_CONFLICT", "问诊会话已更新");
            }
            boolean busy = Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM ai_message
                    WHERE session_id=? AND processing_status IN ('QUEUED','PROCESSING'))
                """, Boolean.class, id));
            if (busy) {
                throw conflict("AI_SESSION_BUSY", "问诊会话有未结束的生成");
            }
            jdbc.update("UPDATE ai_session SET status='CLOSED',version=version+1 WHERE id=?", id);
            return new IdempotentResult<>(new WriteReceipt(Long.toString(id)), id,
                json.valueToTree(java.util.Map.of("status", "CLOSED", "version", version + 1)));
        });
        return view(jdbc, ownerId, id);
    }

    LockedSession lockOwnedSession(JdbcTemplate jdbc, long ownerId, long id) {
        return jdbc.query("""
            SELECT s.status,s.version FROM ai_session s
            WHERE s.id=? AND s.user_id=? AND EXISTS(
                SELECT 1 FROM pet p WHERE p.id=s.pet_id AND p.owner_user_id=s.user_id
            ) FOR UPDATE
            """, rs -> {
                if (!rs.next()) {
                    throw missing();
                }
                return new LockedSession(rs.getString("status"), rs.getInt("version"));
            }, id, ownerId);
    }

    static void requireOpen(LockedSession locked) {
        if (!"OPEN".equals(locked.status())) {
            throw conflict("AI_SESSION_CLOSED", "问诊会话已关闭");
        }
    }

    private SessionView view(JdbcTemplate jdbc, long ownerId, long id) {
        List<SessionView> matches = jdbc.query("SELECT " + VIEW_COLUMNS + OWNER_SCOPE + " AND s.id=?",
            this::view, ownerId, id);
        if (matches.isEmpty()) {
            throw missing();
        }
        return matches.getFirst();
    }

    private SessionView view(ResultSet rs, int row) throws SQLException {
        PetSnapshot snapshot;
        try {
            JsonNode saved = json.readTree(rs.getString("pet_snapshot_json"));
            snapshot = "PET_PROFILE".equals(saved.path("source").asText())
                ? json.treeToValue(saved, PetSnapshot.class)
                : new PetSnapshot("LEGACY_SNAPSHOT", null, instant(rs, "created_at"), saved.path("speciesCode").textValue(),
                    saved.path("breed").textValue(), saved.path("sex").textValue(), null, saved.path("neutered").textValue());
        } catch (JsonProcessingException failure) {
            throw new IllegalStateException("Invalid AI session snapshot", failure);
        }
        return new SessionView(rs.getString("id"), rs.getString("pet_id"), rs.getString("title"),
            rs.getString("status"), snapshot, instant(rs, "last_message_at"), instant(rs, "summary_updated_at"),
            rs.getString("risk_level"), rs.getInt("version"), instant(rs, "created_at"), instant(rs, "updated_at"));
    }

    private PetRow ownedPet(long petId, long ownerId, boolean lock) {
        PetRow pet = pets.findOwnedRow(petId, ownerId, lock);
        if (pet == null) {
            throw new BusinessException(HttpStatus.NOT_FOUND, "PET_NOT_FOUND", "宠物不存在");
        }
        return pet;
    }

    CurrentIdentity requireOwner() {
        CurrentIdentity actor = identities.require();
        if (!"MINI".equals(actor.clientType()) || !actor.roles().contains("USER")) {
            throw new BusinessException(HttpStatus.FORBIDDEN, "FORBIDDEN", "仅小程序主人可操作问诊会话");
        }
        return actor;
    }

    private String encode(PetSnapshot snapshot) {
        try {
            return json.writeValueAsString(snapshot);
        } catch (JsonProcessingException failure) {
            throw new IllegalStateException("AI session snapshot could not be saved", failure);
        }
    }

    private static Instant instant(ResultSet rs, String field) throws SQLException {
        LocalDateTime value = rs.getObject(field, LocalDateTime.class);
        return value == null ? null : value.toInstant(ZoneOffset.UTC);
    }

    private static IdempotencyCommand command(long ownerId, String action, String path, String key, Object request) {
        return new IdempotencyCommand(ownerId, ActorType.USER, action, "AI_SESSION", "POST", path, key, request, null, null, null);
    }

    private static BusinessException missing() {
        return new BusinessException(HttpStatus.NOT_FOUND, "AI_SESSION_NOT_FOUND", "问诊会话不存在");
    }

    private static BusinessException conflict(String code, String message) {
        return new BusinessException(HttpStatus.CONFLICT, code, message);
    }

    record LockedSession(String status, int version) { }

    private record WriteReceipt(String sessionId) { }
}
