import { describe, expect, it, vi } from "vitest";
import type { HealthLogView } from "../generated/api-types";
import { createMiniClient, type MiniPlatform } from "../platform/client";
import { createHealthLogEditorModel, createHealthLogListModel, emptyLogForm, healthLogInput } from "../platform/health-logs";
import { shanghaiFields, shanghaiInstant } from "../platform/datetime";
import type { RequestOptions } from "../platform/wechat";

const petId = "9007199254740997";
const logId = "9007199254740998";
const oldFile = "9007199254740999";
const newFile = "9007199254741000";
const initial = (): HealthLogView => ({ id: logId, petId, observedAt: "2026-11-19T13:15:27.123Z", weightKg: 4.2,
  dietNote: "饮食自述", stoolNote: null, activityNote: null, symptomNote: null, attachmentIds: [oldFile], sourceType: "OWNER_REPORTED", version: 2,
  createdAt: "2026-11-19T13:20:00Z", updatedAt: "2026-11-19T13:20:00Z" });
const ok = (request: RequestOptions<unknown>, data: unknown) => request.success({ statusCode: 200,
  data: { code: "OK", message: "成功", data, traceId: "log-test" } });
const conflict = (request: RequestOptions<unknown>) => request.success({ statusCode: 409,
  data: { code: "VERSION_CONFLICT", message: "版本冲突", data: null, traceId: "log-test" } });
function setup() {
  let token: string | undefined;
  let key = 0;
  let archived = false;
  let failUpload = false;
  let current = initial();
  const calls: RequestOptions<unknown>[] = [];
  const overrides = new Map<string, (request: RequestOptions<unknown>) => void>();
  const uploads: Array<{ formData: Record<string, string> }> = [];
  const platform: MiniPlatform = {
    request<T>(options: RequestOptions<T>) {
      const request = options as RequestOptions<unknown>; calls.push(request);
      const path = new URL(request.url).pathname.replace("/api/v1", "");
      const override = overrides.get(`${request.method} ${path}`); if (override) { override(request); return; }
      if (path === "/auth/user/login") { ok(request, { accessToken: "log-access", refreshToken: "log-refresh", expiresIn: 900,
        sessionId: "1", user: { id: "2", username: "owner", displayName: "主人", roles: ["USER"] } }); return; }
      if (path === `/pets/${petId}`) { ok(request, { id: petId, name: "小猫", status: archived ? "ARCHIVED" : "ACTIVE" }); return; }
      if (path === `/pets/${petId}/health-logs` && request.method === "GET") { ok(request, { items: [current], page: 1, pageSize: 20, total: "1" }); return; }
      if (path === `/pets/${petId}/health-logs/${logId}` && request.method === "GET") { ok(request, current); return; }
      if (path.startsWith(`/pets/${petId}/health-logs`)) {
        const body = request.data as Partial<HealthLogView>;
        if (path.endsWith(logId) && body.version !== current.version) { conflict(request); return; }
        current = { ...current, ...body, weightKg: body.weightKg ?? null, dietNote: body.dietNote || null,
          stoolNote: body.stoolNote || null, activityNote: body.activityNote || null, symptomNote: body.symptomNote || null,
          version: path.endsWith(logId) ? current.version + 1 : 0 };
        ok(request, current); return;
      }
      if (path === `/files/${oldFile}` || path === `/files/${newFile}`) { ok(request, { id: path.split("/")[2], mimeType: "application/pdf", originalName: "检查报告.pdf", sizeBytes: "32", status: "READY", purpose: "HEALTH_LOG" }); return; }
      if (path.endsWith("/download-ticket")) { ok(request, { url: "https://files.pet.example/report.pdf", expiresAt: new Date(Date.now() + 60000).toISOString() }); return; }
      throw new Error(`Unhandled health fixture ${path}`);
    },
    uploadFile(options) {
      uploads.push(options);
      if (failUpload) options.fail({ errMsg: "fixture failed upload" });
      else options.success({ statusCode: 200, data: JSON.stringify({ code: "OK", data: {
        id: newFile, originalName: "新报告.pdf", mimeType: "application/pdf", sizeBytes: "32", purpose: "HEALTH_LOG", status: "READY",
      } }) });
      return { abort: vi.fn() };
    },
    readRefreshToken: () => token, saveRefreshToken: value => { token = value; }, removeRefreshToken: () => { token = undefined; },
    randomBytes: async () => new Uint8Array(16).fill(++key).buffer,
  };
  const api = createMiniClient(platform, "https://pet.example/api/v1");
  const preview = vi.fn();
  const editor = createHealthLogEditorModel(api, petId, logId, vi.fn(), preview);
  const list = createHealthLogListModel(api, petId, vi.fn());
  return { api, editor, list, calls, uploads, overrides, preview,
    login: () => api.login({ username: "owner", password: "fixture-password" }),
    archive: () => { archived = true; }, failUpload: () => { failUpload = true; },
    current: () => current, changeServer: (patch: Partial<HealthLogView>) => { current = { ...current, ...patch }; },
  };
}

