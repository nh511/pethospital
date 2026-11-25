import { afterEach, describe, expect, it, vi } from "vitest";
import type { MedicalReadContent, MedicalRecordDetail, MedicalVersionView, TimelineItem } from "../generated/api-types";
import { createHealthArchiveModel, createOwnerMedicalModel, type OwnerMedicalState, type ArchiveState } from "../platform/health-archive";
import { createMiniClient, type MiniPlatform } from "../platform/client";
import type { RequestOptions } from "../platform/wechat";

const petId = "9007199254741400"; const recordId = "9007199254741401"; const versionId = "9007199254741402";
const oldVersionId = "9007199254741403"; const fileId = "9007199254741404"; const oldFileId = "9007199254741405";
const body = (diagnosis: string, attachments: string[]): MedicalReadContent => ({ medicalRecord: { chiefComplaint: "医生整理的主诉", examination: "正式检查", diagnosis,
  treatment: "正式方案", medications: [{ name: "处方夹具", dosage: "按处方", frequency: "按处方", duration: "按处方" }], allergies: [], chronicConditions: [], followupAdvice: "复诊建议", followupAt: null }, attachmentIds: attachments });
const ok = (request: RequestOptions<unknown>, data: unknown) => request.success({ statusCode: 200,
  data: JSON.parse(JSON.stringify({ code: "OK", message: "成功", data, traceId: "archive-fixture" })) });
const fail = (request: RequestOptions<unknown>, status: number) => request.success({ statusCode: status,
  data: { code: "MEDICAL_RECORD_NOT_FOUND", message: "病历不存在", data: null, traceId: "archive-fixture" } });
