import type { FileView, MedicalReadContent, MedicalRecordDetail, MedicalRecordSummary, MedicalVersionView, TimelineItem, TimelineType } from "../generated/api-types";
import { accountError, type MiniClient } from "./account";
import { MiniApiError } from "./client";
import { shanghaiLabel } from "./datetime";
import { freshFilePreview } from "./files";

export interface ArchiveState {
  busy: boolean; error: string; petName: string; archived: boolean; filter: TimelineType | "ALL";
  timeline: Array<TimelineItem & { key: string; time: string }>; cursor: string | null; timelineLoaded: boolean;
  records: MedicalRecordSummary[]; recordPage: number; moreRecords: boolean;
}
export function createHealthArchiveModel(api: MiniClient, petId: string, emit: (state: ArchiveState) => void) {
  const state: ArchiveState = { busy: false, error: "", petName: "", archived: false, filter: "ALL", timeline: [], cursor: null,
    timelineLoaded: false, records: [], recordPage: 0, moreRecords: true };
  let alive = true; let generation = 0;
  const publish = (patch: Partial<ArchiveState>) => { if (alive) { Object.assign(state, patch); emit({ ...state }); } };
  const unsubscribe = api.onSessionCleared(() => { generation++; publish({ busy: false, petName: "", archived: false,
    timeline: [], cursor: null, timelineLoaded: false, records: [], recordPage: 0, moreRecords: true, error: "登录状态已变更，请重新加载" }); });
  async function run(work: () => Promise<Partial<ArchiveState>>) {
    if (!alive || state.busy) return false;
    const own = generation; publish({ busy: true, error: "" });
    try { const patch = await work(); if (!alive || own !== generation) return false; publish(patch); return true; }
    catch (error) {
      if (own === generation) publish({ error: accountError(error),
        ...(error instanceof MiniApiError && [401, 403, 404].includes(error.status) ? { timeline: [], records: [], petName: "" } : {}) });
      return false;
    } finally { if (own === generation) publish({ busy: false }); }
  }
  async function timeline(reset: boolean) {
    const cursor = reset ? undefined : state.cursor ?? undefined;
    const result = await api.get("/pets/{petId}/timeline", { pathParams: { petId },
      query: { pageSize: 20, cursor, type: state.filter === "ALL" ? undefined : state.filter } });
    if (result.nextCursor !== null && result.nextCursor === cursor) throw new MiniApiError(502, "INVALID_TIMELINE_CURSOR", "时间线游标未推进，请重新加载");
    const cards = result.items.map(item => ({ ...item, key: `${item.type}:${item.id}`, time: shanghaiLabel(item.occurredAt) }));
    return { timeline: reset ? cards : [...state.timeline, ...cards.filter(item => !state.timeline.some(old => old.key === item.key))],
      cursor: result.nextCursor, timelineLoaded: true };
  }
  return { state,
    load: () => run(async () => {
      const [pet, logs, records] = await Promise.all([
        api.get("/pets/{petId}", { pathParams: { petId } }), timeline(true),
        api.get("/pets/{petId}/medical-records", { pathParams: { petId }, query: { page: 1, pageSize: 20 } }),
      ]);
      if (records.items.some(record => record.status !== "SUBMITTED" || record.petId !== petId)) throw new MiniApiError(502, "INVALID_RECORD", "正式病历数据异常");
      return { ...logs, petName: pet.name, archived: pet.status === "ARCHIVED", records: records.items, recordPage: 1,
        moreRecords: records.items.length > 0 && records.items.length < Number(records.total) };
    }),
    filter(filter: TimelineType | "ALL") {
      if (!alive || state.busy || !["ALL", "LOG", "MEDICAL", "AI", "APPOINTMENT"].includes(filter)) return Promise.resolve(false);
      publish({ filter, timeline: [], cursor: null, timelineLoaded: false }); return run(() => timeline(true));
    },
    moreTimeline: () => state.timelineLoaded && !state.cursor ? Promise.resolve(false) : run(() => timeline(!state.timelineLoaded)),
    moreRecords: () => !state.moreRecords ? Promise.resolve(false) : run(async () => {
      const result = await api.get("/pets/{petId}/medical-records", { pathParams: { petId }, query: { page: state.recordPage + 1, pageSize: 20 } });
      if (result.items.some(record => record.status !== "SUBMITTED" || record.petId !== petId)) throw new MiniApiError(502, "INVALID_RECORD", "正式病历数据异常");
      const records = [...state.records, ...result.items.filter(item => !state.records.some(old => old.id === item.id))];
      return { records, recordPage: state.recordPage + 1, moreRecords: result.items.length > 0 && records.length < Number(result.total) };
    }),
    pause() { generation++; publish({ busy: false }); },
    dispose() { alive = false; generation++; unsubscribe(); },
  };
}

