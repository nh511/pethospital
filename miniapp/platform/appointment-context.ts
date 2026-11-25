import type { MiniClient } from "./account";
import { accountError } from "./account";
import { MiniApiError } from "./client";

export interface AppointmentContextState {
  busy: boolean; error: string; petId: string; petName: string; archived: boolean;
  aiSessionId: string; aiTitle: string; ready: boolean;
}
export async function readAppointmentContext(api: MiniClient, petId: string, aiSessionId?: string) {
  const [pet, ai] = await Promise.all([
    api.get("/pets/{petId}", { pathParams: { petId } }),
    aiSessionId ? api.get("/ai/sessions/{sessionId}", { pathParams: { sessionId: aiSessionId } }) : Promise.resolve(null),
  ]);
  if (ai && ai.petId !== petId) throw new MiniApiError(0, "APPOINTMENT_AI_MISMATCH", "问诊来源与预约宠物不一致，请重新选择");
  return { petName: pet.name, archived: pet.status === "ARCHIVED", aiTitle: ai?.title ?? "", ready: pet.status === "ACTIVE" };
}
export function createAppointmentContextModel(api: MiniClient, petId: string, aiSessionId: string | undefined,
  emit: (state: AppointmentContextState) => void) {
  const state: AppointmentContextState = { busy: false, error: "", petId, petName: "", archived: true, aiSessionId: aiSessionId ?? "", aiTitle: "", ready: false };
  let alive = true;
  let epoch = 0;
  const publish = (patch: Partial<AppointmentContextState>) => { if (alive) { Object.assign(state, patch); emit({ ...state }); } };
  const unsubscribe = api.onSessionCleared(() => { epoch++; publish({ ready: false, busy: false, petName: "", aiTitle: "", error: "登录状态已变更，请重新加载" }); });
  return {
    state,
    async load() {
      if (!alive || state.busy) return false;
      const started = ++epoch; publish({ busy: true, error: "", ready: false });
      try {
        const result = await readAppointmentContext(api, petId, aiSessionId);
        if (!alive || started !== epoch) return false;
        publish(result);
        return true;
      } catch (error) { if (started === epoch) publish({ error: accountError(error) }); return false; }
      finally { if (started === epoch) publish({ busy: false }); }
    },
    dispose() { alive = false; epoch++; unsubscribe(); },
  };
}
