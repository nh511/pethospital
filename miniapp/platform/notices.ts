import type { NoticeView } from "../generated/api-types";
import { accountError, type MiniClient } from "./account";
import { MiniApiError, type WriteOperation } from "./client";

export interface NoticeState { busy: boolean; marking: boolean; error: string; items: NoticeView[]; page: number; more: boolean; unreadOnly: boolean; unconfirmedId: string }
export function createNoticeModel(api: MiniClient, emit: (state: NoticeState) => void) {
  const state: NoticeState = { busy: false, marking: false, error: "", items: [], page: 0, more: true, unreadOnly: false, unconfirmedId: "" };
  let alive = true; let context = 0; let readEpoch = 0; let marking = false;
  let attempt: { id: string; operation: WriteOperation } | undefined;
  const publish = (patch: Partial<NoticeState>) => { if (alive) { Object.assign(state, patch); emit({ ...state }); } };
  const valid = (own: number) => alive && own === context;
  const unsubscribe = api.onSessionCleared(() => { context++; readEpoch++; attempt = undefined;
    publish({ busy: false, marking: false, error: "登录状态已变更，请重新加载", items: [], page: 0, more: true, unreadOnly: false, unconfirmedId: "" }); });
  async function mark(started: number) {
    const current = attempt; if (!current) return false;
    try {
      const result = await api.write("POST", "/notices/{noticeId}/read", undefined, { pathParams: { noticeId: current.id }, operation: current.operation });
      if (!valid(started)) return false;
      attempt = undefined;
      publish({ unconfirmedId: "", ...(state.unreadOnly ? { items: [], page: 0, more: true }
        : { items: state.items.map(item => item.id === result.id ? { ...item, readAt: result.readAt } : item) }) }); return true;
    } catch (error) {
      if (!valid(started)) return false;
      const rejected = error instanceof MiniApiError && [400, 401, 403, 404, 409, 410, 422, 429].includes(error.status);
      if (rejected) attempt = undefined;
      publish({ error: accountError(error), unconfirmedId: rejected ? "" : current.id }); return false;
    }
  }
  return { state,
    async load(reset = true, unreadOnly = state.unreadOnly) {
      if (!alive || marking || state.busy || !reset && !state.more) return false;
      const started = context; const own = ++readEpoch; const page = reset ? 1 : state.page + 1;
      publish({ busy: true, error: "", ...(reset ? { unreadOnly, items: [] } : {}) });
      try {
        const result = await api.get("/notices", { query: { page, pageSize: 20, unread: unreadOnly ? true : undefined } });
        if (!valid(started) || own !== readEpoch) return false;
        const items = reset ? result.items : [...state.items, ...result.items.filter(item => !state.items.some(old => old.id === item.id))];
        publish({ items, page, more: result.items.length > 0 && items.length < Number(result.total) }); return true;
      } catch (error) { if (valid(started) && own === readEpoch) publish({ error: accountError(error) }); return false; }
      finally { if (valid(started) && own === readEpoch) publish({ busy: false }); }
    },
    async read(id: string) {
      if (!alive || marking || attempt || state.busy) return false;
      const item = state.items.find(row => row.id === id); if (!item) return false; if (item.readAt) return true;
      const started = context; marking = true; publish({ marking: true, error: "" });
      try {
        const operation = await api.createWriteOperation(); if (!valid(started)) return false;
        attempt = { id, operation }; return await mark(started);
      } catch (error) { if (valid(started)) publish({ error: accountError(error) }); return false; }
      finally { marking = false; if (valid(started)) publish({ marking: false }); }
    },
    async confirmRead() {
      if (!alive || marking || !attempt) return false;
      const started = context; marking = true; publish({ marking: true, error: "" });
      try { return await mark(started); } finally { marking = false; if (valid(started)) publish({ marking: false }); }
    },
    async resourceRoute(id: string) {
      const item = state.items.find(row => row.id === id); if (!alive || !item) return undefined;
      if (item.resourceType === "APPOINTMENT") return `/pages/appointments/detail?appointmentId=${item.resourceId}`;
      const started = context; const own = readEpoch;
      try {
        const record = await api.get("/medical-records/{recordId}", { pathParams: { recordId: item.resourceId } });
        if (!valid(started) || own !== readEpoch) return undefined;
        if (record.record.status !== "SUBMITTED") throw new MiniApiError(404, "MEDICAL_RECORD_NOT_FOUND", "正式病历不存在");
        return `/pages/health-archive/record?petId=${record.record.petId}&recordId=${record.record.id}`;
      } catch (error) { if (valid(started) && own === readEpoch) publish({ error: accountError(error) }); return undefined; }
    },
    pause() { readEpoch++; publish({ busy: false }); },
    dispose() { alive = false; context++; readEpoch++; attempt = undefined; unsubscribe(); },
  };
}
