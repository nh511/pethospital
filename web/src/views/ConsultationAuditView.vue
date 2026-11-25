<script setup lang="ts">
import { onMounted, ref } from 'vue'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import type { ApiError } from '../api/client'
import { consultationDisclaimer, consultationTranscripts } from '../api/consultation-transcripts'
import type {
  AiConsultationAuditPage, AiConsultationCallSummary, AiConsultationTranscriptReference, AiMessageView,
} from '../generated/api-types'
import ConsultationMessages from './ConsultationMessages.vue'

const list = ref<AiConsultationAuditPage>()
const current = ref('')
const messages = ref<AiMessageView[]>([])
const references = ref<AiConsultationTranscriptReference[]>([])
const calls = ref<AiConsultationCallSummary[]>([])
const hasMoreCalls = ref(false)
const hasMoreMessages = ref(false)
const afterSeq = ref(0)
const busy = ref(false)
const error = ref<ApiError>()
const time = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' })
const callStatus = { CALLING: '进行中', COMPLETED: '成功', FAILED: '失败', FAILED_UNKNOWN: '结果未知' }

function clear() {
  current.value = ''
  messages.value = []
  references.value = []
  calls.value = []
  hasMoreCalls.value = false
  hasMoreMessages.value = false
  afterSeq.value = 0
}

async function run(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = undefined
  try {
    await action()
  } catch (failure) {
    const problem = failure as ApiError
    if (problem.status === 403 || problem.status === 404) clear()
    if (problem.status === 403) list.value = undefined
    error.value = problem
  } finally {
    busy.value = false
  }
}

function read(page = 1) {
  return run(async () => { list.value = await consultationTranscripts.auditList(page) })
}

async function readSession(sessionId: string) {
  const result = await consultationTranscripts.auditSession(sessionId, afterSeq.value)
  current.value = result.transcript.session.sessionId
  messages.value.push(...result.transcript.messages.items)
  references.value.push(...result.transcript.references)
  afterSeq.value = result.transcript.messages.nextAfterSeq
  hasMoreMessages.value = result.transcript.messages.hasMore
  calls.value = result.calls
  hasMoreCalls.value = result.hasMoreCalls
}

function open(sessionId: string) {
  return run(async () => {
    clear()
    await readSession(sessionId)
  })
}

onMounted(() => read())
</script>

<template>
  <div class="audit" :aria-busy="busy">
    <p>{{ consultationDisclaimer }}</p>
    <ApiErrorNotice v-if="error" :error="error" />
    <section class="panel">
      <h2>问诊会话</h2>
      <p v-if="list && !list.items.length">暂无问诊会话。</p>
      <ul>
        <li v-for="item in list?.items" :key="item.sessionId">
          <button type="button" :disabled="busy" :aria-label="'查看问诊 ' + item.sessionId" @click="open(item.sessionId)">
            {{ item.sessionId }} · {{ item.status === 'OPEN' ? '进行中' : '已结束' }} · {{ time.format(new Date(item.createdAt)) }}
          </button>
        </li>
      </ul>
      <div v-if="list && list.total > list.pageSize" class="row">
        <button type="button" :disabled="busy || list.page <= 1" @click="read(list.page - 1)">上一页</button>
        <button type="button" :disabled="busy || list.page * list.pageSize >= list.total" @click="read(list.page + 1)">下一页</button>
      </div>
    </section>
    <section v-if="current" class="panel" aria-label="问诊审计明细">
      <h2>问诊 {{ current }}</h2>
      <ConsultationMessages :messages="messages" :references="references" />
      <button v-if="hasMoreMessages" type="button" :disabled="busy" @click="run(() => readSession(current))">加载更多问诊消息</button>
      <h3>模型调用摘要</h3>
      <p v-if="!calls.length">暂无模型调用。</p>
      <ul>
        <li v-for="call in calls" :key="call.id">
          {{ call.provider }} {{ call.model }} · {{ callStatus[call.status] }}
          <span v-if="call.latencyMs !== null"> · {{ call.latencyMs }} ms</span>
          <span v-if="call.errorCode"> · {{ call.errorCode }}</span>
        </li>
      </ul>
      <p v-if="hasMoreCalls">此页显示最近的调用摘要。</p>
    </section>
  </div>
</template>

<style scoped>
.audit, .panel { display: grid; gap: .65rem; }
.panel { padding: .8rem; background: white; border: 1px solid #dce6df; border-radius: .45rem; }
h2, h3, p, ul { margin: 0; }
h2 { font-size: 1.15rem; }
h3 { font-size: 1rem; }
ul { list-style: none; padding: 0; display: grid; gap: .4rem; }
.row { display: flex; flex-wrap: wrap; gap: .5rem; }
button { justify-self: start; cursor: pointer; font: inherit; padding: .4rem .65rem; border: 1px solid #a5b5ac; border-radius: .4rem; background: white; color: #173d30; }
button:disabled { opacity: .55; }
</style>
