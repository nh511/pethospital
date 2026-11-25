<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { createWriteOperation, type ApiError } from '../api/client'
import { healthGuides } from '../api/health-guides'
import type { HealthGuideCreateInput, HealthGuidePage, HealthGuideView } from '../generated/api-types'
import { guidePreview } from './guide-preview'
import { session } from '../session'

const route = useRoute()
const editor = computed(() => route.path === '/admin/health/guides' && session.roles.value.includes('ADMIN'))
const result = ref<HealthGuidePage>()
const selected = ref<HealthGuideView>()
const form = ref<HealthGuideCreateInput>()
const activeFilter = ref<{ status?: HealthGuideView['status']; keyword?: string }>({})
const status = ref<HealthGuideView['status'] | ''>('')
const keyword = ref('')
const busy = ref(false)
const error = ref<ApiError>()
const notice = ref('')
const conflict = ref(false)
const latest = ref<HealthGuideView>()
const selectedCover = ref<File>()
const coverInput = ref<HTMLInputElement>()
const contentInput = ref<HTMLTextAreaElement>()
const offlineReason = ref('')
const confirmingOffline = ref(false)
const labels = { DRAFT: '草稿', PUBLISHED: '已发布', OFFLINE: '已下架' }
let createKey: ReturnType<typeof createWriteOperation> | undefined
let uploadKey: ReturnType<typeof createWriteOperation> | undefined
let publishKey: ReturnType<typeof createWriteOperation> | undefined
let offlineKey: ReturnType<typeof createWriteOperation> | undefined

const changes = computed(() => {
  const draft = form.value
  const guide = selected.value
  if (!draft || !guide) return {}
  return {
    title: draft.title === guide.title ? undefined : draft.title,
    speciesCode: draft.speciesCode === guide.speciesCode ? undefined : draft.speciesCode,
    categoryCode: draft.categoryCode === guide.categoryCode ? undefined : draft.categoryCode,
    body: draft.body === guide.body ? undefined : draft.body,
    sourceNote: draft.sourceNote === guide.sourceNote ? undefined : draft.sourceNote,
    coverFileId: draft.coverFileId === (guide.coverFileId ?? undefined) ? undefined : draft.coverFileId,
  }
})
const dirty = computed(() => Object.values(changes.value).some(value => value !== undefined))
const canPublish = computed(() => editor.value && selected.value?.status !== 'PUBLISHED'
  && !!selected.value?.coverFileId && !dirty.value && !selectedCover.value && !conflict.value)
const preview = computed(() => guidePreview(form.value?.body ?? selected.value?.body ?? ''))

async function run(task: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = undefined
  notice.value = ''
  try {
    await task()
  } catch (failure) {
    const problem = failure as ApiError
    if (problem.code === 'VERSION_CONFLICT') conflict.value = true
    error.value = problem
  } finally {
    busy.value = false
  }
}

async function load(page = 1) {
  result.value = await healthGuides.list(page, activeFilter.value.status, activeFilter.value.keyword)
}

function query() {
  return run(async () => {
    activeFilter.value = { status: status.value || undefined, keyword: keyword.value.trim() || undefined }
    await load()
  })
}

function apply(guide?: HealthGuideView) {
  selected.value = guide
  form.value = editor.value && guide?.status !== 'PUBLISHED' ? {
    title: guide?.title ?? '', speciesCode: guide?.speciesCode ?? 'CAT', categoryCode: guide?.categoryCode ?? '',
    body: guide?.body ?? '', sourceNote: guide?.sourceNote ?? '', coverFileId: guide?.coverFileId ?? undefined,
  } : undefined
  selectedCover.value = undefined
  if (coverInput.value) coverInput.value.value = ''
  conflict.value = false
  latest.value = undefined
  offlineReason.value = ''
  confirmingOffline.value = false
  createKey = undefined
  uploadKey = undefined
  publishKey = undefined
  offlineKey = undefined
}

function choose(id: string) {
  return run(async () => apply(await healthGuides.detail(id)))
}

function compare() {
  const current = selected.value
  if (current) return run(async () => { latest.value = await healthGuides.detail(current.guideId) })
}

