import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoticeView, PublicGuideDetail, PublicHealthStandardView } from "../generated/api-types";
import { createGuideDetailModel, createHealthContentModel, type GuideDetailState, type HealthContentState } from "../platform/health-content";
import { createNoticeModel, type NoticeState } from "../platform/notices";
import { createMiniClient, type MiniPlatform } from "../platform/client";
import type { RequestOptions } from "../platform/wechat";

const guideId = "9007199254741500"; const noticeId = "9007199254741501"; const fileId = "9007199254741502";
const recordId = "9007199254741503"; const petId = "9007199254741504";
const ok = (request: RequestOptions<unknown>, data: unknown) => request.success({ statusCode: 200,
  data: JSON.parse(JSON.stringify({ code: "OK", message: "成功", data, traceId: "content-fixture" })) });
const fail = (request: RequestOptions<unknown>, status: number) => request.success({ statusCode: status,
  data: { code: status === 404 ? "HEALTH_GUIDE_NOT_FOUND" : "FORBIDDEN", message: status === 404 ? "内容不存在或未发布" : "无权访问", data: null, traceId: "content-fixture" } });
async function setup() {
  let refresh: string | undefined; let random = 0; let readWrites = 0;
  const calls: RequestOptions<unknown>[] = []; const overrides = new Map<string, (request: RequestOptions<unknown>) => void>();
  const guide: PublicGuideDetail = { guideId, title: "照护科普夹具", speciesCode: "CAT", categoryCode: "CARE", body: "<p>已净化的科普正文</p>", sourceNote: "资料来源夹具", publishedAt: "2026-11-20T01:00:00Z", coverFileId: fileId };
  const guides = [guide]; const views = new Set<string>();
  const standard: PublicHealthStandardView = { standardId: "9007199254741505", name: "参考夹具", speciesCode: "CAT", ageMinMonths: null, ageMaxMonths: null, metricCode: "TEMPERATURE", unit: "单位", referenceMin: 0, referenceMax: 10,
    description: "非临床测试范围", conditionsNote: "特定测量条件", sourceNote: "医生审核来源夹具" };
  const notices: NoticeView[] = [{ id: noticeId, noticeType: "MEDICAL_COMPLETED", title: "诊疗已完成", body: "请进入正式病历查看。", resourceType: "MEDICAL_RECORD", resourceId: recordId, readAt: null, createdAt: "2026-11-20T01:00:00Z" }];
  const replays = new Map<string, { id: string; readAt: string }>();
  const mark = (request: RequestOptions<unknown>) => {
    const key = request.header?.["Idempotency-Key"]!; if (replays.has(key)) return replays.get(key)!;
    const id = new URL(request.url).pathname.split("/").slice(-2)[0]; const row = notices.find(item => item.id === id)!;
    if (!row.readAt) readWrites++; row.readAt ??= "2026-11-20T02:00:00Z"; const result = { id, readAt: row.readAt }; replays.set(key, result); return result;
  };
  const platform: MiniPlatform = {
    request<T>(options: RequestOptions<T>) {
      const request = options as RequestOptions<unknown>; calls.push(request); const url = new URL(request.url); const path = url.pathname.replace("/api/v1", "");
      const custom = overrides.get(`${request.method} ${path}`); if (custom) { custom(request); return; }
      if (path === "/auth/user/login") { ok(request, { accessToken: "content-access", refreshToken: "content-refresh", expiresIn: 900, sessionId: "1", user: { id: "2", roles: ["USER"] } }); return; }
      if (path === "/health/guides") {
        const page = Number(url.searchParams.get("page") ?? 1); const rows = guides.filter(item => !url.searchParams.get("speciesCode") || item.speciesCode === url.searchParams.get("speciesCode"));
        ok(request, { items: rows.slice((page - 1) * 20, page * 20), page, pageSize: 20, total: String(rows.length) }); return;
      }
      if (path === `/health/guides/${guideId}`) { views.add("owner:fixed-shanghai-day"); ok(request, guide); return; }
      if (path === "/health/standards") { ok(request, [standard]); return; }
      if (path === "/hospital") { ok(request, { name: "医院夹具", address: "测试地址", phone: "010-55551234", businessHours: "测试营业时间", latitude: 0, longitude: 0, mapCoordinateSystem: "GCJ02" }); return; }
      if (path.endsWith("/download-ticket")) { ok(request, { url: "https://private.example/cover", expiresAt: "2099-01-01T00:00:00Z" }); return; }
      if (path === "/notices") {
        const page = Number(url.searchParams.get("page") ?? 1); const rows = notices.filter(item => url.searchParams.get("unread") !== "true" || !item.readAt);
        ok(request, { items: rows.slice((page - 1) * 20, page * 20), page, pageSize: 20, total: String(rows.length) }); return;
      }
      if (path.endsWith("/read")) { ok(request, mark(request)); return; }
      if (path === `/medical-records/${recordId}`) { ok(request, { record: { id: recordId, petId, status: "SUBMITTED" }, content: { medicalRecord: { diagnosis: "病历正文不进入通知列表" } } }); return; }
      throw new Error(`Unhandled content fixture ${path}`);
    }, uploadFile() { throw new Error("Public content must not upload"); }, readRefreshToken: () => refresh,
    saveRefreshToken: value => { refresh = value; }, removeRefreshToken: () => { refresh = undefined; }, randomBytes: async () => new Uint8Array(16).fill(++random).buffer,
  };
  const api = createMiniClient(platform, "https://pet.example/api/v1"); await api.login({ username: "owner", password: "fixture-password" });
  const preview = vi.fn(); return { api, calls, overrides, guide, guides, standard, notices, views, preview, mark, writes: () => readWrites,
    content: createHealthContentModel(api, vi.fn()), detail: createGuideDetailModel(api, guideId, vi.fn(), preview), inbox: createNoticeModel(api, vi.fn()) };
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("M15-11 科普标准医院与通知", () => {
  it("科普筛选和分页保留来源，正文只读且同日重复浏览沿用同一身份", async () => {
    const h = await setup(); for (let n = 1; n <= 22; n++) h.guides.push({ ...h.guide, guideId: String(n) });
    await h.content.guides(); expect(h.content.state.guides).toHaveLength(20); await h.content.guides(false); expect(h.content.state.guides).toHaveLength(23);
    await h.content.guides(true, { speciesCode: "DOG", keyword: "照护", categoryCode: "CARE" }); expect(h.content.state.guides).toEqual([]);
    expect(new URL(h.calls[h.calls.length - 1].url).searchParams.get("categoryCode")).toBe("CARE");
    await h.detail.load(); await h.detail.load(); expect(h.views.size).toBe(1); expect(h.detail.state.guide?.sourceNote).toBe("资料来源夹具");
    expect(h.calls.filter(request => !request.url.includes("/auth/")).every(request => request.method === "GET")).toBe(true);
  });

  it("指南下架404清正文，封面通过GUIDE与实际guideId取票，不缓存签名URL", async () => {
    const h = await setup(); await h.detail.load(); expect(await h.detail.previewCover()).toBe(true);
    expect(h.calls.find(request => request.url.endsWith("/download-ticket"))?.data).toEqual({ businessType: "GUIDE", businessId: guideId });
    expect(JSON.stringify(h.detail.state)).not.toContain("private.example");
    h.overrides.set(`GET /health/guides/${guideId}`, request => fail(request, 404)); expect(await h.detail.load()).toBe(false); expect(h.detail.state.guide).toBeNull();
    expect(await h.detail.previewCover()).toBe(false);
  });

  it("年龄未知不传ageMonths，0月龄按0传递，条件和来源原样展示且不生成疾病结论", async () => {
    const h = await setup(); await h.content.standards({ speciesCode: "cat", metricCode: "temperature", ageMonths: "" });
    expect(new URL(h.calls[h.calls.length - 1].url).searchParams.has("ageMonths")).toBe(false);
    expect(h.content.state.standards[0].conditionsNote).toBe("特定测量条件"); expect(h.content.state.standards[0].referenceMin).toBe(0);
    await h.content.standards({ speciesCode: "DOG", metricCode: "WEIGHT_KG", ageMonths: "0" });
    expect(new URL(h.calls[h.calls.length - 1].url).searchParams.get("ageMonths")).toBe("0");
    expect(h.content.state.standardQuery.speciesCode).toBe("DOG"); expect(h.content.state).not.toHaveProperty("diagnosis");
    const count = h.calls.length;
    for (const ageMonths of ["-1", "1.5", "Infinity", "2147483648"]) expect(await h.content.standards({ speciesCode: "CAT", metricCode: "TEMPERATURE", ageMonths })).toBe(false);
    expect(h.calls).toHaveLength(count);
  });

  it("旧筛选响应不得覆盖新结果，医院公开读取不带Bearer，不调用用户定位", async () => {
    const h = await setup(); let delayed: RequestOptions<unknown> | undefined;
    h.overrides.set("GET /health/standards", request => { delayed = request; }); const first = h.content.standards({ speciesCode: "CAT", metricCode: "TEMPERATURE", ageMonths: "" });
    h.overrides.delete("GET /health/standards"); await h.content.standards({ speciesCode: "DOG", metricCode: "WEIGHT_KG", ageMonths: "12" });
    ok(delayed!, []); expect(await first).toBe(false); expect(h.content.state.standardQuery.speciesCode).toBe("DOG");
    await h.content.hospital(); const request = h.calls.find(item => item.url.endsWith("/hospital"))!; expect(request.header?.Authorization).toBeUndefined();
    expect(h.content.state.hospital?.latitude).toBe(0);
  });

  it("通知列表只含安全业务摘要，点击正式病历时才读取路由所需宠物ID", async () => {
    const h = await setup(); await h.inbox.load(); expect(JSON.stringify(h.inbox.state)).not.toContain("病历正文");
    expect(h.calls.some(request => request.url.includes("/medical-records/"))).toBe(false);
    expect(await h.inbox.resourceRoute(noticeId)).toBe(`/pages/health-archive/record?petId=${petId}&recordId=${recordId}`);
    expect(JSON.stringify(h.inbox.state)).not.toContain("病历正文");
    h.notices[0].resourceType = "APPOINTMENT"; await h.inbox.load(); expect(await h.inbox.resourceRoute(noticeId)).toBe(`/pages/appointments/detail?appointmentId=${recordId}`);
  });

  it("已读同步防双击，重复标记只一次实际更新", async () => {
    const h = await setup(); await h.inbox.load(); const first = h.inbox.read(noticeId); expect(await h.inbox.read(noticeId)).toBe(false);
    expect(await first).toBe(true); expect(await h.inbox.read(noticeId)).toBe(true); expect(h.writes()).toBe(1);
    expect(h.calls.filter(request => request.url.endsWith("/read"))).toHaveLength(1);
  });

  it("已读响应丢失锁原noticeId/key，刷新后显式恢复不重复更新", async () => {
    const h = await setup(); await h.inbox.load(); h.overrides.set(`POST /notices/${noticeId}/read`, request => { h.mark(request); request.fail({ errMsg: "fixture response lost" }); });
    expect(await h.inbox.read(noticeId)).toBe(false); expect(h.inbox.state.unconfirmedId).toBe(noticeId);
    expect(await h.inbox.read(noticeId)).toBe(false); await h.inbox.load(); h.overrides.delete(`POST /notices/${noticeId}/read`);
    expect(await h.inbox.confirmRead()).toBe(true); expect(h.writes()).toBe(1);
    const requests = h.calls.filter(request => request.url.endsWith("/read")); expect(requests).toHaveLength(2);
    expect(requests[0].header?.["Idempotency-Key"]).toBe(requests[1].header?.["Idempotency-Key"]);
  });

  it("仅未读列表标记后重置分页，后续读取第一页不漏原第21项", async () => {
    const h = await setup(); for (let n = 1; n <= 22; n++) h.notices.push({ ...h.notices[0], id: String(n) });
    await h.inbox.load(true, true); expect(h.inbox.state.items).toHaveLength(20); await h.inbox.read(noticeId);
    expect(h.inbox.state.page).toBe(0); await h.inbox.load(false); expect(h.inbox.state.items).toHaveLength(20); expect(h.inbox.state.items.some(item => item.id === "20")).toBe(true);
    await h.inbox.load(false); expect(h.inbox.state.items).toHaveLength(22);
  });

  it("换账号清通知和科普缓存，迟到的病历路由不能跳转新账号", async () => {
    const h = await setup(); await h.content.guides(); await h.detail.load(); await h.inbox.load(); let delayed: RequestOptions<unknown> | undefined;
    h.overrides.set(`GET /medical-records/${recordId}`, request => { delayed = request; }); const route = h.inbox.resourceRoute(noticeId);
    h.api.forgetSession(); ok(delayed!, { record: { id: recordId, petId, status: "SUBMITTED" } }); expect(await route).toBeUndefined();
    expect(h.inbox.state.items).toEqual([]); expect(h.content.state.guides).toEqual([]); expect(h.detail.state.guide).toBeNull();
  });

  it("原生科普标准Page展示来源/0下界和中文条件，医院拨号地图使用配置坐标，无用户定位", async () => {
    const h = await setup(); const call = vi.fn(); const map = vi.fn(); const getLocation = vi.fn();
    type Driver = { data: HealthContentState & { resultConditions: string; standardCards: Array<{ range: string; source: string }> };
      model: ReturnType<typeof createHealthContentModel> | null; setData(patch: object): void; onLoad(): void; onShow(): void; onHide(): void; onUnload(): void;
      queryStandards(event: unknown): void; callHospital(): void; map(): void };
    let page: Driver | undefined; vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = patch => Object.assign(page!.data, patch); });
    vi.stubGlobal("getApp", () => ({ api: h.api })); vi.stubGlobal("wx", { makePhoneCall: call, openLocation: map, getLocation });
    await import("../pages/health-content/index"); page!.onLoad(); page!.onShow(); await vi.waitFor(() => expect(page!.data.hospital).not.toBeNull());
    page!.queryStandards({ detail: { value: { ageMonths: "" } } }); await vi.waitFor(() => expect(page!.data.standardsLoaded).toBe(true));
    expect(page!.data.resultConditions).toBe("猫 · 年龄未知（仅匹配通用标准） · 体温"); expect(page!.data.standardCards[0].range).toBe("0～10 单位");
    expect(page!.data.standardCards[0].source).toBe("医生审核来源夹具"); page!.callHospital(); page!.map();
    expect(call).toHaveBeenCalledWith(expect.objectContaining({ phoneNumber: "010-55551234" })); expect(map).toHaveBeenCalledWith(expect.objectContaining({ latitude: 0, longitude: 0 })); expect(getLocation).not.toHaveBeenCalled();
    page!.onHide(); page!.onUnload(); expect(page!.model).toBeNull();
  });

  it("原生指南Page读已净化正文，重新进入被下架时清正文", async () => {
    const h = await setup(); type Driver = { data: GuideDetailState; model: ReturnType<typeof createGuideDetailModel> | null;
      setData(patch: object): void; onLoad(query: Record<string, string>): void; onShow(): void; onHide(): void; onUnload(): void };
    let page: Driver | undefined; vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = patch => Object.assign(page!.data, patch); });
    vi.stubGlobal("getApp", () => ({ api: h.api })); vi.stubGlobal("wx", {});
    await import("../pages/health-content/guide"); page!.onLoad({ guideId }); page!.onShow(); await vi.waitFor(() => expect(page!.data.guide?.body).toBe("<p>已净化的科普正文</p>"));
    page!.onHide(); h.overrides.set(`GET /health/guides/${guideId}`, request => fail(request, 404)); page!.onShow(); await vi.waitFor(() => expect(page!.data.guide).toBeNull());
    expect(page!.data.error).toContain("未发布"); page!.onUnload();
  });

  it("原生通知Page未读标记后重读第一页，关联记录仍由本人API核对", async () => {
    const h = await setup(); for (let n = 1; n <= 22; n++) h.notices.push({ ...h.notices[0], id: String(n) }); const navigate = vi.fn();
    type Driver = { data: NoticeState; model: ReturnType<typeof createNoticeModel> | null; setData(patch: object): void; onLoad(): void; onShow(): void; onHide(): void; onUnload(): void;
      toggleUnread(event: unknown): void; read(event: unknown): Promise<void>; open(event: unknown): Promise<void> };
    let page: Driver | undefined; vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = patch => Object.assign(page!.data, patch); });
    vi.stubGlobal("getApp", () => ({ api: h.api })); vi.stubGlobal("wx", { navigateTo: navigate });
    await import("../pages/notices/list"); page!.onLoad(); page!.onShow(); await vi.waitFor(() => expect(page!.data.items).toHaveLength(20));
    page!.toggleUnread({ detail: { value: true } }); await vi.waitFor(() => { expect(page!.data.unreadOnly).toBe(true); expect(page!.data.busy).toBe(false); });
    await page!.read({ currentTarget: { dataset: { id: noticeId } } }); expect(page!.data.page).toBe(1); expect(page!.data.items.some(item => item.id === "20")).toBe(true);
    await page!.open({ currentTarget: { dataset: { id: "1" } } }); expect(navigate).toHaveBeenCalledWith({ url: `/pages/health-archive/record?petId=${petId}&recordId=${recordId}` });
    page!.onHide(); page!.onUnload(); expect(page!.model).toBeNull();
  });
});
