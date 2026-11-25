import type { AiMessageReference, HospitalView, ScreeningAnswers } from "../generated/api-types";
import { accountError, type MiniClient } from "./account";
import { MiniApiError } from "./client";

export const unknownScreening = (): Required<ScreeningAnswers> => ({ consciousness: "UNKNOWN", breathingDifficulty: "UNKNOWN", uncontrolledBleeding: "UNKNOWN", suspectedPoisoning: "UNKNOWN" });
export const consciousnessValues = ["UNKNOWN", "RESPONSIVE", "UNRESPONSIVE"] as const;
export const screeningValues = ["UNKNOWN", "YES", "NO"] as const;
export interface AiSafetyState {
  hospital: HospitalView | null; hospitalBusy: boolean; safetyError: string;
  referencesOpen: boolean; referencesBusy: boolean; references: AiMessageReference[];
  screening: Required<ScreeningAnswers>;
}
export function hospitalPhone(hospital: HospitalView | null) {
  const value = hospital?.phone.trim() ?? "";
  return /^\+?[0-9 ()-]{5,32}$/.test(value) && value.replace(/\D/g, "").length >= 5 ? value : undefined;
}
export function hospitalMap(hospital: HospitalView | null) {
  if (hospital?.mapCoordinateSystem !== "GCJ02") return undefined;
  const { latitude, longitude } = hospital;
  return typeof latitude === "number" && Number.isFinite(latitude) && latitude >= -90 && latitude <= 90
    && typeof longitude === "number" && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180
    ? { latitude, longitude, name: hospital.name, address: hospital.address, scale: 16 } : undefined;
}
export function appointmentReferral(petId: string, aiSessionId: string) {
  if (!/^[1-9][0-9]*$/.test(petId) || !/^[1-9][0-9]*$/.test(aiSessionId)) throw new MiniApiError(0, "INVALID_PATH", "问诊来源编号无效");
  return `/pages/appointments/create?petId=${encodeURIComponent(petId)}&aiSessionId=${encodeURIComponent(aiSessionId)}`;
}
export function createAiSafetyModel(api: MiniClient, emit: (state: AiSafetyState) => void) {
  const state: AiSafetyState = { hospital: null, hospitalBusy: false, safetyError: "", referencesOpen: false,
    referencesBusy: false, references: [], screening: unknownScreening() };
  let alive = true;
  let referenceEpoch = 0;
  const publish = (patch: Partial<AiSafetyState>) => { if (alive) { Object.assign(state, patch); emit({ ...state, screening: { ...state.screening } }); } };
  const unsubscribe = api.onSessionCleared(() => {
    referenceEpoch++; publish({ referencesOpen: false, referencesBusy: false, references: [], screening: unknownScreening(), safetyError: "登录状态已变更，请重新加载" });
  });
  return {
    state,
    async loadHospital() {
      if (!alive || state.hospitalBusy) return false;
      publish({ hospitalBusy: true, safetyError: "" });
      try { const hospital = await api.get("/hospital", { authenticated: false }); publish({ hospital }); return true; }
      catch (error) { publish({ safetyError: accountError(error) }); return false; }
      finally { publish({ hospitalBusy: false }); }
    },
    select(field: keyof ScreeningAnswers, index: number) {
      if (!Number.isInteger(index) || index < 0 || index > 2) return;
      const value = field === "consciousness" ? consciousnessValues[index] : screeningValues[index];
      if (!["consciousness", "breathingDifficulty", "uncontrolledBleeding", "suspectedPoisoning"].includes(field)) return;
      publish({ screening: { ...state.screening, [field]: value } });
    },
    async openReferences(messageId: string) {
      const started = ++referenceEpoch;
      publish({ referencesOpen: true, referencesBusy: true, references: [], safetyError: "" });
      try {
        const references = await api.get("/ai/messages/{messageId}/references", { pathParams: { messageId } });
        if (!alive || started !== referenceEpoch) return false;
        publish({ references }); return true;
      } catch (error) { if (started === referenceEpoch) publish({ safetyError: accountError(error) }); return false; }
      finally { if (started === referenceEpoch) publish({ referencesBusy: false }); }
    },
    closeReferences() { referenceEpoch++; publish({ referencesOpen: false, referencesBusy: false, references: [] }); },
    dispose() { alive = false; referenceEpoch++; unsubscribe(); },
  };
}
