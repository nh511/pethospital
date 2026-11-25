import type { PetDetail, PetInput, PetView } from "../generated/api-types";
import { accountError, type MiniClient } from "./account";
import { MiniApiError, type WriteOperation } from "./client";
import { freshFilePreview } from "./files";

export interface PetForm {
  name: string;
  speciesCode: PetInput["speciesCode"];
  breed: string;
  sex: PetInput["sex"];
  birthDate: string;
  neutered: PetInput["neutered"];
  ownerHealthNotes: string;
  avatarFileId: string;
}
export const emptyPetForm = (): PetForm => ({ name: "", speciesCode: "CAT", breed: "", sex: "UNKNOWN",
  birthDate: "", neutered: "UNKNOWN", ownerHealthNotes: "", avatarFileId: "" });
const invalid = (message: string) => new MiniApiError(0, "INPUT_ERROR", message);
function formFrom(pet: PetDetail): PetForm {
  return { name: pet.name, speciesCode: pet.speciesCode, breed: pet.breed ?? "", sex: pet.sex,
    birthDate: pet.birthDate ?? "", neutered: pet.neutered, avatarFileId: pet.avatarFileId ?? "",
    ownerHealthNotes: pet.ownerReported.healthNotes ?? "" };
}
// Explicitly construct the owner-editable body; clinical fields and ownership never enter it.
export function petInput(form: PetForm): PetInput {
  const name = form.name.trim();
  if (!name || name.length > 64) throw invalid("宠物名字须为 1～64 个字符");
  if (!["CAT", "DOG", "OTHER"].includes(form.speciesCode) || !["MALE", "FEMALE", "UNKNOWN"].includes(form.sex)
    || !["YES", "NO", "UNKNOWN"].includes(form.neutered)) throw invalid("请选择有效的宠物分类");
  if (form.breed.trim().length > 64 || form.ownerHealthNotes.length > 10000) throw invalid("品种或主人自述超过长度限制");
  if (form.birthDate) {
    const date = new Date(form.birthDate + "T00:00:00Z");
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.birthDate) || !Number.isFinite(date.getTime())
      || date.toISOString().slice(0, 10) !== form.birthDate || form.birthDate > today) throw invalid("生日须为有效日期，且不能晚于今天");
  }
  if (form.avatarFileId && !/^[1-9][0-9]*$/.test(form.avatarFileId)) throw invalid("图片编号无效，请重新上传");
  return { name, speciesCode: form.speciesCode, breed: form.breed.trim(), sex: form.sex,
    ...(form.birthDate ? { birthDate: form.birthDate } : {}), neutered: form.neutered,
    ownerHealthNotes: form.ownerHealthNotes, ...(form.avatarFileId ? { avatarFileId: form.avatarFileId } : {}) };
}
export interface PetListState {
  busy: boolean; error: string; items: PetView[]; page: number; hasMore: boolean;
  status: "ACTIVE" | "ARCHIVED" | "ALL";
}
export function createPetListModel(api: MiniClient, emit: (state: PetListState) => void) {
  const state: PetListState = { busy: false, error: "", items: [], page: 0, hasMore: true, status: "ACTIVE" };
  let alive = true;
  let generation = 0;
  const publish = (patch: Partial<PetListState>) => { if (alive) { Object.assign(state, patch); emit({ ...state }); } };
  const unsubscribe = api.onSessionCleared(() => {
    generation++; publish({ items: [], page: 0, hasMore: false, busy: false, error: "登录状态已变更，请重新加载" });
  });
  async function load(reset: boolean) {
    if (!alive || state.busy || (!reset && !state.hasMore)) return false;
    const started = generation;
    const page = reset ? 1 : state.page + 1;
    publish({ busy: true, error: "" });
    try {
      const result = await api.get("/pets", { query: { page, pageSize: 20, status: state.status === "ALL" ? undefined : state.status } });
      if (!alive || started !== generation) return false;
      const items = reset ? result.items : [...state.items, ...result.items.filter(item => !state.items.some(old => old.id === item.id))];
      publish({ items, page, hasMore: result.items.length > 0 && items.length < Number(result.total) });
      return true;
    } catch (error) { if (started === generation) publish({ error: accountError(error) }); return false; }
    finally { if (started === generation) publish({ busy: false }); }
  }
  return {
    state, load,
    pause() { generation++; publish({ busy: false }); },
    async filter(status: PetListState["status"]) {
      generation++; publish({ status, busy: false, items: [], page: 0, hasMore: true });
      return load(true);
    },
    dispose() { alive = false; generation++; unsubscribe(); },
  };
}
export interface PetEditorState {
  busy: boolean; error: string; message: string; stale: boolean;
  pet: PetDetail | null; form: PetForm; avatarPending: boolean; uploadProgress: number | null;
}
export function createPetEditorModel(api: MiniClient, initialId: string | undefined, emit: (state: PetEditorState) => void,
  previewImage: (url: string) => void = () => {}) {
  let petId = initialId;
  const state: PetEditorState = { busy: false, error: "", message: "", stale: false,
    pet: null, form: emptyPetForm(), avatarPending: false, uploadProgress: null };
  let alive = true;
  let generation = 0;
  let activeUpload: ReturnType<MiniClient["upload"]> | undefined;
  const operations = new Map<string, WriteOperation>();
  const publish = (patch: Partial<PetEditorState>) => { if (alive) { Object.assign(state, patch); emit({ ...state, form: { ...state.form } }); } };
  const unsubscribe = api.onSessionCleared(() => {
    generation++; operations.clear(); activeUpload?.cancel();
    publish({ pet: null, form: emptyPetForm(), busy: false, stale: true, error: "登录状态已变更，请重新加载" });
  });
  async function operation(signature: string) {
    const started = generation;
    if (!operations.has(signature)) {
      const key = await api.createWriteOperation();
      if (!alive || started !== generation) throw invalid("登录状态已变更，请重新操作");
      operations.set(signature, key);
    }
    return operations.get(signature)!;
  }
  async function run(work: () => Promise<Partial<PetEditorState>>) {
    if (!alive || state.busy) return false;
    const started = generation;
    publish({ busy: true, error: "", message: "" });
    try {
      const patch = await work();
      if (!alive || started !== generation) return false;
      publish(patch); return true;
    } catch (error) {
      if (started === generation) {
        let message = accountError(error);
        if (error instanceof MiniApiError && error.code === "PET_ARCHIVE_BLOCKED") {
          const count = (key: string) => typeof error.data?.[key] === "number" || typeof error.data?.[key] === "string" ? String(error.data[key]) : "未知";
          message += `（未终结预约：${count("pendingAppointmentCount")}；处理中问诊：${count("processingMessageCount")}）`;
        }
        publish({ error: message, stale: state.stale || error instanceof MiniApiError && error.code === "VERSION_CONFLICT" });
      }
      return false;
    } finally { if (started === generation) publish({ busy: false }); }
  }
  const read = async () => {
    if (!petId || !/^[1-9][0-9]*$/.test(petId)) throw invalid("宠物编号无效");
    const pet = await api.get("/pets/{petId}", { pathParams: { petId } });
    return { pet, form: formFrom(pet), stale: false, avatarPending: false };
  };
  const editable = () => {
    if (state.stale) throw invalid("请先重新加载当前资料");
    if (state.pet?.status === "ARCHIVED") throw invalid("已归档宠物的历史资料只读");
  };
  return {
    state,
    load: () => run(async () => {
      if (!petId) return {};
      try { return await read(); }
      catch (error) { publish({ stale: true }); throw error; }
    }),
    edit(patch: Partial<PetForm>) { if (!state.busy && !state.stale && state.pet?.status !== "ARCHIVED") publish({ form: { ...state.form, ...patch } }); },
    resetPhoto() { if (!state.busy) publish({ avatarPending: false, form: { ...state.form, avatarFileId: state.pet?.avatarFileId ?? "" } }); },
    removePhoto() {
      if (!state.busy && !state.stale && state.pet?.status !== "ARCHIVED") publish({ avatarPending: false, form: { ...state.form, avatarFileId: "" } });
    },
    previewPhoto: () => run(async () => {
      const fileId = state.form.avatarFileId;
      if (!fileId || state.avatarPending) throw invalid("请先完成图片上传");
      const context = petId && state.pet?.avatarFileId === fileId ? { businessType: "PET" as const, businessId: petId } : {};
      const url = await freshFilePreview(api, fileId, context);
      if (alive) previewImage(url);
      return {};
    }),
    uploadPhoto: (path: string) => run(async () => {
      editable(); publish({ avatarPending: true, uploadProgress: 0 });
      try {
        const started = generation;
        const key = await api.createWriteOperation();
        if (!alive || started !== generation) throw invalid("上传已取消");
        activeUpload = api.upload(path, "PET", key, { onProgress: uploadProgress => publish({ uploadProgress }) });
        const file = await activeUpload.promise;
        return { form: { ...state.form, avatarFileId: file.id }, avatarPending: false, message: "图片已上传，保存资料后生效" };
      } finally { activeUpload = undefined; publish({ uploadProgress: null }); }
    }),
    save: () => run(async () => {
      editable();
      if (state.avatarPending) throw invalid("图片尚未上传成功，请重试或放弃本次图片");
      const body = petInput(state.form);
      if (petId) {
        if (!state.pet) throw invalid("请先加载当前宠物资料");
        const pet = await api.write("PATCH", "/pets/{petId}", { ...body, version: state.pet.version }, { pathParams: { petId } });
        return { pet, form: formFrom(pet), message: "宠物资料已保存" };
      } else {
        const signature = "CREATE:" + JSON.stringify(body);
        const result = await api.write("POST", "/pets", body, { operation: await operation(signature) });
        petId = result.id; operations.delete(signature); publish({ stale: true });
      }
      return { ...await read(), message: "宠物资料已保存" };
    }),
    archive: (reason: string) => run(async () => {
      editable();
      if (!petId || !state.pet) throw invalid("请先保存宠物资料");
      if (reason.length > 500) throw invalid("归档原因不能超过 500 个字符");
      const body = { version: state.pet.version, ...(reason.trim() ? { reason: reason.trim() } : {}) };
      const signature = "ARCHIVE:" + petId + JSON.stringify(body);
      await api.write("POST", "/pets/{petId}/archive", body, { pathParams: { petId }, operation: await operation(signature) });
      operations.delete(signature);
      publish({ stale: true });
      return { ...await read(), message: "宠物已归档，历史病历和健康记录继续保留" };
    }),
    dispose() { alive = false; generation++; activeUpload?.cancel(); operations.clear(); unsubscribe(); },
  };
}
