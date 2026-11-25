<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { createWriteOperation, type ApiError } from '../api/client'
import { knowledge } from '../api/knowledge'
import type { KnowledgeDocument, KnowledgeDocumentPage, KnowledgeVersionPage, KnowledgeVersionDetail } from '../generated/api-types'
import { session } from '../session'
import KnowledgeVersionPanel from './KnowledgeVersionPanel.vue'

const route = useRoute()
const admin = computed(() => route.path === '/admin/knowledge/documents' && session.roles.value.includes('ADMIN'))
const doctor = computed(() => route.path === '/doctor/knowledge/documents' && session.roles.value.includes('DOCTOR'))
const result = ref<KnowledgeDocumentPage>()
const current = ref<KnowledgeDocument>()
const versions = ref<KnowledgeVersionPage>()
const selected = ref<KnowledgeVersionDetail>()
const form = ref<{ title: string; speciesCode: string; categoryCode: string; tagsText: string }>()
const pending = ref(false)
const versionPending = ref(false)
const busy = computed(() => pending.value || versionPending.value)
const error = ref<ApiError>()
const notice = ref('')
const stale = ref(false)
const indexLabelsFrozen = ref(false)
const classificationsFrozen = computed(() => !!current.value && (current.value.status !== 'DRAFT'
  || !!current.value.activeVersionId || !!versions.value?.items.some(item => item.publishedAt)))
const labels = { DRAFT: '草稿', IN_REVIEW: '待医生审核', APPROVED: '已批准', REJECTED: '已驳回' }
const statusLabels = { DRAFT: '未发布', PUBLISHED: '已发布', OFFLINE: '已下架' }
let createKey: ReturnType<typeof createWriteOperation> | undefined
const tags = computed(() => form.value?.tagsText.split(/[,，]/).map(tag => tag.trim()).filter(Boolean) ?? [])
const tagsError = computed(() => tags.value.length > 20 || tags.value.some(tag => tag.length > 64) ? '最多 20 个标签，每项不超过 64 字' : '')

async function run(task: () => Promise<void>) {
  if (pending.value) return
  pending.value = true
  error.value = undefined
  notice.value = ''
  try { await task() } catch (failure) {
    const problem = failure as ApiError
    if (problem.code === 'VERSION_CONFLICT') stale.value = true
    if (problem.code === 'KNOWLEDGE_INDEX_LABELS_FROZEN') indexLabelsFrozen.value = true
    error.value = problem
  } finally { pending.value = false }
}

async function load(page = 1) { result.value = await knowledge.list(page) }
async function loadVersions(page = 1) {
  if (current.value) versions.value = await knowledge.versions(current.value.documentId, page)
}
async function selectDocument(id: string) {
  const item = await knowledge.document(id)
  current.value = item
  selected.value = undefined
  versions.value = undefined
  form.value = undefined
  stale.value = false
  indexLabelsFrozen.value = false
  await loadVersions()
}
function begin(create: boolean) {
  if (create) {
    current.value = undefined
    selected.value = undefined
    versions.value = undefined
    indexLabelsFrozen.value = false
  }
  const item = current.value
  form.value = { title: item?.title ?? '', speciesCode: item?.speciesCode ?? 'CAT', categoryCode: item?.categoryCode ?? '', tagsText: item?.tags.join(', ') ?? '' }
  stale.value = false
  createKey = undefined
}
function saveDocument() {
  const draft = form.value
  if (!draft || !admin.value || stale.value || tagsError.value) return
  return run(async () => {
    const existing = current.value
    const input = { title: draft.title.trim(), speciesCode: draft.speciesCode, categoryCode: draft.categoryCode, tags: tags.value }
    const item = existing
      ? await knowledge.editDocument(existing.documentId, {
        title: input.title, version: existing.version,
        ...(!classificationsFrozen.value && !indexLabelsFrozen.value ? { speciesCode: input.speciesCode, categoryCode: input.categoryCode } : {}),
        ...(!classificationsFrozen.value ? { tags: input.tags } : {}),
      })
      : await knowledge.createDocument(input, createKey ??= createWriteOperation())
    await selectDocument(item.documentId)
    await load(result.value?.page)
    notice.value = '文档信息已保存。'
  })
}
function refreshVersion(id: string) {
  return run(async () => {
    if (!current.value) return
    current.value = await knowledge.document(current.value.documentId)
    await loadVersions()
    selected.value = await knowledge.version(id)
    notice.value = '正文版本已更新。'
  })
}

onMounted(() => run(() => load()))
</script>

