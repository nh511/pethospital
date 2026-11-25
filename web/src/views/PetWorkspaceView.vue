<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import type { ApiError } from '../api/client'
import { medicalRecords } from '../api/medical-records'
import { adminPets, staffPets } from '../api/pets'
import type { AdminPetDetail, AdminPetPatchInput, AdminPetSummary, HealthLogPage, MedicalRecordList, StaffPetDetail, StaffPetSummary } from '../generated/api-types'
import { session } from '../session'

const route = useRoute()
const admin = computed(() => route.path === '/admin/pets')
const canCorrect = computed(() => admin.value && session.can('admin:pets:correct'))
const canReadLogs = computed(() => !admin.value || session.can('audit:read'))
const busy = ref(false)
const list = ref<{ items: (StaffPetSummary | AdminPetSummary)[]; total: number; page: number; pageSize: number }>()
const selected = ref<StaffPetSummary | AdminPetSummary>()
const staffDetail = ref<StaffPetDetail>()
const adminDetail = ref<AdminPetDetail>()
const logs = ref<HealthLogPage>()
const records = ref<MedicalRecordList>()
const correction = ref<AdminPetPatchInput>()
const error = ref<ApiError>()
const accessLost = ref(false)
const notice = ref('')
const species = { CAT: '猫', DOG: '犬', OTHER: '其他' }
const sex = { MALE: '公', FEMALE: '母', UNKNOWN: '未知' }
const neutered = { YES: '已绝育', NO: '未绝育', UNKNOWN: '未知' }
const time = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' })
const display = computed(() => (canCorrect.value ? adminDetail.value : undefined) ?? staffDetail.value?.pet ?? selected.value)

watch(canCorrect, allowed => {
  if (!allowed) {
    adminDetail.value = undefined
    correction.value = undefined
  }
})
watch(canReadLogs, allowed => { if (!allowed) logs.value = undefined })

async function run(task: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = undefined
  notice.value = ''
  try {
    await task()
  } catch (failure) {
    error.value = failure as ApiError
  } finally {
    busy.value = false
  }
}

async function readList(page = 1) {
  list.value = await (admin.value ? adminPets : staffPets).list(page)
}

function clearSelection() {
  selected.value = undefined
  staffDetail.value = undefined
  adminDetail.value = undefined
  logs.value = undefined
  records.value = undefined
  correction.value = undefined
}

async function readDoctorData(task: () => Promise<void>) {
  try {
    await task()
  } catch (failure) {
    const status = (failure as ApiError).status
    if (status !== 403 && status !== 404) throw failure
    clearSelection()
    accessLost.value = true
    await readList()
  }
}

async function loadDetails(id: string, listItem?: StaffPetSummary | AdminPetSummary) {
  clearSelection()
  accessLost.value = false
  if (admin.value) {
    selected.value = listItem
    if (canCorrect.value) adminDetail.value = await adminPets.detail(id)
    return
  }
  await readDoctorData(async () => {
    const [detail, healthLogs, clinical] = await Promise.all([
      staffPets.detail(id), staffPets.logs(id, 1), medicalRecords.list(id, 1),
    ])
    selected.value = detail.pet
    staffDetail.value = detail
    logs.value = healthLogs
    records.value = clinical
  })
}

function select(pet: StaffPetSummary | AdminPetSummary) {
  return run(() => loadDetails(pet.id, pet))
}

function readLogs(page = 1) {
  const id = display.value?.id
  if (!id || !canReadLogs.value) return
  return run(async () => {
    if (admin.value) logs.value = await adminPets.logs(id, page)
    else await readDoctorData(async () => { logs.value = await staffPets.logs(id, page) })
  })
}

function readRecords(page: number) {
  const id = staffDetail.value?.pet.id
  if (!id) return
  return run(() => readDoctorData(async () => { records.value = await medicalRecords.list(id, page) }))
}

function correct() {
  const pet = adminDetail.value
  if (!pet || !canCorrect.value) return
  correction.value = {
    name: pet.name, speciesCode: pet.speciesCode, breed: pet.breed ?? '',
    sex: pet.sex, birthDate: pet.birthDate ?? '', neutered: pet.neutered,
    ownerHealthNotes: pet.ownerReported.healthNotes ?? '', version: pet.version, reason: '',
  }
}

