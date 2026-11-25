import { createAiSessionListModel, type AiSessionListState } from "../../platform/ai-sessions";
import { applicationApi } from "../../platform/runtime";
import { shanghaiLabel } from "../../platform/datetime";

Page({
  data: { busy: false, creating: false, error: "", sessions: [], sessionPage: 0, hasMore: true,
    pets: [], petPage: 0, hasMorePets: true, selectedPetId: "", petIndex: 0, sessionCards: [] } as AiSessionListState & {
      petIndex: number; sessionCards: Array<{ id: string; title: string; status: string; updated: string }>;
    },
  model: null as ReturnType<typeof createAiSessionListModel> | null,
  onLoad() {
    this.model = createAiSessionListModel(applicationApi(), state => this.setData({ ...state,
      petIndex: Math.max(0, state.pets.findIndex(pet => pet.id === state.selectedPetId)),
      sessionCards: state.sessions.map(session => ({ id: session.sessionId, title: session.title,
        status: session.status === "OPEN" ? "可继续" : "已关闭（只读）", updated: shanghaiLabel(session.lastMessageAt ?? session.createdAt) })),
    }), sessionId => wx.navigateTo({ url: "/pages/ai/chat?sessionId=" + sessionId }));
  },
  onShow() { void this.model?.load(true); },
  onHide() { this.model?.pause(); },
  onUnload() { this.model?.dispose(); this.model = null; },
  onReachBottom() { void this.model?.load(false); },
  more() { void this.model?.load(false); },
  morePets() { void this.model?.morePets(); },
  reload() { void this.model?.load(true); },
  selectPet(event: WechatMiniprogram.CustomEvent<{ value: string }>) {
    const pet = this.data.pets[Number(event.detail.value)]; if (pet) this.model?.select(pet.id);
  },
  create(event: WechatMiniprogram.CustomEvent<{ value: { title?: string } }>) { void this.model?.create(event.detail.value.title ?? ""); },
  open(event: WechatMiniprogram.CustomEvent) {
    const id: unknown = event.currentTarget.dataset.id;
    if (typeof id === "string" && /^[1-9][0-9]*$/.test(id)) wx.navigateTo({ url: "/pages/ai/chat?sessionId=" + id });
  },
  account() { wx.navigateTo({ url: "/pages/account/account" }); },
  pets() { wx.navigateTo({ url: "/pages/pets/list" }); },
});
