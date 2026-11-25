import type { AiSessionView, AppointmentView, CreateAppointmentInput, PublicDoctorDetail, PublicDoctorSummary, PublicSlotView } from "../generated/api-types";
import { accountError, type MiniClient } from "./account";
import { readAppointmentContext, type AppointmentContextState } from "./appointment-context";
import { MiniApiError, type WriteOperation } from "./client";
import { shanghaiFields, shanghaiInstant, shanghaiLabel } from "./datetime";

export interface BookingPet { id: string; name: string; status: string }
export interface BookingState extends AppointmentContextState {
  submitting: boolean; unconfirmed: boolean; result: AppointmentView | null; notice: string; submittedFor: string;
  pets: BookingPet[]; petPage: number; morePets: boolean;
  doctors: PublicDoctorSummary[]; doctorPage: number; moreDoctors: boolean; doctorsBusy: boolean; specialty: string;
  doctor: PublicDoctorDetail | null; doctorId: string; slots: PublicSlotView[]; slotsBusy: boolean; slotId: string;
  date: string; chiefComplaint: string; aiSessions: Array<Pick<AiSessionView, "sessionId" | "petId" | "title">>;
  aiPage: number; moreAi: boolean; aiBusy: boolean; aiError: string;
}
export function createAppointmentBookingModel(api: MiniClient, initialPetId: string | undefined, initialAiId: string | undefined,
  emit: (state: BookingState) => void) {
  const state: BookingState = { busy: false, error: "", ready: false, petId: initialPetId ?? "", petName: "", archived: true,
    aiSessionId: initialAiId ?? "", aiTitle: "", submitting: false, unconfirmed: false, result: null, notice: "", submittedFor: "",
    pets: [], petPage: 0, morePets: true, doctors: [], doctorPage: 0, moreDoctors: true, doctorsBusy: false, specialty: "",
    doctor: null, doctorId: "", slots: [], slotsBusy: false, slotId: "", date: shanghaiFields().date, chiefComplaint: "",
    aiSessions: [], aiPage: 0, moreAi: true, aiBusy: false, aiError: "" };
  let alive = true;
  let context = 0;
  let epoch = 0;
  let slotEpoch = 0;
  let doctorEpoch = 0;
  let aiEpoch = 0;
  let submitting = false;
  let attempt: { body: CreateAppointmentInput; operation: WriteOperation } | undefined;
  const publish = (patch: Partial<BookingState>) => { if (alive) { Object.assign(state, patch); emit({ ...state }); } };
  const invalid = (message: string) => new MiniApiError(0, "INPUT_ERROR", message);
  const editable = () => alive && !submitting && !attempt && !state.result;
  const unsubscribe = api.onSessionCleared(() => {
    context++; epoch++; slotEpoch++; doctorEpoch++; aiEpoch++; attempt = undefined;
    publish({ petId: "", petName: "", aiSessionId: "", aiTitle: "", ready: false, archived: true, pets: [], doctors: [],
      aiSessions: [], doctor: null, doctorId: "", slots: [], slotId: "", result: null, chiefComplaint: "", busy: false,
      submitting: false, unconfirmed: false, submittedFor: "", doctorsBusy: false, slotsBusy: false, aiBusy: false, aiError: "", error: "登录状态已变更，请重新加载" });
  });
  async function loadAi(reset: boolean) {
    if (!state.petId || !alive || !reset && (!state.moreAi || state.aiBusy)) return false;
    const started = context; const own = ++aiEpoch; const petId = state.petId;
    const page = reset ? 1 : state.aiPage + 1;
    publish({ aiBusy: true, aiError: "" });
    try {
      const result = await api.get("/ai/sessions", { query: { petId, page, pageSize: 20 } });
      if (!alive || started !== context || own !== aiEpoch || petId !== state.petId) return false;
      const rows = result.items.map(item => ({ sessionId: item.sessionId, petId: item.petId, title: item.title }));
      const items = reset ? rows : [...state.aiSessions, ...rows.filter(item => !state.aiSessions.some(old => old.sessionId === item.sessionId))];
      if (state.aiSessionId && !items.some(item => item.sessionId === state.aiSessionId)) items.unshift({ sessionId: state.aiSessionId, petId, title: state.aiTitle });
      publish({ aiSessions: items, aiPage: page, moreAi: rows.length > 0 && items.length < Number(result.total) }); return true;
    } catch (error) { if (started === context && own === aiEpoch) publish({ aiError: accountError(error) }); return false; }
    finally { if (own === aiEpoch) publish({ aiBusy: false }); }
  }
  async function loadDoctors(reset: boolean, specialty = state.specialty) {
    if (!alive || !reset && (state.doctorsBusy || !state.moreDoctors)) return false;
    const own = ++doctorEpoch; const started = context;
    const page = reset ? 1 : state.doctorPage + 1;
    publish({ doctorsBusy: true });
    try {
      const result = await api.get("/doctors", { query: { page, pageSize: 20, specialty: specialty.trim() || undefined } });
      if (!alive || started !== context || own !== doctorEpoch) return false;
      const doctors = reset ? result.items : [...state.doctors, ...result.items.filter(item => !state.doctors.some(old => old.doctorId === item.doctorId))];
      publish({ doctors, doctorPage: page, moreDoctors: result.items.length > 0 && doctors.length < Number(result.total), specialty }); return true;
    } catch (error) { if (started === context && own === doctorEpoch) publish({ error: accountError(error) }); return false; }
    finally { if (own === doctorEpoch) publish({ doctorsBusy: false }); }
  }
  async function loadSlots(preserve = false) {
    const doctorId = state.doctorId; if (!doctorId || !alive) return false;
    const own = ++slotEpoch; const started = context; const date = state.date; const previous = state.slotId;
    publish({ slotsBusy: true, slotId: "", slots: [] });
    try {
      const [doctor, result] = await Promise.all([
        api.get("/doctors/{doctorId}", { pathParams: { doctorId } }),
        api.get("/doctors/{doctorId}/slots", { pathParams: { doctorId }, query: { fromDate: date, toDate: date } }),
      ]);
      if (!alive || started !== context || own !== slotEpoch || doctorId !== state.doctorId || date !== state.date) return false;
      if (result.items.some(slot => !Number.isFinite(Date.parse(slot.startAt)) || !Number.isFinite(Date.parse(slot.endAt))
        || Date.parse(slot.endAt) <= Date.parse(slot.startAt))) throw invalid("时段时间数据异常，请刷新查询");
      const slots = result.items.filter(slot => slot.doctorId === doctorId);
      publish({ doctor, slots, slotId: preserve && slots.some(slot => slot.id === previous && slot.status === "OPEN" && slot.availableCount > 0) ? previous : "" });
      return true;
    } catch (error) { if (started === context && own === slotEpoch) publish({ doctor: null, slotId: "", error: accountError(error) }); return false; }
    finally { if (own === slotEpoch) publish({ slotsBusy: false }); }
  }
  async function submitAttempt(started: number) {
    const current = attempt; if (!current) return false;
    try {
      const result = await api.write("POST", "/appointments", current.body, { operation: current.operation });
      if (!alive || started !== context) return false;
      attempt = undefined;
      publish({ result, unconfirmed: false, notice: "预约提交成功。是否确认及后续状态以医生处理结果为准。" });
      return true;
    } catch (error) {
      if (!alive || started !== context) return false;
      const rejected = error instanceof MiniApiError && [400, 401, 403, 404, 409, 422, 429].includes(error.status);
      if (rejected) attempt = undefined;
      publish({ error: accountError(error), unconfirmed: !rejected });
      if (error instanceof MiniApiError && error.status === 409) {
        publish({ slotId: "", notice: "预约条件已变化，请刷新余量并重新选择时段后再提交。" });
        await loadSlots(false);
      }
      return false;
    }
  }
  return {
    state,
    async load() {
      if (!alive || state.busy) return false;
      const own = ++epoch; const started = context; publish({ busy: true, ready: false, error: "" });
      try {
        const page = await api.get("/pets", { query: { page: 1, pageSize: 20, status: "ACTIVE" } });
        if (!alive || started !== context || own !== epoch) return false;
        const pets = page.items.map(pet => ({ id: pet.id, name: pet.name, status: pet.status }));
        const petId = state.petId || pets[0]?.id || "";
        publish({ pets, petPage: 1, morePets: pets.length < Number(page.total), petId });
        if (petId) {
          const info = await readAppointmentContext(api, petId, state.aiSessionId || undefined);
          if (!alive || started !== context || own !== epoch) return false;
          if (!pets.some(pet => pet.id === petId)) pets.unshift({ id: petId, name: info.petName, status: info.archived ? "ARCHIVED" : "ACTIVE" });
          publish({ ...info, pets });
        }
        await Promise.all([loadDoctors(true), loadAi(true), state.doctorId ? loadSlots(true) : Promise.resolve(false)]);
        return started === context && own === epoch;
      } catch (error) { if (started === context && own === epoch) publish({ error: accountError(error), ready: false }); return false; }
      finally { if (own === epoch) publish({ busy: false }); }
    },
    async morePets() {
      if (!editable() || state.busy || !state.morePets) return false;
      const started = context; publish({ busy: true });
      try {
        const result = await api.get("/pets", { query: { page: state.petPage + 1, pageSize: 20, status: "ACTIVE" } });
        if (!alive || started !== context) return false;
        const pets = [...state.pets, ...result.items.filter(pet => !state.pets.some(old => old.id === pet.id)).map(pet => ({ id: pet.id, name: pet.name, status: pet.status }))];
        publish({ pets, petPage: state.petPage + 1, morePets: result.items.length > 0 && pets.length < Number(result.total) }); return true;
      } catch (error) { if (started === context) publish({ error: accountError(error) }); return false; }
      finally { if (started === context) publish({ busy: false }); }
    },
    async selectPet(petId: string) {
      if (!editable() || state.busy || petId === state.petId || !state.pets.some(pet => pet.id === petId && pet.status === "ACTIVE")) return false;
      if (state.aiSessionId) { publish({ error: "请先取消当前问诊关联，再选择其他宠物" }); return false; }
      const own = ++epoch; const started = context; aiEpoch++;
      publish({ petId, petName: "", ready: false, chiefComplaint: "", slotId: "", aiSessions: [], aiTitle: "", busy: true, error: "" });
      try {
        const info = await readAppointmentContext(api, petId);
        if (!alive || started !== context || own !== epoch) return false;
        publish(info); await loadAi(true); return true;
      } catch (error) { if (started === context && own === epoch) publish({ error: accountError(error) }); return false; }
      finally { if (own === epoch) publish({ busy: false }); }
    },
    async selectAi(aiSessionId: string) {
      if (!editable() || state.busy || !state.petId) return false;
      if (aiSessionId && !state.aiSessions.some(ai => ai.sessionId === aiSessionId && ai.petId === state.petId)) return false;
      const own = ++epoch; const started = context;
      publish({ aiSessionId, aiTitle: "", ready: false, busy: true, error: "" });
      try {
        const info = await readAppointmentContext(api, state.petId, aiSessionId || undefined);
        if (!alive || started !== context || own !== epoch) return false;
        publish(info); return true;
      } catch (error) { if (started === context && own === epoch) publish({ error: accountError(error) }); return false; }
      finally { if (own === epoch) publish({ busy: false }); }
    },
    moreAi: () => loadAi(false),
    async searchDoctors(value: string) {
      if (!editable() || value.length > 64) return false;
      slotEpoch++; publish({ doctor: null, doctorId: "", slots: [], slotId: "", error: "" });
      return loadDoctors(true, value);
    },
    moreDoctors: () => loadDoctors(false),
    async selectDoctor(doctorId: string) {
      if (!editable() || !state.doctors.some(doctor => doctor.doctorId === doctorId)) return false;
      publish({ doctorId, doctor: null, slotId: "", slots: [], error: "" }); return loadSlots(false);
    },
    async setDate(date: string) {
      if (!editable()) return false;
      try { shanghaiInstant(date, "00:00"); } catch { publish({ error: "请选择有效就诊日期" }); return false; }
      publish({ date, slotId: "", error: "" }); return state.doctorId ? loadSlots(false) : true;
    },
    refreshSlots: () => editable() ? loadSlots(false) : Promise.resolve(false),
    selectSlot(slotId: string) {
      if (!editable() || state.slotsBusy) return;
      const slot = state.slots.find(item => item.id === slotId && item.doctorId === state.doctorId && item.status === "OPEN" && item.availableCount > 0);
      if (slot) publish({ slotId, error: "" });
    },
    editComplaint(chiefComplaint: string) { if (editable()) publish({ chiefComplaint }); },
    async submit() {
      if (!editable() || state.busy || state.slotsBusy || state.doctorsBusy) return false;
      const started = context; submitting = true; publish({ submitting: true, error: "", notice: "" });
      try {
        if (!state.ready || state.archived || !state.petId) throw invalid("请选择本人在养宠物并完成来源核对");
        const slot = state.slots.find(item => item.id === state.slotId && item.doctorId === state.doctorId && item.availableCount > 0 && item.status === "OPEN");
        if (!state.doctor || !slot) throw invalid("请选择医生和当前可预约时段");
        const chiefComplaint = state.chiefComplaint.trim();
        if (!chiefComplaint || chiefComplaint.length > 1000) throw invalid("主诉须为 1～1000 个字符的主人描述");
        const body: CreateAppointmentInput = { petId: state.petId, doctorId: state.doctorId, slotId: state.slotId, chiefComplaint,
          ...(state.aiSessionId ? { aiSessionId: state.aiSessionId } : {}) };
        const operation = await api.createWriteOperation();
        if (!alive || started !== context) return false;
        attempt = { body, operation };
        publish({ submittedFor: `${state.petName} · ${state.doctor.doctorName} · ${bookingSlotLabel(slot)}` });
        return await submitAttempt(started);
      } catch (error) { if (started === context) publish({ error: accountError(error) }); return false; }
      finally { submitting = false; if (started === context) publish({ submitting: false }); }
    },
    async confirmSubmission() {
      if (!alive || submitting || !attempt) return false;
      const started = context; submitting = true; publish({ submitting: true, error: "" });
      try { return await submitAttempt(started); }
      finally { submitting = false; if (started === context) publish({ submitting: false }); }
    },
    dispose() { alive = false; context++; epoch++; slotEpoch++; doctorEpoch++; aiEpoch++; attempt = undefined; unsubscribe(); },
  };
}

export function bookingSlotLabel(slot: PublicSlotView) { return `${shanghaiLabel(slot.startAt)} — ${shanghaiLabel(slot.endAt)}`; }
