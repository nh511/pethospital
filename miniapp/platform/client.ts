import type { ApiOperations, ErrorResponse, FileView, TokenBundle } from "../generated/api-types";
import type { RequestOptions, RequestResult } from "./wechat";

type All = ApiOperations[keyof ApiOperations];
type BackendPath = `/admin/${string}` | `/staff/${string}` | "/auth/web/login";
type Mini = Exclude<All, { path: BackendPath }>;
type Read = Extract<Mini, { method: "GET" }>;
type Write = Exclude<Mini, Read | { path: "/files" | `/auth/${string}` }>;
type Data<T> = T extends { data: infer D } ? D : never;
type PathArgs<P> = P extends `${string}{${infer Name}}${infer Rest}`
  ? Record<Name, string> & PathArgs<Rest> : object;
type Options<P, O> = P extends `${string}{${string}}${string}`
  ? [O & { pathParams: PathArgs<P> }] : [O?];

export interface WriteOperation { readonly key: string }
export interface QueryOptions {
  pathParams?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined>;
  authenticated?: boolean;
}
export interface WriteOptions extends QueryOptions { operation?: WriteOperation }
export interface UploadTask {
  abort(): void;
  onProgressUpdate?(listener: (event: { progress: number }) => void): void;
}
export interface UploadRequest {
  url: string;
  filePath: string;
  name: string;
  header: Record<string, string>;
  formData: Record<string, string>;
  timeout: number;
  success(result: RequestResult<string>): void;
  fail(error: unknown): void;
}
export interface MiniPlatform {
  request<T>(options: RequestOptions<T>): void;
  uploadFile(options: UploadRequest): UploadTask;
  readRefreshToken(): unknown;
  saveRefreshToken(token: string): void;
  removeRefreshToken(): void;
  randomBytes(): Promise<ArrayBuffer>;
}
export class MiniApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string,
    readonly traceId?: string, readonly data?: ErrorResponse["data"]) {
    super(message);
    this.name = "MiniApiError";
  }
}
const invalidResponse = () => new MiniApiError(502, "INVALID_RESPONSE", "服务返回格式异常");
function unwrap<T>(result: RequestResult<unknown>): T {
  let body = result.data;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { throw invalidResponse(); }
  }
  const value = body as Partial<ErrorResponse> | null;
  if (!value || typeof value !== "object" || typeof value.code !== "string") throw invalidResponse();
  if (result.statusCode < 200 || result.statusCode >= 300 || value.code !== "OK") {
    throw new MiniApiError(result.statusCode, value.code,
      typeof value.message === "string" ? value.message : "请求失败，请稍后重试",
      value.traceId, value.data);
  }
  if (!("data" in value)) throw invalidResponse();
  return value.data as T;
}
const networkError = () => new MiniApiError(0, "NETWORK_ERROR", "网络连接失败，请稍后重试");
const sessionChanged = () => new MiniApiError(401, "SESSION_CHANGED", "登录状态已变更，请重新操作");

