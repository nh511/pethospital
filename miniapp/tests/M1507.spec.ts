import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppointmentView, CreateAppointmentInput, PublicDoctorDetail, PublicSlotView } from "../generated/api-types";
import { createMiniClient, type MiniPlatform } from "../platform/client";
import { bookingSlotLabel, createAppointmentBookingModel, type BookingState } from "../platform/appointment-booking";
import { shanghaiFields } from "../platform/datetime";
import type { RequestOptions } from "../platform/wechat";

const petA = "9007199254740997";
const petB = "9007199254740998";
const doctorA = "9007199254741000";
const doctorB = "9007199254741001";
const slotA = "9007199254741002";
const slotB = "9007199254741003";
const aiId = "9007199254741004";
const ok = (request: RequestOptions<unknown>, data: unknown) => request.success({ statusCode: 200,
  data: JSON.parse(JSON.stringify({ code: "OK", message: "成功", data, traceId: "booking-test" })) });
const fail = (request: RequestOptions<unknown>, code: string, status = 409) => request.success({ statusCode: status,
  data: { code, message: code === "SLOT_FULL" ? "预约时段已满" : "预约条件已变化", data: null, traceId: "booking-test" } });

function setup(initialPet: string | undefined = petA, initialAi?: string) {
  let refresh: string | undefined; let random = 0; let bookingCount = 0;
  const calls: RequestOptions<unknown>[] = [];
  const overrides = new Map<string, (request: RequestOptions<unknown>) => void>();
  const pets = new Map([[petA, { id: petA, name: "小猫", status: "ACTIVE" }], [petB, { id: petB, name: "小狗", status: "ACTIVE" }]]);
  const doctors = new Map<string, PublicDoctorDetail>([
    [doctorA, { doctorId: doctorA, doctorName: "医生甲", title: "医师", specialties: "内科", introduction: "医生甲介绍" }],
    [doctorB, { doctorId: doctorB, doctorName: "医生乙", title: "医师", specialties: "外科", introduction: "医生乙介绍" }],
  ]);
  const slots = new Map<string, PublicSlotView>([
    [slotA, { id: slotA, doctorId: doctorA, startAt: "2026-11-22T01:00:00Z", endAt: "2026-11-22T02:00:00Z", capacity: 2, availableCount: 2, status: "OPEN" }],
    [slotB, { id: slotB, doctorId: doctorB, startAt: "2026-11-22T02:00:00Z", endAt: "2026-11-22T03:00:00Z", capacity: 1, availableCount: 1, status: "OPEN" }],
  ]);
  const sessions = new Map([[aiId, { sessionId: aiId, petId: petA, title: "小猫问诊" }], ["31", { sessionId: "31", petId: petB, title: "小狗问诊" }]]);
  const receipts = new Map<string, { body: string; result: AppointmentView }>();
  function book(request: RequestOptions<unknown>): AppointmentView | undefined {
    const key = request.header?.["Idempotency-Key"]!; const previous = receipts.get(key);
    const input = request.data as CreateAppointmentInput;
    if (previous) {
      if (previous.body !== JSON.stringify(input)) { fail(request, "IDEMPOTENCY_CONFLICT"); return; }
      return previous.result;
    }
    const slot = slots.get(input.slotId);
    if (!slot || slot.doctorId !== input.doctorId) { fail(request, "SLOT_DOCTOR_MISMATCH", 400); return; }
    if (slot.availableCount <= 0) { fail(request, "SLOT_FULL"); return; }
    bookingCount++;
    slots.set(slot.id, { ...slot, availableCount: slot.availableCount - 1 });
    const result: AppointmentView = { id: "9007199254741100", appointmentNo: "FIXTURE-BOOKING-1", status: "PENDING",
      scheduledStartAt: slot.startAt, scheduledEndAt: slot.endAt, confirmDeadlineAt: "2026-11-21T01:00:00Z", version: 0 };
    receipts.set(key, { body: JSON.stringify(input), result }); return result;
  }
  const platform: MiniPlatform = {
    request<T>(options: RequestOptions<T>) {
      const request = options as RequestOptions<unknown>; calls.push(request);
      const url = new URL(request.url); const path = url.pathname.replace("/api/v1", "");
      const custom = overrides.get(`${request.method} ${path}`); if (custom) { custom(request); return; }
      if (path === "/auth/user/login") { ok(request, { accessToken: "booking-access", refreshToken: "booking-refresh", expiresIn: 900, sessionId: "1", user: { id: "2", username: "owner", displayName: "主人", roles: ["USER"] } }); return; }
      if (path === "/pets") {
        const all = [...pets.values()].filter(pet => pet.status === "ACTIVE"); const page = Number(url.searchParams.get("page") ?? 1);
        ok(request, { items: all.slice((page - 1) * 20, page * 20), page, pageSize: 20, total: String(all.length) }); return;
      }
      if (path.startsWith("/pets/")) {
        const pet = pets.get(path.split("/")[2]); if (!pet) { fail(request, "PET_NOT_FOUND", 404); return; }
        ok(request, pet); return;
      }
      if (path === "/ai/sessions") {
        const rows = [...sessions.values()].filter(ai => ai.petId === url.searchParams.get("petId"));
        ok(request, { items: rows, page: 1, pageSize: 20, total: rows.length }); return;
      }
      if (path.startsWith("/ai/sessions/")) {
        const ai = sessions.get(path.split("/")[3]); if (!ai) { fail(request, "AI_SESSION_NOT_FOUND", 404); return; }
        ok(request, ai); return;
      }
      if (path === "/doctors") {
        const specialty = url.searchParams.get("specialty") ?? "";
        const rows = [...doctors.values()].filter(doctor => doctor.specialties?.includes(specialty)); const page = Number(url.searchParams.get("page") ?? 1);
        ok(request, { items: rows.slice((page - 1) * 20, page * 20), page, pageSize: 20, total: String(rows.length) }); return;
      }
      if (path.startsWith("/doctors/")) {
        const id = path.split("/")[2]; const doctor = doctors.get(id); if (!doctor) { fail(request, "DOCTOR_NOT_FOUND", 404); return; }
        if (!path.endsWith("/slots")) { ok(request, doctor); return; }
        const date = url.searchParams.get("fromDate"); expect(url.searchParams.get("toDate")).toBe(date);
        ok(request, { items: [...slots.values()].filter(slot => slot.doctorId === id && shanghaiFields(slot.startAt).date === date && slot.availableCount > 0) }); return;
      }
      if (path === "/appointments") { const result = book(request); if (result) ok(request, result); return; }
      throw new Error(`Unhandled booking fixture ${path}`);
    },
    uploadFile() { throw new Error("No uploads in booking fixture"); },
    readRefreshToken: () => refresh, saveRefreshToken: value => { refresh = value; }, removeRefreshToken: () => { refresh = undefined; },
    randomBytes: async () => new Uint8Array(16).fill(++random).buffer,
  };
  const api = createMiniClient(platform, "https://pet.example/api/v1");
  let model = createAppointmentBookingModel(api, initialPet, initialAi, vi.fn());
  return { api, get model() { return model; }, calls, overrides, pets, doctors, slots, sessions, book, count: () => bookingCount,
    login: async () => {
      await api.login({ username: "owner", password: "fixture-password" });
      model.dispose(); model = createAppointmentBookingModel(api, initialPet, initialAi, vi.fn());
    },
    prepare: async () => { await model.load(); await model.setDate("2026-11-22"); await model.selectDoctor(doctorA); model.selectSlot(slotA); model.editComplaint("主人观察到饮食变化"); },
  };
}
afterEach(() => vi.unstubAllGlobals());

