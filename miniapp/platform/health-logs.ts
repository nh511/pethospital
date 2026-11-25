import type { FileView, HealthLogInput, HealthLogView } from "../generated/api-types";
import { accountError, type MiniClient } from "./account";
import { MiniApiError, type WriteOperation } from "./client";
import { shanghaiFields, shanghaiInstant, shanghaiLabel } from "./datetime";
import { freshFilePreview } from "./files";

export interface HealthLogForm {
  date: string; time: string; weight: string; dietNote: string; stoolNote: string;
  activityNote: string; symptomNote: string;
}
export interface LogAttachment { id: string; name: string }
export const emptyLogForm = (): HealthLogForm => ({ ...shanghaiFields(), weight: "", dietNote: "", stoolNote: "", activityNote: "", symptomNote: "" });
const invalid = (message: string) => new MiniApiError(0, "INPUT_ERROR", message);
const fromLog = (log: HealthLogView): HealthLogForm => ({ ...shanghaiFields(log.observedAt), weight: log.weightKg === null ? "" : String(log.weightKg),
  dietNote: log.dietNote ?? "", stoolNote: log.stoolNote ?? "", activityNote: log.activityNote ?? "", symptomNote: log.symptomNote ?? "" });
export function healthLogInput(form: HealthLogForm, attachmentIds: string[], original?: HealthLogView | null): HealthLogInput {
  let observedAt: string;
  try { observedAt = shanghaiInstant(form.date, form.time); }
  catch (error) { throw invalid(error instanceof Error ? error.message : "观察时间无效"); }
  if (original) {
    const old = shanghaiFields(original.observedAt);
    if (old.date === form.date && old.time === form.time) observedAt = original.observedAt;
  }
  const weight = form.weight.trim();
  if (weight && (!/^\d{1,4}(\.\d{1,2})?$/.test(weight) || Number(weight) <= 0)) throw invalid("体重须大于 0，最多四位整数和两位小数");
  const notes = { dietNote: form.dietNote.trim(), stoolNote: form.stoolNote.trim(), activityNote: form.activityNote.trim(), symptomNote: form.symptomNote.trim() };
  if (Object.values(notes).some(note => note.length > 10000)) throw invalid("每项自述不能超过 10000 个字符");
  if (!weight && !Object.values(notes).some(Boolean)) throw invalid("请填写体重或至少一项健康观察，不能提交空日志");
  if (attachmentIds.length > 20 || attachmentIds.some(id => !/^[1-9][0-9]*$/.test(id)) || new Set(attachmentIds).size !== attachmentIds.length) throw invalid("附件数量或编号无效");
  return { observedAt, ...(weight ? { weightKg: Number(weight) } : {}), ...notes, attachmentIds: [...attachmentIds] };
}
export interface HealthLogCard { id: string; observedLabel: string; weight: string; summary: string; attachmentCount: number }
export interface HealthLogListState {
  busy: boolean; error: string; petName: string; archived: boolean;
  items: HealthLogCard[]; page: number; hasMore: boolean;
}
export function createHealthLogListModel(api: MiniClient, petId: string, emit: (state: HealthLogListState) => void) {
  const state: HealthLogListState = { busy: false, error: "", petName: "", archived: true, items: [], page: 0, hasMore: true };
  let generation = 0;
  let alive = true;
  const publish = (patch: Partial<HealthLogListState>) => { if (alive) { Object.assign(state, patch); emit({ ...state }); } };
  const unsubscribe = api.onSessionCleared(() => { generation++; publish({ items: [], petName: "", archived: true, busy: false, error: "登录状态已变更，请重新加载" }); });
  async function load(reset: boolean) {
    if (!alive || state.busy || !reset && !state.hasMore) return false;
    const started = generation;
    const page = reset ? 1 : state.page + 1;
    publish({ busy: true, error: "" });
    try {
      const [pet, result] = await Promise.all([
        reset ? api.get("/pets/{petId}", { pathParams: { petId } }) : Promise.resolve(null),
        api.get("/pets/{petId}/health-logs", { pathParams: { petId }, query: { page, pageSize: 20 } }),
      ]);
      if (!alive || started !== generation) return false;
      // Limit list payload size; complete owner observations are fetched only on the detail page.
      const cards: HealthLogCard[] = result.items.map(log => ({ id: log.id, observedLabel: shanghaiLabel(log.observedAt),
        weight: log.weightKg === null ? "未记录体重" : `${log.weightKg} kg`,
        summary: [log.dietNote, log.stoolNote, log.activityNote, log.symptomNote].filter(Boolean).map(note => note!.slice(0, 100)).join(" · "),
        attachmentCount: log.attachmentIds.length }));
      const items = reset ? cards : [...state.items, ...cards.filter(card => !state.items.some(old => old.id === card.id))];
      publish({ ...(pet ? { petName: pet.name, archived: pet.status === "ARCHIVED" } : {}), items, page,
        hasMore: cards.length > 0 && items.length < Number(result.total) });
      return true;
    } catch (error) { if (started === generation) publish({ error: accountError(error) }); return false; }
    finally { if (started === generation) publish({ busy: false }); }
  }
  return { state, load,
    pause() { generation++; publish({ busy: false }); },
    dispose() { alive = false; generation++; unsubscribe(); },
  };
}
export interface HealthLogEditorState {
  busy: boolean; error: string; message: string; stale: boolean; archived: boolean; petName: string;
  log: HealthLogView | null; form: HealthLogForm; attachments: LogAttachment[];
  filePending: boolean; uploadProgress: number | null;
}
export function createHealthLogEditorModel(api: MiniClient, petId: string, initialLogId: string | undefined,
  emit: (state: HealthLogEditorState) => void, preview: (file: FileView, url: string) => void = () => {}) {
  let logId = initialLogId;
  const state: HealthLogEditorState = { busy: false, error: "", message: "", stale: true, archived: true, petName: "",
    log: null, form: emptyLogForm(), attachments: [], filePending: false, uploadProgress: null };
  let alive = true;
  let generation = 0;
  let activeUpload: ReturnType<MiniClient["upload"]> | undefined;
  const operations = new Map<string, WriteOperation>();
  const publish = (patch: Partial<HealthLogEditorState>) => { if (alive) { Object.assign(state, patch); emit({ ...state, form: { ...state.form } }); } };
  const unsubscribe = api.onSessionCleared(() => {
    generation++; activeUpload?.cancel(); operations.clear();
    publish({ busy: false, stale: true, archived: true, petName: "", log: null, form: emptyLogForm(), attachments: [], error: "登录状态已变更，请重新加载" });
  });
  async function run(work: () => Promise<Partial<HealthLogEditorState>>) {
    if (!alive || state.busy) return false;
    const started = generation; publish({ busy: true, error: "", message: "" });
    try { const patch = await work(); if (!alive || started !== generation) return false; publish(patch); return true; }
    catch (error) { if (started === generation) publish({ error: accountError(error), stale: state.stale || error instanceof MiniApiError && error.code === "VERSION_CONFLICT" }); return false; }
    finally { if (started === generation) publish({ busy: false }); }
  }
  function editable() { if (state.stale) throw invalid("请先加载最新日志"); if (state.archived) throw invalid("已归档宠物的历史日志只读"); }
  return {
    state,
    load: () => run(async () => {
      try {
        const [pet, log] = await Promise.all([api.get("/pets/{petId}", { pathParams: { petId } }),
          logId ? api.get("/pets/{petId}/health-logs/{logId}", { pathParams: { petId, logId } }) : Promise.resolve(null)]);
        return { petName: pet.name, archived: pet.status === "ARCHIVED", stale: false, log,
          form: log ? fromLog(log) : emptyLogForm(), attachments: log?.attachmentIds.map((id, index) => ({ id, name: `附件 ${index + 1}` })) ?? [], filePending: false };
      } catch (error) { publish({ stale: true }); throw error; }
    }),
    edit(patch: Partial<HealthLogForm>) { if (!state.busy && !state.stale && !state.archived) publish({ form: { ...state.form, ...patch } }); },
    discardPendingFile() { if (!state.busy) publish({ filePending: false }); },
    removeAttachment(id: string) {
      if (!state.busy && !state.stale && !state.archived) publish({ attachments: state.attachments.filter(item => item.id !== id) });
    },
    upload: (path: string) => run(async () => {
      editable(); if (state.attachments.length >= 20) throw invalid("最多 20 个附件，请先移除不需要的附件");
      publish({ filePending: true, uploadProgress: 0 });
      const started = generation;
      try {
        const key = await api.createWriteOperation();
        if (!alive || started !== generation) throw invalid("上传已取消");
        activeUpload = api.upload(path, "HEALTH_LOG", key, { onProgress: uploadProgress => publish({ uploadProgress }) });
        const file = await activeUpload.promise;
        const attachments = state.attachments.some(item => item.id === file.id) ? state.attachments : [...state.attachments, { id: file.id, name: file.originalName }];
        return { attachments, filePending: false, message: "附件已上传，保存日志后生效" };
      } finally { activeUpload = undefined; publish({ uploadProgress: null }); }
    }),
    preview: (id: string) => run(async () => {
      if (!state.attachments.some(item => item.id === id)) throw invalid("附件不在当前日志中");
      const file = await api.get("/files/{fileId}", { pathParams: { fileId: id } });
      const context = logId && state.log?.attachmentIds.includes(id) ? { businessType: "HEALTH_LOG" as const, businessId: logId } : {};
      const url = await freshFilePreview(api, id, context);
      if (alive) preview(file, url);
      return {};
    }),
    save: () => run(async () => {
      editable(); if (state.filePending) throw invalid("文件尚未上传成功，请重试或放弃本次文件");
      const body = healthLogInput(state.form, state.attachments.map(item => item.id), state.log);
      let log: HealthLogView;
      if (logId) {
        if (!state.log) throw invalid("请先加载日志");
        log = await api.write("PATCH", "/pets/{petId}/health-logs/{logId}", { ...body, version: state.log.version }, { pathParams: { petId, logId } });
      } else {
        const signature = JSON.stringify(body);
        const started = generation;
        if (!operations.has(signature)) {
          const key = await api.createWriteOperation();
          if (!alive || started !== generation) throw invalid("登录状态已变更，请重新操作");
          operations.set(signature, key);
        }
        log = await api.write("POST", "/pets/{petId}/health-logs", body, { pathParams: { petId }, operation: operations.get(signature)! });
        logId = log.id; operations.delete(signature);
      }
      return { log, form: fromLog(log), message: "主人健康日志已保存", stale: false };
    }),
    dispose() { alive = false; generation++; activeUpload?.cancel(); operations.clear(); unsubscribe(); },
  };
}
