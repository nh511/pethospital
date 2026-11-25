import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppointmentReadDetail, AppointmentStatus } from "../generated/api-types";
import { appointmentStatusLabels, createAppointmentDetailModel, createAppointmentListModel, mayCancelAppointment, type AppointmentDetailState, type AppointmentListState } from "../platform/appointments";
import { createMiniClient, type MiniPlatform } from "../platform/client";
import type { RequestOptions } from "../platform/wechat";

const id = "9007199254741201";
const ok = (request: RequestOptions<unknown>, data: unknown) => request.success({ statusCode: 200,
  data: JSON.parse(JSON.stringify({ code: "OK", message: "成功", data, traceId: "appointments-fixture" })) });
const fail = (request: RequestOptions<unknown>, status: number, code: string) => request.success({ statusCode: status,
  data: { code, message: status === 404 ? "预约不存在" : "预约状态或版本已变化", data: null, traceId: "appointments-fixture" } });
function detail(status: AppointmentStatus = "PENDING", appointmentId = id): AppointmentReadDetail {
  return { appointment: { id: appointmentId, appointmentNo: `FIXTURE-${appointmentId}`, doctorId: "9007199254741202", doctorName: "医生甲", petId: "9007199254741203", petName: "小猫",
    status, scheduledStartAt: "2026-11-22T01:00:00Z", scheduledEndAt: "2026-11-22T02:00:00Z", confirmDeadlineAt: "2026-11-21T01:00:00Z", createdAt: "2026-11-20T01:00:00Z", version: 0,
    allowedActions: ["PENDING", "CONFIRMED"].includes(status) ? ["CANCEL"] : [] }, chiefComplaint: "主人记录的食欲变化", aiSessionId: null,
    confirmedAt: null, startedAt: status === "IN_CONSULTATION" ? "2026-11-22T01:00:00Z" : null, completedAt: null, cancelledAt: null, cancelledBy: null, terminalReason: null };
}
async function setup() {
  let refresh: string | undefined; let random = 0; let releases = 0;
  const calls: RequestOptions<unknown>[] = [];
  const records = new Map([[id, detail()]]);
  const replies = new Map<string, { id: string; status: "CANCELLED"; version: number }>();
  const overrides = new Map<string, (request: RequestOptions<unknown>) => void>();
  function cancel(request: RequestOptions<unknown>) {
    const key = request.header?.["Idempotency-Key"]!;
    if (replies.has(key)) return replies.get(key)!;
    const row = records.get(id)!; const body = request.data as { version: number; reason: string };
    if (body.version !== row.appointment.version) { fail(request, 409, "VERSION_CONFLICT"); return; }
    if (!mayCancelAppointment(row)) { fail(request, 409, "STATE_CONFLICT"); return; }
    releases++; row.appointment.status = "CANCELLED"; row.appointment.version++; row.appointment.allowedActions = [];
    row.cancelledAt = "2026-11-20T02:00:00Z"; row.cancelledBy = "USER"; row.terminalReason = body.reason;
    const result = { id, status: "CANCELLED" as const, version: row.appointment.version }; replies.set(key, result); return result;
  }
  const platform: MiniPlatform = {
    request<T>(options: RequestOptions<T>) {
      const request = options as RequestOptions<unknown>; calls.push(request);
      const url = new URL(request.url); const path = url.pathname.replace("/api/v1", "");
      const override = overrides.get(`${request.method} ${path}`); if (override) { override(request); return; }
      if (path === "/auth/user/login") { ok(request, { accessToken: "appointments-access", refreshToken: "appointments-refresh", expiresIn: 900, sessionId: "1", user: { id: "2", roles: ["USER"] } }); return; }
      if (path === "/appointments") {
        const page = Number(url.searchParams.get("page") ?? 1); const all = [...records.values()].map(row => row.appointment);
        ok(request, { items: all.slice((page - 1) * 20, page * 20), page, pageSize: 20, total: String(all.length) }); return;
      }
      if (path === `/appointments/${id}/cancel`) { const result = cancel(request); if (result) ok(request, result); return; }
      if (path.startsWith("/appointments/")) { const row = records.get(path.split("/")[2]); if (row) ok(request, row); else fail(request, 404, "APPOINTMENT_NOT_FOUND"); return; }
      throw new Error(`Unhandled appointment fixture ${request.method} ${path}`);
    }, uploadFile() { throw new Error("No upload in appointment fixture"); },
    readRefreshToken: () => refresh, saveRefreshToken: value => { refresh = value; }, removeRefreshToken: () => { refresh = undefined; },
    randomBytes: async () => new Uint8Array(16).fill(++random).buffer,
  };
  const api = createMiniClient(platform, "https://pet.example/api/v1");
  await api.login({ username: "owner", password: "fixture-password" });
  return { api, calls, records, overrides, cancel, releases: () => releases,
    model: createAppointmentDetailModel(api, id, vi.fn()), list: createAppointmentListModel(api, vi.fn()) };
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("M15-08 本人预约列表详情与取消", () => {
  it("七种状态准确展示，无已到院；列表分页去重并显示上海时间和确认期限", async () => {
    const h = await setup(); const statuses = Object.keys(appointmentStatusLabels) as AppointmentStatus[];
    expect(statuses).toHaveLength(7); expect(Object.values(appointmentStatusLabels).join()).not.toContain("已到院");
    for (let n = 0; n < 24; n++) h.records.set(String(n + 1), detail(statuses[n % 7], String(n + 1)));
    expect(await h.list.load(true)).toBe(true); expect(h.list.state.items).toHaveLength(20);
    expect(h.list.state.items[0].time).toBe("2026-11-22 09:00 — 2026-11-22 10:00");
    expect(h.list.state.items[0].deadline).toBe("2026-11-21 09:00");
    expect(await h.list.load(false)).toBe(true); expect(h.list.state.items).toHaveLength(25); expect(h.list.state.hasMore).toBe(false);
    expect(h.list.state.items.find(item => item.status === "CONFIRMED")?.deadline).toBe("");
    expect(h.calls.every(request => !request.url.includes("/staff/") && !request.url.includes("userId="))).toBe(true);
  });

  it("详情显示主人主诉；仅服务端允许且未开始诊疗时可取消", async () => {
    const h = await setup(); expect(await h.model.load()).toBe(true); expect(h.model.state.detail?.chiefComplaint).toContain("主人记录");
    expect(mayCancelAppointment(h.model.state.detail)).toBe(true);
    for (const status of Object.keys(appointmentStatusLabels) as AppointmentStatus[]) {
      h.records.set(id, detail(status)); await h.model.load(); expect(mayCancelAppointment(h.model.state.detail)).toBe(["PENDING", "CONFIRMED"].includes(status));
    }
    const inconsistent = detail("CONFIRMED"); inconsistent.startedAt = "2026-11-22T01:00:00Z";
    expect(mayCancelAppointment(inconsistent)).toBe(false);
  });

  it("取消用非空原因和当前version，双击只取消一次且回读已取消和原因", async () => {
    const h = await setup(); await h.model.load();
    h.model.editReason(" "); expect(await h.model.cancel()).toBe(false);
    h.model.editReason("字".repeat(501)); expect(await h.model.cancel()).toBe(false);
    h.model.editReason("  时间冲突  "); const first = h.model.cancel(); const second = h.model.cancel();
    expect(await first).toBe(true); expect(await second).toBe(false); expect(h.releases()).toBe(1);
    expect(h.model.state.detail?.appointment.status).toBe("CANCELLED"); expect(h.model.state.detail?.terminalReason).toBe("时间冲突");
    expect(h.calls.find(request => request.url.endsWith("/cancel"))?.data).toEqual({ version: 0, reason: "时间冲突" });
    expect(h.model.state.notice).toContain("余量请重新查询"); expect(await h.model.cancel()).toBe(false);
  });

  it("确认弹窗期间医生已开始，刷新最新详情后禁止发出取消", async () => {
    const h = await setup(); await h.model.load(); h.model.editReason("行程变化");
    const changed = detail("IN_CONSULTATION"); changed.appointment.version = 1; h.records.set(id, changed);
    expect(await h.model.cancel()).toBe(false); expect(h.model.state.detail?.appointment.status).toBe("IN_CONSULTATION");
    expect(h.calls.some(request => request.url.endsWith("/cancel"))).toBe(false); expect(h.releases()).toBe(0);
  });

  it("版本变化但仍可取消也须重新确认，不能静默替换请求version", async () => {
    const h = await setup(); await h.model.load(); h.model.editReason("行程变化"); h.records.get(id)!.appointment.version = 2;
    expect(await h.model.cancel()).toBe(false); expect(h.model.state.notice).toContain("重新确认");
    expect(h.calls.some(request => request.url.endsWith("/cancel"))).toBe(false);
    expect(await h.model.cancel()).toBe(true); expect(h.calls.find(request => request.url.endsWith("/cancel"))?.data).toMatchObject({ version: 2 });
  });

  it("提交时409不自动重发，刷新服务端状态后隐藏取消", async () => {
    const h = await setup(); await h.model.load(); h.model.editReason("行程变化");
    h.overrides.set(`POST /appointments/${id}/cancel`, request => { h.records.set(id, detail("IN_CONSULTATION")); fail(request, 409, "STATE_CONFLICT"); });
    expect(await h.model.cancel()).toBe(false); expect(h.model.state.detail?.appointment.status).toBe("IN_CONSULTATION");
    expect(h.calls.filter(request => request.url.endsWith("/cancel"))).toHaveLength(1); expect(h.model.state.unconfirmed).toBe(false);
  });

  it("取消已提交但响应丢失，刷新后仍只显式重放原body/key，不重复释放名额", async () => {
    const h = await setup(); await h.model.load(); h.model.editReason("行程变化");
    h.overrides.set(`POST /appointments/${id}/cancel`, request => { h.cancel(request); request.fail({ errMsg: "fixture response lost after commit" }); });
    expect(await h.model.cancel()).toBe(false); expect(h.model.state.unconfirmed).toBe(true); expect(h.releases()).toBe(1);
    await h.model.load(); expect(h.model.state.detail?.appointment.status).toBe("CANCELLED");
    h.model.editReason("不能改变"); expect(h.model.state.reason).toBe("行程变化"); expect(await h.model.cancel()).toBe(false);
    h.overrides.delete(`POST /appointments/${id}/cancel`); expect(await h.model.confirmCancellation()).toBe(true);
    const posts = h.calls.filter(request => request.url.endsWith("/cancel")); expect(posts).toHaveLength(2);
    expect(posts[0].data).toEqual(posts[1].data); expect(posts[0].header?.["Idempotency-Key"]).toBe(posts[1].header?.["Idempotency-Key"]);
    expect(h.releases()).toBe(1); expect(h.model.state.unconfirmed).toBe(false);
  });

  it("取消成功但回读失败保持已提交回执并禁写，不再次释放", async () => {
    const h = await setup(); await h.model.load(); h.model.editReason("行程变化");
    h.overrides.set(`POST /appointments/${id}/cancel`, request => {
      const result = h.cancel(request); h.overrides.set(`GET /appointments/${id}`, read => read.fail({ errMsg: "fixture read unavailable" })); ok(request, result);
    });
    expect(await h.model.cancel()).toBe(true); expect(h.model.state.notice).toContain("取消已完成");
    expect(h.model.state.stale).toBe(true); expect(h.model.state.unconfirmed).toBe(false); expect(await h.model.cancel()).toBe(false);
    h.overrides.delete(`GET /appointments/${id}`); await h.model.load(); expect(h.model.state.detail?.appointment.status).toBe("CANCELLED"); expect(h.releases()).toBe(1);
  });

  it("他人或不可访问预约404时清空详情，不能保留旧内容或发取消", async () => {
    const h = await setup(); await h.model.load(); h.overrides.set(`GET /appointments/${id}`, request => fail(request, 404, "APPOINTMENT_NOT_FOUND"));
    expect(await h.model.load()).toBe(false); expect(h.model.state.detail).toBeNull(); expect(h.model.state.error).toBe("预约不存在");
    expect(await h.model.cancel()).toBe(false); expect(h.releases()).toBe(0);
  });

  it("隐藏列表后晚到响应不覆盖新列表；详情旧读取也不能回填或解锁新读取", async () => {
    const h = await setup(); const pendingList: RequestOptions<unknown>[] = [];
    h.overrides.set("GET /appointments", request => pendingList.push(request));
    const oldList = h.list.load(true); h.list.pause(); const newList = h.list.load(true);
    ok(pendingList[0], { items: [detail().appointment], total: 1 }); expect(await oldList).toBe(false); expect(h.list.state.busy).toBe(true);
    ok(pendingList[1], { items: [], total: 0 }); await newList; expect(h.list.state.items).toEqual([]);
    const reads: RequestOptions<unknown>[] = []; h.overrides.set(`GET /appointments/${id}`, request => reads.push(request));
    const oldDetail = h.model.load(); h.model.pause(); const newDetail = h.model.load();
    ok(reads[0], detail()); expect(await oldDetail).toBe(false); expect(h.model.state.busy).toBe(true); expect(h.model.state.detail).toBeNull();
    ok(reads[1], detail("CANCELLED")); await newDetail; expect(h.model.state.detail?.appointment.status).toBe("CANCELLED");
  });

  it("账号变更清空列表详情和原因，提交迟到结果不得泄漏", async () => {
    const h = await setup(); await h.list.load(true); await h.model.load(); h.model.editReason("行程变化");
    let delayed: RequestOptions<unknown> | undefined; h.overrides.set(`POST /appointments/${id}/cancel`, request => { delayed = request; });
    const cancelling = h.model.cancel(); await vi.waitFor(() => expect(delayed).toBeDefined());
    h.api.forgetSession(); ok(delayed!, h.cancel(delayed!)); expect(await cancelling).toBe(false);
    expect(h.model.state.detail).toBeNull(); expect(h.model.state.reason).toBe(""); expect(h.model.state.unconfirmed).toBe(false); expect(h.list.state.items).toEqual([]);
  });

  it("原生列表Page通过字符串ID打开详情，返回刷新且隐藏时停止接收旧列表", async () => {
    const h = await setup(); const navigate = vi.fn();
    type Driver = { data: AppointmentListState; model: ReturnType<typeof createAppointmentListModel> | null; setData(patch: object): void;
      onLoad(): void; onShow(): void; onHide(): void; onUnload(): void; open(event: unknown): void };
    let page: Driver | undefined;
    vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = patch => Object.assign(page!.data, patch); });
    vi.stubGlobal("getApp", () => ({ api: h.api })); vi.stubGlobal("wx", { navigateTo: navigate });
    await import("../pages/appointments/list"); page!.onLoad(); page!.onShow(); await vi.waitFor(() => expect(page!.data.items).toHaveLength(1));
    page!.open({ currentTarget: { dataset: { id } } }); expect(navigate).toHaveBeenCalledWith({ url: `/pages/appointments/detail?appointmentId=${id}` });
    page!.onHide(); h.records.get(id)!.appointment.status = "CANCELLED"; page!.onShow(); await vi.waitFor(() => expect(page!.data.items[0].statusLabel).toBe("已取消"));
    page!.onUnload(); expect(page!.model).toBeNull();
  });

  it("原生详情Page先确认取消，完成后隐藏按钮；404不保留详情", async () => {
    const h = await setup(); const modal = vi.fn((options: { success(result: { confirm: boolean }): void }) => options.success({ confirm: true }));
    type Driver = { data: AppointmentDetailState & { canCancel: boolean }; model: ReturnType<typeof createAppointmentDetailModel> | null;
      setData(patch: object): void; onLoad(query: Record<string, string>): void; onShow(): void; onUnload(): void; reason(event: unknown): void; cancel(): void; reload(): void };
    let page: Driver | undefined; vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = patch => Object.assign(page!.data, patch); });
    vi.stubGlobal("getApp", () => ({ api: h.api })); vi.stubGlobal("wx", { showModal: modal });
    await import("../pages/appointments/detail"); page!.onLoad({ appointmentId: id }); page!.onShow(); await vi.waitFor(() => expect(page!.data.canCancel).toBe(true));
    page!.reason({ detail: { value: "行程变化" } }); page!.cancel(); await vi.waitFor(() => expect(page!.data.detail?.appointment.status).toBe("CANCELLED"));
    expect(modal).toHaveBeenCalledOnce(); expect(page!.data.canCancel).toBe(false);
    h.overrides.set(`GET /appointments/${id}`, request => fail(request, 404, "APPOINTMENT_NOT_FOUND")); page!.reload(); await vi.waitFor(() => expect(page!.data.detail).toBeNull()); page!.onUnload();
  });
});
