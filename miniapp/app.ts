import { createMiniClient, nativePlatform } from "./platform/client";

const apiBase = "http://127.0.0.1:8080/api/v1";
App({ globalData: { apiBase }, api: createMiniClient(nativePlatform, apiBase) });
