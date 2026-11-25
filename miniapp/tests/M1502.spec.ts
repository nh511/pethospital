import { describe, expect, it, vi } from "vitest";
import { createAccountModel, type AccountState } from "../platform/account";
import { createMiniClient, type MiniPlatform } from "../platform/client";
import type { RequestOptions } from "../platform/wechat";

const privacy = { purpose: "PRIVACY", policyVersion: "privacy-v1", noticeHash: "a".repeat(64), text: "隐私告知正文" };
const aiPolicy = { purpose: "AI_SERVICE", policyVersion: "ai-v1", noticeHash: "b".repeat(64), text: "AI 服务局限和资料使用告知" };
const user = { id: "9007199254740997", username: "owner", displayName: "主人", roles: ["USER"] };
const bundle = { user, accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresIn: 900, sessionId: "9007199254740998" };
const ok = (request: RequestOptions<unknown>, data: unknown) => request.success({ statusCode: 200,
  data: { code: "OK", message: "成功", data, traceId: "account-test" } });
const fail = (request: RequestOptions<unknown>, status: number, code: string, message: string) =>
  request.success({ statusCode: status, data: { code, message, data: null, traceId: "account-test" } });

function setup() {
  let stored: string | undefined;
  let effective = false;
  let randomCounter = 0;
  let policies = [privacy, aiPolicy];
  let profile = { ...user, phoneMasked: "138****1234", avatarFileId: null, permissions: [], version: 2 };
  const calls: RequestOptions<unknown>[] = [];
  const overrides = new Map<string, (request: RequestOptions<unknown>) => void>();
  const uploads: Array<{ formData: Record<string, string> }> = [];
  let uploadFails = false;
  const status = () => ({ purpose: "AI_SERVICE", currentPolicyVersion: "ai-v1", currentNoticeHash: aiPolicy.noticeHash,
    action: effective ? "ACCEPT" : "WITHDRAW", policyVersion: "ai-v1", noticeHash: aiPolicy.noticeHash, actedAt: null, effective });
  const platform: MiniPlatform = {
    request<T>(options: RequestOptions<T>) {
      const request = options as RequestOptions<unknown>;
      calls.push(request);
      const path = request.url.replace("https://pet.example/api/v1", "");
      const custom = overrides.get(`${request.method} ${path}`);
      if (custom) { custom(request); return; }
      if (path === "/policies/current") ok(request, { items: policies });
      else if (["/auth/user/login", "/auth/wechat/login", "/auth/refresh"].includes(path)) ok(request, bundle);
      else if (path === "/auth/user/register") ok(request, user);
      else if (path === "/me" && request.method === "GET") ok(request, profile);
      else if (path === "/me") { profile = { ...profile, ...(request.data as object), version: profile.version + 1 }; ok(request, profile); }
      else if (path === "/me/consents" && request.method === "GET") ok(request, { items: [status()] });
      else if (path === "/me/consents") { effective = (request.data as { action: string }).action === "ACCEPT"; ok(request, status()); }
      else if (path === "/me/change-password") ok(request, { passwordChanged: true });
      else if (path === "/auth/logout") ok(request, { loggedOut: true });
      else if (path === "/appointments") ok(request, { items: [], page: 1, pageSize: 20, total: 0 });
      else if (path.endsWith("/download-ticket")) ok(request, { url: `https://files.pet.example/avatar?signature=test-only-${randomCounter}`, expiresAt: new Date(Date.now() + 60000).toISOString() });
      else throw new Error(`Unhandled test route ${path}`);
    },
    uploadFile(options) {
      uploads.push(options);
      if (uploadFails) options.fail({ errMsg: "fixture upload failure" });
      else options.success({ statusCode: 200, data: JSON.stringify({ code: "OK", data: {
        id: "9007199254740999", originalName: "avatar.png", mimeType: "image/png", sizeBytes: "32", status: "READY", purpose: "AVATAR",
      } }) });
      return { abort: vi.fn() };
    },
    readRefreshToken: () => stored,
    saveRefreshToken: value => { stored = value; },
    removeRefreshToken: () => { stored = undefined; },
    randomBytes: async () => new Uint8Array(16).fill(++randomCounter).buffer,
  };
  const api = createMiniClient(platform, "https://pet.example/api/v1");
  const snapshots: AccountState[] = [];
  const loginCode = vi.fn(async () => "fresh-wechat-code");
  const preview = vi.fn();
  const model = createAccountModel(api, loginCode, state => snapshots.push(state), preview);
  return { api, model, calls, overrides, loginCode, snapshots, preview, uploads,
    failUpload: () => { uploadFails = true; }, stored: () => stored,
    policies: (value: typeof policies) => { policies = value; },
    profile: (value: typeof profile) => { profile = value; },
    login: () => model.login("owner", "fixture-password"),
  };
}

