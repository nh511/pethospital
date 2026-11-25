import { describe, expect, it, vi } from "vitest";
import type { PetDetail, PetInput } from "../generated/api-types";
import { createMiniClient, type MiniPlatform, type UploadRequest } from "../platform/client";
import { createPetEditorModel, createPetListModel, emptyPetForm, petInput, type PetListState } from "../platform/pets";
import type { RequestOptions } from "../platform/wechat";

const id = "9007199254740997";
const photoId = "9007199254740998";
const fixture = (petId = id): PetDetail => ({ id: petId, name: "小猫", speciesCode: "CAT", sex: "UNKNOWN", neutered: "UNKNOWN",
  breed: "英短", birthDate: "2023-02-03", avatarFileId: null, status: "ACTIVE", version: 2,
  createdAt: "2026-11-01T01:00:00Z", updatedAt: "2026-11-01T01:00:00Z", ownerReported: { healthNotes: "主人观察" },
  clinicalSummary: { latestWeight: { weightKg: 4.2, observedAt: "2026-11-01T01:00:00Z", sourceType: "HEALTH_LOG" },
    submittedHistory: { allergies: ["医生过敏记录"], chronicConditions: ["医生慢性病记录"], medications: [],
      sourceAt: "2026-11-01T01:00:00Z", recordId: "9007199254740999", revisionNo: 1 } } });
const ok = (request: RequestOptions<unknown>, data: unknown) => request.success({ statusCode: 200,
  data: { code: "OK", message: "成功", data, traceId: "pet-test" } });
const failure = (request: RequestOptions<unknown>, code: string, status = 409, data: unknown = null) =>
  request.success({ statusCode: status, data: { code, message: code === "PET_ARCHIVE_BLOCKED" ? "宠物仍有未终结预约或处理中问诊" : "请求未完成", data, traceId: "pet-test" } });
function setup() {
  let refresh: string | undefined;
  let counter = 0;
  let blocked = false;
  let uploadFails = false;
  const pets = new Map<string, PetDetail>([[id, fixture()]]);
  const calls: RequestOptions<unknown>[] = [];
  const uploads: UploadRequest[] = [];
  const overrides = new Map<string, (request: RequestOptions<unknown>) => void>();
  const platform: MiniPlatform = {
    request<T>(options: RequestOptions<T>) {
      const request = options as RequestOptions<unknown>; calls.push(request);
      const url = new URL(request.url); const path = url.pathname.replace("/api/v1", "");
      const override = overrides.get(`${request.method} ${path}`);
      if (override) { override(request); return; }
      if (path === "/auth/user/login") { ok(request, { accessToken: "pet-access", refreshToken: "pet-refresh", expiresIn: 900,
        sessionId: "1", user: { id: "2", username: "owner", displayName: "主人", roles: ["USER"] } }); return; }
      if (path === "/pets" && request.method === "GET") {
        const page = Number(url.searchParams.get("page") ?? 1);
        const status = url.searchParams.get("status");
        const all = [...pets.values()].filter(pet => !status || pet.status === status);
        ok(request, { items: all.slice((page - 1) * 20, page * 20), page, pageSize: 20, total: String(all.length) }); return;
      }
      if (path === "/pets") {
        const input = request.data as PetInput;
        const created = { ...fixture("42"), ...input, version: 0, ownerReported: { healthNotes: input.ownerHealthNotes ?? null } };
        pets.set(created.id, created); ok(request, created); return;
      }
      const match = path.match(/^\/pets\/([0-9]+)(\/archive)?$/);
      if (match) {
        const pet = pets.get(match[1]);
        if (!pet) { failure(request, "NOT_FOUND", 404); return; }
        if (request.method === "GET") { ok(request, pet); return; }
        const input = request.data as PetInput & { version: number };
        if (input.version !== pet.version) { failure(request, "VERSION_CONFLICT"); return; }
        if (match[2] && blocked) { failure(request, "PET_ARCHIVE_BLOCKED", 409, { pendingAppointmentCount: "2", processingMessageCount: 1 }); return; }
        const updated: PetDetail = match[2] ? { ...pet, status: "ARCHIVED", version: pet.version + 1 }
          : { ...pet, ...input, avatarFileId: input.avatarFileId ?? null, ownerReported: { healthNotes: input.ownerHealthNotes ?? null }, version: pet.version + 1 };
        pets.set(pet.id, updated); ok(request, match[2] ? { petId: pet.id, status: "ARCHIVED", version: updated.version } : updated); return;
      }
      if (path.endsWith("/download-ticket")) { ok(request, { url: "https://files.pet.example/private-photo", expiresAt: new Date(Date.now() + 60000).toISOString() }); return; }
      throw new Error(`Unhandled pet fixture ${path}`);
    },
    uploadFile(options) {
      uploads.push(options);
      if (uploadFails) options.fail({ errMsg: "fixture upload failed" });
      else options.success({ statusCode: 200, data: JSON.stringify({ code: "OK", data: {
        id: photoId, status: "READY", originalName: "pet.png", purpose: "PET", mimeType: "image/png", sizeBytes: "32",
      } }) });
      return { abort: vi.fn() };
    },
    readRefreshToken: () => refresh,
    saveRefreshToken: value => { refresh = value; }, removeRefreshToken: () => { refresh = undefined; },
    randomBytes: async () => new Uint8Array(16).fill(++counter).buffer,
  };
  const api = createMiniClient(platform, "https://pet.example/api/v1");
  const preview = vi.fn();
  const editor = createPetEditorModel(api, id, vi.fn(), preview);
  const list = createPetListModel(api, vi.fn());
  return { api, editor, list, pets, calls, uploads, overrides, preview,
    block: (value: boolean) => { blocked = value; }, failUpload: () => { uploadFails = true; },
    login: () => api.login({ username: "owner", password: "fixture-password" }),
  };
}

