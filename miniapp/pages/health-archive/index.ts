import { createHealthArchiveModel, type ArchiveState } from "../../platform/health-archive";
import type { TimelineType } from "../../generated/api-types";
import { shanghaiLabel } from "../../platform/datetime";
import { applicationApi } from "../../platform/runtime";
const filters: Array<TimelineType | "ALL"> = ["ALL", "LOG", "MEDICAL", "AI", "APPOINTMENT"];
const labels = { LOG: "主人健康日志", MEDICAL: "正式病历", AI: "AI 问诊", APPOINTMENT: "就诊预约" };
Page({
  data: { busy: false, error: "", petName: "", archived: false, filter: "ALL", timeline: [], cursor: null, timelineLoaded: false,
    records: [], recordPage: 0, moreRecords: true, filters: ["全部", "主人日志", "正式病历", "AI问诊", "预约"], filterIndex: 0,
    events: [], recordCards: [] } as ArchiveState & { filters: string[]; filterIndex: number;
      events: Array<{ key: string; label: string; time: string; summary: string }>;
      recordCards: Array<{ id: string; doctorName: string; time: string; revisionNo: number }> },
  petId: "",
  model: null as ReturnType<typeof createHealthArchiveModel> | null,
  onLoad(query: Record<string, string | undefined>) {
    if (!query.petId || !/^[1-9][0-9]*$/.test(query.petId)) { this.setData({ error: "宠物编号无效" }); return; }
    this.petId = query.petId; this.model = createHealthArchiveModel(applicationApi(), this.petId, state => this.setData({ ...state,
      filterIndex: Math.max(0, filters.indexOf(state.filter)),
      events: state.timeline.map(item => ({ key: item.key, label: labels[item.type], time: item.time, summary: item.summary })),
      recordCards: state.records.map(item => ({ id: item.id, doctorName: item.doctorName, time: shanghaiLabel(item.submittedAt), revisionNo: item.revisionNo })),
    }));
  },
  onShow() { void this.model?.load(); },
  onHide() { this.model?.pause(); },
  onUnload() { this.model?.dispose(); this.model = null; },
  reload() { void this.model?.load(); },
  filterChanged(event: WechatMiniprogram.CustomEvent<{ value: string }>) { const type = filters[Number(event.detail.value)]; if (type) void this.model?.filter(type); },
  moreTimeline() { void this.model?.moreTimeline(); },
  moreRecords() { void this.model?.moreRecords(); },
  openRecord(event: WechatMiniprogram.CustomEvent) {
    const id: unknown = event.currentTarget.dataset.id;
    if (this.petId && typeof id === "string" && this.data.records.some(item => item.id === id)) wx.navigateTo({ url: `/pages/health-archive/record?petId=${this.petId}&recordId=${id}` });
  },
  openEvent(event: WechatMiniprogram.CustomEvent) {
    const key: unknown = event.currentTarget.dataset.key; const item = this.data.timeline.find(row => row.key === key); if (!item) return;
    const url = item.type === "LOG" ? `/pages/health-logs/detail?petId=${this.petId}&logId=${item.id}`
      : item.type === "MEDICAL" ? `/pages/health-archive/record?petId=${this.petId}&recordId=${item.id}`
      : item.type === "AI" ? `/pages/ai/chat?sessionId=${item.id}` : `/pages/appointments/detail?appointmentId=${item.id}`;
    wx.navigateTo({ url });
  },
  account() { wx.navigateTo({ url: "/pages/account/account" }); },
});
