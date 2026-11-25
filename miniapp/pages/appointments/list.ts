import { createAppointmentListModel, type AppointmentListState } from "../../platform/appointments";
import { applicationApi } from "../../platform/runtime";

Page({
  data: { busy: false, error: "", items: [], page: 0, hasMore: true } as AppointmentListState,
  model: null as ReturnType<typeof createAppointmentListModel> | null,
  onLoad() { this.model = createAppointmentListModel(applicationApi(), state => this.setData({ ...state })); },
  onShow() { void this.model?.load(true); },
  onHide() { this.model?.pause(); },
  onUnload() { this.model?.dispose(); this.model = null; },
  onReachBottom() { void this.model?.load(false); },
  reload() { void this.model?.load(true); },
  more() { void this.model?.load(false); },
  create() { wx.navigateTo({ url: "/pages/appointments/create" }); },
  account() { wx.navigateTo({ url: "/pages/account/account" }); },
  open(event: WechatMiniprogram.CustomEvent) {
    const id: unknown = event.currentTarget.dataset.id;
    if (typeof id === "string" && /^[1-9][0-9]*$/.test(id)) wx.navigateTo({ url: `/pages/appointments/detail?appointmentId=${id}` });
  },
});