function pickCover(event: Event) {
  selectedCover.value = (event.target as HTMLInputElement).files?.[0]
  uploadKey = undefined
}

function clearCoverSelection() {
  selectedCover.value = undefined
  uploadKey = undefined
  if (coverInput.value) coverInput.value.value = ''
}

function upload() {
  const draft = form.value
  const file = selectedCover.value
  if (!editor.value || !draft || !file) return
  return run(async () => {
    uploadKey ??= createWriteOperation()
    const cover = await healthGuides.uploadCover(file, uploadKey)
    draft.coverFileId = cover.id
    clearCoverSelection()
    createKey = undefined
    notice.value = '封面已上传，保存后生效。'
  })
}

function save() {
  const draft = form.value
  if (!editor.value || !draft || selectedCover.value || conflict.value) return
  return run(async () => {
    const guide = selected.value
    if (guide && !dirty.value) return
    const updated = guide
      ? await healthGuides.edit(guide.guideId, { ...changes.value, version: guide.version })
      : await healthGuides.create(draft, createKey ??= createWriteOperation())
    apply(updated)
    notice.value = '指南已保存。'
    await load(result.value?.page)
  })
}

function publish() {
  const guide = selected.value
  if (!guide || !canPublish.value) return
  return run(async () => {
    apply(await healthGuides.publish(guide.guideId, guide.version, publishKey ??= createWriteOperation()))
    notice.value = '指南已发布。'
    await load(result.value?.page)
  })
}

function offline() {
  const guide = selected.value
  if (!editor.value || guide?.status !== 'PUBLISHED' || !offlineReason.value.trim() || conflict.value) return
  return run(async () => {
    apply(await healthGuides.offline(guide.guideId, guide.version, offlineReason.value.trim(), offlineKey ??= createWriteOperation()))
    notice.value = '指南已下架。'
    await load(result.value?.page)
  })
}

async function format(tag: 'h2' | 'p' | 'strong' | 'em' | 'li') {
  const input = contentInput.value
  if (!input || !form.value) return
  const { selectionStart, selectionEnd } = input
  const start = tag === 'li' ? '<ul><li>' : '<' + tag + '>'
  const end = tag === 'li' ? '</li></ul>' : '</' + tag + '>'
  const picked = input.value.slice(selectionStart, selectionEnd)
  form.value.body = input.value.slice(0, selectionStart) + start + picked + end + input.value.slice(selectionEnd)
  createKey = undefined
  await nextTick()
  input.focus()
  input.setSelectionRange(selectionStart + start.length, selectionEnd + start.length)
}

onMounted(() => run(() => load()))
</script>

