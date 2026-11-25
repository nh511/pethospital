import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppointmentChangeHistoryItem, AppointmentReadDetail, PublicSlotView } from "../generated/api-types";
import { appointmentMayChange, changeStatus, createAppointmentChangesModel, ownerChangeActions, type AppointmentChangesState } from "../platform/appointment-changes";
import { createAppointmentListModel } from "../platform/appointments";
import { createMiniClient, type MiniPlatform } from "../platform/client";
import type { RequestOptions } from "../platform/wechat";

const appointmentId = "9007199254741300"; const changeId = "9007199254741301";
const doctorId = "9007199254741302"; const newSlotId = "9007199254741303";
const now = Date.parse("2026-11-20T02:00:00Z");
const ok = (request: RequestOptions<unknown>, data: unknown) => request.success({ statusCode: 200,
  data: JSON.parse(JSON.stringify({ code: "OK", message: "成功", data, traceId: "changes-fixture" })) });
const fail = (request: RequestOptions<unknown>, status: number, code: string) => request.success({ statusCode: status,
  data: { code, message: code === "SLOT_FULL" ? "目标时段已满" : code === "REQUEST_EXPIRED" ? "申请已到期" : "预约状态已变化", data: null, traceId: "changes-fixture" } });
function change(proposerType: "USER" | "DOCTOR" = "DOCTOR"): AppointmentChangeHistoryItem {
  return { id: changeId, appointmentId, proposerType, oldSlotId: "9007199254741304", newSlotId,
    oldStartAt: "2026-11-22T01:00:00Z", newStartAt: "2026-11-22T03:00:00Z", status: "OPEN", reason: "调整就诊时间",
    expiresAt: "2026-11-21T01:00:00Z", respondedAt: null, responseReason: null, version: 0, createdAt: "2026-11-20T01:00:00Z" };
}
async function setup(initial: AppointmentChangeHistoryItem[] = []) {
  vi.spyOn(Date, "now").mockReturnValue(now);
  let refresh: string | undefined; let random = 0; let migrations = 0; let oldSeats = 1; let newSeats = 0;
  const calls: RequestOptions<unknown>[] = []; const overrides = new Map<string, (request: RequestOptions<unknown>) => void>();
  const rows = [...initial]; const replays = new Map<string, unknown>();
  const detail: AppointmentReadDetail = { appointment: { id: appointmentId, appointmentNo: "FIXTURE-CHANGE", doctorId, doctorName: "医生甲", petId: "9007199254741305", petName: "小猫",
    status: "PENDING", scheduledStartAt: "2026-11-22T01:00:00Z", scheduledEndAt: "2026-11-22T02:00:00Z", confirmDeadlineAt: "2026-11-21T01:00:00Z", createdAt: "2026-11-20T01:00:00Z", version: 0, allowedActions: ["CANCEL"] },
    chiefComplaint: "主人描述", aiSessionId: null, confirmedAt: null, startedAt: null, completedAt: null, cancelledAt: null, cancelledBy: null, terminalReason: null };
  const slots: PublicSlotView[] = [{ id: newSlotId, doctorId, startAt: "2026-11-22T03:00:00Z", endAt: "2026-11-22T04:00:00Z", capacity: 1, availableCount: 1, status: "OPEN" },
    { id: "9007199254741306", doctorId: "9007199254741999", startAt: "2026-11-22T05:00:00Z", endAt: "2026-11-22T06:00:00Z", capacity: 2, availableCount: 2, status: "OPEN" }];
  function apply(request: RequestOptions<unknown>) {
    const key = request.header?.["Idempotency-Key"]!; if (replays.has(key)) return replays.get(key);
    const path = new URL(request.url).pathname; const body = request.data as { version: number; reason?: string; newSlotId?: string };
    let result: unknown;
    if (path.endsWith("/change-requests")) {
      const row = change("USER"); row.reason = body.reason!; rows.unshift(row);
      result = { id: row.id, appointmentId, newSlotId: row.newSlotId, status: row.status, expiresAt: row.expiresAt, version: row.version };
    } else {
      const parts = path.split("/"); const row = rows.find(item => item.id === parts[parts.length - 2])!;
      if (path.endsWith("/accept")) {
        if (slots[0].availableCount <= 0) { fail(request, 409, "SLOT_FULL"); return; }
        newSeats++; oldSeats--; migrations++; slots[0].availableCount--; row.status = "ACCEPTED"; row.version++;
        detail.appointment.scheduledStartAt = slots[0].startAt; detail.appointment.scheduledEndAt = slots[0].endAt; detail.appointment.version++;
        result = { id: row.id, appointmentId, status: row.status, newSlotId, scheduledStartAt: slots[0].startAt, scheduledEndAt: slots[0].endAt, version: row.version, appointmentVersion: detail.appointment.version };
      } else { row.status = path.endsWith("/withdraw") ? "WITHDRAWN" : "REJECTED"; row.version++; row.responseReason = body.reason ?? null;
        result = { id: row.id, appointmentId, status: row.status, respondedAt: "2026-11-20T02:00:00Z", version: row.version }; }
    }
    replays.set(key, result); return result;
  }
  const platform: MiniPlatform = {
    request<T>(options: RequestOptions<T>) {
      const request = options as RequestOptions<unknown>; calls.push(request); const url = new URL(request.url); const path = url.pathname.replace("/api/v1", "");
      const custom = overrides.get(`${request.method} ${path}`); if (custom) { custom(request); return; }
      if (path === "/auth/user/login") { ok(request, { accessToken: "changes-access", refreshToken: "changes-refresh", expiresIn: 900, sessionId: "1", user: { id: "2", roles: ["USER"] } }); return; }
      if (request.method === "POST") { const result = apply(request); if (result) ok(request, result); return; }
      if (path === "/appointments") { ok(request, { items: [detail.appointment], page: 1, pageSize: 20, total: 1 }); return; }
      if (path === `/appointments/${appointmentId}`) { ok(request, detail); return; }
      if (path.endsWith("/change-requests")) { const page = Number(url.searchParams.get("page") ?? 1); ok(request, { items: rows.slice((page - 1) * 20, page * 20), page, pageSize: 20, total: String(rows.length) }); return; }
      if (path === `/doctors/${doctorId}/slots`) { expect(url.searchParams.get("fromDate")).toBe(url.searchParams.get("toDate")); ok(request, { items: slots }); return; }
      throw new Error(`Unhandled changes fixture ${path}`);
    }, uploadFile() { throw new Error("No upload in changes fixture"); }, readRefreshToken: () => refresh,
    saveRefreshToken: value => { refresh = value; }, removeRefreshToken: () => { refresh = undefined; }, randomBytes: async () => new Uint8Array(16).fill(++random).buffer,
  };
  const api = createMiniClient(platform, "https://pet.example/api/v1"); await api.login({ username: "owner", password: "fixture-password" });
  const model = createAppointmentChangesModel(api, appointmentId, vi.fn());
  return { api, model, calls, overrides, detail, rows, slots, apply, counts: () => ({ migrations, oldSeats, newSeats }),
    prepare: async () => { await model.load(); await model.setDate("2026-11-22"); model.selectSlot(newSlotId); model.editReason("行程变化"); } };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("M15-09 双向改期", () => {
  it("只能选择同医生新时段；提出申请不替换预约也不占新名额", async () => {
    const h = await setup(); await h.prepare(); expect(h.model.state.slots).toHaveLength(1);
    h.model.selectSlot("9007199254741306"); expect(h.model.state.slotId).toBe(newSlotId);
    const first = h.model.propose(); expect(await h.model.propose()).toBe(false); expect(await first).toBe(true);
    expect(h.calls.find(request => request.method === "POST" && request.url.endsWith("/change-requests"))?.data).toEqual({ version: 0, newSlotId, reason: "行程变化" });
    expect(h.model.state.items[0].proposerType).toBe("USER"); expect(h.counts()).toEqual({ migrations: 0, oldSeats: 1, newSeats: 0 });
    expect(h.detail.appointment.scheduledStartAt).toBe("2026-11-22T01:00:00Z");
  });

  it("已有OPEN申请不再提交，版本变化须重新核对", async () => {
    const h = await setup([change()]); await h.prepare(); expect(await h.model.propose()).toBe(false);
    h.rows.splice(0); await h.model.load(); h.detail.appointment.version = 2;
    expect(await h.model.propose()).toBe(false); expect(h.calls.filter(request => request.method === "POST")).toHaveLength(1); // login only
    expect(h.model.state.notice).toContain("重新申请");
    expect(h.model.state.slotId).toBe("");
  });

  it("主人申请仅可撤回，不能自提自批或拒绝自提申请", async () => {
    const h = await setup([change("USER")]); await h.model.load(); expect(ownerChangeActions(h.rows[0])).toEqual(["withdraw"]);
    expect(await h.model.respond(changeId, "accept")).toBe(false); expect(await h.model.respond(changeId, "reject", "拒绝")).toBe(false);
    expect(await h.model.respond("9007199254741999", "withdraw")).toBe(false);
    expect(await h.model.respond(changeId, "withdraw")).toBe(true); expect(h.model.state.items[0].status).toBe("WITHDRAWN");
    expect(h.counts().migrations).toBe(0);
  });

  it("接受医生申请后详情和预约列表显示相同新时间，旧新名额只迁移一次", async () => {
    const h = await setup([change()]); await h.model.load(); expect(ownerChangeActions(h.rows[0])).toEqual(["accept", "reject"]);
    expect(await h.model.respond(changeId, "withdraw")).toBe(false); expect(await h.model.respond(changeId, "accept")).toBe(true);
    expect(h.model.state.detail?.appointment.scheduledStartAt).toBe(h.slots[0].startAt); expect(h.model.state.detail?.appointment.status).toBe("PENDING");
    const list = createAppointmentListModel(h.api, vi.fn()); await list.load(true); expect(list.state.items[0].time).toContain("2026-11-22 11:00");
    expect(h.counts()).toEqual({ migrations: 1, oldSeats: 0, newSeats: 1 }); expect(await h.model.respond(changeId, "accept")).toBe(false);
  });

  it("拒绝医生申请需原因，只更新申请，不迁移时段", async () => {
    const h = await setup([change()]); await h.model.load(); expect(await h.model.respond(changeId, "reject", " ")).toBe(false);
    expect(await h.model.respond(changeId, "reject", "字".repeat(501))).toBe(false);
    expect(await h.model.respond(changeId, "reject", "  新时间不便  ")).toBe(true);
    expect(h.model.state.items[0].responseReason).toBe("新时间不便"); expect(h.detail.appointment.scheduledStartAt).toBe("2026-11-22T01:00:00Z");
    expect(h.counts().migrations).toBe(0);
  });

  it("本地到期只改变展示并禁止操作，不伪造数据库已过期；服务端410需刷新", async () => {
    const expired = change(); expired.expiresAt = new Date(now).toISOString();
    expect(changeStatus(expired, now)).toBe("EXPIRED"); expect(expired.status).toBe("OPEN"); expect(ownerChangeActions(expired, now)).toEqual([]);
    const h = await setup([expired]); await h.model.load(); expect(await h.model.respond(changeId, "accept")).toBe(false);
    h.rows[0].expiresAt = "2026-11-21T01:00:00Z"; await h.model.load();
    h.overrides.set(`POST /change-requests/${changeId}/accept`, request => { h.rows[0].status = "EXPIRED"; fail(request, 410, "REQUEST_EXPIRED"); });
    expect(await h.model.respond(changeId, "accept")).toBe(false); expect(h.model.state.unconfirmed).toBe(false); expect(h.model.state.notice).toContain("已到期");
  });

  it("接受时目标满员409保留原预约、旧名额与OPEN申请，不自动重发", async () => {
    const h = await setup([change()]); await h.model.load(); h.slots[0].availableCount = 0;
    expect(await h.model.respond(changeId, "accept")).toBe(false); expect(h.model.state.error).toBe("目标时段已满");
    expect(h.model.state.detail?.appointment.scheduledStartAt).toBe("2026-11-22T01:00:00Z"); expect(h.model.state.items[0].status).toBe("OPEN");
    expect(h.counts()).toEqual({ migrations: 0, oldSeats: 1, newSeats: 0 }); expect(h.calls.filter(request => request.url.endsWith("/accept"))).toHaveLength(1);
  });

  it.each(["create", "accept", "withdraw"] as const)("%s响应丢失锁定原body/key，刷新和重放不重复产生副作用", async kind => {
    const h = await setup(kind === "create" ? [] : [change(kind === "withdraw" ? "USER" : "DOCTOR")]); await h.prepare();
    const path = kind === "create" ? `/appointments/${appointmentId}/change-requests` : `/change-requests/${changeId}/${kind}`;
    h.overrides.set(`POST ${path}`, request => { h.apply(request); request.fail({ errMsg: "fixture response lost after commit" }); });
    expect(await (kind === "create" ? h.model.propose() : h.model.respond(changeId, kind))).toBe(false);
    expect(h.model.state.unconfirmed).toBe(true); h.model.editReason("不能变更"); expect(h.model.state.reason).toBe("行程变化");
    await h.model.load(); expect(h.model.state.unconfirmed).toBe(true); expect(await h.model.propose()).toBe(false);
    h.overrides.delete(`POST ${path}`); expect(await h.model.confirmOperation()).toBe(true);
    const posts = h.calls.filter(request => request.method === "POST" && request.url.endsWith(path)); expect(posts).toHaveLength(2);
    expect(posts[0].data).toEqual(posts[1].data); expect(posts[0].header?.["Idempotency-Key"]).toBe(posts[1].header?.["Idempotency-Key"]);
    expect(h.rows).toHaveLength(1); expect(h.counts().migrations).toBe(kind === "accept" ? 1 : 0); expect(h.model.state.unconfirmed).toBe(false);
  });

  it("处理前申请版本变更、预约开始后禁止提交", async () => {
    const h = await setup([change()]); await h.model.load(); h.rows[0].version++;
    expect(await h.model.respond(changeId, "accept")).toBe(false); expect(h.model.state.notice).toContain("已变化");
    h.detail.appointment.status = "IN_CONSULTATION"; h.detail.startedAt = "2026-11-20T02:00:00Z"; await h.model.load();
    expect(appointmentMayChange(h.model.state.detail)).toBe(false); expect(await h.model.respond(changeId, "accept")).toBe(false);
    expect(h.calls.some(request => request.url.endsWith("/accept"))).toBe(false);
  });

  it("改期历史分页，隐藏旧请求失效；404清预约、历史和时段", async () => {
    const h = await setup(Array.from({ length: 22 }, (_, n) => ({ ...change(), id: String(n + 1), status: "REJECTED" as const })));
    await h.model.load(); expect(h.model.state.items).toHaveLength(20); await h.model.load(false); expect(h.model.state.items).toHaveLength(22);
    let delayed: RequestOptions<unknown> | undefined; h.overrides.set(`GET /appointments/${appointmentId}/change-requests`, request => { delayed = request; });
    const loading = h.model.load(); h.model.pause(); ok(delayed!, { items: [change()], total: 1 }); expect(await loading).toBe(false); expect(h.model.state.items).toHaveLength(22);
    h.overrides.delete(`GET /appointments/${appointmentId}/change-requests`); h.overrides.set(`GET /appointments/${appointmentId}`, request => fail(request, 404, "APPOINTMENT_NOT_FOUND"));
    expect(await h.model.load()).toBe(false); expect(h.model.state.detail).toBeNull(); expect(h.model.state.items).toEqual([]); expect(h.model.state.slots).toEqual([]);
  });

  it("成功后回读失败保留成功提示且禁写，账号清空使迟到接受失效", async () => {
    const h = await setup([change()]); await h.model.load();
    h.overrides.set(`POST /change-requests/${changeId}/accept`, request => { const result = h.apply(request);
      h.overrides.set(`GET /appointments/${appointmentId}`, read => read.fail({ errMsg: "fixture read failure" })); ok(request, result); });
    expect(await h.model.respond(changeId, "accept")).toBe(true); expect(h.model.state.notice).toContain("成功"); expect(h.model.state.stale).toBe(true);
    expect(h.model.state.unconfirmed).toBe(false); expect(await h.model.respond(changeId, "accept")).toBe(false);
    h.api.forgetSession(); expect(h.model.state.detail).toBeNull(); expect(h.model.state.items).toEqual([]);
    const other = await setup([change()]); await other.model.load(); let delayed: RequestOptions<unknown> | undefined;
    other.overrides.set(`POST /change-requests/${changeId}/accept`, request => { delayed = request; });
    const pending = other.model.respond(changeId, "accept"); await vi.waitFor(() => expect(delayed).toBeDefined()); other.api.forgetSession(); ok(delayed!, other.apply(delayed!));
    expect(await pending).toBe(false); expect(other.model.state.detail).toBeNull(); expect(other.model.state.items).toEqual([]);
  });

  it("原生Page按角色显示操作，截止后隐藏按钮，onHide停止本地计时且不轮询", async () => {
    const h = await setup([change()]);
    type Driver = { data: AppointmentChangesState & { cards: Array<{ canAccept: boolean; canWithdraw: boolean; statusLabel: string }> };
      model: ReturnType<typeof createAppointmentChangesModel> | null; timer: ReturnType<typeof setInterval> | undefined;
      setData(patch: object): void; onLoad(query: Record<string, string>): void; onShow(): void; onHide(): void; onUnload(): void };
    let page: Driver | undefined; vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = patch => Object.assign(page!.data, patch); });
    vi.stubGlobal("getApp", () => ({ api: h.api })); vi.stubGlobal("wx", {});
    await import("../pages/appointments/changes"); page!.onLoad({ appointmentId }); page!.onShow();
    await vi.waitFor(() => expect(page!.data.cards).toHaveLength(1)); expect(page!.data.cards[0].canAccept).toBe(true); expect(page!.data.cards[0].canWithdraw).toBe(false);
    vi.mocked(Date.now).mockReturnValue(Date.parse("2026-11-21T01:00:00Z")); page!.model!.tick(); expect(page!.data.cards[0].statusLabel).toBe("已过期"); expect(page!.data.cards[0].canAccept).toBe(false);
    const count = h.calls.length; page!.onHide(); expect(page!.timer).toBeUndefined(); expect(h.calls).toHaveLength(count); page!.onUnload(); expect(page!.model).toBeNull();
  });
});
