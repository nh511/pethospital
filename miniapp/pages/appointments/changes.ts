import { appointmentMayChange, changeStatus, changeStatusLabels, createAppointmentChangesModel, ownerChangeActions, type AppointmentChangesState, type ChangeAction } from "../../platform/appointment-changes";
import { appointmentStatusLabel, appointmentTime } from "../../platform/appointments";
import { bookingSlotLabel } from "../../platform/appointment-booking";
import { shanghaiLabel } from "../../platform/datetime";
import { applicationApi } from "../../platform/runtime";

interface ChangeCard { id: string; statusLabel: string; proposer: string; oldTime: string; newTime: string; deadline: string;
  reason: string; responseReason: string; canAccept: boolean; canReject: boolean; canWithdraw: boolean }
Page({
  data: { busy: false, submitting: false, slotsBusy: false, error: "", notice: "", stale: true, detail: null, items: [], page: 0,
    more: true, date: "", slots: [], slotId: "", reason: "", unconfirmed: false, pendingLabel: "",
    cards: [], slotCards: [], canPropose: false, currentTime: "", currentStatus: "" } as AppointmentChangesState & {
      cards: ChangeCard[]; slotCards: Array<{ id: string; label: string; count: number }>;
      canPropose: boolean; currentTime: string; currentStatus: string },
  model: null as ReturnType<typeof createAppointmentChangesModel> | null,
  timer: undefined as ReturnType<typeof setInterval> | undefined,
  onLoad(query: Record<string, string | undefined>) {
    if (!query.appointmentId || !/^[1-9][0-9]*$/.test(query.appointmentId)) { this.setData({ error: "预约编号无效" }); return; }
    this.model = createAppointmentChangesModel(applicationApi(), query.appointmentId, state => {
      const enabled = !state.stale && !state.unconfirmed && appointmentMayChange(state.detail);
      this.setData({ ...state, currentTime: state.detail ? appointmentTime(state.detail.appointment) : "",
        currentStatus: state.detail ? appointmentStatusLabel(state.detail.appointment.status) : "",
        canPropose: enabled && state.page > 0 && !state.items.some(item => changeStatus(item) === "OPEN"),
        cards: state.items.map(item => {
          const actions = enabled ? ownerChangeActions(item) : [];
          return { id: item.id, statusLabel: changeStatusLabels[changeStatus(item)], proposer: item.proposerType === "USER" ? "主人" : "医生",
            oldTime: shanghaiLabel(item.oldStartAt), newTime: shanghaiLabel(item.newStartAt), deadline: shanghaiLabel(item.expiresAt),
            reason: item.reason, responseReason: item.responseReason ?? "", canAccept: actions.includes("accept"), canReject: actions.includes("reject"), canWithdraw: actions.includes("withdraw") };
        }),
        slotCards: state.slots.map(slot => ({ id: slot.id, label: bookingSlotLabel(slot), count: slot.availableCount })),
      });
    });
  },
  onShow() {
    if (this.timer) clearInterval(this.timer);
    if (this.model) { void this.model.load(); this.timer = setInterval(() => this.model?.tick(), 1000); }
  },
  onHide() { if (this.timer) clearInterval(this.timer); this.timer = undefined; this.model?.pause(); },
  onUnload() { if (this.timer) clearInterval(this.timer); this.timer = undefined; this.model?.dispose(); this.model = null; },
  reload() { void this.model?.load(); },
  more() { void this.model?.load(false); },
  dateChanged(event: WechatMiniprogram.CustomEvent<{ value: string }>) { void this.model?.setDate(event.detail.value); },
  refreshSlots() { void this.model?.loadSlots(); },
  selectSlot(event: WechatMiniprogram.CustomEvent) { const id: unknown = event.currentTarget.dataset.id; if (typeof id === "string") this.model?.selectSlot(id); },
  reason(event: WechatMiniprogram.CustomEvent<{ value: string }>) { this.model?.editReason(event.detail.value); },
  propose() {
    if (!this.data.canPropose || this.data.submitting || this.data.busy) return;
    wx.showModal({ title: "提出改期申请", content: "原预约继续有效，新时段不预占名额，须由接诊医生接受。",
      success: result => { if (result.confirm) void this.model?.propose(); } });
  },
  respond(event: WechatMiniprogram.CustomEvent) {
    const id: unknown = event.currentTarget.dataset.id; const action: unknown = event.currentTarget.dataset.action;
    if (typeof id !== "string" || !["accept", "reject", "withdraw"].includes(String(action)) || this.data.submitting || this.data.busy) return;
    const card = this.data.cards.find(item => item.id === id); const kind = action as ChangeAction;
    if (!card || !(kind === "accept" ? card.canAccept : kind === "reject" ? card.canReject : card.canWithdraw)) return;
    if (kind === "reject" && (!this.data.reason.trim() || this.data.reason.trim().length > 500)) { this.setData({ error: "请先填写1～500字拒绝原因" }); return; }
    wx.showModal({ title: { accept: "接受医生改期", reject: "拒绝医生改期", withdraw: "撤回我的申请" }[kind],
      content: `${card.oldTime} → ${card.newTime}。接受以目标余量和服务端校验为准；失败时原预约不变。`,
      success: result => { if (result.confirm) void this.model?.respond(id, kind, this.data.reason); } });
  },
  confirmOperation() { void this.model?.confirmOperation(); },
  back() { wx.navigateBack(); },
  list() { wx.redirectTo({ url: "/pages/appointments/list" }); },
});
