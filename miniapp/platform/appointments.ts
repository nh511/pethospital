import type { AppointmentCancelInput, AppointmentReadDetail, AppointmentReadSummary, AppointmentStatus } from "../generated/api-types";
import { accountError, type MiniClient } from "./account";
import { MiniApiError, type WriteOperation } from "./client";
import { shanghaiLabel } from "./datetime";

export const appointmentStatusLabels: Record<AppointmentStatus, string> = {
  PENDING: "待医生确认", CONFIRMED: "已确认", IN_CONSULTATION: "诊疗中", COMPLETED: "已完成",
  REJECTED: "已拒绝", CANCELLED: "已取消", NO_SHOW: "爽约",
};
export function appointmentStatusLabel(status: AppointmentStatus) { return appointmentStatusLabels[status] ?? "状态待刷新"; }
export function appointmentTime(item: AppointmentReadSummary) { return `${shanghaiLabel(item.scheduledStartAt)} — ${shanghaiLabel(item.scheduledEndAt)}`; }
export function mayCancelAppointment(detail: AppointmentReadDetail | null) {
  return !!detail && !detail.startedAt && ["PENDING", "CONFIRMED"].includes(detail.appointment.status)
    && detail.appointment.allowedActions.includes("CANCEL");
}
export interface AppointmentCard {
  id: string; appointmentNo: string; petName: string; doctorName: string; status: AppointmentStatus; statusLabel: string;
  time: string; deadline: string;
}
export interface AppointmentListState { busy: boolean; error: string; items: AppointmentCard[]; page: number; hasMore: boolean }
export function createAppointmentListModel(api: MiniClient, emit: (state: AppointmentListState) => void) {
  const state: AppointmentListState = { busy: false, error: "", items: [], page: 0, hasMore: true };
  let alive = true; let generation = 0;
  const publish = (patch: Partial<AppointmentListState>) => { if (alive) { Object.assign(state, patch); emit({ ...state }); } };
  const unsubscribe = api.onSessionCleared(() => {
    generation++; publish({ busy: false, items: [], page: 0, hasMore: true, error: "登录状态已变更，请重新加载" });
  });
  return { state,
    async load(reset: boolean) {
      if (!alive || state.busy || !reset && !state.hasMore) return false;
      const own = generation; const page = reset ? 1 : state.page + 1;
      publish({ busy: true, error: "" });
      try {
        const result = await api.get("/appointments", { query: { page, pageSize: 20 } });
        if (!alive || own !== generation) return false;
        const cards = result.items.map(item => ({ id: item.id, appointmentNo: item.appointmentNo, petName: item.petName,
          doctorName: item.doctorName, status: item.status, statusLabel: appointmentStatusLabel(item.status), time: appointmentTime(item),
          deadline: item.status === "PENDING" ? shanghaiLabel(item.confirmDeadlineAt) : "" }));
        const items = reset ? cards : [...state.items, ...cards.filter(item => !state.items.some(old => old.id === item.id))];
        publish({ items, page, hasMore: cards.length > 0 && items.length < Number(result.total) }); return true;
      } catch (error) { if (own === generation) publish({ error: accountError(error) }); return false; }
      finally { if (own === generation) publish({ busy: false }); }
    },
    pause() { generation++; publish({ busy: false }); },
    dispose() { alive = false; generation++; unsubscribe(); },
  };
}