<template>
  <div class="knowledge" :aria-busy="busy">
    <ApiErrorNotice v-if="error" :error="error" />
    <p v-if="notice" role="status">{{ notice }}</p>
    <section aria-label="知识文档列表">
      <h2>知识文档</h2>
      <button v-if="admin" type="button" :disabled="busy" @click="begin(true)">新建知识文档</button>
      <p v-if="result && !result.items.length">暂无知识文档。</p>
      <ul><li v-for="item in result?.items" :key="item.documentId">
        <button type="button" :disabled="busy" :aria-label="'打开 ' + item.title" @click="run(() => selectDocument(item.documentId))">{{ item.title }}</button>
        <span>{{ statusLabels[item.status] }}</span>
      </li></ul>
      <div v-if="result && result.total > result.pageSize" class="row">
        <button type="button" :disabled="busy || result.page <= 1" @click="run(() => load((result?.page ?? 1) - 1))">文档上一页</button>
        <button type="button" :disabled="busy || result.page * result.pageSize >= result.total" @click="run(() => load((result?.page ?? 1) + 1))">文档下一页</button>
      </div>
    </section>
    <section v-if="current || form" aria-label="知识文档详情">
      <h2>{{ current?.title ?? '新建知识文档' }}</h2>
      <template v-if="current">
        <p>{{ statusLabels[current.status] }} · 文档版本 {{ current.version }}</p>
        <p v-if="current.activeVersionId">当前发布版本 ID {{ current.activeVersionId }}</p>
        <p v-else>当前尚无发布版本。</p>
        <p>{{ current.speciesCode }} · {{ current.categoryCode }} · {{ current.tags.join('、') || '暂无标签' }}</p>
        <p v-if="classificationsFrozen">文档已发布过，物种、分类和标签已锁定。</p>
        <p v-else>建立索引任务后物种与分类将锁定；发布过的文档将同时锁定标签。</p>
        <button v-if="admin && !form" type="button" :disabled="busy" @click="begin(false)">编辑文档信息</button>
      </template>
      <form v-if="form && admin" @submit.prevent="saveDocument" @input="createKey = undefined">
        <fieldset :disabled="pending || stale">
          <label>文档标题<input v-model="form.title" required maxlength="255"></label>
          <label>物种代码<input v-model="form.speciesCode" required minlength="2" maxlength="32" pattern="[A-Za-z0-9_]+" :disabled="classificationsFrozen || indexLabelsFrozen"></label>
          <label>分类代码<input v-model="form.categoryCode" required minlength="2" maxlength="64" pattern="[A-Za-z0-9_]+" :disabled="classificationsFrozen || indexLabelsFrozen"></label>
          <label>标签<input v-model="form.tagsText" placeholder="使用逗号分隔" :disabled="classificationsFrozen"></label>
          <p v-if="tagsError" role="alert">{{ tagsError }}</p>
          <p v-if="indexLabelsFrozen">已有索引任务，物种和分类已锁定。</p>
          <button type="submit" :disabled="!!tagsError">保存文档信息</button>
        </fieldset>
        <button type="button" :disabled="pending" @click="form = undefined">取消编辑</button>
      </form>
      <button v-if="stale && current" type="button" :disabled="pending" @click="run(() => selectDocument(current!.documentId))">重新载入文档</button>
      <template v-if="current && !form">
        <section aria-label="版本列表">
          <h3>版本列表</h3>
          <p v-if="versions && !versions.items.length">暂无正文版本。</p>
          <ul><li v-for="item in versions?.items" :key="item.knowledgeVersionId">
            <button type="button" :disabled="busy" :aria-label="'打开第 ' + item.versionNo + ' 版'"
              @click="run(async () => { selected = await knowledge.version(item.knowledgeVersionId) })">第 {{ item.versionNo }} 版</button>
            <span>{{ labels[item.reviewStatus] }}{{ item.knowledgeVersionId === current.activeVersionId ? ' · 当前发布' : '' }}</span>
          </li></ul>
          <div v-if="versions && versions.total > versions.pageSize" class="row">
            <button type="button" :disabled="busy || versions.page <= 1" @click="run(() => loadVersions((versions?.page ?? 1) - 1))">版本上一页</button>
            <button type="button" :disabled="busy || versions.page * versions.pageSize >= versions.total" @click="run(() => loadVersions((versions?.page ?? 1) + 1))">版本下一页</button>
          </div>
        </section>
        <KnowledgeVersionPanel :key="current.documentId" :document-id="current.documentId" :selected="selected" :admin="admin" :doctor="doctor"
          :loading="pending" @saved="refreshVersion" @busy="versionPending = $event" />
      </template>
    </section>
  </div>
</template>

<style scoped>
.knowledge { max-width: 70rem; } section { margin: 1rem 0 2rem; } .row { display: flex; flex-wrap: wrap; gap: .6rem; }
li { display: flex; align-items: center; gap: 1rem; margin: .5rem 0; } ul { padding: 0; list-style: none; }
label { display: grid; gap: .4rem; margin: .8rem 0; } input { padding: .55rem; font: inherit; }
fieldset { padding: 1rem; border: 1px solid #d2ded6; } button { padding: .5rem .8rem; cursor: pointer; }
button:disabled { cursor: default; opacity: .55; }
</style>