export interface MedicalVersionCard { id: string; revisionNo: number; doctorName: string; reason: string; time: string; changedFields: string[] }
export interface OwnerMedicalState {
  busy: boolean; error: string; record: MedicalRecordDetail["record"] | null; content: MedicalReadContent | null;
  versions: MedicalVersionCard[]; page: number; more: boolean; selectedVersionId: string; snapshotLabel: string;
}
export function createOwnerMedicalModel(api: MiniClient, petId: string, recordId: string, emit: (state: OwnerMedicalState) => void,
  preview: (file: FileView, url: string, stillCurrent: () => boolean) => void = () => {}) {
  const state: OwnerMedicalState = { busy: false, error: "", record: null, content: null, versions: [], page: 0, more: true,
    selectedVersionId: "", snapshotLabel: "" };
  let alive = true; let generation = 0; const snapshots = new Map<string, MedicalVersionView>();
  const publish = (patch: Partial<OwnerMedicalState>) => { if (alive) { Object.assign(state, patch); emit({ ...state }); } };
  const valid = (own: number) => alive && generation === own;
  const unsubscribe = api.onSessionCleared(() => { generation++; snapshots.clear(); publish({ busy: false, error: "登录状态已变更，请重新加载",
    record: null, content: null, versions: [], page: 0, more: true, selectedVersionId: "", snapshotLabel: "" }); });
  async function run(work: (own: number) => Promise<Partial<OwnerMedicalState>>) {
    if (!alive || state.busy) return false;
    const own = generation; publish({ busy: true, error: "" });
    try { const patch = await work(own); if (!valid(own)) return false; publish(patch); return true; }
    catch (error) {
      if (valid(own)) {
        if (error instanceof MiniApiError && [401, 403, 404].includes(error.status)) {
          snapshots.clear(); publish({ record: null, content: null, versions: [], selectedVersionId: "", snapshotLabel: "" });
        }
        publish({ error: accountError(error) });
      }
      return false;
    } finally { if (valid(own)) publish({ busy: false }); }
  }
  const cards = (items: MedicalVersionView[]) => items.map(item => ({ id: item.id, revisionNo: item.revisionNo,
    doctorName: item.doctorName, reason: item.reason, time: shanghaiLabel(item.createdAt), changedFields: item.changedFields }));
  return { state,
    load: () => run(async own => {
      const detail = await api.get("/medical-records/{recordId}", { pathParams: { recordId } });
      if (!valid(own)) return {};
      if (detail.record.status !== "SUBMITTED" || detail.record.petId !== petId) throw new MiniApiError(404, "MEDICAL_RECORD_NOT_FOUND", "正式病历不存在");
      const versions = await api.get("/medical-records/{recordId}/versions", { pathParams: { recordId }, query: { page: 1, pageSize: 20 } });
      if (!valid(own)) return {};
      snapshots.clear(); for (const version of versions.items) snapshots.set(version.id, version);
      const current = versions.items.find(item => item.revisionNo === detail.record.revisionNo);
      // Bind attachments only to the exact immutable version; a concurrent revision requires a new read.
      const matching = current && JSON.stringify(current.after) === JSON.stringify(detail.content);
      return { record: detail.record, content: detail.content, versions: cards(versions.items), page: 1,
        more: versions.items.length > 0 && versions.items.length < Number(versions.total), selectedVersionId: matching ? current.id : "",
        snapshotLabel: `当前正式病历 · 第${detail.record.revisionNo}版`,
        ...(matching ? {} : { error: "病历版本同步中，附件暂不可打开，请刷新核对" }) };
    }),
    more: () => !state.record || !state.more ? Promise.resolve(false) : run(async own => {
      const result = await api.get("/medical-records/{recordId}/versions", { pathParams: { recordId }, query: { page: state.page + 1, pageSize: 20 } });
      if (!valid(own)) return {};
      const added = result.items.filter(item => !snapshots.has(item.id)); for (const item of result.items) snapshots.set(item.id, item);
      const versions = [...state.versions, ...cards(added)];
      return { versions, page: state.page + 1, more: result.items.length > 0 && versions.length < Number(result.total) };
    }),
    selectVersion(id: string) {
      if (!alive || state.busy || !state.record) return;
      const version = snapshots.get(id); if (!version) return;
      publish({ selectedVersionId: id, content: version.after, snapshotLabel: `历史正式快照 · 第${version.revisionNo}版`, error: "" });
    },
    preview: (fileId: string) => run(async own => {
      const versionId = state.selectedVersionId; const version = snapshots.get(versionId);
      if (!version || !state.content?.attachmentIds.includes(fileId) || !version.after.attachmentIds.includes(fileId)) {
        throw new MiniApiError(0, "INPUT_ERROR", "附件不属于当前正式版本，请刷新或选择历史版本");
      }
      const file = await api.get("/files/{fileId}", { pathParams: { fileId } });
      if (!valid(own)) return {};
      const url = await freshFilePreview(api, fileId, { businessType: "MEDICAL_VERSION", businessId: versionId });
      if (valid(own)) preview(file, url, () => valid(own) && state.selectedVersionId === versionId);
      return {};
    }),
    pause() { generation++; publish({ busy: false }); },
    dispose() { alive = false; generation++; snapshots.clear(); unsubscribe(); },
  };
}
