import type { HospitalView, PublicGuideDetail, PublicGuideSummary, PublicHealthStandardView } from "../generated/api-types";
import { accountError, type MiniClient } from "./account";
import { MiniApiError } from "./client";
import { freshFilePreview } from "./files";

export interface GuideFilters { speciesCode: string; categoryCode: string; keyword: string }
export interface StandardQuery { speciesCode: string; metricCode: string; ageMonths: string }
export interface HealthContentState {
  guidesBusy: boolean; guidesError: string; guides: PublicGuideSummary[]; guidePage: number; moreGuides: boolean; guideFilters: GuideFilters;
  standardsBusy: boolean; standardsError: string; standards: PublicHealthStandardView[]; standardQuery: StandardQuery; standardsLoaded: boolean;
  hospitalBusy: boolean; hospitalError: string; hospital: HospitalView | null;
}
export function createHealthContentModel(api: MiniClient, emit: (state: HealthContentState) => void) {
  const state: HealthContentState = { guidesBusy: false, guidesError: "", guides: [], guidePage: 0, moreGuides: true,
    guideFilters: { speciesCode: "", categoryCode: "", keyword: "" }, standardsBusy: false, standardsError: "", standards: [], standardsLoaded: false,
    standardQuery: { speciesCode: "CAT", metricCode: "TEMPERATURE", ageMonths: "" }, hospitalBusy: false, hospitalError: "", hospital: null };
  let alive = true; let context = 0; let guideEpoch = 0; let standardEpoch = 0; let hospitalEpoch = 0;
  const publish = (patch: Partial<HealthContentState>) => { if (alive) { Object.assign(state, patch); emit({ ...state }); } };
  const valid = (own: number) => alive && own === context;
  const unsubscribe = api.onSessionCleared(() => { context++; guideEpoch++; standardEpoch++; hospitalEpoch++;
    publish({ guidesBusy: false, guidesError: "登录状态已变更，请重新加载", guides: [], guidePage: 0, moreGuides: true,
      standardsBusy: false, standardsError: "", standards: [], standardsLoaded: false, hospitalBusy: false, hospital: null,
      guideFilters: { speciesCode: "", categoryCode: "", keyword: "" }, standardQuery: { speciesCode: "CAT", metricCode: "TEMPERATURE", ageMonths: "" } });
  });
  return { state,
    async guides(reset = true, input = state.guideFilters) {
      if (!alive || !reset && (state.guidesBusy || !state.moreGuides)) return false;
      const filters = { speciesCode: input.speciesCode.trim(), categoryCode: input.categoryCode.trim(), keyword: input.keyword.trim() };
      if (filters.speciesCode.length > 32 || filters.categoryCode.length > 64 || filters.keyword.length > 100) {
        publish({ guidesError: "筛选内容过长，请缩短后查询" }); return false;
      }
      const own = ++guideEpoch; const started = context; const page = reset ? 1 : state.guidePage + 1;
      publish({ guidesBusy: true, guidesError: "", ...(reset ? { guideFilters: filters, guides: [] } : {}) });
      try {
        const result = await api.get("/health/guides", { query: { page, pageSize: 20, speciesCode: filters.speciesCode || undefined,
          categoryCode: filters.categoryCode || undefined, keyword: filters.keyword || undefined } });
        if (!valid(started) || own !== guideEpoch) return false;
        const guides = reset ? result.items : [...state.guides, ...result.items.filter(item => !state.guides.some(old => old.guideId === item.guideId))];
        publish({ guides, guidePage: page, moreGuides: result.items.length > 0 && guides.length < Number(result.total) }); return true;
      } catch (error) { if (valid(started) && own === guideEpoch) publish({ guidesError: accountError(error) }); return false; }
      finally { if (valid(started) && own === guideEpoch) publish({ guidesBusy: false }); }
    },
    async standards(input: StandardQuery) {
      if (!alive) return false;
      const query = { speciesCode: input.speciesCode.trim().toUpperCase(), metricCode: input.metricCode.trim().toUpperCase(), ageMonths: input.ageMonths.trim() };
      const age = query.ageMonths ? Number(query.ageMonths) : undefined;
      if (!/^[A-Z0-9_]{2,32}$/.test(query.speciesCode) || !/^[A-Z0-9_]{2,64}$/.test(query.metricCode)
        || age !== undefined && (!/^\d+$/.test(query.ageMonths) || !Number.isSafeInteger(age) || age > 2147483647)) {
        publish({ standardsError: "请选择有效物种、指标和非负整数月龄；未知年龄请留空" }); return false;
      }
      const own = ++standardEpoch; const started = context;
      publish({ standardsBusy: true, standardsError: "", standards: [], standardsLoaded: false, standardQuery: query });
      try {
        const standards = await api.get("/health/standards", { query: { speciesCode: query.speciesCode, metricCode: query.metricCode, ageMonths: age } });
        if (!valid(started) || own !== standardEpoch) return false;
        publish({ standards, standardsLoaded: true }); return true;
      } catch (error) { if (valid(started) && own === standardEpoch) publish({ standardsError: accountError(error) }); return false; }
      finally { if (valid(started) && own === standardEpoch) publish({ standardsBusy: false }); }
    },
    async hospital() {
      if (!alive || state.hospitalBusy) return false;
      const own = ++hospitalEpoch; const started = context; publish({ hospitalBusy: true, hospitalError: "" });
      try {
        const hospital = await api.get("/hospital", { authenticated: false });
        if (!valid(started) || own !== hospitalEpoch) return false;
        publish({ hospital }); return true;
      } catch (error) { if (valid(started) && own === hospitalEpoch) publish({ hospitalError: accountError(error) }); return false; }
      finally { if (valid(started) && own === hospitalEpoch) publish({ hospitalBusy: false }); }
    },
    pause() { guideEpoch++; standardEpoch++; hospitalEpoch++; publish({ guidesBusy: false, standardsBusy: false, hospitalBusy: false }); },
    dispose() { alive = false; context++; guideEpoch++; standardEpoch++; hospitalEpoch++; unsubscribe(); },
  };
}

