import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiMessageReference, AiMessageView, AiSessionView, HospitalView } from "../generated/api-types";
import { createMiniClient, type MiniPlatform } from "../platform/client";
import { aiRiskLabel, type ChatState } from "../platform/ai-chat";
import { appointmentReferral, createAiSafetyModel, hospitalMap, hospitalPhone, unknownScreening, type AiSafetyState } from "../platform/ai-safety";
import { createAppointmentContextModel } from "../platform/appointment-context";
import type { RequestOptions } from "../platform/wechat";

const petId = "9007199254740997";
const sessionId = "9007199254740998";
const userId = "9007199254740999";
const replyId = "9007199254741000";
const hospital: HospitalView = { name: "联调医院", address: "联调医院地址", phone: "010-12345678", businessHours: "09:00-18:00", latitude: 0, longitude: 0, mapCoordinateSystem: "GCJ02" };
const session: AiSessionView = { sessionId, petId, title: "问诊来源", status: "OPEN", version: 1, lastMessageAt: null, summaryUpdatedAt: null, riskLevel: "UNKNOWN",
  petSnapshot: { source: "PET_PROFILE", petVersion: 1, capturedAt: "2026-11-20T01:00:00Z", speciesCode: "OTHER", breed: null, sex: null, birthDate: null, neutered: null },
  createdAt: "2026-11-20T01:00:00Z", updatedAt: "2026-11-20T01:00:00Z" };
const quote: AiMessageReference = { id: "9007199254741001", documentId: "9007199254741002", knowledgeVersionId: "9007199254741003", chunkId: "9007199254741004",
  rank: 1, score: 0.78, title: "回答生成时的标题", source: "https://example.org/historical-source", content: "历史知识片段，不因下架改变" };
