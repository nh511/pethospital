<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { ApiError, createWriteOperation } from '../api/client'
import { doctors } from '../api/doctors'
import { hasRequiredMedicalFields, mayReviseMedicalRecord, medicalRecords, medicalRevisionInput } from '../api/medical-records'
import type { MedicalRecordDetail, MedicalRecordInput, MedicalRecordList, MedicalVersionList } from '../generated/api-types'
import { session } from '../session'
import MedicalRecordFields from './MedicalRecordFields.vue'
import MedicalRecordSnapshot from './MedicalRecordSnapshot.vue'

const route = useRoute()
const administrator = computed(() => session.roles.value.includes('ADMIN'))
const recordId = ref('')
const petId = ref('')
const doctorId = ref<string>()
const detail = ref<MedicalRecordDetail>()
const versions = ref<MedicalVersionList>()
const records = ref<MedicalRecordList>()
const currentPetId = ref('')
const openVersion = ref<string>()
const error = ref<ApiError>()
const busy = ref(false)
const notice = ref('')
const editing = ref<MedicalRecordInput>()
const attachmentIds = ref<string[]>([])
const reason = ref('')
const uploadFile = ref<File>()
const uploadInput = ref<HTMLInputElement>()
const stale = ref(false)
const recovery = ref<{ record: MedicalRecordInput; attachments: string[]; reason: string }>()
const canRevise = computed(() => mayReviseMedicalRecord(detail.value?.record, doctorId.value, administrator.value))
const valid = computed(() => editing.value && hasRequiredMedicalFields(editing.value) && reason.value.trim() && !uploadFile.value && !stale.value)
const fields: Record<string, string> = {
  chiefComplaint: '临床主诉', examination: '检查结果', diagnosis: '诊断', treatment: '治疗方案',
  medications: '药物', allergies: '过敏史', chronicConditions: '慢性病史', followupAdvice: '随访建议',
  followupAt: '随访时间', attachmentIds: '附件',
}
let saveKey: ReturnType<typeof createWriteOperation> | undefined
let uploadKey: ReturnType<typeof createWriteOperation> | undefined

watch([editing, attachmentIds, reason], () => { saveKey = undefined }, { deep: true, flush: 'sync' })

async function run(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = undefined
  notice.value = ''
  try {
    await action()
  } catch (failure) {
    error.value = failure as ApiError
  } finally {
    busy.value = false
  }
}

async function readRecord(id: string) {
  const record = await medicalRecords.detail(id)
  if (record.record.status !== 'SUBMITTED') throw new ApiError(404, 'RECORD_NOT_FOUND', '正式病历不存在')
  const history = await medicalRecords.versions(id, 1)
  detail.value = record
  versions.value = history
  openVersion.value = history.items[0]?.id
  recordId.value = id
}

function selectRecord(id: string) {
  return run(async () => {
    await readRecord(id)
    editing.value = undefined
    recovery.value = undefined
    clearFile()
    stale.value = false
  })
}

function readPet(page = 1) {
  const id = petId.value.trim()
  if (!/^[1-9]\d*$/.test(id)) return
  return run(async () => {
    records.value = await medicalRecords.list(id, page)
    currentPetId.value = id
  })
}

function versionPage(page: number) {
  const id = detail.value?.record.id
  if (!id) return
  return run(async () => { versions.value = await medicalRecords.versions(id, page) })
}

function startRevision() {
  if (!canRevise.value || !detail.value) return
  editing.value = medicalRevisionInput(detail.value.content.medicalRecord)
  attachmentIds.value = [...detail.value.content.attachmentIds]
  reason.value = ''
  clearFile()
  stale.value = false
}

function selectFile(event: Event) {
  uploadFile.value = (event.target as HTMLInputElement).files?.[0]
  uploadKey = undefined
}

function clearFile() {
  uploadFile.value = undefined
  uploadKey = undefined
  if (uploadInput.value) uploadInput.value.value = ''
}

function addAttachment() {
  const file = uploadFile.value
  if (!file || !canRevise.value || attachmentIds.value.length >= 20) return
  return run(async () => {
    uploadKey ??= createWriteOperation()
    const result = await medicalRecords.upload(file, uploadKey)
    if (!attachmentIds.value.includes(result.id)) attachmentIds.value.push(result.id)
    clearFile()
  })
}

