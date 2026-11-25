import type { PolicyDocument, UserSelfView } from "../generated/api-types";
import { MiniApiError, type createMiniClient, type WriteOperation } from "./client";
import { freshFilePreview } from "./files";

export type MiniClient = ReturnType<typeof createMiniClient>;
export interface AccountState {
  busy: boolean;
  error: string;
  message: string;
  privacy: PolicyDocument | null;
  aiPolicy: PolicyDocument | null;
  privacyAccepted: boolean;
  aiConfirmed: boolean;
  aiEffective: boolean;
  profile: UserSelfView | null;
  versionConflict: boolean;
  uploadProgress: number | null;
}
const inputError = (message: string) => new MiniApiError(0, "INPUT_ERROR", message);
function validPassword(password: string) {
  if (password.length < 8 || password.length > 72) throw inputError("密码长度须为 8～72 个字符");
}
export function accountError(error: unknown) {
  if (error instanceof MiniApiError) {
    if (error.status === 401) return "登录已失效或凭据不正确，请重新登录";
    if (error.code === "VERSION_CONFLICT") return "资料已更新，请重新加载后再编辑";
    return error.message;
  }
  return "操作未完成，请稍后重试";
}

export function createAccountModel(api: MiniClient, loginCode: () => Promise<string>, emit: (state: AccountState) => void,
  previewImage: (url: string) => void = () => {}) {
  const state: AccountState = { busy: false, error: "", message: "", privacy: null, aiPolicy: null,
    privacyAccepted: false, aiConfirmed: false, aiEffective: false, profile: null, versionConflict: false, uploadProgress: null };
  let alive = true;
  let generation = 0;
  let suppressExpiry = false;
  let suppressCleared = false;
  let activeUpload: ReturnType<MiniClient["upload"]> | undefined;
  let pendingConsent: { signature: string; operation: WriteOperation } | undefined;
  const publish = (patch: Partial<AccountState>) => {
    if (!alive) return;
    Object.assign(state, patch);
    emit({ ...state });
  };
  const unsubscribe = api.onSessionExpired(() => {
    if (suppressExpiry) return;
    generation++;
    pendingConsent = undefined;
    publish({ profile: null, aiEffective: false, aiConfirmed: false, error: "登录已失效，请重新登录" });
  });
  const unsubscribeCleared = api.onSessionCleared(() => {
    if (suppressCleared) return;
    generation++;
    pendingConsent = undefined;
    activeUpload?.cancel();
    publish({ profile: null, aiEffective: false, aiConfirmed: false, privacyAccepted: false,
      error: "登录状态已变更，请重新加载" });
  });
  async function authenticate(work: () => Promise<unknown>) {
    publish({ profile: null, aiEffective: false });
    suppressCleared = true;
    try { await work(); } finally { suppressCleared = false; }
  }
  async function run(work: () => Promise<Partial<AccountState>>) {
    if (!alive || state.busy) return false;
    const started = generation;
    publish({ busy: true, error: "", message: "", versionConflict: false });
    try {
      const patch = await work();
      if (!alive || generation !== started) return false;
      publish(patch);
      return true;
    } catch (error) {
      if (alive && generation === started) publish({ error: accountError(error),
        versionConflict: error instanceof MiniApiError && error.code === "VERSION_CONFLICT" });
      return false;
    } finally { publish({ busy: false }); }
  }
  async function current() {
    const [profile, consents] = await Promise.all([api.get("/me"), api.get("/me/consents")]);
    return { profile, aiEffective: consents.items.some(item => item.purpose === "AI_SERVICE" && item.effective) };
  }
  function acceptedPrivacy() {
    if (!state.privacy || !state.privacyAccepted) throw inputError("请先阅读并同意当前隐私告知");
    return state.privacy.policyVersion;
  }
  return {
    state,
    dispose() { alive = false; generation++; activeUpload?.cancel(); unsubscribe(); unsubscribeCleared(); },
    acceptPrivacy(value: boolean) { if (!state.busy) publish({ privacyAccepted: value }); },
    confirmAi(value: boolean) { if (!state.busy) publish({ aiConfirmed: value }); },
    load: () => run(async () => {
      const [policies, restored] = await Promise.all([
        api.get("/policies/current", { authenticated: false }),
        state.profile ? Promise.resolve(true) : api.restoreSession(),
      ]);
      const privacy = policies.items.find(item => item.purpose === "PRIVACY") ?? null;
      const aiPolicy = policies.items.find(item => item.purpose === "AI_SERVICE") ?? null;
      if (!privacy || !aiPolicy) throw inputError("当前告知内容加载失败，请重试");
      const policyChanged = state.privacy?.noticeHash !== privacy.noticeHash || state.privacy?.policyVersion !== privacy.policyVersion;
      const aiChanged = state.aiPolicy?.noticeHash !== aiPolicy.noticeHash || state.aiPolicy?.policyVersion !== aiPolicy.policyVersion;
      return { privacy, aiPolicy,
        privacyAccepted: policyChanged ? false : state.privacyAccepted,
        aiConfirmed: aiChanged ? false : state.aiConfirmed,
        ...(restored ? await current() : { profile: null, aiEffective: false }),
      };
    }),
    login: (username: string, password: string) => run(async () => {
      if (!username.trim() || !password) throw inputError("请输入账号和密码");
      await authenticate(() => api.login({ username: username.trim(), password }));
      return { ...await current(), message: "登录成功" };
    }),
    register: (username: string, password: string, confirmation: string, displayName: string) => run(async () => {
      const privacyPolicyVersion = acceptedPrivacy();
      if (!/^[A-Za-z0-9._-]{4,64}$/.test(username.trim())) throw inputError("账号须为 4～64 位字母、数字、点、下划线或连字符");
      validPassword(password);
      if (confirmation !== password) throw inputError("两次输入的密码不一致");
      if (!displayName.trim() || displayName.trim().length > 64) throw inputError("请填写 1～64 个字符的称呼");
      await api.register({ username: username.trim(), password, displayName: displayName.trim(), privacyPolicyVersion });
      await authenticate(() => api.login({ username: username.trim(), password }));
      return { ...await current(), message: "注册并登录成功" };
    }),
    wechatLogin: () => run(async () => {
      const privacyPolicyVersion = acceptedPrivacy();
      const code = await loginCode();
      if (!code.trim()) throw inputError("微信登录暂不可用，请重试");
      await authenticate(() => api.wechatLogin({ code, privacyPolicyVersion }));
      return { ...await current(), message: "微信登录成功" };
    }),
    saveProfile: (displayName: string, phone: string) => run(async () => {
      if (!state.profile) throw inputError("请先登录");
      if (!displayName.trim() || displayName.trim().length > 64) throw inputError("请填写 1～64 个字符的称呼");
      const cleanedPhone = phone.trim();
      if (cleanedPhone && (cleanedPhone.length < 7 || cleanedPhone.length > 32)) throw inputError("手机号长度须为 7～32 个字符");
      const profile = await api.write("PATCH", "/me", { displayName: displayName.trim(),
        ...(cleanedPhone ? { phone: cleanedPhone } : {}), version: state.profile.version });
      return { profile, message: "资料已保存" };
    }),
    uploadAvatar: (filePath: string) => run(async () => {
      if (!state.profile) throw inputError("请先登录");
      const version = state.profile.version;
      publish({ uploadProgress: 0 });
      try {
        const operation = await api.createWriteOperation();
        if (!alive) throw inputError("上传已取消");
        activeUpload = api.upload(filePath, "AVATAR", operation, {
          onProgress: progress => publish({ uploadProgress: progress }),
        });
        const file = await activeUpload.promise;
        if (!alive) throw inputError("上传已取消");
        const profile = await api.write("PATCH", "/me", { avatarFileId: file.id, version });
        return { profile, message: "头像已更新" };
      } finally { activeUpload = undefined; publish({ uploadProgress: null }); }
    }),
    viewAvatar: () => run(async () => {
      const profile = state.profile;
      if (!profile?.avatarFileId) throw inputError("尚未设置头像");
      const url = await freshFilePreview(api, profile.avatarFileId, { businessType: "USER_AVATAR", businessId: profile.id });
      if (alive) previewImage(url);
      return {};
    }),
    changeAiConsent: (accept: boolean) => run(async () => {
      if (!state.profile || !state.aiPolicy) throw inputError("请先登录并加载 AI 服务告知");
      if (accept && !state.aiConfirmed) throw inputError("请阅读并确认 AI 服务告知");
      const policy = state.aiPolicy;
      const signature = JSON.stringify([state.profile.id, policy.policyVersion, policy.noticeHash, accept]);
      if (pendingConsent?.signature !== signature) pendingConsent = { signature, operation: await api.createWriteOperation() };
      const result = await api.write("POST", "/me/consents", { purpose: "AI_SERVICE", policyVersion: policy.policyVersion,
        noticeHash: policy.noticeHash, action: accept ? "ACCEPT" : "WITHDRAW" }, { operation: pendingConsent.operation });
      pendingConsent = undefined;
      return { aiEffective: result.effective, aiConfirmed: false,
        message: accept ? "AI 服务授权已更新" : "已撤回 AI 授权，宠物档案和预约仍可使用" };
    }),
    changePassword: (oldPassword: string, newPassword: string, confirmation: string, useWechat: boolean) => run(async () => {
      if (!state.profile) throw inputError("请先登录");
      validPassword(newPassword);
      if (newPassword !== confirmation) throw inputError("两次输入的新密码不一致");
      if (!useWechat && !oldPassword) throw inputError("请输入当前密码，或使用微信身份验证");
      const proof = useWechat ? { code: await loginCode() } : { oldPassword };
      await api.write("POST", "/me/change-password", { ...proof, newPassword });
      // This operation intentionally invalidates all sessions; avoid an expiry notification overriding its result.
      suppressExpiry = true;
      suppressCleared = true;
      try { api.forgetSession(); } finally { suppressExpiry = false; suppressCleared = false; }
      return { profile: null, aiEffective: false, message: "密码已更新，请使用新密码重新登录" };
    }),
    logout: () => run(async () => {
      suppressCleared = true;
      try { await api.logout(); }
      finally { suppressCleared = false; publish({ profile: null, aiEffective: false, aiConfirmed: false }); }
      return { message: "已退出登录" };
    }),
  };
}