describe("M15-07 医生时段选择与预约提交", () => {
  it("普通预约无需AI授权，明确信息及字符串ID进入严格请求，返回PENDING回执", async () => {
    const h = setup(undefined); await h.login(); await h.prepare();
    expect(h.model.state.petId).toBe(petA); expect(h.model.state.doctor?.introduction).toBe("医生甲介绍");
    expect(bookingSlotLabel(h.slots.get(slotA)!)).toBe("2026-11-22 09:00 — 2026-11-22 10:00");
    expect(await h.model.submit()).toBe(true);
    expect(h.calls.find(request => request.url.endsWith("/appointments"))?.data).toEqual({ petId: petA, doctorId: doctorA, slotId: slotA, chiefComplaint: "主人观察到饮食变化" });
    expect(h.model.state.result?.status).toBe("PENDING"); expect(h.count()).toBe(1);
    expect(h.calls.some(request => request.url.includes("/consents"))).toBe(false);
  });

  it("选择本人宠物与同宠物可选会话，错配来源在提交前拒绝", async () => {
    const h = setup(petA, aiId); await h.login(); await h.prepare();
    expect(await h.model.selectPet(petB)).toBe(false); expect(h.model.state.petId).toBe(petA);
    expect(await h.model.submit()).toBe(true);
    expect(h.calls.find(request => request.url.endsWith("/appointments"))?.data).toMatchObject({ aiSessionId: aiId });
    const bad = setup(petB, aiId); await bad.login(); expect(await bad.model.load()).toBe(false); expect(bad.model.state.ready).toBe(false);
    expect(await bad.model.submit()).toBe(false); expect(bad.count()).toBe(0);
  });

  it("取消AI关联后可换本人宠物，清空旧主诉，不继承他宠物问诊", async () => {
    const h = setup(petA, aiId); await h.login(); await h.prepare();
    expect(await h.model.selectAi("")).toBe(true); expect(await h.model.selectPet(petB)).toBe(true);
    expect(h.model.state.chiefComplaint).toBe(""); expect(h.model.state.aiSessionId).toBe("");
    expect(await h.model.selectAi("31")).toBe(true); expect(h.model.state.aiTitle).toBe("小狗问诊");
    expect(h.model.state.slotId).toBe("");
  });

  it("双击和重复点击成功回执只提交一次", async () => {
    const h = setup(); await h.login(); await h.prepare();
    const first = h.model.submit(); const second = h.model.submit();
    expect(await first).toBe(true); expect(await second).toBe(false); expect(await h.model.submit()).toBe(false);
    expect(h.calls.filter(request => request.url.endsWith("/appointments"))).toHaveLength(1); expect(h.count()).toBe(1);
  });

  it("显示余量后真实满员返回409，刷新并清除选择，不能自动再提交", async () => {
    const h = setup(); await h.login(); await h.prepare();
    expect(h.model.state.slots[0].availableCount).toBe(2);
    h.slots.set(slotA, { ...h.slots.get(slotA)!, availableCount: 0 });
    expect(await h.model.submit()).toBe(false); expect(h.model.state.error).toContain("已满");
    expect(h.model.state.slotId).toBe(""); expect(h.model.state.notice).toContain("重新选择");
    expect(await h.model.submit()).toBe(false);
    expect(h.calls.filter(request => request.url.endsWith("/appointments"))).toHaveLength(1); expect(h.count()).toBe(0);
  });

  it("响应丢失保留原body/key，恢复后不重复占位；不允许改为另一请求", async () => {
    const h = setup(); await h.login(); await h.prepare();
    h.overrides.set("POST /appointments", request => { h.book(request); request.fail({ errMsg: "fixture response lost after commit" }); });
    expect(await h.model.submit()).toBe(false); expect(h.model.state.unconfirmed).toBe(true); expect(h.count()).toBe(1);
    h.model.editComplaint("不应改变"); expect(h.model.state.chiefComplaint).toBe("主人观察到饮食变化");
    expect(await h.model.selectDoctor(doctorB)).toBe(false); h.overrides.delete("POST /appointments");
    expect(await h.model.confirmSubmission()).toBe(true); expect(h.count()).toBe(1);
    const requests = h.calls.filter(request => request.url.endsWith("/appointments")); expect(requests).toHaveLength(2);
    expect(requests[0].header?.["Idempotency-Key"]).toBe(requests[1].header?.["Idempotency-Key"]); expect(requests[0].data).toEqual(requests[1].data);
    expect(h.slots.get(slotA)?.availableCount).toBe(1); expect(h.model.state.result?.id).toBe("9007199254741100");
  });

  it("旧医生慢响应不能覆盖新选择，日期变化清空时段选择", async () => {
    const h = setup(); await h.login(); await h.model.load(); await h.model.setDate("2026-11-22");
    let delayed: RequestOptions<unknown> | undefined;
    h.overrides.set(`GET /doctors/${doctorA}/slots`, request => { delayed = request; });
    const first = h.model.selectDoctor(doctorA); await h.model.selectDoctor(doctorB);
    ok(delayed!, { items: [h.slots.get(slotA)] }); expect(await first).toBe(false);
    expect(h.model.state.doctor?.doctorId).toBe(doctorB); expect(h.model.state.slots[0].id).toBe(slotB);
    h.model.selectSlot(slotB); expect(h.model.state.slotId).toBe(slotB);
    await h.model.setDate("2026-11-23"); expect(h.model.state.slotId).toBe(""); expect(h.model.state.slots).toEqual([]);
  });

  it("主诉空白、超长、归档、没有有效时段不能发出创建请求", async () => {
    const h = setup(); await h.login(); await h.prepare();
    h.model.editComplaint(" "); expect(await h.model.submit()).toBe(false);
    h.model.editComplaint("字".repeat(1001)); expect(await h.model.submit()).toBe(false);
    h.pets.set(petA, { id: petA, name: "小猫", status: "ARCHIVED" }); await h.model.load();
    h.model.editComplaint("主人观察"); expect(h.model.state.ready).toBe(false); expect(await h.model.submit()).toBe(false);
    expect(h.calls.some(request => request.url.endsWith("/appointments"))).toBe(false);
  });

  it("医生专长与分页只发送公开过滤，AI列表失败不阻止普通预约", async () => {
    const h = setup(); await h.login();
    for (let n = 1; n <= 22; n++) { h.doctors.set(String(n), { doctorId: String(n), doctorName: `医生${n}`, specialties: "内科" }); h.pets.set(String(n), { id: String(n), name: `宠物${n}`, status: "ACTIVE" }); }
    h.overrides.set("GET /ai/sessions", request => request.fail({ errMsg: "fixture optional feature offline" }));
    await h.model.load(); expect(h.model.state.ready).toBe(true); expect(h.model.state.aiError).toBeTruthy();
    await h.model.moreDoctors(); await h.model.morePets(); expect(h.model.state.doctors).toHaveLength(24); expect(h.model.state.pets).toHaveLength(24);
    await h.model.searchDoctors("内科"); expect(h.model.state.doctors.every(doctor => doctor.specialties === "内科")).toBe(true);
    expect(h.calls.some(request => new URL(request.url).searchParams.get("specialty") === "内科")).toBe(true);
  });

  it("切换账号立即清空回执/主诉与来源，迟到提交结果不泄漏到新会话", async () => {
    const h = setup(petA, aiId); await h.login(); await h.prepare();
    let delayed: RequestOptions<unknown> | undefined;
    h.overrides.set("POST /appointments", request => { delayed = request; });
    const submitting = h.model.submit(); await vi.waitFor(() => expect(delayed).toBeDefined());
    h.api.forgetSession(); const result = h.book(delayed!); ok(delayed!, result);
    expect(await submitting).toBe(false); expect(h.model.state.result).toBeNull(); expect(h.model.state.chiefComplaint).toBe(""); expect(h.model.state.aiSessionId).toBe("");
  });

  it("原生预约Page能无AI来源选医生时段并提交，传参保持字符串大ID", async () => {
    const h = setup(); await h.login();
    type Driver = { data: BookingState; model: ReturnType<typeof createAppointmentBookingModel> | null;
      setData(patch: object): void; onLoad(query: Record<string, string>): void; onShow(): void; onUnload(): void;
      dateChanged(event: unknown): void; selectDoctor(event: unknown): void; selectSlot(event: unknown): void; complaint(event: unknown): void; submit(): void };
    let page: Driver | undefined;
    vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = patch => Object.assign(page!.data, patch); });
    vi.stubGlobal("getApp", () => ({ api: h.api })); vi.stubGlobal("wx", {});
    await import("../pages/appointments/create"); page!.onLoad({}); page!.onShow();
    await vi.waitFor(() => expect(page!.data.busy).toBe(false));
    await page!.model!.setDate("2026-11-22"); page!.selectDoctor({ currentTarget: { dataset: { id: doctorA } } });
    await vi.waitFor(() => expect(page!.data.slots).toHaveLength(1));
    page!.selectSlot({ currentTarget: { dataset: { id: slotA } } }); page!.complaint({ detail: { value: "主人预约描述" } }); page!.submit();
    await vi.waitFor(() => expect(page!.data.result?.status).toBe("PENDING"));
    expect(h.count()).toBe(1); expect(page!.data.petId).toBe(petA); page!.onUnload(); expect(page!.model).toBeNull();
  });
});