async function setup() {
  let refresh: string | undefined; let random = 0; let tickets = 0;
  const calls: RequestOptions<unknown>[] = []; const overrides = new Map<string, (request: RequestOptions<unknown>) => void>();
  const detail: MedicalRecordDetail = { record: { id: recordId, appointmentId: "9007199254741406", petId, doctorId: "9007199254741407", doctorName: "医生甲", status: "SUBMITTED", submittedAt: "2026-11-19T01:00:00Z", version: 2, revisionNo: 2 }, content: body("当前正式诊断夹具", [fileId]) };
  const versions: MedicalVersionView[] = [{ id: versionId, revisionNo: 2, doctorName: "医生甲", reason: "更正检查结果", createdAt: "2026-11-20T01:00:00Z", before: body("初版正式诊断夹具", [oldFileId]), after: detail.content, changedFields: ["diagnosis", "attachmentIds"] },
    { id: oldVersionId, revisionNo: 1, doctorName: "医生甲", reason: "首次提交", createdAt: "2026-11-19T01:00:00Z", before: null, after: body("初版正式诊断夹具", [oldFileId]), changedFields: ["chiefComplaint", "examination", "diagnosis", "treatment"] }];
  const events: TimelineItem[] = (["LOG", "MEDICAL", "AI", "APPOINTMENT"] as const).map(type => ({ type, id: recordId, occurredAt: "2026-11-20T01:00:00Z", summary: `${type}摘要` }));
  const platform: MiniPlatform = {
    request<T>(options: RequestOptions<T>) {
      const request = options as RequestOptions<unknown>; calls.push(request); const url = new URL(request.url); const path = url.pathname.replace("/api/v1", "");
      const custom = overrides.get(`${request.method} ${path}`); if (custom) { custom(request); return; }
      if (path === "/auth/user/login") { ok(request, { accessToken: "archive-access", refreshToken: "archive-refresh", expiresIn: 900, sessionId: "1", user: { id: "2", roles: ["USER"] } }); return; }
      if (path === `/pets/${petId}`) { ok(request, { id: petId, name: "归档小猫", status: "ARCHIVED" }); return; }
      if (path.endsWith("/timeline")) {
        const filtered = events.filter(item => !url.searchParams.has("type") || item.type === url.searchParams.get("type"));
        const cursor = url.searchParams.get("cursor"); ok(request, { items: cursor ? filtered.slice(2) : filtered.slice(0, 2), nextCursor: cursor || filtered.length <= 2 ? null : "opaque-first-page" }); return;
      }
      if (path === `/pets/${petId}/medical-records`) { ok(request, { items: [detail.record], page: 1, pageSize: 20, total: "1" }); return; }
      if (path === `/medical-records/${recordId}`) { ok(request, detail); return; }
      if (path.endsWith("/versions")) { const page = Number(url.searchParams.get("page") ?? 1); ok(request, { items: versions.slice((page - 1) * 20, page * 20), page, pageSize: 20, total: String(versions.length) }); return; }
      if (path.endsWith("/download-ticket")) { tickets++; ok(request, { url: `https://private.example/snapshot-${tickets}`, expiresAt: "2099-01-01T00:00:00Z" }); return; }
      if (path.startsWith("/files/")) { ok(request, { id: path.split("/")[2], originalName: "检查报告.pdf", mimeType: "application/pdf", sizeBytes: "1024", purpose: "MEDICAL", status: "READY" }); return; }
      throw new Error(`Unhandled archive fixture ${path}`);
    }, uploadFile() { throw new Error("Readonly archive must not upload"); }, readRefreshToken: () => refresh,
    saveRefreshToken: value => { refresh = value; }, removeRefreshToken: () => { refresh = undefined; }, randomBytes: async () => new Uint8Array(16).fill(++random).buffer,
  };
  const api = createMiniClient(platform, "https://pet.example/api/v1"); await api.login({ username: "owner", password: "fixture-password" });
  const preview = vi.fn(); return { api, calls, overrides, detail, versions, events, preview,
    archive: createHealthArchiveModel(api, petId, vi.fn()), medical: createOwnerMedicalModel(api, petId, recordId, vi.fn(), preview) };
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("M15-10 正式病历与健康时间线", () => {
  it("归档宠物可读正式病历和四类时间线，同ID不同类型不去重丢失，原样续传游标", async () => {
    const h = await setup(); expect(await h.archive.load()).toBe(true); expect(h.archive.state.archived).toBe(true);
    expect(h.archive.state.timeline).toHaveLength(2); expect(await h.archive.moreTimeline()).toBe(true);
    expect(h.archive.state.timeline).toHaveLength(4); expect(new Set(h.archive.state.timeline.map(item => item.key)).size).toBe(4);
    expect(h.archive.state.timeline[0].time).toBe("2026-11-20 09:00"); expect(h.archive.state.cursor).toBeNull();
    expect(h.calls.some(request => new URL(request.url).searchParams.get("cursor") === "opaque-first-page")).toBe(true);
    expect(await h.archive.moreTimeline()).toBe(false); expect(h.calls.every(request => !request.url.includes("/staff/"))).toBe(true);
  });

  it("切换时间线类型重置游标；游标不推进明确报错，不重复追加", async () => {
    const h = await setup(); await h.archive.load(); await h.archive.filter("AI"); expect(h.archive.state.timeline.map(item => item.type)).toEqual(["AI"]);
    const request = h.calls[h.calls.length - 1]; expect(new URL(request.url).searchParams.has("cursor")).toBe(false);
    await h.archive.filter("ALL"); h.overrides.set(`GET /pets/${petId}/timeline`, request => ok(request, { items: h.events, nextCursor: "opaque-first-page" }));
    expect(await h.archive.moreTimeline()).toBe(false); expect(h.archive.state.error).toContain("未推进"); expect(h.archive.state.timeline).toHaveLength(2);
  });

  it("正式列表中草稿或错误宠物数据不能发布；404清已有档案", async () => {
    const h = await setup(); h.detail.record.status = "DRAFT";
    expect(await h.archive.load()).toBe(false); expect(h.archive.state.records).toEqual([]);
    h.detail.record.status = "SUBMITTED"; await h.archive.load(); h.overrides.set(`GET /pets/${petId}`, request => fail(request, 404));
    expect(await h.archive.load()).toBe(false); expect(h.archive.state.records).toEqual([]); expect(h.archive.state.timeline).toEqual([]);
  });

  it("病历必须已提交且属于路由宠物，草稿诊断不进入状态也不读取修订", async () => {
    const h = await setup(); h.detail.record.status = "DRAFT"; expect(await h.medical.load()).toBe(false);
    expect(h.medical.state.content).toBeNull(); expect(h.calls.some(request => request.url.endsWith("/versions"))).toBe(false);
    h.detail.record.status = "SUBMITTED"; h.detail.record.petId = "9007199254741999";
    expect(await h.medical.load()).toBe(false); expect(h.medical.state.content).toBeNull();
  });

  it("历史修订只读快照和原因，当前/历史附件各用实际MEDICAL_VERSION ID，不能用recordId", async () => {
    const h = await setup(); await h.medical.load(); expect(h.medical.state.content?.medicalRecord.diagnosis).toBe("当前正式诊断夹具");
    expect(await h.medical.preview(fileId)).toBe(true); h.medical.selectVersion(oldVersionId);
    expect(h.medical.state.content?.medicalRecord.diagnosis).toBe("初版正式诊断夹具"); expect(await h.medical.preview(oldFileId)).toBe(true);
    const tickets = h.calls.filter(request => request.url.endsWith("/download-ticket"));
    expect(tickets.map(request => request.data)).toEqual([{ businessType: "MEDICAL_VERSION", businessId: versionId }, { businessType: "MEDICAL_VERSION", businessId: oldVersionId }]);
    expect(await h.medical.preview(fileId)).toBe(false); expect(h.medical.state.versions[0].reason).toBe("更正检查结果");
    expect(JSON.stringify(h.medical.state)).not.toContain("private.example");
    expect(h.calls.filter(request => request.method !== "GET" && !request.url.includes("/auth/")).every(request => request.url.endsWith("/download-ticket"))).toBe(true);
  });

  it("票据过期自动另取一次，每次预览用新key且不缓存签名URL", async () => {
    const h = await setup(); await h.medical.load(); let count = 0;
    h.overrides.set(`POST /files/${fileId}/download-ticket`, request => { count++; ok(request, { url: "https://private.example/renewed", expiresAt: count === 1 ? "2000-01-01T00:00:00Z" : "2099-01-01T00:00:00Z" }); });
    expect(await h.medical.preview(fileId)).toBe(true); expect(count).toBe(2); expect(await h.medical.preview(fileId)).toBe(true); expect(count).toBe(3);
    const tickets = h.calls.filter(request => request.url.endsWith("/download-ticket")); expect(new Set(tickets.map(request => request.header?.["Idempotency-Key"])).size).toBe(3);
    expect(h.preview).toHaveBeenCalledTimes(2); expect(JSON.stringify(h.medical.state)).not.toContain("https://");
  });

  it("当前内容与同版快照不一致时禁用附件，可选正式历史快照后按版本预览", async () => {
    const h = await setup(); h.versions[0] = { ...h.versions[0], after: body("尚不同步的另一次读取", [fileId]) };
    await h.medical.load(); expect(h.medical.state.selectedVersionId).toBe(""); expect(await h.medical.preview(fileId)).toBe(false);
    h.medical.selectVersion(versionId); expect(await h.medical.preview(fileId)).toBe(true);
  });

  it("修订分页仅发送轻量列表到页面，完整before/after存于私有快照", async () => {
    const h = await setup(); for (let n = 3; n <= 23; n++) h.versions.push({ ...h.versions[1], id: String(n), revisionNo: n });
    await h.medical.load(); expect(h.medical.state.versions).toHaveLength(20); await h.medical.more(); expect(h.medical.state.versions).toHaveLength(23);
    expect(h.medical.state.more).toBe(false); expect(h.medical.state.versions.every(item => !("before" in item) && !("after" in item))).toBe(true);
    h.medical.selectVersion("23"); expect(h.medical.state.snapshotLabel).toContain("第23版");
  });

  it("隐藏/换账号使迟到票据失效，并清理病历、修订与档案", async () => {
    const h = await setup(); await h.archive.load(); await h.medical.load(); let delayed: RequestOptions<unknown> | undefined;
    h.overrides.set(`POST /files/${fileId}/download-ticket`, request => { delayed = request; });
    const loading = h.medical.preview(fileId); await vi.waitFor(() => expect(delayed).toBeDefined()); h.medical.pause();
    ok(delayed!, { url: "https://private.example/late", expiresAt: "2099-01-01T00:00:00Z" }); expect(await loading).toBe(false); expect(h.preview).not.toHaveBeenCalled();
    h.api.forgetSession(); expect(h.medical.state.content).toBeNull(); expect(h.medical.state.versions).toEqual([]); expect(h.archive.state.records).toEqual([]);
  });

  it("原生档案Page能按事件类型打开实际页面并保留字符串大ID", async () => {
    const h = await setup(); const navigate = vi.fn();
    type Driver = { data: ArchiveState; model: ReturnType<typeof createHealthArchiveModel> | null; setData(patch: object): void;
      onLoad(query: Record<string, string>): void; onShow(): void; onHide(): void; onUnload(): void; openEvent(event: unknown): void };
    let page: Driver | undefined; vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = patch => Object.assign(page!.data, patch); });
    vi.stubGlobal("getApp", () => ({ api: h.api })); vi.stubGlobal("wx", { navigateTo: navigate });
    await import("../pages/health-archive/index"); page!.onLoad({ petId }); page!.onShow(); await vi.waitFor(() => expect(page!.data.timeline).toHaveLength(2));
    page!.openEvent({ currentTarget: { dataset: { key: `MEDICAL:${recordId}` } } }); expect(navigate).toHaveBeenCalledWith({ url: `/pages/health-archive/record?petId=${petId}&recordId=${recordId}` });
    page!.onHide(); page!.onUnload(); expect(page!.model).toBeNull();
  });

  it("原生病历Page只读诊断，PDF签名失败后可重新取票；换账号后下载不得打开文档", async () => {
    const h = await setup(); let download: { success(result: { statusCode: number; tempFilePath: string }): void } | undefined;
    const open = vi.fn(); const downloadFile = vi.fn((options: typeof download) => { download = options; });
    type Driver = { data: OwnerMedicalState & { fields: Array<{ key: string; value: string }> }; model: ReturnType<typeof createOwnerMedicalModel> | null;
      setData(patch: object): void; onLoad(query: Record<string, string>): void; onShow(): void; onUnload(): void; preview(event: unknown): void };
    let page: Driver | undefined; vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = patch => Object.assign(page!.data, patch); });
    vi.stubGlobal("getApp", () => ({ api: h.api })); vi.stubGlobal("wx", { downloadFile, openDocument: open });
    await import("../pages/health-archive/record"); page!.onLoad({ petId, recordId }); page!.onShow();
    await vi.waitFor(() => expect(page!.data.content).not.toBeNull()); expect(page!.data.fields.find(row => row.key === "diagnosis")?.value).toBe("当前正式诊断夹具");
    page!.preview({ currentTarget: { dataset: { id: fileId } } }); await vi.waitFor(() => expect(download).toBeDefined());
    download!.success({ statusCode: 403, tempFilePath: "unused.pdf" }); expect(page!.data.error).toContain("重新取票");
    download = undefined; page!.preview({ currentTarget: { dataset: { id: fileId } } }); await vi.waitFor(() => expect(download).toBeDefined());
    h.api.forgetSession(); download!.success({ statusCode: 200, tempFilePath: "should-not-open.pdf" }); expect(open).not.toHaveBeenCalled(); page!.onUnload();
  });
});