function save() {
  const current = detail.value
  const input = editing.value
  if (!current || !input || !valid.value || !canRevise.value) return
  return run(async () => {
    saveKey ??= createWriteOperation()
    try {
      await medicalRecords.revise(current.record.id, {
        version: current.record.version, reason: reason.value.trim(), medicalRecord: input, attachmentIds: attachmentIds.value,
      }, saveKey)
    } catch (failure) {
      if ((failure as ApiError).code === 'VERSION_CONFLICT') stale.value = true
      throw failure
    }
    editing.value = undefined
    recovery.value = undefined
    await readRecord(current.record.id)
    notice.value = '修订已提交。'
  })
}

function refreshAfterConflict() {
  const current = detail.value
  const input = editing.value
  if (!current || !input) return
  return run(async () => {
    const previous = { record: input, reason: reason.value, attachments: [...attachmentIds.value] }
    await readRecord(current.record.id)
    recovery.value = previous
    startRevision()
  })
}

function download(fileId: string, versionId: string) {
  return run(async () => {
    const result = await medicalRecords.versionTicket(fileId, versionId, createWriteOperation())
    const url = new URL(result.url)
    if (!['https:', 'http:'].includes(url.protocol)) throw new ApiError(502, 'INVALID_DOWNLOAD_URL', '无效的下载地址')
    const link = document.createElement('a')
    link.href = url.href
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.click()
  })
}

if (!administrator.value) void doctors.self().then(profile => { doctorId.value = profile.doctorId }).catch(() => {})
watch(() => [route.query.recordId, route.query.petId], ([record, pet]) => {
  if (typeof record === 'string' && /^[1-9]\d*$/.test(record)) void selectRecord(record)
  if (!administrator.value && typeof pet === 'string' && /^[1-9]\d*$/.test(pet)) {
    petId.value = pet
    if (!record) void readPet()
  }
}, { immediate: true })
</script>

