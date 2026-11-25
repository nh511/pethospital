import { describe, expect, it, vi } from "vitest";
import type { TokenBundle } from "../generated/api-types";
import { createMiniClient, nativePlatform, type MiniPlatform, type UploadRequest } from "../platform/client";
import type { RequestOptions } from "../platform/wechat";

const bundle = (name = "old"): TokenBundle => ({
  accessToken: `${name}-access`, refreshToken: `${name}-refresh`, expiresIn: 900,
  sessionId: "9007199254740999", user: { id: "9007199254740998", username: "owner", displayName: "主人", roles: ["USER"] },
});
const envelope = (data: unknown) => ({ code: "OK", message: "成功", data, traceId: "test-trace" });
const success = (request: RequestOptions<unknown>, data: unknown) => request.success({ statusCode: 200, data: envelope(data) });
const unauthorized = (request: RequestOptions<unknown>) => request.success({
  statusCode: 401, data: { code: "UNAUTHENTICATED", message: "登录已过期", data: null, traceId: "expired-trace" },
});
const operation = { key: "same-business-operation-0001" };
const file = { id: "9007199254740997", status: "READY", purpose: "PET", originalName: "pet.png", mimeType: "image/png", sizeBytes: "12" };

function harness() {
  let stored: unknown;
  const requests: RequestOptions<unknown>[] = [];
  const uploads: UploadRequest[] = [];
  let handle = (request: RequestOptions<unknown>) => success(request, bundle());
  let handleUpload = (_request: UploadRequest) => {};
  const abort = vi.fn();
  let progress: ((event: { progress: number }) => void) | undefined;
  const randomBytes = vi.fn(async () => new Uint8Array(16).fill(13).buffer);
  const platform: MiniPlatform = {
    request<T>(options: RequestOptions<T>) {
      const request = options as RequestOptions<unknown>;
      requests.push(request);
      handle(request);
    },
    uploadFile(request) {
      uploads.push(request);
      handleUpload(request);
      return { abort, onProgressUpdate: listener => { progress = listener; } };
    },
    readRefreshToken: () => stored,
    saveRefreshToken: token => { stored = token; },
    removeRefreshToken: () => { stored = undefined; }, randomBytes,
  };
  const api = createMiniClient(platform, "https://pet.example/api/v1");
  return { api, requests, uploads, abort, randomBytes, platform,
    setHandler: (handler: typeof handle) => { handle = handler; },
    setUploadHandler: (handler: typeof handleUpload) => { handleUpload = handler; },
    progress: (value: number) => progress?.({ progress: value }),
    stored: () => stored, store: (value: unknown) => { stored = value; },
    login: () => api.login({ username: "owner", password: "local-fixture-password" }),
  };
}

