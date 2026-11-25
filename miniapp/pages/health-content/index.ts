import { createHealthContentModel, type HealthContentState } from "../../platform/health-content";
import { hospitalMap, hospitalPhone } from "../../platform/ai-safety";
import { shanghaiLabel } from "../../platform/datetime";
import { applicationApi } from "../../platform/runtime";
const species = ["CAT", "DOG", "OTHER"];
const metrics = ["TEMPERATURE", "WEIGHT_KG", "HEART_RATE", "RESPIRATORY_RATE", ""];
const speciesNames: Record<string, string> = { CAT: "猫", DOG: "犬", OTHER: "其他物种" };
const metricNames: Record<string, string> = { TEMPERATURE: "体温", WEIGHT_KG: "体重", HEART_RATE: "心率", RESPIRATORY_RATE: "呼吸频率" };
Page({
  data: { guidesBusy: false, guidesError: "", guides: [], guidePage: 0, moreGuides: true, guideFilters: { speciesCode: "", categoryCode: "", keyword: "" },
    standardsBusy: false, standardsError: "", standards: [], standardsLoaded: false, standardQuery: { speciesCode: "CAT", metricCode: "TEMPERATURE", ageMonths: "" },
    hospitalBusy: false, hospitalError: "", hospital: null, guideSpecies: ["全部物种", "猫", "犬", "其他物种"], guideSpeciesIndex: 0,
    speciesLabels: ["猫", "犬", "其他物种"], speciesIndex: 0, metricLabels: ["体温", "体重", "心率", "呼吸频率", "医院其他指标"], metricIndex: 0,
    guideCards: [], standardCards: [], hasPhone: false, hasMap: false, resultConditions: "" } as HealthContentState & {
      guideSpecies: string[]; guideSpeciesIndex: number; speciesLabels: string[]; speciesIndex: number; metricLabels: string[]; metricIndex: number;
      guideCards: Array<{ id: string; title: string; source: string; species: string; time: string }>;
      standardCards: Array<{ id: string; name: string; age: string; range: string; description: string; conditions: string; source: string }>;
      hasPhone: boolean; hasMap: boolean; resultConditions: string },
  model: null as ReturnType<typeof createHealthContentModel> | null,
  onLoad() {
    this.model = createHealthContentModel(applicationApi(), state => this.setData({ ...state,
      guideCards: state.guides.map(item => ({ id: item.guideId, title: item.title, source: item.sourceNote, species: speciesNames[item.speciesCode] ?? item.speciesCode, time: shanghaiLabel(item.publishedAt) })),
      standardCards: state.standards.map(item => ({ id: item.standardId, name: item.name,
        age: item.ageMinMonths === null ? "通用年龄条件" : `${item.ageMinMonths}～${item.ageMaxMonths}月龄`,
        range: item.referenceMin === null || item.referenceMax === null ? "文字参考，请阅读说明" : `${item.referenceMin}～${item.referenceMax} ${item.unit ?? ''}`,
        description: item.description, conditions: item.conditionsNote, source: item.sourceNote })),
      hasPhone: !!hospitalPhone(state.hospital), hasMap: !!hospitalMap(state.hospital),
      resultConditions: `${speciesNames[state.standardQuery.speciesCode] ?? state.standardQuery.speciesCode} · ${state.standardQuery.ageMonths === "" ? '年龄未知（仅匹配通用标准）' : state.standardQuery.ageMonths+'月龄'} · ${metricNames[state.standardQuery.metricCode] ?? state.standardQuery.metricCode}`,
    }));
  },
  onShow() { void this.model?.guides(); void this.model?.hospital(); },
  onHide() { this.model?.pause(); },
  onUnload() { this.model?.dispose(); this.model = null; },
  guideSpeciesChanged(event: WechatMiniprogram.CustomEvent<{ value: string }>) { this.setData({ guideSpeciesIndex: Number(event.detail.value) }); },
  speciesChanged(event: WechatMiniprogram.CustomEvent<{ value: string }>) { this.setData({ speciesIndex: Number(event.detail.value) }); },
  metricChanged(event: WechatMiniprogram.CustomEvent<{ value: string }>) { this.setData({ metricIndex: Number(event.detail.value) }); },
  search(event: WechatMiniprogram.CustomEvent<{ value: { keyword?: string } }>) {
    void this.model?.guides(true, { speciesCode: this.data.guideSpeciesIndex ? species[this.data.guideSpeciesIndex - 1] : "", categoryCode: "", keyword: event.detail.value.keyword ?? "" });
  },
  moreGuides() { void this.model?.guides(false); },
  openGuide(event: WechatMiniprogram.CustomEvent) {
    const id: unknown = event.currentTarget.dataset.id; if (typeof id === "string" && this.data.guides.some(item => item.guideId === id)) wx.navigateTo({ url: `/pages/health-content/guide?guideId=${id}` });
  },
  queryStandards(event: WechatMiniprogram.CustomEvent<{ value: { ageMonths?: string; otherMetric?: string } }>) {
    void this.model?.standards({ speciesCode: species[this.data.speciesIndex], metricCode: metrics[this.data.metricIndex] || event.detail.value.otherMetric || "", ageMonths: event.detail.value.ageMonths ?? "" });
  },
  reloadHospital() { void this.model?.hospital(); },
  callHospital() { const phoneNumber = hospitalPhone(this.data.hospital); if (phoneNumber) wx.makePhoneCall({ phoneNumber, fail: () => { if (this.model) this.setData({ hospitalError: "拨号未完成，可复制号码联系医院" }); } }); },
  map() { const location = hospitalMap(this.data.hospital); if (location) wx.openLocation({ ...location, fail: () => { if (this.model) this.setData({ hospitalError: "地图未打开，可复制地址" }); } }); },
  copyAddress() { const data = this.data.hospital?.address; if (data && data !== "请配置医院地址") wx.setClipboardData({ data }); },
  account() { wx.navigateTo({ url: "/pages/account/account" }); },
});
