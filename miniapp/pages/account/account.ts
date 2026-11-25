import { createAccountModel, type AccountState } from "../../platform/account";
import { applicationApi } from "../../platform/runtime";
import { createWechatGateway } from "../../platform/wechat";
import { nativePlatform } from "../../platform/client";

type FormInput = WechatMiniprogram.CustomEvent<{ value: Record<string, string> }>;
Page({
  data: {
    busy: false, error: "", message: "", privacy: null, aiPolicy: null, profile: null,
    privacyAccepted: false, aiConfirmed: false, aiEffective: false, versionConflict: false,
    registerMode: false, formKey: 0, useWechatProof: false,
    uploadProgress: null,
  } as AccountState & { registerMode: boolean; formKey: number; useWechatProof: boolean },
  model: null as ReturnType<typeof createAccountModel> | null,
  onLoad() {
    const gateway = createWechatGateway({ request: nativePlatform.request,
      login: options => wx.login(options) });
    this.model = createAccountModel(applicationApi(), gateway.loginCode,
      state => this.setData({ ...state }), url => wx.previewImage({ current: url, urls: [url],
        fail: () => { if (this.model) this.setData({ error: "头像预览失败，请重新获取" }); },
      }));
  },
  onShow() { void this.model?.load(); },
  onUnload() { this.model?.dispose(); this.model = null; },
  toggleMode() {
    if (!this.data.busy) this.setData({ registerMode: !this.data.registerMode, error: "", formKey: this.data.formKey + 1 });
  },
  privacyChanged(event: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
    this.model?.acceptPrivacy(event.detail.value.includes("accepted"));
  },
  aiChanged(event: WechatMiniprogram.CustomEvent<{ value: string[] }>) {
    this.model?.confirmAi(event.detail.value.includes("accepted"));
  },
  proofChanged(event: WechatMiniprogram.CustomEvent<{ value: boolean }>) {
    this.setData({ useWechatProof: event.detail.value });
  },
  async submitLogin(event: FormInput) {
    const input = event.detail.value;
    if (this.data.registerMode) await this.model?.register(input.username, input.password, input.confirmation, input.displayName);
    else await this.model?.login(input.username, input.password);
    if (this.model) this.setData({ formKey: this.data.formKey + 1 });
  },
  async submitProfile(event: FormInput) {
    const saved = await this.model?.saveProfile(event.detail.value.displayName, event.detail.value.phone);
    if (saved && this.model) this.setData({ formKey: this.data.formKey + 1 });
  },
  async submitPassword(event: FormInput) {
    const input = event.detail.value;
    await this.model?.changePassword(input.oldPassword, input.newPassword, input.confirmation, this.data.useWechatProof);
    if (this.model) this.setData({ formKey: this.data.formKey + 1, useWechatProof: false });
  },
  wechatLogin() { void this.model?.wechatLogin(); },
  chooseAvatar() {
    if (this.data.busy || !this.data.profile) return;
    wx.chooseMedia({ count: 1, mediaType: ["image"], sourceType: ["album", "camera"],
      success: result => { const path = result.tempFiles[0]?.tempFilePath; if (path) void this.model?.uploadAvatar(path); },
      fail: error => { if (this.model && !error.errMsg.includes("cancel")) this.setData({ error: "无法选择图片，请重试" }); },
    });
  },
  viewAvatar() { void this.model?.viewAvatar(); },
  acceptAi() { void this.model?.changeAiConsent(true); },
  withdrawAi() {
    wx.showModal({ title: "撤回 AI 授权", content: "撤回后停止 AI 服务，仍可使用宠物档案和就诊预约。",
      success: result => { if (result.confirm) void this.model?.changeAiConsent(false); } });
  },
  reload() { void this.model?.load(); },
  logout() { void this.model?.logout(); },
});
