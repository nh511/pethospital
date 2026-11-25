import { appointmentStatusLabel, appointmentTime, createAppointmentDetailModel, mayCancelAppointment, type AppointmentDetailState } from "../../platform/appointments";
import { applicationApi } from "../../platform/runtime";
import { shanghaiLabel } from "../../platform/datetime";

Page({
  data: { busy: false, submitting: false, error: "", notice: "", detail: null, stale: true, reason: "", unconfirmed: false,
    canCancel: false, statusLabel: "", time: "", deadline: "", confirmed: "", started: "", completed: "", cancelled: "", cancelledBy: "" } as AppointmentDetailState & {
      canCancel: boolean; statusLabel: string; time: string; deadline: string; confirmed: string; started: string; completed: string; cancelled: string; cancelledBy: string },
  model: null as ReturnType<typeof createAppointmentDetailModel> | null,
  onLoad(query: Record<string, string | undefined>) {
    if (!query.appointmentId || !/^[1-9][0-9]*$/.test(query.appointmentId)) { this.setData({ error: "预约编号无效" }); return; }
    this.model = createAppointmentDetailModel(applicationApi(), query.appointmentId, state => {
      const detail = state.detail; const item = detail?.appointment;
      const by = detail?.cancelledBy;
      this.setData({ ...state, canCancel: !state.stale && !state.unconfirmed && mayCancelAppointment(detail),
        statusLabel: item ? appointmentStatusLabel(item.status) : "", time: item ? appointmentTime(item) : "",
        deadline: item?.status === "PENDING" ? shanghaiLabel(item.confirmDeadlineAt) : "",
        confirmed: detail?.confirmedAt ? shanghaiLabel(detail.confirmedAt) : "", started: detail?.startedAt ? shanghaiLabel(detail.startedAt) : "",
        completed: detail?.completedAt ? shanghaiLabel(detail.completedAt) : "", cancelled: detail?.cancelledAt ? shanghaiLabel(detail.cancelledAt) : "",
        cancelledBy: by ? { USER: "主人", DOCTOR: "医生", ADMIN: "管理员", SYSTEM: "系统" }[by] : "",
      });
    });
  },
  onShow() { void this.model?.load(); },
  onHide() { this.model?.pause(); },
  onUnload() { this.model?.dispose(); this.model = null; },
  reload() { void this.model?.load(); },
  reason(event: WechatMiniprogram.CustomEvent<{ value: string }>) { this.model?.editReason(event.detail.value); },
  cancel() {
    if (this.data.busy || this.data.submitting || !this.data.canCancel) return;
    if (!this.data.reason.trim() || this.data.reason.trim().length > 500) { this.setData({ error: "取消原因须为 1～500 个字符" }); return; }
    wx.showModal({ title: "确认取消预约", content: `${this.data.detail?.appointment.petName} · ${this.data.time}。取消后请重新查询时段余量。`,
      success: result => { if (result.confirm) void this.model?.cancel(); } });
  },
  confirmCancellation() { void this.model?.confirmCancellation(); },
  changes() { if (this.data.detail) wx.navigateTo({ url: `/pages/appointments/changes?appointmentId=${this.data.detail.appointment.id}` }); },
  list() { wx.redirectTo({ url: "/pages/appointments/list" }); },
  account() { wx.navigateTo({ url: "/pages/account/account" }); },
});
