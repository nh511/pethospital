import { aiDisclaimer, createAiChatModel, type ChatState } from "../../platform/ai-chat";
import { applicationApi } from "../../platform/runtime";
import { appointmentReferral, consciousnessValues, createAiSafetyModel, hospitalMap, hospitalPhone, screeningValues, unknownScreening, type AiSafetyState } from "../../platform/ai-safety";
import type { ScreeningAnswers } from "../../generated/api-types";

Page({
  data: { busy: false, writing: false, ready: false, error: "", notice: "", session: null, petName: "", archived: true,
    aiEnabled: false, draft: "", cards: [], pending: false, unconfirmedSend: false, pollStopped: false,
    hasOlder: false, hasNewer: false, focus: null, aiDisclaimer, scrollTarget: "",
    hospital: null, hospitalBusy: false, safetyError: "", referencesOpen: false, referencesBusy: false, references: [], screening: unknownScreening(),
    showScreening: false, showHospital: false, consciousnessLabels: ["不确定", "观察到有反应", "观察到无反应"], answerLabels: ["不确定", "是", "否"],
    screeningIndices: { consciousness: 0, breathingDifficulty: 0, uncontrolledBleeding: 0, suspectedPoisoning: 0 },
    hasHospitalMap: false, hasHospitalPhone: false, hasHospitalAddress: false,
  } as ChatState & AiSafetyState & { aiDisclaimer: string; scrollTarget: string; showScreening: boolean; showHospital: boolean; consciousnessLabels: string[]; answerLabels: string[];
    screeningIndices: Record<keyof ScreeningAnswers, number>; hasHospitalMap: boolean; hasHospitalPhone: boolean; hasHospitalAddress: boolean },
  model: null as ReturnType<typeof createAiChatModel> | null,
  safety: null as ReturnType<typeof createAiSafetyModel> | null,
  onLoad(query: Record<string, string | undefined>) {
    if (!query.sessionId || !/^[1-9][0-9]*$/.test(query.sessionId)) { this.setData({ error: "会话编号无效" }); return; }
    this.model = createAiChatModel(applicationApi(), query.sessionId, state => this.setData({ ...state,
      scrollTarget: state.cards.length ? "message-" + state.cards[state.cards.length - 1].id : "",
    }));
    this.safety = createAiSafetyModel(applicationApi(), state => {
      this.setData({ ...state, hasHospitalMap: !!hospitalMap(state.hospital), hasHospitalPhone: !!hospitalPhone(state.hospital),
        hasHospitalAddress: !!state.hospital?.address.trim() && state.hospital.address !== "请配置医院地址",
        screeningIndices: { consciousness: consciousnessValues.indexOf(state.screening.consciousness as typeof consciousnessValues[number]),
          breathingDifficulty: screeningValues.indexOf(state.screening.breathingDifficulty), uncontrolledBleeding: screeningValues.indexOf(state.screening.uncontrolledBleeding),
          suspectedPoisoning: screeningValues.indexOf(state.screening.suspectedPoisoning) },
      });
      this.model?.setScreeningAnswers(state.screening);
    });
    this.model.setScreeningAnswers(unknownScreening());
  },
  onShow() { void this.model?.restore(); void this.safety?.loadHospital(); },
  onHide() { this.model?.pause(); },
  onUnload() { this.model?.dispose(); this.safety?.dispose(); this.model = null; this.safety = null; },
  draft(event: WechatMiniprogram.CustomEvent<{ value: string }>) { this.model?.editDraft(event.detail.value); },
  send() { void this.model?.send(); },
  recover() { void this.model?.restore(); },
  confirmSend() { void this.model?.confirmSend(); },
  older() { this.model?.showOlder(); },
  latest() { this.model?.showLatest(); },
  full(event: WechatMiniprogram.CustomEvent) {
    const id: unknown = event.currentTarget.dataset.id; if (typeof id === "string") this.model?.focus(id);
  },
  closeFocus() { this.model?.closeFocus(); },
  retry(event: WechatMiniprogram.CustomEvent) {
    const id: unknown = event.currentTarget.dataset.id;
    const card = typeof id === "string" ? this.data.cards.find(item => item.id === id) : undefined;
    if (!card?.canRetry || this.data.writing || this.data.pending || this.data.unconfirmedSend) return;
    if (card.processingStatus !== "FAILED_UNKNOWN") { void this.model?.retry(card.id); return; }
    wx.showModal({ title: "重试未保存的结果", content: "上次结果未能保存，重新生成可能再次产生模型调用。是否继续？",
      success: result => { if (result.confirm) void this.model?.retry(card.id, true); } });
  },
  closeSession() {
    if (this.data.writing || this.data.pending || this.data.unconfirmedSend) return;
    wx.showModal({ title: "关闭会话", content: "关闭后仍可查看历史记录，但不能继续发送消息。是否关闭？",
      success: result => { if (result.confirm) void this.model?.closeSession(); } });
  },
  account() { wx.navigateTo({ url: "/pages/account/account" }); },
  toggleScreening() { this.setData({ showScreening: !this.data.showScreening }); },
  toggleHospital() { this.setData({ showHospital: !this.data.showHospital }); },
  screeningChanged(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    if (this.data.writing) return;
    const field: unknown = event.currentTarget.dataset.field;
    if (field === "consciousness" || field === "breathingDifficulty" || field === "uncontrolledBleeding" || field === "suspectedPoisoning") this.safety?.select(field, Number(event.detail.value));
  },
  references(event: WechatMiniprogram.CustomEvent) {
    const id: unknown = event.currentTarget.dataset.id;
    if (typeof id === "string" && this.data.cards.some(card => card.id === id && card.role === "ASSISTANT")) void this.safety?.openReferences(id);
  },
  closeReferences() { this.safety?.closeReferences(); },
  callHospital() {
    const phoneNumber = hospitalPhone(this.data.hospital);
    if (!phoneNumber) { this.setData({ safetyError: "医院电话暂未配置，请联系工作人员" }); return; }
    wx.makePhoneCall({ phoneNumber, fail: () => { if (this.safety) this.setData({ safetyError: "未能打开拨号，请手动联系医院" }); } });
  },
  openHospitalMap() {
    const location = hospitalMap(this.data.hospital);
    if (!location) { this.copyHospitalAddress(); return; }
    wx.openLocation({ ...location, fail: () => { if (this.safety) this.setData({ safetyError: "地图打开失败，可复制医院地址后查询" }); } });
  },
  copyHospitalAddress() {
    if (!this.data.hasHospitalAddress) { this.setData({ safetyError: "医院地址暂未配置，请联系工作人员" }); return; }
    wx.setClipboardData({ data: this.data.hospital!.address, fail: () => { if (this.safety) this.setData({ safetyError: "地址复制失败，请手动记录" }); } });
  },
  appointment() {
    if (!this.data.session || !this.data.ready || this.data.archived) return;
    wx.navigateTo({ url: appointmentReferral(this.data.session.petId, this.data.session.sessionId) });
  },
});
