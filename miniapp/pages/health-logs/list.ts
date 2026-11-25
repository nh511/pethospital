import { createHealthLogListModel, type HealthLogListState } from "../../platform/health-logs";
import { applicationApi } from "../../platform/runtime";

Page({
  data: { busy: false, error: "", petName: "", archived: true, items: [], page: 0, hasMore: true } as HealthLogListState,
  petId: "",
  model: null as ReturnType<typeof createHealthLogListModel> | null,
  onLoad(query: Record<string, string | undefined>) {
    if (!query.petId || !/^[1-9][0-9]*$/.test(query.petId)) { this.setData({ error: "宠物编号无效" }); return; }
    this.petId = query.petId;
    this.model = createHealthLogListModel(applicationApi(), this.petId, state => this.setData({ ...state }));
  },
  onShow() { void this.model?.load(true); },
  onHide() { this.model?.pause(); },
  onUnload() { this.model?.dispose(); this.model = null; },
  onReachBottom() { void this.model?.load(false); },
  more() { void this.model?.load(false); },
  reload() { void this.model?.load(true); },
  create() { if (this.petId && !this.data.archived) wx.navigateTo({ url: `/pages/health-logs/detail?petId=${this.petId}&create=1` }); },
  open(event: WechatMiniprogram.CustomEvent) {
    const id: unknown = event.currentTarget.dataset.id;
    if (this.petId && typeof id === "string" && /^[1-9][0-9]*$/.test(id)) wx.navigateTo({ url: `/pages/health-logs/detail?petId=${this.petId}&logId=${id}` });
  },
});