export interface GuideDetailState { busy: boolean; error: string; guide: PublicGuideDetail | null }
export function createGuideDetailModel(api: MiniClient, guideId: string, emit: (state: GuideDetailState) => void,
  preview: (url: string, current: () => boolean) => void = () => {}) {
  const state: GuideDetailState = { busy: false, error: "", guide: null }; let alive = true; let generation = 0;
  const publish = (patch: Partial<GuideDetailState>) => { if (alive) { Object.assign(state, patch); emit({ ...state }); } };
  const valid = (own: number) => alive && own === generation;
  const unsubscribe = api.onSessionCleared(() => { generation++; publish({ busy: false, error: "登录状态已变更，请重新加载", guide: null }); });
  async function run(work: (own: number) => Promise<Partial<GuideDetailState>>) {
    if (!alive || state.busy) return false;
    const own = generation; publish({ busy: true, error: "" });
    try { const patch = await work(own); if (!valid(own)) return false; publish(patch); return true; }
    catch (error) { if (valid(own)) publish({ error: accountError(error), ...(error instanceof MiniApiError && [401, 403, 404].includes(error.status) ? { guide: null } : {}) }); return false; }
    finally { if (valid(own)) publish({ busy: false }); }
  }
  return { state,
    load: () => run(async () => ({ guide: await api.get("/health/guides/{guideId}", { pathParams: { guideId } }) })),
    previewCover: () => run(async own => {
      const fileId = state.guide?.coverFileId; if (!fileId) throw new MiniApiError(0, "INPUT_ERROR", "暂无封面图片");
      const url = await freshFilePreview(api, fileId, { businessType: "GUIDE", businessId: guideId });
      if (valid(own)) preview(url, () => valid(own)); return {};
    }),
    pause() { generation++; publish({ busy: false }); },
    dispose() { alive = false; generation++; unsubscribe(); },
  };
}
