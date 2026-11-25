import { createNoticeModel, type NoticeState } from "../../platform/notices";
import { applicationApi } from "../../platform/runtime";
import { shanghaiLabel } from "../../platform/datetime";
Page({
  data: { busy: false, marking: false, error: "", items: [], page: 0, more: true, unreadOnly: false, unconfirmedId: "", cards: [] } as NoticeState & {
    cards: Array<{ id: string; title: string; body: string; time: string; read: boolean }> },
  model: null as ReturnType<typeof createNoticeModel> | null,
  opening: false,
  onLoad() { this.model = createNoticeModel(applicationApi(), state => this.setData({ ...state,
    cards: state.items.map(item => ({ id: item.id, title: item.title, body: item.body, time: shanghaiLabel(item.createdAt), read: !!item.readAt })) })); },
  onShow() { void this.model?.load(); },
  onHide() { this.model?.pause(); },
  onUnload() { this.model?.dispose(); this.model = null; },
  reload() { void this.model?.load(); },
  more() { void this.model?.load(false); },
  toggleUnread(event: WechatMiniprogram.CustomEvent<{ value: boolean }>) { void this.model?.load(true, event.detail.value); },
  async read(event: WechatMiniprogram.CustomEvent) {
    const id: unknown = event.currentTarget.dataset.id;
    if (typeof id === "string" && await this.model?.read(id) && this.data.unreadOnly) await this.model?.load();
  },
  async confirmRead() { if (await this.model?.confirmRead() && this.data.unreadOnly) await this.model?.load(); },
  async open(event: WechatMiniprogram.CustomEvent) {
    const id: unknown = event.currentTarget.dataset.id; if (typeof id !== "string" || this.opening) return;
    this.opening = true;
    try { const url = await this.model?.resourceRoute(id); if (url && this.model && this.data.items.some(item => item.id === id)) wx.navigateTo({ url }); } finally { this.opening = false; }
  },
  account() { wx.navigateTo({ url: "/pages/account/account" }); },
});
