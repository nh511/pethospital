import type { AiMessageDetail, AiMessageView, AiSessionView, MessageInput, ScreeningAnswers } from "../generated/api-types";
import { accountError, type MiniClient } from "./account";
import { MiniApiError, type WriteOperation } from "./client";

export const aiDisclaimer = "仅供健康参考，不能替代兽医检查、诊断与治疗。如症状严重或持续，请及时联系宠物医院。";
const unfinished = (status: string) => status === "QUEUED" || status === "PROCESSING";
const failed = (status: string) => status === "FAILED" || status === "FAILED_UNKNOWN";
const invalid = (message: string) => new MiniApiError(0, "CLIENT_ERROR", message);
export function aiRiskLabel(risk: AiMessageView["riskLevel"]) {
  return risk === "EMERGENCY" ? "立即就医" : risk === "URGENT" ? "建议尽快就诊"
    : risk === "ROUTINE" ? "留意变化，按建议护理" : "风险未知，不能排除急症";
}
export interface ChatCard {
  id: string; seqNo: number; role: "USER" | "ASSISTANT"; source: string; content: string;
  processingStatus: string; statusLabel: string; canRetry: boolean; risk: string | null;
  riskLabel: string; disclaimer: string; truncated: boolean;
}
export interface ChatState {
  busy: boolean; writing: boolean; ready: boolean; error: string; notice: string;
  session: AiSessionView | null; petName: string; archived: boolean; aiEnabled: boolean;
  draft: string; cards: ChatCard[]; pending: boolean; unconfirmedSend: boolean; pollStopped: boolean;
  hasOlder: boolean; hasNewer: boolean; focus: ChatCard | null;
}
function checkedReply(value: unknown, sessionId: string): AiMessageView {
  const message = value as Partial<AiMessageView> | null;
  if (!message || typeof message.id !== "string" || message.sessionId !== sessionId || message.role !== "ASSISTANT"
    || message.processingStatus !== "COMPLETED" || typeof message.content !== "string"
    || !Number.isInteger(message.seqNo) || !Number.isInteger(message.generationNo) || !Number.isInteger(message.version)
    || !["MODEL", "RULE", "FALLBACK"].includes(message.source ?? "")) throw invalid("服务返回的问诊结果格式异常，请重新查询");
  return message as AiMessageView;
}
export function createAiChatModel(api: MiniClient, sessionId: string, emit: (state: ChatState) => void) {
  const state: ChatState = { busy: false, writing: false, ready: false, error: "", notice: "", session: null,
    petName: "", archived: true, aiEnabled: false, draft: "", cards: [], pending: false, unconfirmedSend: false,
    pollStopped: false, hasOlder: false, hasNewer: false, focus: null };
  const messages = new Map<string, AiMessageView>();
  const operationKeys = new Map<string, WriteOperation>();
  let alive = true;
  let active = false;
  let context = 0;
  let viewEpoch = 0;
  let writing = false;
  let historyCursor = 0;
  let historyEnd: number | undefined;
  let historyPromise: Promise<void> | undefined;
  let pollPromise: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queryFailures = 0;
  let acceptedPending: string | undefined;
  let attempt: { body: MessageInput; operation: WriteOperation } | undefined;
  let screeningAnswers: ScreeningAnswers | undefined;
  const publish = (patch: Partial<ChatState>) => {
    if (!alive) return;
    Object.assign(state, patch);
    if (active) emit({ ...state });
  };
  const stopTimer = () => { if (timer !== undefined) clearTimeout(timer); timer = undefined; };
  function merge(message: AiMessageView) {
    if (message.sessionId !== sessionId) throw invalid("问诊结果与当前会话不一致");
    const old = messages.get(message.id);
    if (old && (old.generationNo > message.generationNo
      || old.generationNo === message.generationNo && old.version > message.version)) return;
    messages.set(message.id, message);
  }
  function ordered() { return [...messages.values()].sort((a, b) => a.seqNo - b.seqNo || a.id.localeCompare(b.id)); }
  function pendingId() {
    if (acceptedPending && messages.has(acceptedPending) && !unfinished(messages.get(acceptedPending)!.processingStatus)) acceptedPending = undefined;
    return acceptedPending ?? ordered().find(message => message.role === "USER" && unfinished(message.processingStatus))?.id;
  }
  function card(message: AiMessageView, full = false): ChatCard {
    const replyExists = [...messages.values()].some(item => item.role === "ASSISTANT" && item.replyToId === message.id);
    return { id: message.id, seqNo: message.seqNo, role: message.role,
      source: message.role === "USER" ? "主人" : message.source === "RULE" ? "急症规则提示" : message.source === "MODEL" ? "AI 建议" : "参考信息",
      content: full ? message.content : message.content.slice(0, 8000), processingStatus: message.processingStatus,
      statusLabel: message.processingStatus === "QUEUED" ? "等待处理" : message.processingStatus === "PROCESSING" ? "正在处理"
        : message.processingStatus === "FAILED_UNKNOWN" ? "结果未能保存，重试可能再次调用模型" : message.processingStatus === "FAILED" ? "本轮未完成" : "已完成",
      canRetry: message.role === "USER" && failed(message.processingStatus) && !replyExists,
      risk: message.riskLevel, riskLabel: message.role === "ASSISTANT" ? aiRiskLabel(message.riskLevel) : "",
      disclaimer: message.role === "ASSISTANT" ? message.disclaimer || aiDisclaimer : "",
      truncated: !full && message.content.length > 8000 };
  }
  function syncCards() {
    const all = ordered();
    const end = Math.min(historyEnd ?? all.length, all.length);
    const start = Math.max(0, end - 8);
    publish({ cards: all.slice(start, end).map(message => card(message)), hasOlder: start > 0, hasNewer: end < all.length,
      pending: !!pendingId(), unconfirmedSend: !!attempt });
  }
  async function keyFor(signature: string, started: number) {
    if (!operationKeys.has(signature)) {
      const operation = await api.createWriteOperation();
      if (!alive || started !== context) throw invalid("登录状态已变更，请重新加载");
      operationKeys.set(signature, operation);
    }
    return operationKeys.get(signature)!;
  }
  function readHistory(fromStart: boolean): Promise<void> {
    if (historyPromise) return historyPromise;
    const started = context;
    const pending = (async () => {
      let cursor = fromStart ? 0 : historyCursor;
      while (alive && active && started === context) {
        const page = await api.get("/ai/sessions/{sessionId}/messages", { pathParams: { sessionId }, query: { afterSeq: cursor, limit: 100 } });
        if (!alive || !active || started !== context) return;
        for (const message of page.items) merge(message);
        if (page.hasMore && (!Number.isInteger(page.nextAfterSeq) || page.nextAfterSeq <= cursor)) throw invalid("历史消息分页异常，请重新查询");
        historyCursor = Math.max(historyCursor, page.nextAfterSeq);
        syncCards();
        if (!page.hasMore) return;
        cursor = page.nextAfterSeq;
      }
    })();
    historyPromise = pending;
    void pending.then(() => { if (historyPromise === pending) historyPromise = undefined; }, () => { if (historyPromise === pending) historyPromise = undefined; });
    return pending;
  }
  function applyDetail(detail: AiMessageDetail) {
    if (detail.sessionId !== sessionId) throw invalid("问诊消息与当前会话不一致");
    const old = messages.get(detail.messageId);
    if (old && (old.generationNo > detail.generationNo || old.generationNo === detail.generationNo && old.version > detail.version)) return;
    if (old) merge({ ...old, processingStatus: detail.processingStatus, generationNo: detail.generationNo, version: detail.version, errorCode: detail.errorCode });
    if (acceptedPending === detail.messageId && !unfinished(detail.processingStatus)) acceptedPending = undefined;
    if (detail.reply !== null) merge(checkedReply(detail.reply, sessionId));
    if (failed(detail.processingStatus) && detail.userMessage) publish({ notice: detail.userMessage });
    syncCards();
  }
  function schedule(delay = 1000) {
    stopTimer();
    if (!alive || !active || !pendingId() || state.pollStopped) return;
    timer = setTimeout(() => { timer = undefined; void poll(); }, Math.max(500, Math.min(10000, delay)));
  }
  function poll(): Promise<void> {
    if (pollPromise) return pollPromise;
    const id = pendingId();
    if (!id || !alive || !active) return Promise.resolve();
    const started = context;
    const pending = (async () => {
      try {
        const detail = await api.get("/ai/messages/{messageId}", { pathParams: { messageId: id } });
        if (!alive || started !== context) return;
        applyDetail(detail); queryFailures = 0;
        if (active && !unfinished(detail.processingStatus)) await readHistory(false);
        if (active && started === context) {
          publish({ pollStopped: false, ...(detail.processingStatus === "COMPLETED" ? { notice: "本轮处理完成" } : {}) }); schedule();
        }
      } catch (error) {
        if (alive && started === context) {
          queryFailures++;
          publish({ error: accountError(error), pollStopped: queryFailures >= 3 || !pendingId(), ...(!pendingId() ? { ready: false } : {}) });
          schedule(1000 * 2 ** queryFailures);
        }
      }
    })();
    pollPromise = pending;
    void pending.then(() => { if (pollPromise === pending) pollPromise = undefined; }, () => { if (pollPromise === pending) pollPromise = undefined; });
    return pending;
  }
  const unsubscribe = api.onSessionCleared(() => {
    context++; viewEpoch++; stopTimer(); messages.clear(); operationKeys.clear(); attempt = undefined; acceptedPending = undefined; screeningAnswers = undefined;
    historyCursor = 0; historyEnd = undefined; historyPromise = undefined; pollPromise = undefined;
    publish({ session: null, petName: "", archived: true, aiEnabled: false, cards: [], focus: null, draft: "", ready: false,
      busy: false, writing: false, pending: false, unconfirmedSend: false, error: "登录状态已变更，请重新加载" });
  });
  async function restore() {
    if (!alive) return false;
    active = true; const epoch = ++viewEpoch; const started = context; stopTimer(); queryFailures = 0;
    publish({ busy: true, ready: false, error: "", notice: "", pollStopped: false });
    try {
      const [session, consents] = await Promise.all([
        api.get("/ai/sessions/{sessionId}", { pathParams: { sessionId } }), api.get("/me/consents"),
      ]);
      if (!alive || !active || started !== context || epoch !== viewEpoch) return false;
      const pet = await api.get("/pets/{petId}", { pathParams: { petId: session.petId } });
      if (!alive || !active || started !== context || epoch !== viewEpoch) return false;
      publish({ session, petName: pet.name, archived: pet.status === "ARCHIVED",
        aiEnabled: consents.items.some(item => item.purpose === "AI_SERVICE" && item.effective) });
      await readHistory(true);
      if (!alive || !active || started !== context || epoch !== viewEpoch) return false;
      publish({ ready: true }); syncCards();
      if (pendingId()) await poll();
      return true;
    } catch (error) { if (started === context && epoch === viewEpoch) publish({ error: accountError(error) }); return false; }
    finally { if (epoch === viewEpoch) publish({ busy: false }); }
  }
  function allowWrite() {
    if (!active || !state.ready || !state.session) throw invalid("请先恢复当前会话");
    if (state.session.status !== "OPEN") throw invalid("会话已关闭，历史记录只读");
    if (state.archived) throw invalid("宠物已归档，历史问诊只读");
    if (!state.aiEnabled) throw invalid("请先在账号中心接受当前 AI 服务告知");
    if (pendingId()) throw invalid("本轮尚未结束，请等待处理完成");
  }
  async function submitAttempt(started: number) {
    const current = attempt;
    if (!current) return false;
    let accepted;
    try {
      accepted = await api.write("POST", "/ai/sessions/{sessionId}/messages", current.body,
        { pathParams: { sessionId }, operation: current.operation });
    } catch (error) {
      if (alive && started === context) {
        const rejected = error instanceof MiniApiError && [400, 401, 403, 404, 409, 422, 429].includes(error.status);
        if (rejected) attempt = undefined;
        publish({ error: accountError(error), unconfirmedSend: !rejected,
          ...(!rejected || error instanceof MiniApiError && [401, 403, 404, 409].includes(error.status) ? { ready: false } : {}) });
        syncCards();
      }
      return false;
    }
    if (!alive || started !== context) return false;
    attempt = undefined; acceptedPending = accepted.userMessageId; historyEnd = undefined;
    publish({ draft: "", unconfirmedSend: false, pending: true, notice: "本轮已受理，正在恢复处理结果" });
    if (active) {
      try {
        await readHistory(false);
        if (active && started === context) publish({ ready: true });
        await poll();
      }
      catch (error) { publish({ error: accountError(error), pollStopped: true, ready: false }); }
    }
    return true;
  }
  return {
    state, restore,
    pause() { active = false; viewEpoch++; stopTimer(); publish({ busy: false }); },
    dispose() { active = false; alive = false; context++; viewEpoch++; stopTimer(); messages.clear(); operationKeys.clear(); unsubscribe(); },
    editDraft(value: string) { if (!writing) publish({ draft: value }); },
    setScreeningAnswers(value: ScreeningAnswers) { if (!writing) screeningAnswers = { ...value }; },
    showOlder() { const all = ordered(); const end = historyEnd ?? all.length; if (end <= 8) return; historyEnd = Math.max(8, end - 8); syncCards(); },
    showLatest() { historyEnd = undefined; syncCards(); },
    focus(id: string) { const message = messages.get(id); if (message) publish({ focus: card(message, true) }); },
    closeFocus() { publish({ focus: null }); },
    async send() {
      if (writing) return false;
      const started = context;
      writing = true; publish({ writing: true, error: "", notice: "" });
      try {
        allowWrite(); if (attempt) throw invalid("上次发送结果尚未确认，请先恢复本次提交");
        const content = state.draft.trim();
        if (!content || content.length > 4000) throw invalid("请输入 1～4000 个字符的主人描述");
        const operation = await api.createWriteOperation();
        if (!alive || started !== context) return false;
        attempt = { body: { clientMessageId: operation.key, content,
          ...(screeningAnswers ? { screeningAnswers: { ...screeningAnswers } } : {}) }, operation };
        publish({ unconfirmedSend: true });
        return await submitAttempt(started);
      } catch (error) { if (started === context) publish({ error: accountError(error) }); return false; }
      finally { writing = false; if (started === context) publish({ writing: false }); }
    },
    async confirmSend() {
      if (writing || !attempt || !active) return false;
      const started = context; writing = true; publish({ writing: true, error: "" });
      try { return await submitAttempt(started); }
      finally { writing = false; if (started === context) publish({ writing: false }); }
    },
    async retry(messageId: string, confirmedUnknown = false) {
      if (writing) return false;
      const started = context; writing = true; publish({ writing: true, error: "", notice: "" });
      try {
        allowWrite(); if (attempt) throw invalid("请先确认上次发送结果");
        const message = messages.get(messageId);
        if (!message || message.role !== "USER" || !failed(message.processingStatus)
          || [...messages.values()].some(item => item.replyToId === messageId)) throw invalid("只有未成功的失败轮次可以重试");
        const detail = await api.get("/ai/messages/{messageId}", { pathParams: { messageId } });
        if (!alive || started !== context) return false;
        applyDetail(detail);
        if (!failed(detail.processingStatus) || detail.reply !== null) { publish({ notice: "轮次状态已变化，已恢复最新结果" }); schedule(); return false; }
        if (detail.processingStatus === "FAILED_UNKNOWN" && !confirmedUnknown) throw invalid("结果未能保存，重试可能再次调用模型，请确认后重试");
        const signature = `RETRY:${messageId}:${detail.version}`;
        const result = await api.write("POST", "/ai/messages/{messageId}/retry", { version: detail.version },
          { pathParams: { messageId }, operation: await keyFor(signature, started) });
        if (!alive || started !== context) return false;
        operationKeys.delete(signature); acceptedPending = result.userMessageId;
        merge({ ...message, processingStatus: result.processingStatus, generationNo: result.generationNo, version: detail.version + 1 });
        publish({ pending: true, notice: "已明确重试同一轮消息" }); syncCards();
        if (active) await poll();
        return true;
      } catch (error) { if (started === context) publish({ error: accountError(error) }); return false; }
      finally { writing = false; if (started === context) publish({ writing: false }); }
    },
    async closeSession() {
      if (writing || !active || !state.ready || !state.session) return false;
      const started = context; writing = true; publish({ writing: true, error: "" });
      try {
        if (pendingId() || attempt) throw invalid("请先等待本轮结束或确认上次发送结果");
        const session = await api.get("/ai/sessions/{sessionId}", { pathParams: { sessionId } });
        if (!alive || started !== context) return false;
        if (session.status === "CLOSED") { publish({ session, notice: "会话已关闭" }); return true; }
        const signature = `CLOSE:${session.version}`;
        const result = await api.write("POST", "/ai/sessions/{sessionId}/close", { version: session.version },
          { pathParams: { sessionId }, operation: await keyFor(signature, started) });
        if (!alive || started !== context) return false;
        operationKeys.delete(signature); stopTimer(); publish({ session: result, notice: "会话已关闭，历史记录继续保留" });
        return true;
      } catch (error) { if (started === context) publish({ error: accountError(error) }); return false; }
      finally { writing = false; if (started === context) publish({ writing: false }); }
    },
  };
}