describe("M15-02 注册登录、授权与个人中心", () => {
  it("公开加载告知，不因未登录请求本人资料；未同意不取微信code或注册", async () => {
    const h = setup();
    expect(await h.model.load()).toBe(true);
    expect(h.model.state.privacy?.policyVersion).toBe("privacy-v1");
    expect(h.calls).toHaveLength(1);
    expect(await h.model.wechatLogin()).toBe(false);
    expect(await h.model.register("owner", "fixture-password", "fixture-password", "主人")).toBe(false);
    expect(h.loginCode).not.toHaveBeenCalled();
    expect(h.calls).toHaveLength(1);
    expect(h.model.state.error).toContain("隐私告知");
  });

  it("注册使用已展示的政策版本并登录，密码和令牌不进入可渲染状态", async () => {
    const h = setup();
    await h.model.load(); h.model.acceptPrivacy(true);
    expect(await h.model.register(" new-owner ", "fixture-password", "fixture-password", " 宠物主人 ")).toBe(true);
    const request = h.calls.find(item => item.url.endsWith("/auth/user/register"));
    expect(request?.data).toEqual({ username: "new-owner", password: "fixture-password", displayName: "宠物主人", privacyPolicyVersion: "privacy-v1" });
    expect(h.model.state.profile?.id).toBe(user.id);
    expect(h.stored()).toBe("fixture-refresh");
    expect(JSON.stringify(h.snapshots)).not.toMatch(/fixture-password|fixture-access|fixture-refresh/);
  });

  it("确认后只取一次wx临时code，直接调用微信登录，不缓存code", async () => {
    const h = setup();
    await h.model.load(); h.model.acceptPrivacy(true);
    expect(await h.model.wechatLogin()).toBe(true);
    expect(h.loginCode).toHaveBeenCalledOnce();
    expect(h.calls.find(item => item.url.endsWith("/auth/wechat/login"))?.data).toEqual({ code: "fresh-wechat-code", privacyPolicyVersion: "privacy-v1" });
    expect(JSON.stringify(h.snapshots)).not.toContain("fresh-wechat-code");
  });

  it("微信失败和注册校验错误会解除busy，并允许重新获取新code", async () => {
    const h = setup();
    await h.model.load(); h.model.acceptPrivacy(true);
    h.loginCode.mockRejectedValueOnce(new Error("fixture native error"));
    expect(await h.model.wechatLogin()).toBe(false);
    expect(h.model.state.error).toBe("操作未完成，请稍后重试");
    expect(h.model.state.busy).toBe(false);
    expect(await h.model.wechatLogin()).toBe(true);
    expect(h.loginCode).toHaveBeenCalledTimes(2);
    expect(await h.model.register("bad space", "short", "other", "主人")).toBe(false);
    expect(h.calls.filter(item => item.url.endsWith("/auth/user/register"))).toHaveLength(0);
  });

  it("密码登录失败明确提示，不自动申请微信登录或注册", async () => {
    const h = setup();
    h.overrides.set("POST /auth/user/login", request => fail(request, 401, "INVALID_CREDENTIALS", "账号或密码错误"));
    expect(await h.login()).toBe(false);
    expect(h.model.state.error).toContain("重新登录");
    expect(h.loginCode).not.toHaveBeenCalled();
    expect(h.calls).toHaveLength(1);
  });

  it("AI接受要求另行确认，撤回仍保留账号与预约能力", async () => {
    const h = setup(); await h.model.load(); await h.login();
    expect(await h.model.changeAiConsent(true)).toBe(false);
    h.model.confirmAi(true);
    expect(await h.model.changeAiConsent(true)).toBe(true);
    expect(h.model.state.aiEffective).toBe(true);
    expect(await h.model.changeAiConsent(false)).toBe(true);
    expect(h.model.state.aiEffective).toBe(false);
    expect(h.model.state.profile?.id).toBe(user.id);
    await expect(h.api.get("/appointments")).resolves.toMatchObject({ items: [] });
    const writes = h.calls.filter(item => item.url.endsWith("/me/consents") && item.method === "POST");
    expect(writes.map(item => (item.data as { action: string }).action)).toEqual(["ACCEPT", "WITHDRAW"]);
    expect(writes[0].data).toMatchObject({ noticeHash: aiPolicy.noticeHash, policyVersion: "ai-v1", purpose: "AI_SERVICE" });
    expect(writes.every(item => item.header?.["Idempotency-Key"])).toBe(true);
    expect(h.model.state.message).toContain("预约仍可使用");
  });

  it("政策版本变化后取消旧勾选，不能静默同意新告知", async () => {
    const h = setup(); await h.model.load(); h.model.acceptPrivacy(true); h.model.confirmAi(true);
    h.policies([{ ...privacy, policyVersion: "privacy-v2" }, { ...aiPolicy, noticeHash: "c".repeat(64) }]);
    await h.model.load();
    expect(h.model.state.privacyAccepted).toBe(false);
    expect(h.model.state.aiConfirmed).toBe(false);
    expect(h.model.state.privacy?.policyVersion).toBe("privacy-v2");
    expect(await h.model.wechatLogin()).toBe(false);
  });

  it("授权写入网络结果不明确时，用户重试复用同一操作key", async () => {
    const h = setup(); await h.model.load(); await h.login(); h.model.confirmAi(true);
    h.overrides.set("POST /me/consents", request => request.fail({ errMsg: "fixture disconnected after commit" }));
    expect(await h.model.changeAiConsent(true)).toBe(false);
    h.overrides.delete("POST /me/consents");
    expect(await h.model.changeAiConsent(true)).toBe(true);
    const writes = h.calls.filter(request => request.url.endsWith("/me/consents") && request.method === "POST");
    expect(writes).toHaveLength(2);
    expect(writes[0].header?.["Idempotency-Key"]).toBe(writes[1].header?.["Idempotency-Key"]);
    expect(writes[0].data).toEqual(writes[1].data);
  });

  it("资料只提交白名单和当前version，空手机号不回传脱敏占位符", async () => {
    const h = setup(); await h.login();
    expect(await h.model.saveProfile(" 新称呼 ", "")).toBe(true);
    const request = h.calls.find(item => item.url.endsWith("/me") && item.method === "POST");
    expect(request?.data).toEqual({ displayName: "新称呼", version: 2 });
    expect(request?.header?.["X-HTTP-Method-Override"]).toBe("PATCH");
    expect(h.model.state.profile?.version).toBe(3);
    h.overrides.set("POST /me", request => fail(request, 409, "VERSION_CONFLICT", "旧版本"));
    expect(await h.model.saveProfile("其他名字", "13912345678")).toBe(false);
    expect(h.model.state.versionConflict).toBe(true);
    expect(h.model.state.profile?.displayName).toBe("新称呼");
    await h.model.load();
    expect(h.model.state.versionConflict).toBe(false);
  });

  it("头像真实客户端链路上传READY后按version绑定，每次预览重新申请授权票据", async () => {
    const h = setup(); await h.login();
    expect(await h.model.uploadAvatar("wxfile://avatar.png")).toBe(true);
    expect(h.uploads[0].formData).toEqual({ purpose: "AVATAR" });
    const bind = h.calls.find(request => request.url.endsWith("/me") && request.method === "POST");
    expect(bind?.data).toEqual({ avatarFileId: "9007199254740999", version: 2 });
    expect(h.model.state.profile?.avatarFileId).toBe("9007199254740999");
    expect(await h.model.viewAvatar()).toBe(true);
    expect(await h.model.viewAvatar()).toBe(true);
    const tickets = h.calls.filter(request => request.url.endsWith("/download-ticket"));
    expect(tickets).toHaveLength(2);
    expect(tickets[0].data).toEqual({ businessType: "USER_AVATAR", businessId: user.id });
    expect(tickets[0].header?.["Idempotency-Key"]).not.toBe(tickets[1].header?.["Idempotency-Key"]);
    expect(h.preview).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(h.snapshots)).not.toContain("signature=");
  });

  it("头像上传失败不提交资料，不报告更新成功", async () => {
    const h = setup(); await h.login(); h.failUpload();
    expect(await h.model.uploadAvatar("wxfile://avatar.png")).toBe(false);
    expect(h.model.state.profile?.avatarFileId).toBeNull();
    expect(h.model.state.uploadProgress).toBeNull();
    expect(h.model.state.message).toBe("");
    expect(h.calls.filter(request => request.url.endsWith("/me") && request.method === "POST")).toHaveLength(0);
  });

  it("头像票据过期重取一次，非法协议不交给原生预览", async () => {
    const h = setup(); await h.login(); await h.model.uploadAvatar("wxfile://avatar.png");
    let count = 0;
    h.overrides.set("POST /files/9007199254740999/download-ticket", request => {
      count++;
      ok(request, { url: "https://files.pet.example/fresh", expiresAt: new Date(Date.now() + (count === 1 ? -1000 : 60000)).toISOString() });
    });
    expect(await h.model.viewAvatar()).toBe(true);
    expect(count).toBe(2);
    expect(h.preview).toHaveBeenCalledOnce();
    h.overrides.set("POST /files/9007199254740999/download-ticket", request =>
      ok(request, { url: "javascript:fixture", expiresAt: new Date(Date.now() + 60000).toISOString() }));
    expect(await h.model.viewAvatar()).toBe(false);
    expect(h.preview).toHaveBeenCalledOnce();
  });

  it("密码变更成功退出，微信设置密码只提交新鲜code，不提交旧密码", async () => {
    const h = setup(); await h.login();
    expect(await h.model.changePassword("old-password", "new-password", "new-password", false)).toBe(true);
    expect(h.stored()).toBeUndefined(); expect(h.model.state.profile).toBeNull();
    expect(h.model.state.message).toContain("新密码重新登录");
    await h.login();
    expect(await h.model.changePassword("ignored", "new-password-2", "new-password-2", true)).toBe(true);
    const writes = h.calls.filter(item => item.url.endsWith("/me/change-password"));
    expect(writes[0].data).toEqual({ oldPassword: "old-password", newPassword: "new-password" });
    expect(writes[1].data).toEqual({ code: "fresh-wechat-code", newPassword: "new-password-2" });
    // The expiry subscription remains active after a successful password change and re-login.
    await h.login(); h.api.forgetSession();
    expect(h.model.state.profile).toBeNull();
    expect(h.model.state.error).toContain("登录已失效");
  });

  it("重复点击单飞，离页后不回填旧结果", async () => {
    const h = setup();
    let pending: RequestOptions<unknown> | undefined;
    h.overrides.set("POST /auth/user/login", request => { pending = request; });
    const first = h.login();
    expect(await h.login()).toBe(false);
    expect(h.calls).toHaveLength(1);
    const count = h.snapshots.length;
    h.model.dispose(); ok(pending!, bundle);
    expect(await first).toBe(false);
    expect(h.snapshots).toHaveLength(count);
  });

  it("退出失败也清除本地凭据和可见资料，不显示虚假成功", async () => {
    const h = setup(); await h.login();
    h.overrides.set("POST /auth/logout", request => request.fail({ errMsg: "fixture unreachable" }));
    expect(await h.model.logout()).toBe(false);
    expect(h.model.state.profile).toBeNull(); expect(h.stored()).toBeUndefined();
    expect(h.model.state.message).toBe(""); expect(h.model.state.error).toContain("网络连接失败");
  });

  it("其他账号页切换会话时清空缓存，本页正常退出仍报告成功", async () => {
    const h = setup(); await h.login();
    const other = createAccountModel(h.api, h.loginCode, vi.fn());
    await other.load(); expect(other.state.profile?.id).toBe(user.id);
    expect(await h.model.logout()).toBe(true);
    expect(h.model.state.message).toBe("已退出登录");
    expect(other.state.profile).toBeNull();
    await h.login(); expect(h.model.state.profile?.id).toBe(user.id); expect(other.state.profile).toBeNull();
    other.dispose();
  });

  it("真实 Page 事件连接表单和状态，密码不写入 setData，离页解除订阅", async () => {
    const h = setup();
    type Driver = {
      data: AccountState & { registerMode: boolean; formKey: number; useWechatProof: boolean };
      model: ReturnType<typeof createAccountModel> | null;
      setData(patch: object): void;
      onLoad(): void;
      onShow(): void;
      onUnload(): void;
      submitLogin(event: unknown): Promise<void>;
      submitPassword(event: unknown): Promise<void>;
    };
    let page: Driver | undefined;
    const setData = vi.fn(function(this: Driver, patch: object) { Object.assign(this.data, patch); });
    vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = setData; });
    vi.stubGlobal("getApp", () => ({ api: h.api }));
    vi.stubGlobal("wx", { login: vi.fn() });
    try {
      await import("../pages/account/account");
      page!.onLoad(); page!.onShow();
      await vi.waitFor(() => expect(page!.data.privacy?.policyVersion).toBe("privacy-v1"));
      await page!.submitLogin({ detail: { value: { username: "owner", password: "fixture-password" } } });
      expect(page!.data.profile?.id).toBe(user.id);
      expect(page!.data.formKey).toBe(1);
      await page!.submitPassword({ detail: { value: { oldPassword: "fixture-password", newPassword: "new-password", confirmation: "new-password" } } });
      expect(page!.data.profile).toBeNull();
      expect(page!.data.formKey).toBe(2);
      expect(JSON.stringify(setData.mock.calls)).not.toMatch(/fixture-password|new-password|fixture-access|fixture-refresh/);
      page!.onUnload();
      const count = setData.mock.calls.length;
      h.api.forgetSession();
      expect(setData.mock.calls).toHaveLength(count);
    } finally { vi.unstubAllGlobals(); }
  });
});