<template>
  <div class="history" :aria-busy="busy">
    <div class="search">
      <form v-if="!administrator" class="row" @submit.prevent="readPet()">
        <label>宠物编号<input v-model="petId" inputmode="numeric" pattern="[1-9][0-9]*" required></label>
        <button type="submit" :disabled="busy">查询宠物病历</button>
      </form>
      <form class="row" @submit.prevent="selectRecord(recordId.trim())">
        <label>病历编号<input v-model="recordId" inputmode="numeric" pattern="[1-9][0-9]*" required></label>
        <button type="submit" :disabled="busy">打开病历</button>
      </form>
    </div>
    <ApiErrorNotice v-if="error" :error="error" />
    <p v-if="notice" role="status">{{ notice }}</p>
    <section v-if="records" class="panel">
      <h2>宠物 {{ currentPetId }} 的正式病历</h2>
      <p v-if="!records.items.length">暂无正式病历。</p>
      <ul>
        <li v-for="record in records.items" :key="record.id">
          <button type="button" :disabled="busy" @click="selectRecord(record.id)">查看 {{ record.id }} · {{ record.doctorName }} · 第 {{ record.revisionNo }} 版</button>
        </li>
      </ul>
      <div v-if="records.total > records.pageSize" class="row">
        <button type="button" :disabled="busy || records.page <= 1 || petId !== currentPetId" @click="readPet(records.page - 1)">上一页病历</button>
        <button type="button" :disabled="busy || records.page * records.pageSize >= records.total || petId !== currentPetId" @click="readPet(records.page + 1)">下一页病历</button>
      </div>
    </section>
    <section v-if="detail" class="panel" aria-label="当前正式病历">
      <h2>病历 {{ detail.record.id }}</h2>
      <p>署名医生 {{ detail.record.doctorName }} · 第 {{ detail.record.revisionNo }} 版</p>
      <MedicalRecordSnapshot :record="detail.content.medicalRecord" />
      <button v-if="canRevise && !editing" type="button" :disabled="busy" @click="startRevision">修订病历</button>
      <form v-if="canRevise && editing" @submit.prevent="save">
        <fieldset :disabled="busy" class="form">
          <legend>修订病历</legend>
          <label>修订原因<textarea v-model="reason" maxlength="500" required /></label>
          <MedicalRecordFields v-model="editing" />
          <label>修订附件<input ref="uploadInput" type="file" accept="image/png,image/jpeg,application/pdf" @change="selectFile"></label>
          <div class="row">
            <button type="button" :disabled="!uploadFile || attachmentIds.length >= 20" @click="addAttachment">上传修订附件</button>
            <button v-if="uploadFile" type="button" @click="clearFile">取消选择</button>
          </div>
          <ul>
            <li v-for="id in attachmentIds" :key="id" class="row">
              附件 {{ id }} <button type="button" :aria-label="'移除附件 ' + id" @click="attachmentIds = attachmentIds.filter(value => value !== id)">移除</button>
            </li>
          </ul>
          <div class="row">
            <button type="submit" :disabled="!valid">提交修订</button>
            <button v-if="stale" type="button" @click="refreshAfterConflict">读取最新版并保留本次输入</button>
            <button type="button" @click="editing = undefined; recovery = undefined; clearFile()">取消修订</button>
          </div>
        </fieldset>
      </form>
      <section v-if="recovery" class="recovery" aria-label="冲突前输入">
        <h3>冲突前输入</h3>
        <p>请对照最新版手工补录需要保留的内容。</p>
        <p>修订原因 {{ recovery.reason }}</p>
        <ul v-if="recovery.attachments.length">
          <li v-for="id in recovery.attachments" :key="id" class="row">
            附件 {{ id }}
            <button v-if="editing && !attachmentIds.includes(id)" type="button" :disabled="busy || attachmentIds.length >= 20"
              @click="attachmentIds.push(id)">重新加入附件 {{ id }}</button>
          </li>
        </ul>
        <MedicalRecordSnapshot :record="{ ...recovery.record, medications: recovery.record.medications ?? [],
          allergies: recovery.record.allergies ?? [], chronicConditions: recovery.record.chronicConditions ?? [],
          followupAdvice: recovery.record.followupAdvice ?? null, followupAt: recovery.record.followupAt ?? null }" />
      </section>
    </section>
    <section v-if="versions" class="panel" aria-label="病历版本">
      <h2>版本对比</h2>
      <article v-for="version in versions.items" :key="version.id" class="version">
        <button type="button" :aria-expanded="openVersion === version.id"
          @click="openVersion = openVersion === version.id ? undefined : version.id">第 {{ version.revisionNo }} 版</button>
        <p>{{ version.reason }} · {{ new Date(version.createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) }}</p>
        <template v-if="openVersion === version.id">
          <p v-if="version.changedFields.length">变更字段 {{ version.changedFields.map(field => fields[field]).join('、') }}</p>
          <div class="comparison">
            <section v-if="version.before">
              <h3>修订前</h3>
              <MedicalRecordSnapshot :record="version.before.medicalRecord" />
              <p v-if="version.before.attachmentIds.length">附件 {{ version.before.attachmentIds.join('、') }}</p>
            </section>
            <section>
              <h3>修订后</h3>
              <MedicalRecordSnapshot :record="version.after.medicalRecord" />
              <ul>
                <li v-for="id in version.after.attachmentIds" :key="id">
                  <button type="button" :disabled="busy" @click="download(id, version.id)">下载本版附件 {{ id }}</button>
                </li>
              </ul>
            </section>
          </div>
        </template>
      </article>
      <div v-if="versions.total > versions.pageSize" class="row">
        <button type="button" :disabled="busy || versions.page <= 1" @click="versionPage(versions.page - 1)">较新版本</button>
        <button type="button" :disabled="busy || versions.page * versions.pageSize >= versions.total" @click="versionPage(versions.page + 1)">较早版本</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.history, label, .panel, .form, .search, .version, .recovery { display: grid; gap: .55rem; }
.panel, .version, .recovery { padding: .75rem; border: 1px solid #dce6df; border-radius: .45rem; background: white; }
.version, .recovery { background: #f5f7f6; }
.row { display: flex; align-items: end; flex-wrap: wrap; gap: .5rem; }
.comparison { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(20rem, 100%), 1fr)); gap: 1rem; }
h2, h3, p, ul { margin: 0; }
h2 { font-size: 1.15rem; }
h3 { font-size: 1rem; margin-bottom: .55rem; }
ul { list-style: none; padding: 0; display: grid; gap: .4rem; }
fieldset { min-width: 0; border: 1px solid #dce6df; border-radius: .45rem; }
button, input, textarea { font: inherit; max-width: 100%; padding: .4rem .65rem; border: 1px solid #a5b5ac; border-radius: .4rem; background: white; color: #173d30; }
button { justify-self: start; cursor: pointer; }
button:disabled { opacity: .55; }
</style>