const ok = (request: RequestOptions<unknown>, data: unknown) => request.success({ statusCode: 200, data: { code: "OK", message: "成功", data, traceId: "safety-test" } });
function setup() {
  let refresh: string | undefined;
  let enabled = true;
  let archived = false;
  let aiPetId = petId;
  let random = 0;
  const messages: AiMessageView[] = [];
  const calls: RequestOptions<unknown>[] = [];
  const overrides = new Map<string, (request: RequestOptions<unknown>) => void>();
  const platform: MiniPlatform = {
    request<T>(options: RequestOptions<T>) {
      const request = options as RequestOptions<unknown>; calls.push(request);
      const path = new URL(request.url).pathname.replace("/api/v1", "");
      const custom = overrides.get(`${request.method} ${path}`); if (custom) { custom(request); return; }
      if (path === "/auth/user/login") { ok(request, { accessToken: "safety-access", refreshToken: "safety-refresh", expiresIn: 900, sessionId: "1", user: { id: "2", username: "owner", displayName: "主人", roles: ["USER"] } }); return; }
      if (path === "/hospital") { ok(request, hospital); return; }
      if (path === "/me/consents") { ok(request, { items: [{ purpose: "AI_SERVICE", effective: enabled }] }); return; }
      if (path === "/pets") { ok(request, { items: [{ id: petId, name: "小兔", status: archived ? "ARCHIVED" : "ACTIVE" }], page: 1, pageSize: 20, total: 1 }); return; }
      if (path === "/doctors") { ok(request, { items: [], page: 1, pageSize: 20, total: 0 }); return; }
      if (path === "/ai/sessions") { ok(request, { items: [{ ...session, petId: aiPetId }], page: 1, pageSize: 20, total: 1 }); return; }
      if (path === `/pets/${petId}`) { ok(request, { id: petId, name: "小兔", status: archived ? "ARCHIVED" : "ACTIVE" }); return; }
      if (path === `/ai/sessions/${sessionId}`) { ok(request, { ...session, petId: aiPetId }); return; }
      if (path === `/ai/sessions/${sessionId}/messages` && request.method === "GET") {
        const after = Number(new URL(request.url).searchParams.get("afterSeq") ?? 0);
        const items = messages.filter(item => item.seqNo > after); ok(request, { items, nextAfterSeq: items[items.length - 1]?.seqNo ?? after, hasMore: false }); return;
      }
      if (path === `/ai/sessions/${sessionId}/messages`) {
        const body = request.data as { content: string };
        const user: AiMessageView = { id: userId, sessionId, seqNo: 1, role: "USER", source: "USER", content: body.content, processingStatus: "COMPLETED", generationNo: 1, version: 1,
          replyToId: null, riskLevel: null, disclaimer: null, errorCode: null, createdAt: "2026-11-20T01:00:00Z", updatedAt: "2026-11-20T01:00:00Z", answer: null };
        messages.push(user, { ...user, id: replyId, seqNo: 2, role: "ASSISTANT", source: "RULE", replyToId: userId, riskLevel: "EMERGENCY",
          content: "服务端规则的固定建议：立即联系宠物医院。", disclaimer: "历史回答的免责声明", answer: { fixedAdvice: "规则固定建议", hospitalContact: hospital, appointmentRecommended: true } });
        ok(request, { userMessageId: userId, processingStatus: "COMPLETED", generationNo: 1, pollAfterMs: 1000 }); return;
      }
      if (path === `/ai/messages/${replyId}/references`) { ok(request, [quote]); return; }
      throw new Error(`Unhandled safety fixture ${path}`);
    },
    uploadFile() { throw new Error("No uploads in safety fixture"); },
    readRefreshToken: () => refresh, saveRefreshToken: value => { refresh = value; }, removeRefreshToken: () => { refresh = undefined; },
    randomBytes: async () => new Uint8Array(16).fill(++random).buffer,
  };
  const api = createMiniClient(platform, "https://pet.example/api/v1");
  const safety = createAiSafetyModel(api, vi.fn());
  return { api, safety, calls, messages, overrides, login: () => api.login({ username: "owner", password: "fixture-password" }),
    disableAi: () => { enabled = false; }, archive: () => { archived = true; }, mismatch: () => { aiPetId = "3"; } };
}
afterEach(() => vi.unstubAllGlobals());