<template>
  <div class="guides" :aria-busy="busy">
    <ApiErrorNotice v-if="error" :error="error" />
    <p v-if="notice" role="status">{{ notice }}</p>
    <section class="guide-list">
      <h2>指南列表</h2>
      <form class="row" @submit.prevent="query">
        <label>状态<select v-model="status"><option value="">全部</option>
          <option v-for="(label, code) in labels" :key="code" :value="code">{{ label }}</option>
        </select></label>
        <label>标题关键词<input v-model="keyword" maxlength="100"></label>
        <button type="submit" :disabled="busy">查询</button>
        <button v-if="editor" type="button" :disabled="busy" @click="apply()">新建指南</button>
      </form>
      <p v-if="result && !result.items.length">暂无符合条件的指南。</p>
      <ul>
        <li v-for="guide in result?.items" :key="guide.guideId">
          <button type="button" :disabled="busy" :aria-label="'打开 ' + guide.title" @click="choose(guide.guideId)">{{ guide.title }}</button>
          <span>{{ labels[guide.status] }}</span>
        </li>
      </ul>
      <div v-if="result && result.total > result.pageSize" class="row">
        <button type="button" :disabled="busy || result.page <= 1" @click="run(() => load((result?.page ?? 1) - 1))">上一页</button>
        <button type="button" :disabled="busy || result.page * result.pageSize >= result.total" @click="run(() => load((result?.page ?? 1) + 1))">下一页</button>
      </div>
    </section>
    <section v-if="form || selected" aria-label="指南详情">
      <h2>{{ selected?.title ?? '新建指南' }}</h2>
      <p v-if="selected">状态 {{ labels[selected.status] }} · 版本 {{ selected.version }}</p>
      <form v-if="form && editor" @submit.prevent="save" @input="createKey = undefined">
        <fieldset :disabled="busy">
          <label>标题<input v-model="form.title" maxlength="255" required></label>
          <div class="row">
            <label>适用物种代码<input v-model="form.speciesCode" minlength="2" maxlength="32" pattern="[A-Za-z0-9_]+" required></label>
            <label>分类代码<input v-model="form.categoryCode" minlength="2" maxlength="64" pattern="[A-Za-z0-9_]+" required></label>
          </div>
          <div class="row" aria-label="正文格式">
            <button type="button" @click="format('h2')">小标题</button><button type="button" @click="format('p')">段落</button>
            <button type="button" @click="format('strong')">加粗</button><button type="button" @click="format('em')">斜体</button>
            <button type="button" @click="format('li')">列表</button>
          </div>
          <label>正文<textarea ref="contentInput" v-model="form.body" rows="10" maxlength="100000" required /></label>
          <label>来源说明<textarea v-model="form.sourceNote" rows="2" maxlength="1000" required /></label>
          <div class="row">
            <label>封面图片<input ref="coverInput" type="file" accept="image/png,image/jpeg" @change="pickCover"></label>
            <button type="button" :disabled="!selectedCover" @click="upload">上传封面</button>
            <button v-if="selectedCover" type="button" @click="clearCoverSelection">取消选择封面</button>
            <span v-if="form.coverFileId">封面文件 {{ form.coverFileId }}</span>
          </div>
          <button type="submit" :disabled="!!selectedCover || conflict || (!!selected && !dirty)">保存指南</button>
        </fieldset>
      </form>
      <p v-else-if="selected">{{ selected.speciesCode }} · {{ selected.categoryCode }} · 来源 {{ selected.sourceNote }}</p>
      <section aria-label="安全预览" class="preview">
        <h3>正文预览</h3>
        <div v-html="preview" />
      </section>
      <div v-if="editor && selected" class="row">
        <button v-if="selected.status !== 'PUBLISHED'" type="button" :disabled="busy || !canPublish" @click="publish">发布指南</button>
        <button v-else type="button" :disabled="busy || conflict" @click="confirmingOffline = true">下架指南</button>
        <button v-if="conflict" type="button" :disabled="busy" @click="compare">查看服务器最新版</button>
      </div>
      <section v-if="latest" class="preview" aria-label="服务器最新版">
        <h3>{{ latest.title }} · 版本 {{ latest.version }}</h3>
        <div v-html="guidePreview(latest.body)" />
        <button type="button" :disabled="busy" @click="apply(latest)">放弃本次修改并打开最新版</button>
      </section>
      <form v-if="confirmingOffline && editor" @submit.prevent="offline" @input="offlineKey = undefined">
        <label>下架原因<textarea v-model="offlineReason" maxlength="500" :disabled="busy" required /></label>
        <button type="submit" :disabled="busy || conflict">确认下架</button>
      </form>
    </section>
  </div>
</template>

<style scoped>
.guides, section, form, fieldset, label { display: grid; gap: .65rem; }
section, .preview { padding: .8rem; border: 1px solid #dce6df; border-radius: .45rem; background: white; }
.preview { background: #f5f7f6; overflow-wrap: anywhere; }
fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
.row { display: flex; flex-wrap: wrap; align-items: end; gap: .55rem; }
h2, h3, p, ul { margin: 0; }
h2 { font-size: 1.15rem; }
h3 { font-size: 1rem; }
.guide-list ul { display: grid; gap: .4rem; list-style: none; padding: 0; }
.guide-list li { display: flex; align-items: center; gap: .5rem; }
button, select, input, textarea { font: inherit; padding: .4rem .65rem; border: 1px solid #a5b5ac; border-radius: .4rem; background: white; color: #173d30; }
button { justify-self: start; cursor: pointer; }
button:disabled { opacity: .55; }
</style>