describe("M15-01 小程序请求封装", () => {
  it("显式登录与退出也通知数据缓存失效，区别于被动过期通知", async () => {
    const h = harness();
    const cleared = vi.fn(); const expired = vi.fn();
    const unsubscribe = h.api.onSessionCleared(cleared);
    h.api.onSessionExpired(expired);
    await h.login(); expect(cleared).toHaveBeenCalledOnce(); expect(expired).not.toHaveBeenCalled();
    h.setHandler(request => success(request, { loggedOut: true }));
    await h.api.logout(); expect(cleared).toHaveBeenCalledTimes(2); expect(expired).not.toHaveBeenCalled();
    unsubscribe(); h.api.forgetSession();
    expect(cleared).toHaveBeenCalledTimes(2); expect(expired).toHaveBeenCalledOnce();
  });
  it("原生适配器调用 wx.request、wx.uploadFile、存储和安全随机 API", async () => {
    const storage = new Map<string, string>();
    const request = vi.fn((options: RequestOptions<unknown>) => success(options,
      options.url.endsWith("/auth/user/login") ? bundle() : { version: 1 }));
    const uploadFile = vi.fn((options: UploadRequest) => {
      options.success({ statusCode: 200, data: JSON.stringify(envelope(file)) });
      return { abort: vi.fn(), onProgressUpdate: vi.fn() };
    });
    vi.stubGlobal("wx", { request, uploadFile,
      getStorageSync: (key: string) => storage.get(key),
      setStorageSync: (key: string, value: string) => { storage.set(key, value); },
      removeStorageSync: (key: string) => { storage.delete(key); },
      getRandomValues: (options: { length: number; success(result: { randomValues: ArrayBuffer }): void }) =>
        options.success({ randomValues: new Uint8Array(options.length).fill(21).buffer }),
    });
    try {
      const api = createMiniClient(nativePlatform, "https://pet.example/api/v1");
      await api.login({ username: "owner", password: "local-fixture-password" });
      await api.write("PATCH", "/me", { displayName: "主人", version: 0 });
      expect(request.mock.calls[1][0]).toMatchObject({ method: "POST", header: { "X-HTTP-Method-Override": "PATCH" } });
      const key = await api.createWriteOperation();
      await expect(api.upload("wxfile://pet.png", "PET", key).promise).resolves.toEqual(file);
      expect(uploadFile).toHaveBeenCalledOnce();
      expect([...storage.values()]).toEqual(["old-refresh"]);
      api.forgetSession();
      expect(storage.size).toBe(0);
    } finally { vi.unstubAllGlobals(); }
  });
  it("PATCH 使用 POST 与固定覆盖头，仍保留字段和版本", async () => {
    const h = harness();
    h.setHandler(request => success(request, { version: 1 }));
    await h.api.write("PATCH", "/me", { displayName: "新名字", version: 0 });
    expect(h.requests[0]).toMatchObject({ method: "POST", data: { displayName: "新名字", version: 0 },
      header: { "X-HTTP-Method-Override": "PATCH" } });
  });

  it("冷启动直接退出先恢复再撤销当前会话，清除本地凭据", async () => {
    const h = harness();
    h.store("device-refresh");
    h.setHandler(request => success(request, request.url.endsWith("/auth/refresh") ? bundle("restored") : { loggedOut: true }));
    await h.api.logout();
    expect(h.requests.map(request => request.url.split("/auth/")[1])).toEqual(["refresh", "logout"]);
    expect(h.requests[1].header?.Authorization).toBe("Bearer restored-access");
    expect(h.stored()).toBeUndefined();
    h.setHandler(request => success(request, {}));
    await h.api.get("/hospital", { authenticated: false });
    expect(h.requests[2].header).not.toHaveProperty("Authorization");
  });

  it("冷启动写入前先恢复会话，避免无 Bearer 请求被 CSRF 拒绝", async () => {
    const h = harness();
    h.store("device-refresh");
    h.setHandler(request => success(request, request.url.endsWith("/auth/refresh") ? bundle("restored") : { version: 1 }));
    await h.api.write("PATCH", "/me", { displayName: "主人", version: 0 });
    expect(h.requests).toHaveLength(2);
    expect(h.requests[0].url).toContain("/auth/refresh");
    expect(h.requests[1].header?.Authorization).toBe("Bearer restored-access");
  });
  it("MINI 登录只存 refresh，Bearer 在内存，不发送后台角色头", async () => {
    const h = harness();
    await expect(h.login()).resolves.toMatchObject({ id: "9007199254740998" });
    expect(h.stored()).toBe("old-refresh");
    h.setHandler(request => success(request, { id: "9007199254740997" }));
    await expect(h.api.get("/pets/{petId}", { pathParams: { petId: "9007199254740997" } })).resolves.toEqual({ id: "9007199254740997" });
    expect(h.requests[1].url).toBe("https://pet.example/api/v1/pets/9007199254740997");
    expect(h.requests[1].header).toEqual({ "Content-Type": "application/json", Authorization: "Bearer old-access" });
    expect(h.requests[0].header).not.toHaveProperty("Authorization");
  });

  it("轮询 GET 不创建幂等键，参数编码保留零与 false，公开查询不带 Token", async () => {
    const h = harness();
    await h.login();
    h.setHandler(request => success(request, { items: [] }));
    for (let i = 0; i < 3; i++) await h.api.get("/ai/messages/{messageId}", {
      pathParams: { messageId: "message 1" }, query: { page: 0, unreadOnly: false, cursor: "a+b", absent: undefined },
    });
    await h.api.get("/hospital", { authenticated: false });
    expect(h.requests[1].url).toContain("message%201?page=0&unreadOnly=false&cursor=a%2Bb");
    expect(h.requests.slice(1).every(request => !("Idempotency-Key" in request.header!))).toBe(true);
    expect(h.requests[h.requests.length - 1].header).not.toHaveProperty("Authorization");
    expect(h.randomBytes).not.toHaveBeenCalled();
  });

  it("并发 401 只刷新一次，迟到的旧 401 使用新凭据而不再次刷新", async () => {
    const h = harness();
    await h.login();
    let refreshRequest: RequestOptions<unknown> | undefined;
    const original: RequestOptions<unknown>[] = [];
    h.setHandler(request => {
      if (request.url.endsWith("/auth/refresh")) refreshRequest = request;
      else if (request.header?.Authorization === "Bearer old-access") original.push(request);
      else success(request, { id: "pet" });
    });
    const a = h.api.get("/pets");
    const b = h.api.get("/pets");
    const c = h.api.get("/pets");
    unauthorized(original[0]); unauthorized(original[1]);
    await vi.waitFor(() => expect(refreshRequest).toBeDefined());
    expect(refreshRequest?.data).toEqual({ refreshToken: "old-refresh" });
    expect(refreshRequest?.header).not.toHaveProperty("Authorization");
    success(refreshRequest!, bundle("new"));
    await Promise.all([a, b]);
    unauthorized(original[2]);
    await c;
    expect(h.requests.filter(request => request.url.endsWith("/auth/refresh"))).toHaveLength(1);
    expect(h.stored()).toBe("new-refresh");
  });

  it("刷新失败清除凭据并单次通知，原请求保留错误码和 traceId", async () => {
    const h = harness();
    await h.login();
    const expired = vi.fn();
    h.api.onSessionExpired(expired);
    h.setHandler(unauthorized);
    await expect(h.api.get("/pets")).rejects.toMatchObject({ status: 401, code: "UNAUTHENTICATED", traceId: "expired-trace" });
    expect(h.stored()).toBeUndefined();
    expect(expired).toHaveBeenCalledOnce();
  });

  it("刷新成功后的再次 401 不循环重试", async () => {
    const h = harness();
    await h.login();
    h.setHandler(request => request.url.endsWith("/auth/refresh") ? success(request, bundle("new")) : unauthorized(request));
    await expect(h.api.get("/pets")).rejects.toMatchObject({ status: 401 });
    expect(h.requests).toHaveLength(4);
    expect(h.stored()).toBeUndefined();
  });

  it("旧刷新完成不得覆盖新登录，也不能重放旧用户请求", async () => {
    const h = harness();
    await h.login();
    let refreshRequest: RequestOptions<unknown> | undefined;
    h.setHandler(request => {
      if (request.url.endsWith("/auth/refresh")) refreshRequest = request;
      else if (request.url.endsWith("/auth/user/login")) success(request, bundle("second"));
      else unauthorized(request);
    });
    const pending = h.api.get("/pets");
    const rejection = expect(pending).rejects.toMatchObject({ status: 401 });
    await vi.waitFor(() => expect(refreshRequest).toBeDefined());
    await h.login();
    success(refreshRequest!, bundle("stale"));
    await rejection;
    expect(h.stored()).toBe("second-refresh");
    expect(h.requests.filter(request => request.url.endsWith("/pets"))).toHaveLength(1);
  });

  it("重启从本地 refresh 恢复，退出后旧刷新与旧成功响应均不能恢复会话", async () => {
    const h = harness();
    h.store("device-refresh");
    h.setHandler(request => success(request, bundle("restored")));
    await expect(h.api.restoreSession()).resolves.toBe(true);
    expect(h.requests[0].data).toEqual({ refreshToken: "device-refresh" });
    let delayed: RequestOptions<unknown> | undefined;
    h.setHandler(request => { delayed = request; });
    const request = h.api.get("/pets");
    const rejection = expect(request).rejects.toMatchObject({ code: "SESSION_CHANGED" });
    h.api.forgetSession();
    success(delayed!, { items: [] });
    await rejection;
    expect(h.stored()).toBeUndefined();
  });

  it("错误密码与业务 409 不触发刷新或自动写重试", async () => {
    const h = harness();
    h.setHandler(request => request.success({ statusCode: 401,
      data: { code: "INVALID_CREDENTIALS", message: "账号或密码错误", data: null, traceId: "login-trace" } }));
    await expect(h.login()).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    expect(h.requests).toHaveLength(1);
    h.setHandler(request => request.success({ statusCode: 409,
      data: { code: "VERSION_CONFLICT", message: "资料已更新", data: { currentVersion: 2 }, traceId: "conflict" } }));
    await expect(h.api.write("POST", "/pets/{petId}/archive", { version: 1 }, {
      pathParams: { petId: "1" }, operation,
    })).rejects.toMatchObject({ status: 409, code: "VERSION_CONFLICT", data: { currentVersion: 2 } });
    expect(h.requests).toHaveLength(2);
  });

  it("写请求刷新和显式网络重试复用原 key，缺少 key 在发送前拒绝", async () => {
    const h = harness();
    await h.login();
    h.setHandler(request => {
      if (request.url.endsWith("/auth/refresh")) success(request, bundle("new"));
      else if (request.header?.Authorization === "Bearer old-access") unauthorized(request);
      else success(request, { archived: true });
    });
    await h.api.write("POST", "/pets/{petId}/archive", { version: 1 }, { pathParams: { petId: "1" }, operation });
    const writes = h.requests.filter(request => request.url.endsWith("/archive"));
    expect(writes).toHaveLength(2);
    expect(writes.map(request => request.header?.["Idempotency-Key"])).toEqual([operation.key, operation.key]);
    h.setHandler(request => request.fail(new Error("fixture transport error")));
    const retry = () => h.api.write("POST", "/pets/{petId}/archive", { version: 1 }, { pathParams: { petId: "1" }, operation });
    await expect(retry()).rejects.toMatchObject({ code: "NETWORK_ERROR" });
    await expect(retry()).rejects.toMatchObject({ code: "NETWORK_ERROR" });
    expect(h.requests.slice(-2).map(request => request.header?.["Idempotency-Key"])).toEqual([operation.key, operation.key]);
    expect(() => h.api.write("POST", "/pets/{petId}/archive", { version: 1 }, { pathParams: { petId: "1" } })).toThrow("幂等");
  });

  it("上传解析 JSON 字符串并只认 READY，进度到达服务成功后才为100", async () => {
    const h = harness();
    await h.login();
    const progress = vi.fn();
    const upload = h.api.upload("wxfile://pet.png", "PET", operation, { onProgress: progress });
    h.progress(100);
    expect(progress).toHaveBeenLastCalledWith(99);
    expect(h.uploads[0]).toMatchObject({ name: "file", filePath: "wxfile://pet.png", formData: { purpose: "PET" },
      header: { Authorization: "Bearer old-access", "Idempotency-Key": operation.key } });
    h.uploads[0].success({ statusCode: 200, data: JSON.stringify(envelope(file)) });
    await expect(upload.promise).resolves.toEqual(file);
    expect(progress).toHaveBeenLastCalledWith(100);
    h.setUploadHandler(request => request.success({ statusCode: 200, data: JSON.stringify(envelope({ ...file, status: "QUARANTINED" })) }));
    await expect(h.api.upload("wxfile://pet.png", "PET", operation).promise).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("上传 401 单次刷新后复用同 key，不设置 multipart Content-Type", async () => {
    const h = harness();
    await h.login();
    h.setHandler(request => success(request, bundle("new")));
    h.setUploadHandler(request => request.header.Authorization === "Bearer old-access"
      ? request.success({ statusCode: 401, data: JSON.stringify({ code: "UNAUTHENTICATED" }) })
      : request.success({ statusCode: 200, data: JSON.stringify(envelope(file)) }));
    await expect(h.api.upload("wxfile://pet.png", "PET", operation).promise).resolves.toEqual(file);
    expect(h.uploads).toHaveLength(2);
    expect(h.uploads.map(request => request.header["Idempotency-Key"])).toEqual([operation.key, operation.key]);
    expect(h.uploads.every(request => !("Content-Type" in request.header))).toBe(true);
  });

  it("取消上传会 abort，晚到的成功不会通知100或假成功", async () => {
    const h = harness();
    const progress = vi.fn();
    const upload = h.api.upload("wxfile://pet.png", "PET", operation, { onProgress: progress });
    const rejection = expect(upload.promise).rejects.toMatchObject({ code: "CANCELLED" });
    upload.cancel();
    h.uploads[0].success({ statusCode: 200, data: JSON.stringify(envelope(file)) });
    h.progress(100);
    await rejection;
    expect(h.abort).toHaveBeenCalledOnce();
    expect(progress).not.toHaveBeenCalled();
  });

  it("拒绝格式异常，不把服务HTML、网络原始错误或 Token 回显给用户", async () => {
    const h = harness();
    h.setHandler(request => request.success({ statusCode: 200, data: "<html>private gateway page</html>" }));
    await expect(h.api.get("/hospital", { authenticated: false })).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    h.setUploadHandler(request => request.success({ statusCode: 502, data: "<html>private gateway page</html>" }));
    await expect(h.api.upload("wxfile://pet.png", "PET", operation).promise).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    h.setHandler(request => request.fail({ errMsg: "raw URL token=private-marker" }));
    await expect(h.api.get("/hospital", { authenticated: false })).rejects.toMatchObject({ message: "网络连接失败，请稍后重试" });
  });

  it("生成固定长度安全随机 key，后台路径和无效ID在发送前拦截", async () => {
    const h = harness();
    const key = await h.api.createWriteOperation();
    expect(key.key).toMatch(/^[a-f0-9]{32}$/);
    expect(Object.isFrozen(key)).toBe(true);
    await expect(h.api.get("/pets/{petId}", { pathParams: { petId: ".." } })).rejects.toMatchObject({ code: "INVALID_PATH" });
    // Runtime callers must not bypass the compile-time MINI route boundary either.
    await expect(h.api.get("/admin/users" as "/pets")).rejects.toMatchObject({ code: "INVALID_PATH" });
    expect(h.requests).toHaveLength(0);
  });
});