export function createMiniClient(platform: MiniPlatform, baseUrl: string) {
  if (!/^https?:\/\/[^/?#]+(?:\/[^?#]*)?$/.test(baseUrl)) throw new Error("无效的接口地址");
  const base = baseUrl.replace(/\/$/, "");
  let accessToken: string | undefined;
  let revision = 0;
  let refreshing: Promise<boolean> | undefined;
  const expiredListeners = new Set<() => void>();
  const clearedListeners = new Set<() => void>();

  function clearSession(notify: boolean) {
    revision++;
    accessToken = undefined;
    refreshing = undefined;
    try { platform.removeRefreshToken(); } finally {
      clearedListeners.forEach(listener => listener());
      if (notify) expiredListeners.forEach(listener => listener());
    }
  }
  function install(bundle: TokenBundle) {
    if (!bundle.accessToken || !bundle.refreshToken) throw invalidResponse();
    // Persist the rotated refresh token before making the access token usable.
    platform.saveRefreshToken(bundle.refreshToken);
    accessToken = bundle.accessToken;
  }
  function url(path: string, options: QueryOptions = {}) {
    if (!path.startsWith("/") || path.startsWith("//") || /[?#\\]/.test(path)
      || /^\/(admin|staff)(\/|$)/.test(path) || path === "/auth/web/login") {
      throw new MiniApiError(0, "INVALID_PATH", "不支持的请求路径");
    }
    const resolved = path.replace(/\{([^{}]+)\}/g, (_match, name: string) => {
      const id = options.pathParams?.[name];
      if (!id || id === "." || id === "..") throw new MiniApiError(0, "INVALID_PATH", "缺少有效的资源编号");
      return encodeURIComponent(id);
    });
    const query = Object.entries(options.query ?? {}).filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
    return base + resolved + (query ? `?${query}` : "");
  }
  function bearer(enabled = true): Record<string, string> {
    return enabled && accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
  }
  function send<T>(method: RequestOptions<unknown>["method"] | "PATCH", path: string, body: unknown,
    options: QueryOptions = {}, headers: Record<string, string> = {}): Promise<T> {
    const requestUrl = url(path, options);
    return new Promise((resolve, reject) => platform.request<unknown>({
      url: requestUrl, method: method === "PATCH" ? "POST" : method, data: body, timeout: 15_000,
      header: { "Content-Type": "application/json", ...headers,
        ...(method === "PATCH" ? { "X-HTTP-Method-Override": "PATCH" } : {}),
      },
      success(result) { try { resolve(unwrap<T>(result)); } catch (error) { reject(error); } },
      fail: () => reject(networkError()),
    }));
  }
  function refresh(): Promise<boolean> {
    if (refreshing) return refreshing;
    const started = revision;
    const pending = (async () => {
      try {
        const token = platform.readRefreshToken();
        if (typeof token !== "string" || !token) {
          if (accessToken) clearSession(true);
          return false;
        }
        const bundle = await send<TokenBundle>("POST", "/auth/refresh", { refreshToken: token });
        if (started !== revision) return false;
        install(bundle);
        return true;
      } catch {
        if (started === revision) clearSession(true);
        return false;
      }
    })();
    refreshing = pending;
    void pending.finally(() => { if (refreshing === pending) refreshing = undefined; });
    return pending;
  }
  async function authenticated<T>(run: () => Promise<T>, enabled: boolean): Promise<T> {
    const started = revision;
    if (enabled && !accessToken && platform.readRefreshToken()) {
      if (!await refresh() || started !== revision) throw sessionChanged();
    }
    const originalToken = accessToken;
    try {
      const data = await run();
      if (enabled && started !== revision) throw sessionChanged();
      return data;
    } catch (error) {
      if (!(error instanceof MiniApiError) || error.status !== 401 || !enabled
        || error.code === "SESSION_CHANGED" || started !== revision) throw error;
      if (!(originalToken !== accessToken || await refresh()) || started !== revision) throw error;
      try {
        const data = await run();
        if (started !== revision) throw sessionChanged();
        return data;
      } catch (failure) {
        if (failure instanceof MiniApiError && failure.status === 401 && started === revision) clearSession(true);
        throw failure;
      }
    }
  }
  async function createWriteOperation(): Promise<WriteOperation> {
    const bytes = new Uint8Array(await platform.randomBytes());
    if (bytes.length !== 16) throw new MiniApiError(0, "RANDOM_UNAVAILABLE", "无法创建安全操作编号，请重试");
    return Object.freeze({ key: Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("") });
  }
  function operationHeader(operation?: WriteOperation) {
    if (!operation || !/^[A-Za-z0-9_-]{16,64}$/.test(operation.key)) {
      throw new MiniApiError(0, "MISSING_OPERATION_KEY", "写操作缺少有效的幂等编号");
    }
    return { "Idempotency-Key": operation.key };
  }
  async function login(path: "/auth/user/login" | "/auth/wechat/login", body: unknown) {
    clearSession(false);
    const started = revision;
    const bundle = await send<TokenBundle>("POST", path, body);
    if (started !== revision) throw sessionChanged();
    try { install(bundle); } catch (error) { clearSession(true); throw error; }
    return bundle.user;
  }

  return {
    createWriteOperation,
    restoreSession: refresh,
    forgetSession: () => clearSession(true),
    onSessionExpired(listener: () => void) {
      expiredListeners.add(listener);
      return () => { expiredListeners.delete(listener); };
    },
    onSessionCleared(listener: () => void) {
      clearedListeners.add(listener);
      return () => { clearedListeners.delete(listener); };
    },
    login: (body: ApiOperations["postAuthUserLogin"]["request"]) => login("/auth/user/login", body),
    wechatLogin: (body: ApiOperations["postAuthWechatLogin"]["request"]) => login("/auth/wechat/login", body),
    register: (body: ApiOperations["postAuthUserRegister"]["request"]) =>
      send<Data<ApiOperations["postAuthUserRegister"]["response"]>>("POST", "/auth/user/register", body),
    async logout() {
      // Wait for rotation so that the server can revoke the current refresh credential.
      if (refreshing) await refreshing;
      if (!accessToken && platform.readRefreshToken()) await refresh();
      const headers = bearer();
      const token = platform.readRefreshToken();
      clearSession(false);
      if (!headers.Authorization && !token) return;
      await send("POST", "/auth/logout", undefined, {}, headers);
    },
    get<P extends Read["path"]>(path: P, ...[options = {}]: Options<P, QueryOptions>) {
      return authenticated(() => send<Data<Extract<Read, { path: P }>["response"]>>(
        "GET", path, undefined, options, bearer(options.authenticated !== false)), options.authenticated !== false);
    },
    write<M extends Write["method"], P extends Extract<Write, { method: M }>["path"]>(method: M, path: P,
      body: Extract<Write, { method: M; path: P }>["request"] extends never ? undefined
        : Extract<Write, { method: M; path: P }>["request"], ...[options = {}]: Options<P, WriteOptions>) {
      const headers = options.operation ? operationHeader(options.operation)
        : method === "POST" && path !== "/me/change-password" ? operationHeader() : {};
      return authenticated(() => send<Data<Extract<Write, { method: M; path: P }>["response"]>>(
        method, path, body, options, { ...bearer(options.authenticated !== false), ...headers }), options.authenticated !== false);
    },
    upload(filePath: string, purpose: "AVATAR" | "PET" | "HEALTH_LOG", operation: WriteOperation,
      options: { onProgress?: (progress: number) => void } = {}) {
      const header = operationHeader(operation);
      let currentTask: UploadTask | undefined;
      let cancelled = false;
      let rejectPending: ((reason: unknown) => void) | undefined;
      const sendUpload = () => new Promise<FileView>((resolve, reject) => {
        if (cancelled) { reject(new MiniApiError(0, "CANCELLED", "上传已取消")); return; }
        rejectPending = reject;
        currentTask = platform.uploadFile({
          url: url("/files"), filePath, name: "file", timeout: 60_000,
          header: { ...bearer(), ...header }, formData: { purpose },
          success(result) {
            if (cancelled) return;
            try {
              const file = unwrap<FileView>(result);
              if (file.status !== "READY" || typeof file.id !== "string" || !file.id) throw invalidResponse();
              options.onProgress?.(100);
              resolve(file);
            } catch (error) { reject(error); }
          },
          fail: () => reject(cancelled ? new MiniApiError(0, "CANCELLED", "上传已取消") : networkError()),
        });
        currentTask.onProgressUpdate?.(event => {
          if (!cancelled) options.onProgress?.(Math.max(0, Math.min(99, event.progress)));
        });
      });
      const promise = authenticated(sendUpload, true);
      return {
        promise,
        cancel() {
          cancelled = true;
          currentTask?.abort();
          rejectPending?.(new MiniApiError(0, "CANCELLED", "上传已取消"));
        },
      };
    },
  };
}

const refreshStorageKey = "pet-hospital.mini.refresh.v1";
// wx is only accessed when invoked, so importing this module does not require a device runtime.
export const nativePlatform: MiniPlatform = {
  request<T>(options: RequestOptions<T>) {
    wx.request({ ...options, data: options.data as string | Record<string, unknown> | ArrayBuffer,
      success: result => options.success({ statusCode: result.statusCode, data: result.data as T }),
    });
  },
  uploadFile: options => wx.uploadFile(options),
  readRefreshToken: () => wx.getStorageSync(refreshStorageKey),
  saveRefreshToken: token => wx.setStorageSync(refreshStorageKey, token),
  removeRefreshToken: () => wx.removeStorageSync(refreshStorageKey),
  randomBytes: () => new Promise((resolve, reject) => wx.getRandomValues({
    length: 16, success: result => resolve(result.randomValues),
    fail: () => reject(new MiniApiError(0, "RANDOM_UNAVAILABLE", "无法创建安全操作编号，请重试")),
  })),
};