describe("M15-03 宠物资料", () => {
  it("明确白名单，不把诊断、归属和版本当作主人创建字段", () => {
    const form = { ...emptyPetForm(), name: " 小猫 ", ownerUserId: "other", diagnosis: "注入", clinicalSummary: { secret: true }, version: 999 };
    expect(petInput(form)).toEqual({ name: "小猫", speciesCode: "CAT", breed: "", sex: "UNKNOWN", neutered: "UNKNOWN", ownerHealthNotes: "" });
    expect(() => petInput({ ...form, birthDate: "2025-02-29" })).toThrow("生日");
    expect(() => petInput({ ...form, birthDate: "2099-01-01" })).toThrow("生日");
    expect(petInput({ ...form, birthDate: "2024-02-29" }).birthDate).toBe("2024-02-29");
  });

  it("详情保留字符串大ID，主人自述与已提交临床摘要分开，保存不带临床字段", async () => {
    const h = setup(); await h.login(); await h.editor.load();
    expect(h.editor.state.pet?.clinicalSummary.submittedHistory?.allergies).toEqual(["医生过敏记录"]);
    expect(h.editor.state.form.ownerHealthNotes).toBe("主人观察");
    h.editor.edit({ name: "新名", ownerHealthNotes: "新观察" });
    expect(await h.editor.save()).toBe(true);
    const request = h.calls.find(item => item.url.endsWith(`/pets/${id}`) && item.method === "POST");
    expect(request?.data).toMatchObject({ name: "新名", version: 2, ownerHealthNotes: "新观察" });
    expect(JSON.stringify(request?.data)).not.toContain("医生");
    expect(request?.data).not.toHaveProperty("clinicalSummary");
    expect(h.editor.state.pet?.version).toBe(3);
    expect(h.editor.state.pet?.id).toBe(id);
  });

  it("版本冲突不覆盖用户输入或重试写入，明确重新加载", async () => {
    const h = setup(); await h.login(); await h.editor.load();
    h.editor.edit({ name: "本地修改" }); h.pets.set(id, { ...fixture(), name: "医生之外的主人新修改", version: 3 });
    expect(await h.editor.save()).toBe(false);
    expect(h.editor.state.stale).toBe(true); expect(h.editor.state.form.name).toBe("本地修改");
    expect(await h.editor.save()).toBe(false);
    expect(h.calls.filter(item => item.url.endsWith(`/pets/${id}`) && item.method === "POST")).toHaveLength(1);
    expect(await h.editor.load()).toBe(true);
    expect(h.editor.state.form.name).toBe("医生之外的主人新修改"); expect(h.editor.state.stale).toBe(false);
  });

  it("创建网络不明确时重试同key，成功后读取新详情而不重复创建", async () => {
    const h = setup(); await h.login();
    const model = createPetEditorModel(h.api, undefined, vi.fn()); model.edit({ name: "新宠物" });
    h.overrides.set("POST /pets", request => request.fail({ errMsg: "fixture uncertain result" }));
    expect(await model.save()).toBe(false);
    h.overrides.delete("POST /pets");
    expect(await model.save()).toBe(true);
    const creates = h.calls.filter(item => item.url.endsWith("/pets") && item.method === "POST");
    expect(creates).toHaveLength(2);
    expect(creates[0].header?.["Idempotency-Key"]).toBe(creates[1].header?.["Idempotency-Key"]);
    expect(model.state.pet?.id).toBe("42");
    model.edit({ name: "再修改" }); expect(await model.save()).toBe(true);
    expect(h.calls.filter(item => item.url.endsWith("/pets") && item.method === "POST")).toHaveLength(2);
  });

  it("创建已成功但详情读取失败时禁写，重新加载恢复，不重复创建", async () => {
    const h = setup(); await h.login();
    const model = createPetEditorModel(h.api, undefined, vi.fn()); model.edit({ name: "新宠物" });
    h.overrides.set("GET /pets/42", request => request.fail({ errMsg: "fixture read failure" }));
    expect(await model.save()).toBe(false); expect(model.state.stale).toBe(true);
    expect(await model.save()).toBe(false);
    h.overrides.delete("GET /pets/42"); await model.load();
    expect(model.state.pet?.id).toBe("42"); expect(model.state.stale).toBe(false);
    expect(h.calls.filter(item => item.url.endsWith("/pets") && item.method === "POST")).toHaveLength(1);
  });

  it("图片失败不能保存，放弃后才恢复；READY图片保存时绑定", async () => {
    const h = setup(); await h.login(); await h.editor.load(); h.failUpload();
    expect(await h.editor.uploadPhoto("wxfile://pet.png")).toBe(false);
    expect(h.editor.state.avatarPending).toBe(true); expect(await h.editor.save()).toBe(false);
    expect(h.calls.filter(item => item.url.endsWith(`/pets/${id}`) && item.method === "POST")).toHaveLength(0);
    h.editor.resetPhoto(); expect(h.editor.state.avatarPending).toBe(false);
    expect(await h.editor.save()).toBe(true);
    const good = setup(); await good.login(); await good.editor.load();
    expect(await good.editor.uploadPhoto("wxfile://pet.png")).toBe(true);
    expect(good.uploads[0].formData).toEqual({ purpose: "PET" });
    expect(good.editor.state.pet?.avatarFileId).toBeNull();
    expect(await good.editor.previewPhoto()).toBe(true);
    expect(good.calls.find(item => item.url.endsWith("/download-ticket"))?.data).toEqual({});
    expect(await good.editor.save()).toBe(true);
    expect(good.pets.get(id)?.avatarFileId).toBe(photoId);
    await good.editor.previewPhoto();
    const tickets = good.calls.filter(item => item.url.endsWith("/download-ticket"));
    expect(tickets[1].data).toEqual({ businessType: "PET", businessId: id });
    good.editor.removePhoto(); expect(await good.editor.save()).toBe(true);
    expect(good.pets.get(id)?.avatarFileId).toBeNull();
  });

  it("归档409显示预约与问诊数量，成功归档后所有主人编辑只读", async () => {
    const h = setup(); await h.login(); await h.editor.load(); h.block(true);
    expect(await h.editor.archive("不再饲养")).toBe(false);
    expect(h.editor.state.error).toContain("未终结预约：2"); expect(h.editor.state.error).toContain("处理中问诊：1");
    expect(h.pets.get(id)?.status).toBe("ACTIVE");
    h.block(false); expect(await h.editor.archive("不再饲养")).toBe(true);
    expect(h.editor.state.pet?.status).toBe("ARCHIVED");
    h.editor.edit({ name: "不应修改" }); expect(h.editor.state.form.name).toBe("小猫");
    expect(await h.editor.save()).toBe(false);
    expect(h.editor.state.pet?.clinicalSummary.submittedHistory?.recordId).toBe("9007199254740999");
  });

  it("列表按分类分页且不带幂等key，全部/已归档可以读取", async () => {
    const h = setup(); await h.login();
    for (let n = 1; n <= 20; n++) h.pets.set(String(n), fixture(String(n)));
    h.pets.set("80", { ...fixture("80"), status: "ARCHIVED" });
    expect(await h.list.load(true)).toBe(true); expect(h.list.state.items).toHaveLength(20); expect(h.list.state.hasMore).toBe(true);
    await h.list.load(false); expect(h.list.state.items).toHaveLength(21); expect(h.list.state.hasMore).toBe(false);
    await h.list.filter("ARCHIVED"); expect(h.list.state.items.map(pet => pet.id)).toEqual(["80"]);
    await h.list.filter("ALL"); expect(h.list.state.hasMore).toBe(true);
    expect(h.calls.filter(item => item.method === "GET").every(item => !("Idempotency-Key" in item.header!))).toBe(true);
  });

  it("离页暂停后的旧列表结果不覆盖返回后的刷新结果", async () => {
    const h = setup(); await h.login();
    let delayed: RequestOptions<unknown> | undefined;
    h.overrides.set("GET /pets", request => { delayed = request; });
    const first = h.list.load(true); h.list.pause();
    h.overrides.delete("GET /pets"); h.pets.set(id, { ...fixture(), name: "返回后新名字" });
    expect(await h.list.load(true)).toBe(true);
    ok(delayed!, { items: [fixture()], page: 1, pageSize: 20, total: 1 });
    expect(await first).toBe(false); expect(h.list.state.items[0].name).toBe("返回后新名字");
  });

  it("失效会话清除可见宠物与表单，跨主人404不假装空详情", async () => {
    const h = setup(); await h.login(); await h.editor.load(); await h.list.load(true);
    h.api.forgetSession(); expect(h.editor.state.pet).toBeNull(); expect(h.list.state.items).toEqual([]);
    expect(h.editor.state.form.name).toBe("");
    await h.login(); const other = createPetEditorModel(h.api, "123", vi.fn());
    expect(await other.load()).toBe(false); expect(other.state.pet).toBeNull(); expect(other.state.error).toBeTruthy();
  });

  it("显式退出或切换登录也清除缓存，避免返回旧页面显示前一账号资料", async () => {
    const h = setup(); await h.login(); await h.editor.load(); await h.list.load(true);
    await h.login();
    expect(h.editor.state.pet).toBeNull(); expect(h.editor.state.form.name).toBe(""); expect(h.list.state.items).toEqual([]);
    expect(h.editor.state.stale).toBe(true);
  });

  it("列表实际Page生命周期在返回时重新读取，并使用字符串ID导航", async () => {
    const h = setup(); await h.login();
    type Driver = { data: PetListState; model: ReturnType<typeof createPetListModel> | null;
      setData(patch: object): void; onLoad(): void; onShow(): void; onHide(): void; onUnload(): void; open(event: unknown): void };
    let page: Driver | undefined;
    const navigateTo = vi.fn();
    vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = patch => Object.assign(page!.data, patch); });
    vi.stubGlobal("getApp", () => ({ api: h.api })); vi.stubGlobal("wx", { navigateTo });
    try {
      await import("../pages/pets/list"); page!.onLoad(); page!.onShow();
      await vi.waitFor(() => expect(page!.data.items).toHaveLength(1));
      page!.onHide(); h.pets.set(id, { ...fixture(), name: "编辑返回" }); page!.onShow();
      await vi.waitFor(() => expect(page!.data.items[0].name).toBe("编辑返回"));
      page!.open({ currentTarget: { dataset: { id } } });
      expect(navigateTo).toHaveBeenCalledWith({ url: `/pages/pets/detail?petId=${id}` });
      page!.onUnload(); expect(page!.model).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });

  it("详情Page隔离临床展示与输入事件，取消归档不发请求", async () => {
    const h = setup(); await h.login();
    type Driver = { data: { pet: PetDetail | null; allergies: Array<{ key: string; text: string }> };
      model: ReturnType<typeof createPetEditorModel> | null; setData(patch: object): void;
      onLoad(query: Record<string, string>): void; onUnload(): void; input(event: unknown): void; archive(): void };
    let page: Driver | undefined;
    const modal = vi.fn((options: { success(result: { confirm: boolean }): void }) => options.success({ confirm: false }));
    vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = patch => Object.assign(page!.data, patch); });
    vi.stubGlobal("getApp", () => ({ api: h.api })); vi.stubGlobal("wx", { showModal: modal });
    try {
      await import("../pages/pets/detail"); page!.onLoad({ petId: id });
      await vi.waitFor(() => expect(page!.data.pet?.id).toBe(id));
      expect(page!.data.allergies).toEqual([{ key: "0", text: "医生过敏记录" }]);
      page!.input({ currentTarget: { dataset: { field: "diagnosis" } }, detail: { value: "伪造诊断" } });
      expect(page!.model!.state.form).not.toHaveProperty("diagnosis");
      page!.input({ currentTarget: { dataset: { field: "ownerHealthNotes" } }, detail: { value: "主人新观察" } });
      expect(page!.model!.state.form.ownerHealthNotes).toBe("主人新观察");
      page!.archive(); expect(modal).toHaveBeenCalledOnce();
      expect(h.calls.some(request => request.url.endsWith("/archive"))).toBe(false);
      page!.onUnload();
    } finally { vi.unstubAllGlobals(); }
  });
});
