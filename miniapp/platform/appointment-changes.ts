import type { AppointmentChangeCreateInput, AppointmentChangeHistoryItem, AppointmentReadDetail, PublicSlotView } from "../generated/api-types";
import { accountError, type MiniClient } from "./account";
import { MiniApiError, type WriteOperation } from "./client";
import { shanghaiFields, shanghaiInstant } from "./datetime";

export type ChangeAction = "accept" | "reject" | "withdraw";
export const changeStatusLabels = { OPEN: "待处理", ACCEPTED: "已接受", REJECTED: "已拒绝", WITHDRAWN: "已撤回", EXPIRED: "已过期" };
export function changeStatus(item: AppointmentChangeHistoryItem, now = Date.now()) {
  return item.status === "OPEN" && Date.parse(item.expiresAt) <= now ? "EXPIRED" : item.status;
}
export function ownerChangeActions(item: AppointmentChangeHistoryItem, now = Date.now()): ChangeAction[] {
  if (changeStatus(item, now) !== "OPEN") return [];
  return item.proposerType === "USER" ? ["withdraw"] : item.proposerType === "DOCTOR" ? ["accept", "reject"] : [];
}
export function appointmentMayChange(detail: AppointmentReadDetail | null, now = Date.now()) {
  if (!detail || detail.startedAt) return false;
  const item = detail.appointment;
  return ["PENDING", "CONFIRMED"].includes(item.status) && Date.parse(item.scheduledStartAt) > now
    && (item.status !== "PENDING" || Date.parse(item.confirmDeadlineAt) > now);
}
export interface AppointmentChangesState {
  busy: boolean; submitting: boolean; slotsBusy: boolean; error: string; notice: string; stale: boolean;
  detail: AppointmentReadDetail | null; items: AppointmentChangeHistoryItem[]; page: number; more: boolean;
  date: string; slots: PublicSlotView[]; slotId: string; reason: string; unconfirmed: boolean; pendingLabel: string;
}
type Attempt = { operation: WriteOperation; label: string } & (
  { kind: "create"; body: AppointmentChangeCreateInput } |
  { kind: ChangeAction; changeRequestId: string; body: { version: number; reason?: string } }
);
export function createAppointmentChangesModel(api: MiniClient, appointmentId: string, emit: (state: AppointmentChangesState) => void) {
  const state: AppointmentChangesState = { busy: false, submitting: false, slotsBusy: false, error: "", notice: "", stale: true,
    detail: null, items: [], page: 0, more: true, date: shanghaiFields().date, slots: [], slotId: "", reason: "", unconfirmed: false, pendingLabel: "" };
  let alive = true; let context = 0; let reads = 0; let slotEpoch = 0; let submitting = false; let attempt: Attempt | undefined;
  const publish = (patch: Partial<AppointmentChangesState>) => { if (alive) { Object.assign(state, patch); emit({ ...state }); } };
  const valid = (started: number) => alive && started === context;
  const editable = () => alive && !submitting && !attempt && !state.busy && !state.stale;
  const invalid = (message: string) => new MiniApiError(0, "INPUT_ERROR", message);
  const unsubscribe = api.onSessionCleared(() => {
    context++; reads++; slotEpoch++; attempt = undefined;
    publish({ busy: false, submitting: false, slotsBusy: false, error: "登录状态已变更，请重新加载", notice: "", stale: true,
      detail: null, items: [], page: 0, more: true, slots: [], slotId: "", reason: "", unconfirmed: false, pendingLabel: "" });
  });
  async function fetchHistory(started: number, page = 1) {
    const own = ++reads;
    try {
      const [detail, history] = await Promise.all([
        api.get("/appointments/{appointmentId}", { pathParams: { appointmentId } }),
        api.get("/appointments/{appointmentId}/change-requests", { pathParams: { appointmentId }, query: { page, pageSize: 20 } }),
      ]);
      if (!valid(started) || own !== reads) return null;
      const items = page === 1 ? history.items : [...state.items, ...history.items.filter(item => !state.items.some(old => old.id === item.id))];
      const changed = !!state.detail && (state.detail.appointment.version !== detail.appointment.version
        || state.detail.appointment.scheduledStartAt !== detail.appointment.scheduledStartAt);
      if (changed) slotEpoch++;
      publish({ detail, items, page, more: history.items.length > 0 && items.length < Number(history.total), stale: false,
        ...(changed ? { slots: [], slotId: "", slotsBusy: false } : {}) });
      return { detail, items: history.items };
    } catch (error) {
      if (valid(started) && own === reads) publish({ error: accountError(error), stale: true,
        ...(error instanceof MiniApiError && [401, 403, 404].includes(error.status) ? { detail: null, items: [], slots: [], slotId: "" } : {}) });
      return null;
    }
  }
  async function loadSlots() {
    if (!editable() || !state.detail) return false;
    const started = context; const own = ++slotEpoch; const doctorId = state.detail.appointment.doctorId; const date = state.date;
    publish({ slotsBusy: true, slotId: "", slots: [], error: "" });
    try {
      const result = await api.get("/doctors/{doctorId}/slots", { pathParams: { doctorId }, query: { fromDate: date, toDate: date } });
      if (!valid(started) || own !== slotEpoch) return false;
      publish({ slots: result.items.filter(slot => slot.doctorId === doctorId && slot.status === "OPEN" && slot.availableCount > 0
        && Date.parse(slot.startAt) !== Date.parse(state.detail!.appointment.scheduledStartAt)) }); return true;
    } catch (error) { if (valid(started) && own === slotEpoch) publish({ error: accountError(error) }); return false; }
    finally { if (valid(started) && own === slotEpoch) publish({ slotsBusy: false }); }
  }
  async function send(started: number) {
    const current = attempt; if (!current) return false;
    try {
      if (current.kind === "create") await api.write("POST", "/appointments/{appointmentId}/change-requests", current.body,
        { pathParams: { appointmentId }, operation: current.operation });
      else {
        const options = { pathParams: { changeRequestId: current.changeRequestId }, operation: current.operation };
        if (current.kind === "accept") await api.write("POST", "/change-requests/{changeRequestId}/accept", { version: current.body.version }, options);
        else if (current.kind === "withdraw") await api.write("POST", "/change-requests/{changeRequestId}/withdraw", { version: current.body.version }, options);
        else await api.write("POST", "/change-requests/{changeRequestId}/reject", { version: current.body.version, reason: current.body.reason! }, options);
      }
      if (!valid(started)) return false;
      attempt = undefined; slotEpoch++;
      publish({ unconfirmed: false, pendingLabel: "", stale: true, reason: "", slotId: "", slots: [], slotsBusy: false,
        notice: `${current.label}成功。申请提出不占新名额；接受后的时间及余量以最新预约为准。` });
      await fetchHistory(started); return true;
    } catch (error) {
      if (!valid(started)) return false;
      const rejected = error instanceof MiniApiError && [400, 401, 403, 404, 409, 410, 422, 429].includes(error.status);
      if (rejected) attempt = undefined;
      publish({ error: accountError(error), unconfirmed: !rejected, stale: true, ...(rejected ? { pendingLabel: "" } : {}) });
      if (error instanceof MiniApiError && [409, 410].includes(error.status)) {
        slotEpoch++; publish({ slotId: "", slots: [], slotsBusy: false,
          notice: error.status === 410 ? "申请已到期，请刷新后查看。" : "改期条件已变化；本次未完成迁移，请核对原预约和最新申请，重新选择或处理。" });
        await fetchHistory(started);
      } else if (error instanceof MiniApiError && [401, 403, 404].includes(error.status)) publish({ detail: null, items: [], slots: [] });
      return false;
    }
  }
  return { state,
    async load(reset = true) {
      if (!alive || submitting || state.busy || !reset && !state.more) return false;
      const started = context; publish({ busy: true, error: "", stale: true });
      const running = fetchHistory(started, reset ? 1 : state.page + 1); const own = reads;
      try { return !!await running; } finally { if (valid(started) && own === reads) publish({ busy: false }); }
    },
    async setDate(date: string) {
      if (!editable()) return false;
      try { shanghaiInstant(date, "00:00"); } catch { publish({ error: "请选择有效日期" }); return false; }
      publish({ date, slots: [], slotId: "" }); return loadSlots();
    },
    loadSlots,
    selectSlot(slotId: string) { if (editable() && !state.slotsBusy && state.slots.some(slot => slot.id === slotId)) publish({ slotId }); },
    editReason(reason: string) { if (editable()) publish({ reason }); },
    tick() { if (alive) publish({}); },
    async propose() {
      if (!editable() || state.slotsBusy || !appointmentMayChange(state.detail)) return false;
      const slot = state.slots.find(item => item.id === state.slotId && item.doctorId === state.detail!.appointment.doctorId);
      const reason = state.reason.trim();
      if (!slot || !reason || reason.length > 500) { publish({ error: "请选择同一医生的新时段，并填写1～500字改期原因" }); return false; }
      const version = state.detail!.appointment.version; const started = context; submitting = true;
      publish({ submitting: true, error: "", notice: "" });
      try {
        const latest = await fetchHistory(started);
        if (!valid(started) || !latest) return false;
        if (version !== latest.detail.appointment.version || !appointmentMayChange(latest.detail)
          || latest.items.some(item => changeStatus(item) === "OPEN")) {
          publish({ notice: "预约或申请已变化，请核对最新信息后重新申请。" }); return false;
        }
        const operation = await api.createWriteOperation(); if (!valid(started)) return false;
        attempt = { kind: "create", body: { version, newSlotId: slot.id, reason }, operation, label: "提出改期申请" };
        publish({ pendingLabel: attempt.label }); return await send(started);
      } catch (error) { if (valid(started)) publish({ error: accountError(error) }); return false; }
      finally { submitting = false; if (valid(started)) publish({ submitting: false }); }
    },
    async respond(changeRequestId: string, kind: ChangeAction, reason = "") {
      if (!editable() || !appointmentMayChange(state.detail)) return false;
      const item = state.items.find(row => row.id === changeRequestId);
      if (!item || !ownerChangeActions(item).includes(kind)) { publish({ error: "该申请不允许此操作，不能自提自批或处理已到期申请" }); return false; }
      reason = reason.trim(); if (kind === "reject" && (!reason || reason.length > 500)) { publish({ error: "拒绝原因须为1～500字" }); return false; }
      const started = context; submitting = true; publish({ submitting: true, error: "", notice: "" });
      try {
        // The active request is on the first page; closed historical requests are never actionable.
        const latest = await fetchHistory(started); if (!valid(started) || !latest) return false;
        const fresh = latest.items.find(row => row.id === changeRequestId);
        if (!fresh || fresh.version !== item.version || !ownerChangeActions(fresh).includes(kind) || !appointmentMayChange(latest.detail)) {
          publish({ notice: "申请或预约已变化，请刷新核对后再处理。" }); return false;
        }
        const operation = await api.createWriteOperation(); if (!valid(started)) return false;
        const label = { accept: "接受改期", reject: "拒绝改期", withdraw: "撤回申请" }[kind];
        attempt = { kind, changeRequestId, body: { version: fresh.version, ...(kind === "reject" ? { reason } : {}) }, operation, label };
        publish({ pendingLabel: label }); return await send(started);
      } catch (error) { if (valid(started)) publish({ error: accountError(error) }); return false; }
      finally { submitting = false; if (valid(started)) publish({ submitting: false }); }
    },
    async confirmOperation() {
      if (!alive || submitting || !attempt) return false;
      const started = context; submitting = true; publish({ submitting: true, error: "" });
      try { return await send(started); } finally { submitting = false; if (valid(started)) publish({ submitting: false }); }
    },
    pause() { reads++; slotEpoch++; publish({ busy: false, slotsBusy: false, stale: true }); },
    dispose() { alive = false; context++; reads++; slotEpoch++; attempt = undefined; unsubscribe(); },
  };
}