export interface AppointmentDetailState {
  busy: boolean; submitting: boolean; error: string; notice: string; detail: AppointmentReadDetail | null;
  stale: boolean; reason: string; unconfirmed: boolean;
}
export function createAppointmentDetailModel(api: MiniClient, appointmentId: string, emit: (state: AppointmentDetailState) => void) {
  const state: AppointmentDetailState = { busy: false, submitting: false, error: "", notice: "", detail: null, stale: true, reason: "", unconfirmed: false };
  let alive = true; let context = 0; let readEpoch = 0; let loadEpoch = 0; let submitting = false;
  let attempt: { body: AppointmentCancelInput; operation: WriteOperation } | undefined;
  const publish = (patch: Partial<AppointmentDetailState>) => { if (alive) { Object.assign(state, patch); emit({ ...state }); } };
  const valid = (started: number) => alive && started === context;
  const unsubscribe = api.onSessionCleared(() => {
    context++; readEpoch++; loadEpoch++; attempt = undefined;
    publish({ busy: false, submitting: false, error: "登录状态已变更，请重新加载", detail: null, stale: true,
      reason: "", unconfirmed: false, notice: "" });
  });
  async function fetchDetail(started: number) {
    const own = ++readEpoch;
    try {
      const detail = await api.get("/appointments/{appointmentId}", { pathParams: { appointmentId } });
      if (!valid(started) || own !== readEpoch) return null;
      publish({ detail, stale: false }); return detail;
    } catch (error) {
      if (valid(started) && own === readEpoch) {
        publish({ stale: true, ...(error instanceof MiniApiError && [401, 403, 404].includes(error.status) ? { detail: null } : {}), error: accountError(error) });
      }
      return null;
    }
  }
  async function sendCancellation(started: number) {
    const current = attempt; if (!current) return false;
    try {
      await api.write("POST", "/appointments/{appointmentId}/cancel", current.body, { pathParams: { appointmentId }, operation: current.operation });
      if (!valid(started)) return false;
      attempt = undefined;
      publish({ unconfirmed: false, stale: true, reason: "", notice: "取消已完成。时段余量请重新查询，以服务端最新结果为准。" });
      await fetchDetail(started); return true;
    } catch (error) {
      if (!valid(started)) return false;
      const rejected = error instanceof MiniApiError && [400, 401, 403, 404, 409, 422, 429].includes(error.status);
      if (rejected) attempt = undefined;
      publish({ error: accountError(error), unconfirmed: !rejected, stale: true });
      if (error instanceof MiniApiError && error.status === 409) {
        publish({ notice: "预约状态或版本已变化，请核对最新详情后再决定。" });
        await fetchDetail(started);
      } else if (error instanceof MiniApiError && [401, 403, 404].includes(error.status)) publish({ detail: null });
      return false;
    }
  }
  return { state,
    async load() {
      if (!alive || submitting || state.busy) return false;
      const started = context; const own = ++loadEpoch; publish({ busy: true, error: "", stale: true });
      try { return !!await fetchDetail(started); }
      finally { if (valid(started) && own === loadEpoch) publish({ busy: false }); }
    },
    editReason(reason: string) { if (alive && !submitting && !attempt && !state.busy) publish({ reason }); },
    async cancel() {
      if (!alive || submitting || attempt || state.busy || state.stale || !mayCancelAppointment(state.detail)) return false;
      const reason = state.reason.trim();
      if (!reason || reason.length > 500) { publish({ error: "取消原因须为 1～500 个字符" }); return false; }
      const version = state.detail!.appointment.version;
      const started = context; submitting = true; publish({ submitting: true, error: "", notice: "" });
      try {
        const detail = await fetchDetail(started);
        if (!valid(started) || !detail) return false;
        if (detail.appointment.version !== version || !mayCancelAppointment(detail)) {
          publish({ notice: "预约已变更，请核对最新详情后重新确认取消。" }); return false;
        }
        const operation = await api.createWriteOperation(); if (!valid(started)) return false;
        attempt = { body: { version, reason }, operation };
        return await sendCancellation(started);
      } catch (error) { if (valid(started)) publish({ error: accountError(error) }); return false; }
      finally { submitting = false; if (valid(started)) publish({ submitting: false }); }
    },
    async confirmCancellation() {
      if (!alive || submitting || !attempt) return false;
      const started = context; submitting = true; publish({ submitting: true, error: "" });
      try { return await sendCancellation(started); }
      finally { submitting = false; if (valid(started)) publish({ submitting: false }); }
    },
    pause() { readEpoch++; loadEpoch++; publish({ busy: false, stale: true }); },
    dispose() { alive = false; context++; readEpoch++; loadEpoch++; attempt = undefined; unsubscribe(); },
  };
}
