<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { createWriteOperation, type ApiError } from '../api/client'
import { knowledge, knowledgeSourceError } from '../api/knowledge'
import type { KnowledgeVersionDetail } from '../generated/api-types'
import FileUpload from '../components/FileUpload.vue'
import AuthorizedFileButton from '../components/AuthorizedFileButton.vue'

const props = defineProps<{ documentId: string; selected?: KnowledgeVersionDetail; admin: boolean; doctor: boolean; loading: boolean }>()
const emit = defineEmits<{ saved: [id: string]; busy: [value: boolean] }>()
const form = ref<{ content: string; sourceTitle: string; sourceUrl: string; sourceFileId?: string | null }>()
const newVersion = ref(false)
const pending = ref(false)
const error = ref<ApiError>()
const stale = ref(false)
const reviewNote = ref('')
const decision = ref<'APPROVE' | 'REJECT'>()
const fileSelected = ref(false)
const filePending = ref(false)
let saveKey: ReturnType<typeof createWriteOperation> | undefined
let actionKey: ReturnType<typeof createWriteOperation> | undefined
const editable = computed(() => props.admin && ['DRAFT', 'REJECTED'].includes(props.selected?.metadata.reviewStatus ?? ''))
const sourceError = computed(() => form.value ? knowledgeSourceError(form.value.sourceUrl, form.value.sourceFileId) : '')
const labels = { DRAFT: '草稿', IN_REVIEW: '待医生审核', APPROVED: '已批准', REJECTED: '已驳回' }
const busy = computed(() => pending.value || props.loading || filePending.value)
function fileBusy(value: boolean) { filePending.value = value; emit('busy', value) }

watch(() => props.selected, () => {
  form.value = undefined
  fileSelected.value = false
  decision.value = undefined
  reviewNote.value = ''
  error.value = undefined
  stale.value = false
  saveKey = actionKey = undefined
})

function begin(create: boolean) {
  if (busy.value) return
  newVersion.value = create
  const item = props.selected
  form.value = { content: item?.content ?? '', sourceTitle: item?.metadata.sourceTitle ?? '',
    sourceUrl: item?.metadata.sourceUrl ?? '', sourceFileId: create ? undefined : item?.metadata.sourceFileId }
  fileSelected.value = false
  error.value = undefined
  decision.value = undefined
  saveKey = undefined
}

async function run(task: () => Promise<void>) {
  if (busy.value) return
  pending.value = true
  emit('busy', true)
  error.value = undefined
  try { await task() } catch (failure) {
    const problem = failure as ApiError
    if (problem.status === 409) stale.value = true
    error.value = problem
  } finally { pending.value = false; emit('busy', false) }
}

function save() {
  const draft = form.value
  if (!props.admin || !draft || sourceError.value || fileSelected.value || stale.value) return
  return run(async () => {
    const body = { ...draft, sourceTitle: draft.sourceTitle.trim(), sourceUrl: draft.sourceUrl.trim() || null }
    const selected = props.selected
    if (newVersion.value) {
      const created = await knowledge.createVersion(props.documentId, body, saveKey ??= createWriteOperation())
      emit('saved', created.knowledgeVersionId)
    } else if (selected && editable.value) {
      await knowledge.editVersion(selected.metadata.knowledgeVersionId, { ...body, version: selected.metadata.version })
      emit('saved', selected.metadata.knowledgeVersionId)
    }
  })
}

function submitOrReview() {
  const item = props.selected?.metadata
  if (!item || form.value || stale.value) return
  const reviewing = props.doctor && item.reviewStatus === 'IN_REVIEW'
  if (reviewing && (!decision.value || decision.value === 'REJECT' && !reviewNote.value.trim())) return
  if (!reviewing && (!props.admin || item.reviewStatus !== 'DRAFT')) return
  return run(async () => {
    if (reviewing) await knowledge.review(item.knowledgeVersionId, item.version, decision.value!, reviewNote.value, actionKey ??= createWriteOperation())
    else await knowledge.submit(item.knowledgeVersionId, item.version, actionKey ??= createWriteOperation())
    emit('saved', item.knowledgeVersionId)
  })
}

</script>