describe("M15-04 主人健康日志", () => {
  it("空日志或仅附件不能提交，体重精度及时间严格校验", () => {
    const blank = { ...emptyLogForm(), date: "2026-11-19", time: "21:15" };
    expect(() => healthLogInput(blank, [oldFile])).toThrow("空日志");
    for (const weight of ["0", "-1", "1.234", "10000", "1e2"]) expect(() => healthLogInput({ ...blank, weight }, [])).toThrow("体重");
    expect(() => healthLogInput({ ...blank, weight: "4.2", date: "2025-02-29" }, [])).toThrow("观察时间");
    expect(() => healthLogInput({ ...blank, weight: "4.2", time: "24:00" }, [])).toThrow("观察时间");
    expect(() => healthLogInput({ ...blank, weight: "4.2" }, [oldFile, oldFile])).toThrow("附件");
  });

  it("上海时间独立于系统时区，未改观察分钟时保留原秒和毫秒", () => {
    expect(shanghaiInstant("2026-11-19", "21:15")).toBe("2026-11-19T13:15:00.000Z");
    expect(shanghaiFields("2026-11-19T23:30:00Z")).toEqual({ date: "2026-11-20", time: "07:30" });
    const original = initial();
    const body = healthLogInput({ ...emptyLogForm(), date: "2026-11-19", time: "21:15", weight: "4.8" }, [], original);
    expect(body.observedAt).toBe(original.observedAt);
    expect(body).not.toHaveProperty("sourceType");
    expect(body).not.toHaveProperty("petId");
  });

  it("详情保存明确version及整组附件，自述与来源不能注入临床诊断", async () => {
    const h = setup(); await h.login(); await h.editor.load();
    h.editor.edit({ weight: "4.8", symptomNote: "主人发现食欲变化", diagnosis: "禁止字段" } as Parameters<typeof h.editor.edit>[0]);
    expect(await h.editor.save()).toBe(true);
    const write = h.calls.find(request => request.url.endsWith(logId) && request.method === "POST");
    expect(write?.data).toMatchObject({ version: 2, weightKg: 4.8, attachmentIds: [oldFile], observedAt: initial().observedAt });
    expect(write?.data).not.toHaveProperty("diagnosis"); expect(write?.data).not.toHaveProperty("sourceType");
    expect(write?.header?.["X-HTTP-Method-Override"]).toBe("PATCH");
    expect(h.editor.state.log?.sourceType).toBe("OWNER_REPORTED");
    expect(h.editor.state.log?.version).toBe(3);
  });

  it("版本冲突保留自述和附件，禁止无声重试或覆盖", async () => {
    const h = setup(); await h.login(); await h.editor.load(); h.editor.edit({ dietNote: "本地编辑" });
    h.changeServer({ dietNote: "另一设备更新", version: 3 });
    expect(await h.editor.save()).toBe(false);
    expect(h.editor.state.stale).toBe(true); expect(h.editor.state.form.dietNote).toBe("本地编辑");
    expect(h.editor.state.attachments.map(file => file.id)).toEqual([oldFile]);
    expect(await h.editor.save()).toBe(false);
    expect(h.calls.filter(request => request.url.endsWith(logId) && request.method === "POST")).toHaveLength(1);
    await h.editor.load(); expect(h.editor.state.form.dietNote).toBe("另一设备更新");
  });

  it("创建重试复用同key，成功后继续编辑同一日志", async () => {
    const h = setup(); await h.login();
    const model = createHealthLogEditorModel(h.api, petId, undefined, vi.fn()); await model.load(); model.edit({ weight: "4.2" });
    const endpoint = `/pets/${petId}/health-logs`;
    h.overrides.set(`POST ${endpoint}`, request => request.fail({ errMsg: "fixture uncertain" }));
    expect(await model.save()).toBe(false); h.overrides.delete(`POST ${endpoint}`);
    expect(await model.save()).toBe(true);
    const creates = h.calls.filter(request => request.url.endsWith(endpoint) && request.method === "POST");
    expect(creates).toHaveLength(2); expect(creates[0].header?.["Idempotency-Key"]).toBe(creates[1].header?.["Idempotency-Key"]);
    model.edit({ weight: "4.3" }); expect(await model.save()).toBe(true);
    expect(h.calls.filter(request => request.url.endsWith(endpoint) && request.method === "POST")).toHaveLength(2);
  });

  it("附件替换只提交新的整组ID，不调用删除旧文件或临床资源接口", async () => {
    const h = setup(); await h.login(); await h.editor.load();
    expect(await h.editor.upload("wxfile://report.pdf")).toBe(true);
    expect(h.uploads[0].formData).toEqual({ purpose: "HEALTH_LOG" });
    h.editor.removeAttachment(oldFile);
    expect(await h.editor.save()).toBe(true);
    expect(h.current().attachmentIds).toEqual([newFile]);
    expect(h.calls.some(request => request.url.includes("/discard") || request.url.includes("medical"))).toBe(false);
    await h.editor.preview(newFile);
    expect(h.calls.find(request => request.url.endsWith("/download-ticket"))?.data).toEqual({ businessType: "HEALTH_LOG", businessId: logId });
    expect(h.preview).toHaveBeenCalledWith(expect.objectContaining({ mimeType: "application/pdf" }), "https://files.pet.example/report.pdf");
  });

  it("失败上传不算成功，放弃前不能保存，也不丢原附件", async () => {
    const h = setup(); await h.login(); await h.editor.load(); h.failUpload();
    expect(await h.editor.upload("wxfile://report.pdf")).toBe(false);
    expect(h.editor.state.filePending).toBe(true); expect(h.editor.state.attachments.map(file => file.id)).toEqual([oldFile]);
    expect(await h.editor.save()).toBe(false);
    expect(h.calls.some(request => request.url.endsWith(logId) && request.method === "POST")).toBe(false);
    h.editor.discardPendingFile(); expect(await h.editor.save()).toBe(true);
  });

  it("归档宠物只读但仍可预览历史附件", async () => {
    const h = setup(); await h.login(); h.archive(); await h.editor.load();
    const before = h.editor.state.form.dietNote;
    h.editor.edit({ dietNote: "不能修改" }); h.editor.removeAttachment(oldFile);
    expect(h.editor.state.form.dietNote).toBe(before); expect(h.editor.state.attachments).toHaveLength(1);
    expect(await h.editor.save()).toBe(false); expect(await h.editor.upload("wxfile://image.png")).toBe(false);
    expect(await h.editor.preview(oldFile)).toBe(true);
    expect(h.calls.some(request => request.url.endsWith(logId) && request.method === "POST")).toBe(false);
  });

  it("列表只显示短摘要，返回刷新不受旧请求影响，轮询无写key", async () => {
    const h = setup(); await h.login(); h.changeServer({ dietNote: "饮".repeat(10000), stoolNote: "便".repeat(10000) });
    await h.list.load(true); expect(h.list.state.items[0].summary.length).toBeLessThan(210);
    let delayed: RequestOptions<unknown> | undefined;
    const endpoint = `/pets/${petId}/health-logs`;
    h.overrides.set(`GET ${endpoint}`, request => { delayed = request; });
    const first = h.list.load(true); h.list.pause(); h.overrides.delete(`GET ${endpoint}`);
    h.changeServer({ dietNote: "新观察", stoolNote: null }); await h.list.load(true);
    ok(delayed!, { items: [initial()], page: 1, pageSize: 20, total: 1 });
    expect(await first).toBe(false); expect(h.list.state.items[0].summary).toBe("新观察");
    expect(h.calls.filter(request => request.method === "GET").every(request => !("Idempotency-Key" in request.header!))).toBe(true);
    h.api.forgetSession(); expect(h.list.state.items).toEqual([]); expect(h.editor.state.attachments).toEqual([]);
  });

  it("详情Page拦截诊断字段，PDF只有下载200才交原生文档预览", async () => {
    const h = setup(); await h.login();
    type Driver = { data: { log: HealthLogView | null }; model: ReturnType<typeof createHealthLogEditorModel> | null;
      setData(patch: object): void; onLoad(query: Record<string, string>): void; onUnload(): void;
      input(event: unknown): void; openFile(file: { mimeType: string }, url: string): void };
    let page: Driver | undefined;
    const openDocument = vi.fn();
    let status = 200;
    const downloadFile = vi.fn((options: { success(result: { statusCode: number; tempFilePath: string }): void }) => options.success({ statusCode: status, tempFilePath: "wxfile://downloaded.pdf" }));
    vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = patch => Object.assign(page!.data, patch); });
    vi.stubGlobal("getApp", () => ({ api: h.api })); vi.stubGlobal("wx", { downloadFile, openDocument });
    try {
      await import("../pages/health-logs/detail"); page!.onLoad({ petId, logId });
      await vi.waitFor(() => expect(page!.data.log?.id).toBe(logId));
      page!.input({ currentTarget: { dataset: { field: "diagnosis" } }, detail: { value: "禁止写入" } });
      expect(page!.model!.state.form).not.toHaveProperty("diagnosis");
      page!.openFile({ mimeType: "application/pdf" }, "https://files.pet.example/report.pdf");
      expect(openDocument).toHaveBeenCalledWith(expect.objectContaining({ fileType: "pdf", filePath: "wxfile://downloaded.pdf" }));
      status = 403; page!.openFile({ mimeType: "application/pdf" }, "https://files.pet.example/expired.pdf");
      expect(openDocument).toHaveBeenCalledOnce(); page!.onUnload();
    } finally { vi.unstubAllGlobals(); }
  });
});
