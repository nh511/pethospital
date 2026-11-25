<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { createWriteOperation, type ApiError } from '../api/client'
import { knowledge } from '../api/knowledge'
import { canPublishKnowledge, knowledgeIndex } from '../api/knowledge-index'
import type { KnowledgeDocument, KnowledgeDocumentPage, KnowledgeVersionDetail, KnowledgeVersionPage, KnowledgeIndexJob } from '../generated/api-types'
import { session } from '../session'
import KnowledgeSearchPanel from './KnowledgeSearchPanel.vue'

const route = useRoute()
const router = useRouter()
const admin = computed(() => route.path === '/admin/knowledge/index' && session.roles.value.includes('ADMIN'))
const documents = ref<KnowledgeDocumentPage>()
const versions = ref<KnowledgeVersionPage>()
const current = ref<KnowledgeDocument>()
const selected = ref<KnowledgeVersionDetail>()
const job = ref<KnowledgeIndexJob>()
const resumeId = ref('')
const pending = ref(false)
const polling = ref(false)
const error = ref<ApiError>()
const stale = ref(false)
const notice = ref('')
const action = ref<'publish' | 'offline'>()
const reason = ref('')
const labels = { QUEUED: '等待索引', RUNNING: '正在索引', READY: '索引就绪', FAILED: '索引失败' }
const reviewLabels = { DRAFT: '草稿', IN_REVIEW: '待审核', APPROVED: '已批准', REJECTED: '已驳回' }
const ready = computed(() => !stale.value && canPublishKnowledge(current.value, selected.value?.metadata, job.value))
let indexKey: ReturnType<typeof createWriteOperation> | undefined
let publishKey: ReturnType<typeof createWriteOperation> | undefined
let offlineKey: ReturnType<typeof createWriteOperation> | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let generation = 0
let disposed = false

function stopPoll() { generation++; clearTimeout(timer); timer = undefined; polling.value = false }
function clearSelection() {
  stopPoll()
  job.value = undefined
  action.value = undefined
  reason.value = ''
  indexKey = publishKey = offlineKey = undefined
  stale.value = false
}
async function run(task: () => Promise<void>) {
  if (pending.value) return
  pending.value = true
  error.value = undefined
  notice.value = ''
  try { await task() } catch (failure) {
    const problem = failure as ApiError
    if (problem.code === 'VERSION_CONFLICT') stale.value = true
    error.value = problem
  } finally { pending.value = false }
}
async function loadDocuments(page = 1) { documents.value = await knowledge.list(page) }
async function loadVersions(page = 1) {
  if (current.value) versions.value = await knowledge.versions(current.value.documentId, page)
}
async function selectDocument(id: string) {
  clearSelection()
  selected.value = undefined
  current.value = await knowledge.document(id)
  await loadVersions()
}
async function selectVersion(id: string) {
  clearSelection()
  selected.value = await knowledge.version(id)
}
async function poll(id: string, expectedGeneration: number) {
  if (disposed) return
  polling.value = true
  try {
    const latest = await knowledgeIndex.job(id)
    if (disposed || expectedGeneration !== generation) return
    job.value = latest
    if (latest.status === 'QUEUED' || latest.status === 'RUNNING') {
      timer = setTimeout(() => void poll(id, expectedGeneration), 1500)
    }
  } catch (failure) {
    if (expectedGeneration === generation) error.value = failure as ApiError
  } finally { if (expectedGeneration === generation) polling.value = false }
}
async function follow(id: string) {
  if (disposed) return
  stopPoll()
  resumeId.value = id
  await router.replace({ query: { jobId: id } })
  await poll(id, generation)
}
function startIndex() {
  const item = selected.value?.metadata
  if (!admin.value || !item || item.reviewStatus !== 'APPROVED' || stale.value) return
  return run(async () => {
    const receipt = await knowledgeIndex.create(item.knowledgeVersionId, item.version, indexKey ??= createWriteOperation())
    indexKey = undefined
    await follow(receipt.jobId)
  })
}
function resume() {
  if (!/^[1-9][0-9]*$/.test(resumeId.value)) return
  return run(async () => {
    const found = await knowledgeIndex.job(resumeId.value)
    const version = await knowledge.version(found.knowledgeVersionId)
    await selectDocument(version.metadata.documentId)
    selected.value = version
    await follow(found.jobId)
  })
}
function refresh() {
  return run(async () => {
    if (current.value) current.value = await knowledge.document(current.value.documentId)
    if (selected.value) selected.value = await knowledge.version(selected.value.metadata.knowledgeVersionId)
    stale.value = false
    if (job.value) await follow(job.value.jobId)
  })
}
function publishOrOffline() {
  const document = current.value
  const version = selected.value?.metadata
  if (!admin.value || !document || stale.value || !action.value) return
  const publishing = action.value === 'publish'
  if (publishing && (!ready.value || !version)) return
  if (!publishing && (document.status !== 'PUBLISHED' || !reason.value.trim())) return
  return run(async () => {
    if (publishing) await knowledgeIndex.publish(document.documentId, version!.knowledgeVersionId, document.version, publishKey ??= createWriteOperation())
    else await knowledgeIndex.offline(document.documentId, document.version, reason.value.trim(), offlineKey ??= createWriteOperation())
    current.value = await knowledge.document(document.documentId)
    if (version) selected.value = await knowledge.version(version.knowledgeVersionId)
    await loadDocuments(documents.value?.page)
    notice.value = publishing ? '知识版本已发布。' : '知识文档已下架。'
    action.value = undefined
    publishKey = offlineKey = undefined
  })
}