function submitCorrection() {
  const pet = adminDetail.value
  const form = correction.value
  if (!pet || !form || !canCorrect.value || !form.reason.trim() || !form.name.trim()) return
  return run(async () => {
    adminDetail.value = await adminPets.correct(pet.id, {
      ...form, name: form.name.trim(), reason: form.reason.trim(),
      breed: form.breed?.trim() || null, birthDate: form.birthDate || null, ownerHealthNotes: form.ownerHealthNotes?.trim() || null,
    })
    correction.value = undefined
    notice.value = '基础资料已纠正。'
    await readList(list.value?.page)
  })
}

watch(() => [route.path, route.query.petId], ([, id]) => {
  void run(async () => {
    await readList()
    if (!admin.value && typeof id === 'string' && /^[1-9]\d*$/.test(id)) await loadDetails(id)
  })
}, { immediate: true })
</script>

<template>
  <div class="pets" :aria-busy="busy">
    <ApiErrorNotice v-if="error" :error="error" />
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="accessLost" class="permission-notice" role="status">
      当前无法查看该宠物档案。医生可在预约确认后及诊疗授权期内查看，授权结束后档案会从列表移除。
    </p>
    <section class="panel">
      <h2>{{ admin ? '全院宠物摘要' : '已授权宠物' }}</h2>
      <p v-if="list && list.items.length === 0">暂无可查看的宠物。</p>
      <ul>
        <li v-for="pet in list?.items" :key="pet.id">
          <button type="button" :disabled="busy" :aria-label="'查看 ' + pet.name" @click="select(pet)">
            {{ pet.name }} · {{ species[pet.speciesCode] }} · {{ pet.status === 'ACTIVE' ? '在档' : '已归档' }}
          </button>
          <span v-if="'owner' in pet">主人 {{ pet.owner.displayNameMasked }}</span>
        </li>
      </ul>
      <div v-if="list && list.total > list.pageSize" class="row">
        <button type="button" :disabled="busy || list.page <= 1" @click="run(() => readList((list?.page ?? 1) - 1))">上一页宠物</button>
        <button type="button" :disabled="busy || list.page * list.pageSize >= list.total" @click="run(() => readList((list?.page ?? 1) + 1))">下一页宠物</button>
      </div>
    </section>
    <section v-if="display" class="panel" aria-label="宠物基础资料">
      <h2>{{ display.name }}</h2>
      <p>基础资料 · 宠物档案</p>
      <dl>
        <dt>物种</dt><dd>{{ species[display.speciesCode] }}</dd>
        <dt>品种</dt><dd>{{ display.breed || '未填写' }}</dd>
        <dt>性别</dt><dd>{{ sex[display.sex] }}</dd>
        <dt>出生日期</dt><dd>{{ display.birthDate || '未填写' }}</dd>
        <dt>绝育</dt><dd>{{ neutered[display.neutered] }}</dd>
        <template v-if="canCorrect && adminDetail?.ownerReported.healthNotes">
          <dt>主人自述</dt><dd>{{ adminDetail.ownerReported.healthNotes }}</dd>
        </template>
      </dl>
      <div v-if="admin" class="row">
        <button v-if="canCorrect && adminDetail && !correction" type="button" :disabled="busy" @click="correct">纠正基础资料</button>
        <button v-if="canReadLogs" type="button" :disabled="busy" @click="readLogs()">审计查询健康日志</button>
      </div>
      <form v-if="correction && canCorrect" @submit.prevent="submitCorrection">
        <label>名称<input v-model="correction.name" required maxlength="64"></label>
        <label>物种<select v-model="correction.speciesCode">
          <option v-for="(label, code) in species" :key="code" :value="code">{{ label }}</option>
        </select></label>
        <label>品种<input v-model="correction.breed" maxlength="64"></label>
        <label>性别<select v-model="correction.sex">
          <option v-for="(label, code) in sex" :key="code" :value="code">{{ label }}</option>
        </select></label>
        <label>出生日期<input v-model="correction.birthDate" type="date"></label>
        <label>绝育<select v-model="correction.neutered">
          <option v-for="(label, code) in neutered" :key="code" :value="code">{{ label }}</option>
        </select></label>
        <label>主人自述备注<textarea v-model="correction.ownerHealthNotes" maxlength="10000" /></label>
        <label>纠正原因<textarea v-model="correction.reason" maxlength="500" required /></label>
        <div class="row">
          <button type="submit" :disabled="busy">保存纠正</button>
          <button type="button" :disabled="busy" @click="correction = undefined">取消纠正</button>
          <button v-if="error?.code === 'VERSION_CONFLICT' && selected" type="button" :disabled="busy"
            @click="select(selected)">重新读取基础资料</button>
        </div>
      </form>
    </section>
    <section v-if="logs && canReadLogs" class="panel" aria-label="健康日志">
      <h2>健康日志 · 主人自述</h2>
      <p v-if="!logs.items.length">暂无健康日志。</p>
      <article v-for="item in logs.items" :key="item.id" class="entry">
        <h3>{{ time.format(new Date(item.observedAt)) }}</h3>
        <dl>
          <template v-if="item.weightKg !== null"><dt>体重</dt><dd>{{ item.weightKg }} kg</dd></template>
          <template v-if="item.dietNote"><dt>饮食</dt><dd>{{ item.dietNote }}</dd></template>
          <template v-if="item.stoolNote"><dt>排便</dt><dd>{{ item.stoolNote }}</dd></template>
          <template v-if="item.activityNote"><dt>活动</dt><dd>{{ item.activityNote }}</dd></template>
          <template v-if="item.symptomNote"><dt>症状记录</dt><dd>{{ item.symptomNote }}</dd></template>
        </dl>
      </article>
      <div v-if="logs.total > logs.pageSize" class="row">
        <button type="button" :disabled="busy || logs.page <= 1" @click="readLogs(logs.page - 1)">上一页日志</button>
        <button type="button" :disabled="busy || logs.page * logs.pageSize >= logs.total" @click="readLogs(logs.page + 1)">下一页日志</button>
      </div>
    </section>
    <section v-if="records && staffDetail" class="panel" aria-label="正式病历">
      <h2>临床记录 · 医生已提交</h2>
      <p v-if="!records.items.length">暂无已提交的临床记录。</p>
      <p v-if="staffDetail.clinicalSummary.latestWeight">
        最近体重 {{ staffDetail.clinicalSummary.latestWeight.weightKg }} kg · 来源为主人健康日志
      </p>
      <ul>
        <li v-for="record in records.items" :key="record.id">
          <RouterLink :to="{ path: '/doctor/medical-records', query: { recordId: record.id } }">
            {{ time.format(new Date(record.submittedAt)) }} · {{ record.doctorName }} · 第 {{ record.revisionNo }} 版
          </RouterLink>
        </li>
      </ul>
      <div v-if="records.total > records.pageSize" class="row">
        <button type="button" :disabled="busy || records.page <= 1" @click="readRecords(records.page - 1)">上一页临床记录</button>
        <button type="button" :disabled="busy || records.page * records.pageSize >= records.total" @click="readRecords(records.page + 1)">下一页临床记录</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.pets, .panel, form, label, .entry { display: grid; gap: .55rem; }
.panel, .entry { min-width: 0; padding: .8rem; border: 1px solid #dce6df; border-radius: .45rem; background: white; }
.entry { background: #f5f7f6; }
.row { display: flex; flex-wrap: wrap; gap: .5rem; }
h2, h3, p, ul, dl { margin: 0; }
h2 { font-size: 1.15rem; }
h3 { font-size: 1rem; }
ul { list-style: none; padding: 0; display: grid; gap: .4rem; }
li { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: .45rem .7rem; }
dd { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
button, input, textarea, select { font: inherit; padding: .4rem .65rem; border: 1px solid #a5b5ac; border-radius: .4rem; background: white; color: #173d30; }
button { justify-self: start; cursor: pointer; }
button:disabled { opacity: .55; }
a { color: #215e49; }
.permission-notice { padding: .7rem; border-radius: .45rem; color: #553a19; background: #fff2dc; }
</style>
