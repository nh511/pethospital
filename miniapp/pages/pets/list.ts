import { createPetListModel, type PetListState } from "../../platform/pets";
import { applicationApi } from "../../platform/runtime";

Page({
  data: { busy: false, error: "", items: [], page: 0, hasMore: true, status: "ACTIVE" } as PetListState,
  model: null as ReturnType<typeof createPetListModel> | null,
  onLoad() { this.model = createPetListModel(applicationApi(), state => this.setData({ ...state })); },
  onShow() { void this.model?.load(true); },
  onHide() { this.model?.pause(); },
  onUnload() { this.model?.dispose(); this.model = null; },
  onReachBottom() { void this.model?.load(false); },
  loadMore() { void this.model?.load(false); },
  reload() { void this.model?.load(true); },
  filter(event: WechatMiniprogram.CustomEvent) {
    const status: unknown = event.currentTarget.dataset.status;
    if (status === "ACTIVE" || status === "ARCHIVED" || status === "ALL") void this.model?.filter(status);
  },
  create() { wx.navigateTo({ url: "/pages/pets/detail?create=1" }); },
  open(event: WechatMiniprogram.CustomEvent) {
    const id: unknown = event.currentTarget.dataset.id;
    if (typeof id === "string" && /^[1-9][0-9]*$/.test(id)) wx.navigateTo({ url: "/pages/pets/detail?petId=" + encodeURIComponent(id) });
  },
  login() { wx.navigateTo({ url: "/pages/account/account" }); },
});
