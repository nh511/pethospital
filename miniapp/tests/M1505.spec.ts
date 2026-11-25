import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiMessageDetail, AiMessageView, AiSessionView } from "../generated/api-types";
import { createMiniClient, type MiniPlatform } from "../platform/client";
import { createAiChatModel, type ChatState } from "../platform/ai-chat";
import { createAiSessionListModel } from "../platform/ai-sessions";
import type { RequestOptions } from "../platform/wechat";

const sessionId = "9007199254740997";
const petId = "9007199254740998";
const userId = "9007199254740999";
const answerId = "9007199254741000";
const sessionFixture = (): AiSessionView => ({ sessionId, petId, title: "小猫健康参考", status: "OPEN", version: 2,
  petSnapshot: { source: "PET_PROFILE", petVersion: 1, capturedAt: "2026-11-20T01:00:00Z", speciesCode: "CAT", breed: null, sex: "UNKNOWN", birthDate: null, neutered: "UNKNOWN" },
  lastMessageAt: null, summaryUpdatedAt: null, riskLevel: null, createdAt: "2026-11-20T01:00:00Z", updatedAt: "2026-11-20T01:00:00Z" });
const messageFixture = (patch: Partial<AiMessageView> = {}): AiMessageView => ({ id: userId, sessionId, seqNo: 1, role: "USER", source: "USER",
  content: "主人描述食欲变化", processingStatus: "QUEUED", generationNo: 1, version: 0, replyToId: null,
  riskLevel: null, disclaimer: null, errorCode: null, createdAt: "2026-11-20T01:00:00Z", updatedAt: "2026-11-20T01:00:00Z", answer: null, ...patch });
const ok = (request: RequestOptions<unknown>, data: unknown) => request.success({ statusCode: 200,
  data: { code: "OK", message: "成功", data, traceId: "chat-test" } });
const failure = (request: RequestOptions<unknown>, code: string, status = 409) => request.success({ statusCode: status,
  data: { code, message: "操作未完成", data: null, traceId: "chat-test" } });

