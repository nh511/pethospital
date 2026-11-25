import { createGuideDetailModel, type GuideDetailState } from "../../platform/health-content";
import { shanghaiLabel } from "../../platform/datetime";
import { applicationApi } from "../../platform/runtime";
Page({
  data: { busy: false, error: "", guide: null, published: "" } as GuideDetailState & { published: string },
  model: null as ReturnType<typeof createGuideDetailModel> | null,
  onLoad(query: Record<string, string | undefined>) {
    if (!query.guideId || !/^[1-9][0-9]*$/.test(query.guideId)) { this.setData({ error: "科普编号无效" }); return; }
    this.model = createGuideDetailModel(applicationApi(), query.guideId,
      state => this.setData({ ...state, published: state.guide ? shanghaiLabel(state.guide.publishedAt) : "" }),
      (url, current) => wx.previewImage({ current: url, urls: [url], fail: () => { if (current()) this.setData({ error: "封面预览失败，请重新取票" }); } }));
  },
  onShow() { void this.model?.load(); },
  onHide() { this.model?.pause(); },
  onUnload() { this.model?.dispose(); this.model = null; },
  reload() { void this.model?.load(); },
  cover() { void this.model?.previewCover(); },
  account() { wx.navigateTo({ url: "/pages/account/account" }); },
});
