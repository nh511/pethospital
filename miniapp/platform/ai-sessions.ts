import type { AiSessionView, PetView } from "../generated/api-types";
import { accountError, type MiniClient } from "./account";
import type { WriteOperation } from "./client";

export interface AiSessionListState {
  busy: boolean; creating: boolean; error: string; sessions: AiSessionView[];
  sessionPage: number; hasMore: boolean; pets: PetView[]; petPage: number; hasMorePets: boolean; selectedPetId: string;
}
export function createAiSessionListModel(api: MiniClient, emit: (state: AiSessionListState) => void,
  created: (sessionId: string) => void = () => {}) {
  const state: AiSessionListState = { busy: false, creating: false, error: "", sessions: [], sessionPage: 0,
    hasMore: true, pets: [], petPage: 0, hasMorePets: true, selectedPetId: "" };
  let alive = true;
  let generation = 0;
  let creating = false;
  const operations = new Map<string, WriteOperation>();
  const publish = (patch: Partial<AiSessionListState>) => { if (alive) { Object.assign(state, patch); emit({ ...state }); } };
  const unsubscribe = api.onSessionCleared(() => {
    generation++; operations.clear(); publish({ sessions: [], pets: [], selectedPetId: "", busy: false, creating: false,
      error: "登录状态已变更，请重新加载" });
  });
  async function load(reset: boolean) {
    if (!alive || state.busy || !reset && !state.hasMore) return false;
    const started = generation;
    const page = reset ? 1 : state.sessionPage + 1;
    publish({ busy: true, error: "" });
    try {
      const [sessions, pets] = await Promise.all([
        api.get("/ai/sessions", { query: { page, pageSize: 20 } }),
        reset ? api.get("/pets", { query: { page: 1, pageSize: 20, status: "ACTIVE" } }) : Promise.resolve(null),
      ]);
      if (!alive || started !== generation) return false;
      const items = reset ? sessions.items : [...state.sessions,
        ...sessions.items.filter(item => !state.sessions.some(old => old.sessionId === item.sessionId))];
      const selectedPetId = pets ? pets.items.some(pet => pet.id === state.selectedPetId) ? state.selectedPetId : pets.items[0]?.id ?? "" : state.selectedPetId;
      publish({ sessions: items, sessionPage: page, hasMore: sessions.items.length > 0 && items.length < Number(sessions.total),
        ...(pets ? { pets: pets.items, petPage: 1, hasMorePets: pets.items.length < Number(pets.total), selectedPetId } : {}) });
      return true;
    } catch (error) { if (started === generation) publish({ error: accountError(error) }); return false; }
    finally { if (started === generation) publish({ busy: false }); }
  }
  return {
    state, load,
    select(petId: string) { if (!state.busy && !creating && state.pets.some(pet => pet.id === petId)) publish({ selectedPetId: petId }); },
    async morePets() {
      if (!alive || state.busy || creating || !state.hasMorePets) return false;
      const started = generation; publish({ busy: true, error: "" });
      try {
        const result = await api.get("/pets", { query: { page: state.petPage + 1, pageSize: 20, status: "ACTIVE" } });
        if (!alive || started !== generation) return false;
        const pets = [...state.pets, ...result.items.filter(pet => !state.pets.some(old => old.id === pet.id))];
        publish({ pets, petPage: state.petPage + 1, hasMorePets: result.items.length > 0 && pets.length < Number(result.total) });
        return true;
      } catch (error) { if (started === generation) publish({ error: accountError(error) }); return false; }
      finally { if (started === generation) publish({ busy: false }); }
    },
    async create(title: string) {
      if (!alive || state.busy || creating) return false;
      const petId = state.selectedPetId;
      if (!petId || !state.pets.some(pet => pet.id === petId && pet.status === "ACTIVE")) { publish({ error: "请选择本人在养宠物" }); return false; }
      if (title.trim().length > 128) { publish({ error: "会话标题不能超过 128 个字符" }); return false; }
      const body = { petId, ...(title.trim() ? { title: title.trim() } : {}) };
      const signature = JSON.stringify(body);
      const started = generation;
      creating = true; publish({ creating: true, error: "" });
      try {
        if (!operations.has(signature)) {
          const key = await api.createWriteOperation();
          if (!alive || started !== generation) return false;
          operations.set(signature, key);
        }
        const session = await api.write("POST", "/ai/sessions", body, { operation: operations.get(signature)! });
        operations.delete(signature);
        if (!alive || started !== generation) return false;
        created(session.sessionId);
        return true;
      } catch (error) { if (started === generation) publish({ error: accountError(error) }); return false; }
      finally { creating = false; publish({ creating: false }); }
    },
    pause() { generation++; publish({ busy: false, creating }); },
    dispose() { alive = false; generation++; operations.clear(); unsubscribe(); },
  };
}
