<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { createWriteOperation, type ApiError } from '../api/client'
import { blankMedicalRecord, hasRequiredMedicalFields, medicalRecords } from '../api/medical-records'
import type { AppointmentReadDetail, MedicalCompleted } from '../generated/api-types'
import AppointmentConsultationPanel from './AppointmentConsultationPanel.vue'
import MedicalRecordFields from './MedicalRecordFields.vue'

const props = defineProps<{ detail: AppointmentReadDetail; disabled: boolean }>()
const emit = defineEmits<{ completed: [result: MedicalCompleted] }>()
const record = ref(blankMedicalRecord())
const version = ref(0)
const attachments = ref<{ id: string; name: string }[]>([])
const file = ref<File>()
const fileInput = ref<HTMLInputElement>()
const busy = ref(false)
const loaded = ref(false)
const confirming = ref(false)
const error = ref<ApiError>()
const saved = ref('')
const valid = computed(() => loaded.value && hasRequiredMedicalFields(record.value) && !file.value)
let completeKey: ReturnType<typeof createWriteOperation> | undefined
let uploadKey: ReturnType<typeof createWriteOperation> | undefined

watch(record, () => { completeKey = undefined }, { deep: true, flush: 'sync' })
watch(attachments, () => { completeKey = undefined }, { deep: true, flush: 'sync' })
watch(() => props.detail.appointment.version, () => { completeKey = undefined })

async function run(task: () => Promise<void>) {
  if (busy.value || props.disabled) return
  busy.value = true
  error.value = undefined
  saved.value = ''
  try {
    await task()
  } catch (failure) {
    error.value = failure as ApiError
  } finally {
    busy.value = false
  }
}

function load() {
  return run(async () => {
    const { draft } = await medicalRecords.draft(props.detail.appointment.id)
    record.value = draft?.medicalRecord ?? blankMedicalRecord()
    version.value = draft?.version ?? 0
    attachments.value = (draft?.attachmentIds ?? []).map(id => ({ id, name: '附件 ' + id }))
    confirming.value = false
    loaded.value = true
  })
}

function selectFile(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0]
  uploadKey = undefined
}

function clearFile() {
  file.value = undefined
  uploadKey = undefined
  if (fileInput.value) fileInput.value.value = ''
}

function upload() {
  const selected = file.value
  if (!selected || attachments.value.length >= 20) return
  return run(async () => {
    uploadKey ??= createWriteOperation()
    const result = await medicalRecords.upload(selected, uploadKey)
    if (!attachments.value.some(item => item.id === result.id)) {
      attachments.value.push({ id: result.id, name: result.originalName })
    }
    clearFile()
  })
}

function save() {
  if (!valid.value) return
  return run(async () => {
    const result = await medicalRecords.save(props.detail.appointment.id, {
      version: version.value, medicalRecord: record.value, attachmentIds: attachments.value.map(item => item.id),
    })
    if (result.draft) version.value = result.draft.version
    completeKey = undefined
    saved.value = '草稿已保存。'
  })
}

function complete() {
  if (!valid.value || !confirming.value) return
  return run(async () => {
    completeKey ??= createWriteOperation()
    const appointment = props.detail.appointment
    const completed = await medicalRecords.complete(appointment.id, {
      version: appointment.version, recordVersion: version.value,
      medicalRecord: record.value, attachmentIds: attachments.value.map(item => item.id),
    }, completeKey)
    emit('completed', completed)
  })
}

watch(() => props.disabled, disabled => {
  if (!disabled && !loaded.value) void load()
}, { immediate: true })
</script>

<template>
  <section class="draft" aria-labelledby="clinical-draft-heading" :aria-busy="busy">
    <h3 id="clinical-draft-heading">诊疗病历</h3>
    <div class="sources">
      <section class="source" aria-label="用户自述">
        <h4>用户自述</h4>
        <p>{{ detail.chiefComplaint }}</p>
      </section>
      <AppointmentConsultationPanel class="source" :appointment-id="detail.appointment.id" :disabled="disabled" clinical-reference />
    </div>
    <ApiErrorNotice v-if="error" :error="error" />
    <p v-if="saved" role="status">{{ saved }}</p>
    <button v-if="!loaded && error" type="button" :disabled="busy || disabled" @click="load">重新读取草稿</button>
    <form v-if="loaded" @submit.prevent="save">
      <fieldset class="editor" :disabled="busy || disabled">
        <legend>临床记录</legend>
        <MedicalRecordFields v-model="record" />
        <section class="attachments" aria-label="病历附件">
          <h4>附件（{{ attachments.length }} / 20）</h4>
          <ul v-if="attachments.length">
            <li v-for="item in attachments" :key="item.id" class="row">
              <span>{{ item.name }}</span>
              <button type="button" :aria-label="'移除 ' + item.name" @click="attachments = attachments.filter(value => value.id !== item.id)">移除</button>
            </li>
          </ul>
          <div v-if="attachments.length < 20" class="row">
            <label>选择附件<input ref="fileInput" type="file" accept="image/png,image/jpeg,application/pdf" @change="selectFile"></label>
            <button type="button" :disabled="!file" @click="upload">上传附件</button>
            <button v-if="file" type="button" @click="clearFile">取消选择</button>
          </div>
        </section>
        <div class="row">
          <button type="submit" :disabled="!valid">保存草稿</button>
          <button type="button" :disabled="!valid" @click="confirming = true">完成接诊</button>
        </div>
        <div v-if="confirming" class="confirm">
          <p>提交病历并完成接诊？</p>
          <div class="row">
            <button type="button" :disabled="!valid" @click="complete">确认提交病历</button>
            <button type="button" @click="confirming = false">返回编辑</button>
          </div>
        </div>
        <button v-if="error?.code === 'VERSION_CONFLICT'" type="button" @click="load">放弃本次编辑并重读草稿</button>
      </fieldset>
    </form>
  </section>
</template>

<style scoped>
.draft, form, .editor, .attachments, label { display: grid; gap: .65rem; }
.draft { border-top: 1px solid #dce6df; padding-top: .8rem; }
h3, h4, p, ul { margin: 0; }
.sources { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(20rem, 100%), 1fr)); gap: .7rem; }
.source, .confirm { display: grid; gap: .45rem; padding: .7rem; background: #f5f7f6; border-radius: .45rem; }
.source p { white-space: pre-wrap; overflow-wrap: anywhere; }
.editor { min-width: 0; border: 1px solid #dce6df; border-radius: .45rem; }
.row { display: flex; align-items: end; flex-wrap: wrap; gap: .45rem; }
ul { list-style: none; padding: 0; display: grid; gap: .4rem; }
button { justify-self: start; font: inherit; padding: .4rem .65rem; border: 1px solid #a5b5ac; border-radius: .4rem; background: white; color: #173d30; cursor: pointer; }
button:disabled { opacity: .55; }
</style>