<template>
  <section aria-label="正文版本" :aria-busy="busy">
    <h3>{{ selected ? '第 ' + selected.metadata.versionNo + ' 版' : '正文版本' }}</h3>
    <ApiErrorNotice v-if="error" :error="error" />
    <p v-if="stale" role="alert">请重新选择版本，核对最新内容后操作。</p>
    <template v-if="selected && !form">
      <p>{{ labels[selected.metadata.reviewStatus] }}</p>
      <p>来源 {{ selected.metadata.sourceTitle }}</p>
      <p v-if="selected.metadata.sourceUrl">{{ selected.metadata.sourceUrl }}</p>
      <AuthorizedFileButton v-if="selected.metadata.sourceFileId && (admin || doctor && selected.metadata.reviewStatus === 'IN_REVIEW')"
        :file-id="selected.metadata.sourceFileId" business-type="KNOWLEDGE_VERSION" :business-id="selected.metadata.knowledgeVersionId"
        label="下载来源附件" :disabled="busy" @busy="fileBusy" />
      <p v-if="selected.metadata.reviewNote">审核意见 {{ selected.metadata.reviewNote }}</p>
      <pre>{{ selected.content }}</pre>
      <p v-if="['APPROVED', 'IN_REVIEW'].includes(selected.metadata.reviewStatus)">当前版本只读，管理员可新增版本修改内容。</p>
    </template>
    <div v-if="admin && !form" class="row">
      <button type="button" :disabled="busy" @click="begin(true)">新增正文版本</button>
      <button v-if="editable" type="button" :disabled="busy || stale" @click="begin(false)">编辑正文草稿</button>
      <button v-if="selected?.metadata.reviewStatus === 'DRAFT'" type="button" :disabled="busy || stale" @click="submitOrReview">提交医生审核</button>
    </div>
    <form v-if="form && admin" @submit.prevent="save" @input="saveKey = undefined">
      <fieldset :disabled="busy || stale">
        <legend>{{ newVersion ? '新增正文版本' : '编辑正文草稿' }}</legend>
        <label>来源标题<input v-model="form.sourceTitle" maxlength="255" required></label>
        <label>来源链接<input v-model="form.sourceUrl" maxlength="1000" type="url" placeholder="https://"></label>
        <FileUpload purpose="KNOWLEDGE" label="来源附件" button-label="上传来源附件" :disabled="pending || loading || stale"
          @busy="fileBusy" @selected="fileSelected = $event" @uploaded="form.sourceFileId = $event.id; saveKey = undefined" />
        <p v-if="form.sourceFileId" role="status">来源附件已上传，保存后生效。</p>
        <p v-if="newVersion && selected?.metadata.sourceFileId">新版本使用附件来源时，请重新上传对应文件。</p>
        <p v-if="sourceError" role="alert">{{ sourceError }}</p>
        <label>知识正文<textarea v-model="form.content" rows="12" maxlength="100000" required /></label>
        <p v-if="newVersion">保存新草稿后，当前发布版本继续生效。</p>
        <button type="submit" :disabled="!!sourceError || fileSelected">保存正文版本</button>
      </fieldset>
      <button type="button" :disabled="busy" @click="form = undefined; fileSelected = false">取消编辑</button>
    </form>
    <form v-if="doctor && selected?.metadata.reviewStatus === 'IN_REVIEW'" @submit.prevent="submitOrReview">
      <fieldset :disabled="busy || stale" @input="actionKey = undefined">
        <legend>医生专业审核</legend>
        <label>审核决定<select v-model="decision" aria-label="审核决定" required><option :value="undefined" disabled>请选择</option>
          <option value="APPROVE">批准</option><option value="REJECT">驳回</option></select></label>
        <label>审核意见<textarea v-model="reviewNote" maxlength="500" :required="decision === 'REJECT'" /></label>
        <button type="submit">确认审核决定</button>
      </fieldset>
    </form>
  </section>
</template>

<style scoped>
section { margin-top: 1.5rem; } .row { display: flex; flex-wrap: wrap; gap: .6rem; }
label { display: grid; gap: .4rem; margin: .8rem 0; } input, textarea, select { font: inherit; padding: .55rem; max-width: 100%; }
fieldset { border: 1px solid #d2ded6; padding: 1rem; margin: 1rem 0; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; background: #f4f8f5; padding: 1rem; }
button { margin: .3rem; padding: .5rem .8rem; cursor: pointer; } button:disabled { cursor: default; opacity: .55; }
</style>
