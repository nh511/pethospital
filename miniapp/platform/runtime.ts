import type { MiniClient } from "./account";

export interface PetApplication {
  globalData: { apiBase: string };
  api: MiniClient;
}
export const applicationApi = () => getApp<PetApplication>().api;