function setup() {
  let refresh: string | undefined;
  let random = 0;
  let session = sessionFixture();
  let aiEnabled = true;
  let archived = false;
  let pageLimit = 100;
  const messages = new Map<string, AiMessageView>();
  const calls: RequestOptions<unknown>[] = [];
  const overrides = new Map<string, (request: RequestOptions<unknown>) => void>();
  const receipts = new Map<string, unknown>();
  const pets = new Map<string, { id: string; name: string; status: "ACTIVE" | "ARCHIVED" }>([[petId, { id: petId, name: "小猫", status: "ACTIVE" }]]);
  const sessions = new Map<string, AiSessionView>(); sessions.set(sessionId, session);
  const detail = (id: string): AiMessageDetail => {
    const message = messages.get(id)!;
    return { messageId: id, sessionId, processingStatus: message.processingStatus, generationNo: message.generationNo, version: message.version,
      errorCode: message.errorCode, userMessage: message.processingStatus === "FAILED_UNKNOWN" ? "结果未能保存，重新生成可能再次产生模型调用。" : null,
      reply: [...messages.values()].find(item => item.replyToId === id) ?? null, references: [] };
  };
  const platform: MiniPlatform = {
    request<T>(options: RequestOptions<T>) {
      const request = options as RequestOptions<unknown>; calls.push(request);
      const url = new URL(request.url); const path = url.pathname.replace("/api/v1", "");
      const custom = overrides.get(`${request.method} ${path}`); if (custom) { custom(request); return; }
      if (path === "/auth/user/login") { ok(request, { accessToken: "chat-access", refreshToken: "chat-refresh", expiresIn: 900, sessionId: "1",
        user: { id: "2", username: "owner", displayName: "主人", roles: ["USER"] } }); return; }
      if (path === "/me/consents") { ok(request, { items: [{ purpose: "AI_SERVICE", effective: aiEnabled }] }); return; }
      if (path === "/pets") {
        const all = [...pets.values()].filter(pet => pet.status === "ACTIVE"); const page = Number(url.searchParams.get("page") ?? 1);
        ok(request, { items: all.slice((page - 1) * 20, page * 20), page, pageSize: 20, total: String(all.length) }); return;
      }
      if (path === `/pets/${petId}`) { ok(request, { id: petId, name: "小猫", status: archived ? "ARCHIVED" : "ACTIVE" }); return; }
      if (path === "/ai/sessions" && request.method === "GET") {
        const all = [...sessions.values()]; const page = Number(url.searchParams.get("page") ?? 1);
        ok(request, { items: all.slice((page - 1) * 20, page * 20), page, pageSize: 20, total: String(all.length) }); return;
      }
      if (path === "/ai/sessions") { ok(request, session); return; }
      if (path === `/ai/sessions/${sessionId}`) { ok(request, session); return; }
      if (path === `/ai/sessions/${sessionId}/close`) {
        if ([...messages.values()].some(item => ["QUEUED", "PROCESSING"].includes(item.processingStatus))) { failure(request, "AI_SESSION_BUSY"); return; }
        session = { ...session, status: "CLOSED", version: session.version + 1 }; ok(request, session); return;
      }
      if (path === `/ai/sessions/${sessionId}/messages` && request.method === "GET") {
        const cursor = Number(url.searchParams.get("afterSeq") ?? 0);
        const rows = [...messages.values()].sort((a, b) => a.seqNo - b.seqNo).filter(item => item.seqNo > cursor);
        const items = rows.slice(0, pageLimit);
        ok(request, { items, nextAfterSeq: items[items.length - 1]?.seqNo ?? cursor, hasMore: rows.length > items.length }); return;
      }
      if (path === `/ai/sessions/${sessionId}/messages`) {
        const key = request.header?.["Idempotency-Key"]!;
        if (receipts.has(key)) { ok(request, receipts.get(key)); return; }
        const body = request.data as { content: string };
        messages.set(userId, messageFixture({ content: body.content }));
        const accepted = { userMessageId: userId, processingStatus: "QUEUED", generationNo: 1, pollAfterMs: 1000 };
        receipts.set(key, accepted); ok(request, accepted); return;
      }
      const match = path.match(/^\/ai\/messages\/([0-9]+)(\/retry)?$/);
      if (match) {
        if (!messages.has(match[1])) { failure(request, "AI_MESSAGE_NOT_FOUND", 404); return; }
        if (!match[2]) { ok(request, detail(match[1])); return; }
        const before = messages.get(match[1])!;
        const body = request.data as { version: number };
        if (body.version !== before.version) { failure(request, "VERSION_CONFLICT"); return; }
        messages.set(before.id, { ...before, processingStatus: "QUEUED", generationNo: before.generationNo + 1, version: before.version + 1 });
        ok(request, { userMessageId: before.id, processingStatus: "QUEUED", generationNo: before.generationNo + 1, pollAfterMs: 1000 }); return;
      }
      throw new Error(`Unhandled AI fixture ${path}`);
    },
    uploadFile() { throw new Error("No uploads in AI fixture"); },
    readRefreshToken: () => refresh, saveRefreshToken: token => { refresh = token; }, removeRefreshToken: () => { refresh = undefined; },
    randomBytes: async () => new Uint8Array(16).fill(++random).buffer,
  };
  const api = createMiniClient(platform, "https://pet.example/api/v1");
  const snapshots: ChatState[] = [];
  const chat = createAiChatModel(api, sessionId, state => snapshots.push(state));
  const created = vi.fn(); const list = createAiSessionListModel(api, vi.fn(), created);
  return { api, chat, list, calls, messages, sessions, pets, overrides, created, snapshots, detail,
    login: () => api.login({ username: "owner", password: "fixture-password" }),
    pages: (limit: number) => { pageLimit = limit; }, consent: (value: boolean) => { aiEnabled = value; },
    archived: () => { archived = true; }, close: () => { session = { ...session, status: "CLOSED" }; },
    complete: (risk: AiMessageView["riskLevel"] = "UNKNOWN", source: AiMessageView["source"] = "MODEL") => {
      const before = messages.get(userId)!;
      messages.set(userId, { ...before, processingStatus: "COMPLETED", version: before.version + 1 });
      messages.set(answerId, messageFixture({ id: answerId, role: "ASSISTANT", source, seqNo: before.seqNo + 1,
        content: "请记录变化并联系宠物医院进一步评估。", processingStatus: "COMPLETED", replyToId: userId, riskLevel: risk,
        disclaimer: "测试中的服务端免责声明" }));
    },
  };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("M15-05 AI会话与消息恢复", () => {
  it("会话和在养宠物分页，创建只提交pet/title并保持字符串大ID", async () => {
    const h = setup(); await h.login(); await h.list.load(true);
    expect(h.list.state.selectedPetId).toBe(petId);
    for (let n = 1; n <= 21; n++) { h.sessions.set(String(n), { ...sessionFixture(), sessionId: String(n) }); h.pets.set(String(n), { id: String(n), name: `宠物${n}`, status: "ACTIVE" }); }
    await h.list.load(true); expect(h.list.state.hasMore).toBe(true);
    await h.list.load(false); expect(h.list.state.sessions).toHaveLength(22);
    await h.list.morePets(); expect(h.list.state.pets).toHaveLength(22);
    expect(await h.list.create(" 会话标题 ")).toBe(true);
    const request = h.calls.find(item => item.url.endsWith("/ai/sessions") && item.method === "POST");
    expect(request?.data).toEqual({ petId, title: "会话标题" }); expect(h.created).toHaveBeenCalledWith(sessionId);
  });

  it("创建网络不明确时重用key，退出清空会话与宠物缓存", async () => {
    const h = setup(); await h.login(); await h.list.load(true);
    h.overrides.set("POST /ai/sessions", request => request.fail({ errMsg: "fixture uncertain" }));
    expect(await h.list.create("")).toBe(false); h.overrides.delete("POST /ai/sessions");
    expect(await h.list.create("")).toBe(true);
    const writes = h.calls.filter(item => item.url.endsWith("/ai/sessions") && item.method === "POST");
    expect(writes[0].header?.["Idempotency-Key"]).toBe(writes[1].header?.["Idempotency-Key"]);
    h.api.forgetSession(); expect(h.list.state.sessions).toEqual([]); expect(h.list.state.pets).toEqual([]);
  });

  it("恢复扫描全部升序页，在末页确认未结束轮次前不能发送", async () => {
    const h = setup(); await h.login(); h.pages(2);
    for (let seq = 1; seq <= 5; seq++) h.messages.set(String(seq), messageFixture({ id: String(seq), seqNo: seq, processingStatus: seq === 5 ? "PROCESSING" : "COMPLETED" }));
    await h.chat.restore(); expect(h.chat.state.pending).toBe(true);
    const pages = h.calls.filter(item => item.url.includes("/messages?"));
    expect(pages.map(item => new URL(item.url).searchParams.get("afterSeq"))).toEqual(["0", "2", "4"]);
    h.chat.editDraft("新的描述"); expect(await h.chat.send()).toBe(false);
    expect(h.calls.some(item => item.method === "POST" && item.url.endsWith("/messages"))).toBe(false);
    h.chat.dispose();
  });

  it("发送单飞，后台停轮询，返回恢复同一用户消息并接回完成结果", async () => {
    vi.useFakeTimers(); const h = setup(); await h.login(); await h.chat.restore();
    h.chat.editDraft("主人观察到变化"); expect(await h.chat.send()).toBe(true);
    expect(h.chat.state.pending).toBe(true); expect(await h.chat.send()).toBe(false);
    const detailCalls = () => h.calls.filter(item => item.url.endsWith(`/messages/${userId}`)).length;
    const before = detailCalls(); h.chat.pause(); await vi.advanceTimersByTimeAsync(10000); expect(detailCalls()).toBe(before);
    h.complete(); await h.chat.restore(); expect(h.chat.state.pending).toBe(false);
    expect(h.chat.state.cards.some(item => item.id === answerId)).toBe(true);
    expect(h.calls.filter(item => item.method === "POST" && item.url.endsWith("/messages"))).toHaveLength(1);
    expect(h.calls.filter(item => item.method === "GET").every(item => !("Idempotency-Key" in item.header!))).toBe(true);
    h.chat.dispose();
  });

  it("轮询得到RULE结果立即显示风险及每条免责声明，不请求重新生成", async () => {
    vi.useFakeTimers(); const h = setup(); await h.login(); await h.chat.restore();
    h.chat.editDraft("呼吸异常"); await h.chat.send(); h.complete("EMERGENCY", "RULE");
    await vi.advanceTimersByTimeAsync(1000);
    const reply = h.chat.state.cards.find(item => item.id === answerId)!;
    expect(reply.source).toBe("急症规则提示"); expect(reply.riskLabel).toBe("立即就医"); expect(reply.disclaimer).toBe("测试中的服务端免责声明");
    expect(h.chat.state.pending).toBe(false); expect(h.chat.state.notice).toBe("本轮处理完成");
    expect(await h.chat.retry(userId)).toBe(false);
    expect(h.calls.some(item => item.url.endsWith("/retry"))).toBe(false); h.chat.dispose();
  });

  it("发送响应丢失时显式确认复用clientMessageId与key，只保留一条用户消息", async () => {
    vi.useFakeTimers(); const h = setup(); await h.login(); await h.chat.restore();
    h.overrides.set(`POST /ai/sessions/${sessionId}/messages`, request => {
      h.messages.set(userId, messageFixture({ content: (request.data as { content: string }).content })); request.fail({ errMsg: "fixture response lost" });
    });
    h.chat.editDraft("同一次发送"); expect(await h.chat.send()).toBe(false); expect(h.chat.state.unconfirmedSend).toBe(true);
    expect(await h.chat.send()).toBe(false); h.overrides.delete(`POST /ai/sessions/${sessionId}/messages`);
    expect(await h.chat.confirmSend()).toBe(true);
    const writes = h.calls.filter(item => item.method === "POST" && item.url.endsWith("/messages"));
    expect(writes).toHaveLength(2); expect(writes[0].data).toEqual(writes[1].data);
    expect(writes[0].header?.["Idempotency-Key"]).toBe(writes[1].header?.["Idempotency-Key"]);
    expect(h.messages.size).toBe(1); h.complete(); await vi.advanceTimersByTimeAsync(1000);
    expect(h.chat.state.ready).toBe(true); expect(h.chat.state.pending).toBe(false); h.chat.dispose();
  });

  it("明确业务拒绝不锁为未知提交，409需刷新再继续", async () => {
    const h = setup(); await h.login(); await h.chat.restore(); h.chat.editDraft("主人描述");
    h.overrides.set(`POST /ai/sessions/${sessionId}/messages`, request => failure(request, "AI_SESSION_BUSY"));
    expect(await h.chat.send()).toBe(false); expect(h.chat.state.unconfirmedSend).toBe(false); expect(h.chat.state.ready).toBe(false);
    h.overrides.delete(`POST /ai/sessions/${sessionId}/messages`); await h.chat.restore(); expect(h.chat.state.ready).toBe(true); h.chat.dispose();
  });

  it("FAILED_UNKNOWN须确认后显式重试，同一userMessageId新generation，不新增用户轮次", async () => {
    vi.useFakeTimers(); const h = setup(); await h.login(); h.messages.set(userId, messageFixture({ processingStatus: "FAILED_UNKNOWN", version: 3 }));
    await h.chat.restore(); expect(await h.chat.retry(userId)).toBe(false);
    expect(h.calls.some(item => item.url.endsWith("/retry"))).toBe(false);
    expect(await h.chat.retry(userId, true)).toBe(true);
    const request = h.calls.find(item => item.url.endsWith("/retry"))!;
    expect(request.data).toEqual({ version: 3 }); expect(h.messages.size).toBe(1);
    expect(h.messages.get(userId)?.generationNo).toBe(2); expect(h.chat.state.pending).toBe(true); h.chat.dispose();
  });

  it("重试前已变为成功结果时仅恢复，不发retry或覆盖答案", async () => {
    const h = setup(); await h.login(); h.messages.set(userId, messageFixture({ processingStatus: "FAILED", version: 2 })); await h.chat.restore();
    h.complete(); expect(await h.chat.retry(userId)).toBe(false);
    expect(h.chat.state.cards.some(item => item.id === answerId)).toBe(true);
    expect(h.calls.some(item => item.url.endsWith("/retry"))).toBe(false); h.chat.dispose();
  });

  it("关闭使用新版本，未完成时拒绝关闭，完成后保留历史只读", async () => {
    const h = setup(); await h.login(); h.messages.set(userId, messageFixture({ processingStatus: "COMPLETED" })); await h.chat.restore();
    expect(await h.chat.closeSession()).toBe(true);
    expect(h.calls.find(item => item.url.endsWith("/close"))?.data).toEqual({ version: 2 });
    expect(h.chat.state.session?.status).toBe("CLOSED"); expect(h.chat.state.cards).toHaveLength(1);
    h.chat.editDraft("不能发送"); expect(await h.chat.send()).toBe(false); h.chat.dispose();
    const busy = setup(); await busy.login(); busy.messages.set(userId, messageFixture()); await busy.chat.restore();
    expect(await busy.chat.closeSession()).toBe(false); expect(busy.calls.some(item => item.url.endsWith("/close"))).toBe(false); busy.chat.dispose();
  });

  it("历史按小窗口显示，更早记录可滚动恢复，长内容可完整查看", async () => {
    const h = setup(); await h.login();
    for (let seq = 1; seq <= 20; seq++) h.messages.set(String(seq), messageFixture({ id: String(seq), seqNo: seq, processingStatus: "COMPLETED", content: seq === 20 ? "长".repeat(9000) : String(seq) }));
    await h.chat.restore(); expect(h.chat.state.cards).toHaveLength(8); expect(h.chat.state.hasOlder).toBe(true);
    expect(h.chat.state.cards[7].truncated).toBe(true); h.chat.focus("20"); expect(h.chat.state.focus?.content.length).toBe(9000);
    h.chat.closeFocus(); h.chat.showOlder(); expect(h.chat.state.cards[0].seqNo).toBe(5); expect(h.chat.state.hasNewer).toBe(true);
    h.chat.showOlder(); expect(h.chat.state.cards[0].seqNo).toBe(1); h.chat.showLatest(); expect(h.chat.state.cards[0].seqNo).toBe(13); h.chat.dispose();
  });

  it("连续三次查询失败停止自动轮询；恢复只查询，不重发写操作", async () => {
    vi.useFakeTimers(); const h = setup(); await h.login(); h.messages.set(userId, messageFixture());
    h.overrides.set(`GET /ai/messages/${userId}`, request => request.fail({ errMsg: "fixture disconnected" }));
    await h.chat.restore(); await vi.advanceTimersByTimeAsync(6000);
    expect(h.chat.state.pollStopped).toBe(true);
    const count = h.calls.length; await vi.advanceTimersByTimeAsync(30000); expect(h.calls.length).toBe(count);
    h.overrides.delete(`GET /ai/messages/${userId}`); h.complete(); await h.chat.restore();
    expect(h.chat.state.pending).toBe(false); expect(h.calls.filter(item => item.method === "POST")).toHaveLength(1); h.chat.dispose();
  });

  it("撤回授权、归档、关闭会话不允许继续发；历史仍可看", async () => {
    for (const kind of ["consent", "archived", "closed"]) {
      const h = setup(); await h.login(); h.messages.set(userId, messageFixture({ processingStatus: "COMPLETED" }));
      if (kind === "consent") h.consent(false); else if (kind === "archived") h.archived(); else h.close();
      await h.chat.restore(); h.chat.editDraft("未授权不得发出"); expect(await h.chat.send()).toBe(false); expect(h.chat.state.cards).toHaveLength(1);
      expect(h.calls.some(item => item.url.endsWith("/messages") && item.method === "POST")).toBe(false); h.chat.dispose();
    }
  });

  it("会话清空立即清除消息与草稿，迟到查询不能恢复旧用户内容", async () => {
    const h = setup(); await h.login(); h.messages.set(userId, messageFixture({ processingStatus: "COMPLETED" })); await h.chat.restore();
    h.chat.editDraft("主人私有草稿"); let delayed: RequestOptions<unknown> | undefined;
    h.overrides.set(`GET /ai/sessions/${sessionId}`, request => { delayed = request; });
    const restoring = h.chat.restore(); h.api.forgetSession(); ok(delayed!, sessionFixture());
    expect(await restoring).toBe(false); expect(h.chat.state.cards).toEqual([]); expect(h.chat.state.draft).toBe(""); expect(h.chat.state.session).toBeNull(); h.chat.dispose();
  });

  it("在途轮询离页后不再请求历史或排下一次查询，返回后才继续", async () => {
    vi.useFakeTimers(); const h = setup(); await h.login(); h.messages.set(userId, messageFixture()); await h.chat.restore();
    let delayed: RequestOptions<unknown> | undefined;
    h.overrides.set(`GET /ai/messages/${userId}`, request => { delayed = request; });
    await vi.advanceTimersByTimeAsync(1000); expect(delayed).toBeDefined();
    h.chat.pause(); const count = h.calls.length; h.complete(); ok(delayed!, h.detail(userId));
    await vi.advanceTimersByTimeAsync(10000); expect(h.calls.length).toBe(count);
    h.overrides.delete(`GET /ai/messages/${userId}`); await h.chat.restore();
    expect(h.chat.state.cards.some(item => item.id === answerId)).toBe(true); h.chat.dispose();
  });

  it("未推进的历史游标明确失败，不陷入请求循环或开放发送", async () => {
    const h = setup(); await h.login();
    h.overrides.set(`GET /ai/sessions/${sessionId}/messages`, request => ok(request, { items: [], nextAfterSeq: 0, hasMore: true }));
    expect(await h.chat.restore()).toBe(false); expect(h.chat.state.ready).toBe(false);
    expect(h.calls.filter(item => item.url.includes("/messages?"))).toHaveLength(1);
    h.chat.dispose();
  });

  it("原生聊天Page离页停轮询，FAILED_UNKNOWN取消确认不重试", async () => {
    const h = setup(); await h.login(); h.messages.set(userId, messageFixture({ processingStatus: "FAILED_UNKNOWN" }));
    type Driver = { data: ChatState; model: ReturnType<typeof createAiChatModel> | null; setData(patch: object): void;
      onLoad(query: Record<string, string>): void; onShow(): void; onHide(): void; onUnload(): void; retry(event: unknown): void };
    let page: Driver | undefined;
    const modal = vi.fn((options: { success(result: { confirm: boolean }): void }) => options.success({ confirm: false }));
    vi.stubGlobal("Page", (options: Driver) => { page = options; page.setData = patch => Object.assign(page!.data, patch); });
    vi.stubGlobal("getApp", () => ({ api: h.api })); vi.stubGlobal("wx", { showModal: modal });
    await import("../pages/ai/chat"); page!.onLoad({ sessionId }); page!.onShow();
    await vi.waitFor(() => expect(page!.data.ready).toBe(true));
    page!.retry({ currentTarget: { dataset: { id: userId } } }); expect(modal).toHaveBeenCalledOnce();
    expect(h.calls.some(item => item.url.endsWith("/retry"))).toBe(false);
    page!.onHide(); page!.onUnload(); expect(page!.model).toBeNull(); h.chat.dispose();
  });
});