onMounted(() => run(async () => {
  await loadDocuments()
  const jobId = route.query.jobId
  if (typeof jobId === 'string' && /^[1-9][0-9]*$/.test(jobId)) {
    resumeId.value = jobId
    const found = await knowledgeIndex.job(jobId)
    const version = await knowledge.version(found.knowledgeVersionId)
    await selectDocument(version.metadata.documentId)
    selected.value = version
    await follow(jobId)
  }
}))
onUnmounted(() => { disposed = true; stopPoll() })
</script>

<template>
  <div class="index-view">
    <ApiErrorNotice v-if="error" :error="error" />
    <p v-if="notice" role="status">{{ notice }}</p>
    <section aria-label="索引与发布" :aria-busy="pending">
      <h2>索引与发布</h2>
      <form class="row" @submit.prevent="resume">
        <label>索引任务 ID<input v-model="resumeId" pattern="[1-9][0-9]*" required></label>
        <button type="submit" :disabled="pending">查看已有任务</button>
      </form>
      <p v-if="documents && !documents.items.length">暂无知识文档。</p>
      <ul><li v-for="item in documents?.items" :key="item.documentId">
        <button type="button" :disabled="pending" :aria-label="'选择文档 ' + item.title" @click="run(() => selectDocument(item.documentId))">{{ item.title }}</button>
      </li></ul>
      <div v-if="documents && documents.total > documents.pageSize" class="row">
        <button :disabled="pending || documents.page <= 1" @click="run(() => loadDocuments(documents!.page - 1))">文档上一页</button>
        <button :disabled="pending || documents.page * documents.pageSize >= documents.total" @click="run(() => loadDocuments(documents!.page + 1))">文档下一页</button>
      </div>
      <template v-if="current">
        <h3>{{ current.title }}</h3>
        <p>发布状态 {{ current.status === 'PUBLISHED' ? '已发布' : current.status === 'OFFLINE' ? '已下架' : '未发布' }}</p>
        <p v-if="current.activeVersionId">当前发布版本 ID {{ current.activeVersionId }}</p>
        <ul><li v-for="item in versions?.items" :key="item.knowledgeVersionId">
          <button :disabled="pending" :aria-label="'选择第 ' + item.versionNo + ' 版'" @click="run(() => selectVersion(item.knowledgeVersionId))">第 {{ item.versionNo }} 版 · {{ reviewLabels[item.reviewStatus] }}</button>
        </li></ul>
        <div v-if="versions && versions.total > versions.pageSize" class="row">
          <button :disabled="pending || versions.page <= 1" @click="run(() => loadVersions(versions!.page - 1))">版本上一页</button>
          <button :disabled="pending || versions.page * versions.pageSize >= versions.total" @click="run(() => loadVersions(versions!.page + 1))">版本下一页</button>
        </div>
        <p v-if="selected">所选第 {{ selected.metadata.versionNo }} 版 · {{ reviewLabels[selected.metadata.reviewStatus] }}</p>
        <button v-if="admin && selected && (!job || job.status === 'FAILED')" :disabled="pending || stale || selected.metadata.reviewStatus !== 'APPROVED'" @click="startIndex">
          {{ job?.status === 'FAILED' ? '创建重试任务' : '创建或恢复索引任务' }}
        </button>
      </template>
      <div v-if="job" aria-label="索引任务状态">
        <h3>{{ labels[job.status] }}</h3>
        <p>任务 {{ job.jobId }} · 第 {{ job.attemptNo }} 次尝试</p>
        <p>已索引 {{ job.indexedChunks }} / {{ job.expectedChunks }} 个片段</p>
        <p v-if="job.errorCode">错误代码 {{ job.errorCode }}</p>
        <p v-if="job.status === 'READY'">索引已就绪，发布后知识版本才会生效。</p>
        <button :disabled="pending || polling" @click="refresh">刷新任务与版本</button>
      </div>
      <p v-if="stale" role="alert">版本已变更，请刷新任务与版本后核对。</p>
      <template v-if="admin && current">
        <button :disabled="pending || !ready" @click="action = 'publish'">发布所选版本</button>
        <button v-if="current.status === 'PUBLISHED'" :disabled="pending || stale" @click="action = 'offline'">下架知识文档</button>
        <form v-if="action" @submit.prevent="publishOrOffline">
          <p>{{ action === 'publish' ? '确认将所选版本设为当前发布版本？' : '确认下架当前知识文档？' }}</p>
          <label v-if="action === 'offline'">下架原因<textarea v-model="reason" required maxlength="500" @input="offlineKey = undefined" /></label>
          <button type="submit" :disabled="pending || stale || action === 'publish' && !ready">确认{{ action === 'publish' ? '发布' : '下架' }}</button>
          <button type="button" :disabled="pending" @click="action = undefined">取消操作</button>
        </form>
      </template>
    </section>
    <KnowledgeSearchPanel />
  </div>
</template>

<style scoped>
.index-view { max-width: 70rem; } .row { display: flex; flex-wrap: wrap; align-items: end; gap: .6rem; }
label { display: grid; gap: .4rem; margin: .8rem 0; } input, textarea { font: inherit; padding: .55rem; }
ul { list-style: none; padding: 0; } li { margin: .5rem 0; } button { padding: .5rem .8rem; margin: .25rem; cursor: pointer; }
button:disabled { opacity: .55; cursor: default; }
</style>