describe("M15-06 风险、引用与预约入口", () => {
  it("筛查默认UNKNOWN，明确选项只送规范取值，不把未选当否定", () => {
    const h = setup(); expect(h.safety.state.screening).toEqual(unknownScreening());
    h.safety.select("consciousness", 2); h.safety.select("breathingDifficulty", 1);
    expect(h.safety.state.screening).toEqual({ consciousness: "UNRESPONSIVE", breathingDifficulty: "YES", uncontrolledBleeding: "UNKNOWN", suspectedPoisoning: "UNKNOWN" });
    h.safety.select("consciousness", 9); expect(h.safety.state.screening.consciousness).toBe("UNRESPONSIVE");
    h.safety.dispose();
  });

  it("UNKNOWN不显示安全，所有风险等级文案保留不确定性", () => {
    expect(aiRiskLabel("UNKNOWN")).toBe("风险未知，不能排除急症");
    expect(aiRiskLabel(null)).toContain("不能排除"); expect(aiRiskLabel("EMERGENCY")).toBe("立即就医");
    expect(["UNKNOWN", "ROUTINE", "URGENT", "EMERGENCY"].map(level => aiRiskLabel(level as Parameters<typeof aiRiskLabel>[0])).join(" ")).not.toContain("安全");
  });

  it("医院公开查询无Bearer，0坐标有效，缺失/越界/非GCJ02不假定位", async () => {
    const h = setup(); await h.login(); await h.safety.loadHospital();
    expect(h.calls.find(request => request.url.endsWith("/hospital"))?.header).not.toHaveProperty("Authorization");
    expect(hospitalMap(hospital)).toMatchObject({ latitude: 0, longitude: 0 });
    expect(hospitalMap({ ...hospital, latitude: null })).toBeUndefined();
    expect(hospitalMap({ ...hospital, latitude: 91 })).toBeUndefined();
    expect(hospitalMap({ ...hospital, mapCoordinateSystem: undefined })).toBeUndefined();
    expect(hospitalPhone(hospital)).toBe("010-12345678");
    expect(hospitalPhone({ ...hospital, phone: "尚未配置" })).toBeUndefined();
    h.safety.dispose();
  });

  it("历史引用保留标题/版本/片段，只调用回答快照端点，未读当前正文", async () => {
    const h = setup(); await h.login(); expect(await h.safety.openReferences(replyId)).toBe(true);
    expect(h.safety.state.references).toEqual([quote]);
    expect(h.safety.state.references[0].knowledgeVersionId).toBe(quote.knowledgeVersionId);
    expect(h.calls.some(request => /knowledge|documents|search/.test(request.url))).toBe(false);
    h.safety.closeReferences(); expect(h.safety.state.references).toEqual([]); h.safety.dispose();
  });

  it("无引用不编造来源，越权404不展示旧引用", async () => {
    const h = setup(); await h.login(); await h.safety.openReferences(replyId);
    h.overrides.set(`GET /ai/messages/${replyId}/references`, request => ok(request, []));
    await h.safety.openReferences(replyId); expect(h.safety.state.references).toEqual([]);
    h.overrides.set(`GET /ai/messages/${replyId}/references`, request => request.success({ statusCode: 404, data: { code: "AI_MESSAGE_NOT_FOUND", message: "问诊消息不存在", data: null, traceId: "safety-test" } }));
    expect(await h.safety.openReferences(replyId)).toBe(false); expect(h.safety.state.references).toEqual([]);
    expect(h.safety.state.safetyError).toContain("不存在"); h.safety.dispose();
  });

  it("关闭或切换账号后，迟到引用不能重新打开抽屉，筛查归零", async () => {
    const h = setup(); await h.login(); let delayed: RequestOptions<unknown> | undefined;
    h.overrides.set(`GET /ai/messages/${replyId}/references`, request => { delayed = request; });
    const result = h.safety.openReferences(replyId); h.safety.closeReferences(); ok(delayed!, [quote]);
    expect(await result).toBe(false); expect(h.safety.state.referencesOpen).toBe(false);
    h.safety.select("breathingDifficulty", 1); h.api.forgetSession();
    expect(h.safety.state.screening).toEqual(unknownScreening()); expect(h.safety.state.references).toEqual([]); h.safety.dispose();
  });

  it("预约入口保留大ID，落地核对同一宠物与来源，未创建预约", async () => {
    const h = setup(); await h.login();
    expect(appointmentReferral(petId, sessionId)).toBe(`/pages/appointments/create?petId=${petId}&aiSessionId=${sessionId}`);
    const model = createAppointmentContextModel(h.api, petId, sessionId, vi.fn());
    expect(await model.load()).toBe(true); expect(model.state.ready).toBe(true);
    expect(model.state.aiSessionId).toBe(sessionId); expect(model.state.petId).toBe(petId);
    expect(h.calls.some(request => request.url.endsWith("/appointments"))).toBe(false); model.dispose();
  });

  it("错配来源或归档不允许继续，普通预约无需AI会话或授权", async () => {
    const h = setup(); await h.login(); h.mismatch();
    const wrong = createAppointmentContextModel(h.api, petId, sessionId, vi.fn()); expect(await wrong.load()).toBe(false); expect(wrong.state.ready).toBe(false);
    h.disableAi(); const ordinary = createAppointmentContextModel(h.api, petId, undefined, vi.fn());
    expect(await ordinary.load()).toBe(true); expect(ordinary.state.ready).toBe(true);
    h.archive(); await ordinary.load(); expect(ordinary.state.archived).toBe(true); expect(ordinary.state.ready).toBe(false);
    wrong.dispose(); ordinary.dispose();
  });

  it("预约落地Page按原URL参数核对宠物与会话，卸载后不回填", async () => {
    const h = setup(); await h.login();
    type Driver = { data: { ready: boolean; petId: string; aiSessionId: string; aiTitle: string }; model: unknown;
      setData(patch: object): void; onLoad(query: Record<string, string>): void; onShow(): void; onUnload(): void };
    let page: Driver | undefined;
    vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = patch => Object.assign(page!.data, patch); });
    vi.stubGlobal("getApp", () => ({ api: h.api }));
    await import("../pages/appointments/create");
    const query = new URL(appointmentReferral(petId, sessionId), "https://mini.example").searchParams;
    page!.onLoad({ petId: query.get("petId")!, aiSessionId: query.get("aiSessionId")! }); page!.onShow();
    await vi.waitFor(() => expect(page!.data.ready).toBe(true));
    expect(page!.data.petId).toBe(petId); expect(page!.data.aiSessionId).toBe(sessionId); expect(page!.data.aiTitle).toBe("问诊来源");
    page!.onUnload(); expect(page!.model).toBeNull();
  });

  it("原生聊天页提交规范筛查，立即展示RULE；拨号/地图/预约各用真实参数", async () => {
    const h = setup(); await h.login();
    type Driver = { data: ChatState & AiSafetyState & { hasHospitalMap: boolean }; model: { send(): Promise<boolean> } | null;
      setData(patch: object): void; onLoad(query: Record<string, string>): void; onShow(): void; onUnload(): void;
      draft(event: unknown): void; screeningChanged(event: unknown): void; callHospital(): void; openHospitalMap(): void; appointment(): void; references(event: unknown): void };
    let page: Driver | undefined;
    const makePhoneCall = vi.fn(); const openLocation = vi.fn(); const getLocation = vi.fn(); const navigateTo = vi.fn();
    vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = patch => Object.assign(page!.data, patch); });
    vi.stubGlobal("getApp", () => ({ api: h.api })); vi.stubGlobal("wx", { makePhoneCall, openLocation, getLocation, navigateTo });
    await import("../pages/ai/chat"); page!.onLoad({ sessionId }); page!.onShow();
    await vi.waitFor(() => expect(page!.data.ready).toBe(true));
    page!.screeningChanged({ currentTarget: { dataset: { field: "breathingDifficulty" } }, detail: { value: "1" } });
    page!.draft({ detail: { value: "严重表现，需要评估" } }); expect(await page!.model!.send()).toBe(true);
    const body = h.calls.find(request => request.url.endsWith("/messages") && request.method === "POST")?.data;
    expect(body).toMatchObject({ screeningAnswers: { consciousness: "UNKNOWN", breathingDifficulty: "YES", uncontrolledBleeding: "UNKNOWN", suspectedPoisoning: "UNKNOWN" } });
    const reply = page!.data.cards.find(card => card.id === replyId)!;
    expect(reply.riskLabel).toBe("立即就医"); expect(reply.disclaimer).toBe("历史回答的免责声明");
    expect(page!.data.session?.petSnapshot.speciesCode).toBe("OTHER");
    page!.callHospital(); expect(makePhoneCall).toHaveBeenCalledWith(expect.objectContaining({ phoneNumber: hospital.phone }));
    page!.openHospitalMap(); expect(openLocation).toHaveBeenCalledWith(expect.objectContaining({ latitude: 0, longitude: 0, address: hospital.address }));
    expect(getLocation).not.toHaveBeenCalled(); page!.appointment();
    expect(navigateTo).toHaveBeenCalledWith({ url: appointmentReferral(petId, sessionId) });
    page!.references({ currentTarget: { dataset: { id: replyId } } });
    await vi.waitFor(() => expect(page!.data.references).toHaveLength(1)); page!.onUnload();
  });
});
