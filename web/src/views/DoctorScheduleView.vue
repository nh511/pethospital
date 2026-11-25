<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { ApiError, createWriteOperation } from '../api/client'
import { doctors, shanghaiDateTime } from '../api/doctors'
import type { DoctorProfileView, StaffSlotView } from '../generated/api-types'
import { session } from '../session'

const route = useRoute()
const admin = computed(() => route.path === '/admin/doctors')
const editable = computed(() => !admin.value || session.can('admin:doctors:manage'))
const profiles = ref<DoctorProfileView[]>([])
const selected = ref<DoctorProfileView>()
const selection = ref('')
const slots = ref<StaffSlotView[]>([])
const error = ref<ApiError>()
const busy = ref(false)
const name = ref('')
const title = ref('')
const specialties = ref('')
const introduction = ref('')
const userId = ref('')
const qualification = ref<File>()
const qualificationId = ref<string>()
const qualificationInput = ref<HTMLInputElement>()
const date = ref(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date()))
const start = ref('09:00')
const end = ref('09:30')
const capacity = ref(1)
const activeSlot = ref<StaffSlotView>()
const nextCapacity = ref(1)
const closeReason = ref('')
const requestKeys = new Map<string, ReturnType<typeof createWriteOperation>>()
const canSchedule = computed(() => selected.value?.status === 'ACTIVE')
const lifecycle = ref<'disable' | 'enable'>()
const lifecycleReason = ref('')

function key(action: string) {
  const operation = requestKeys.get(action) ?? createWriteOperation()
  requestKeys.set(action, operation)
  return operation
}

async function run(action: () => Promise<void>) {
  if (busy.value) return
  error.value = undefined
  busy.value = true
  try {
    await action()
  } catch (failure) {
    error.value = failure as ApiError
  } finally {
    busy.value = false
  }
}

function select(profile?: DoctorProfileView) {
  lifecycle.value = undefined
  lifecycleReason.value = ''
  selected.value = profile
  selection.value = profile?.doctorId ?? ''
  name.value = profile?.doctorName ?? ''
  title.value = profile?.title ?? ''
  specialties.value = profile?.specialties ?? ''
  introduction.value = profile?.introduction ?? ''
  qualificationId.value = undefined
  qualification.value = undefined
  if (qualificationInput.value) qualificationInput.value.value = ''
  userId.value = ''
  slots.value = []
  activeSlot.value = undefined
  requestKeys.clear()
}

async function loadSlots() {
  if (!selected.value || !canSchedule.value) return
  activeSlot.value = undefined
  slots.value = (await doctors.slots(selected.value.doctorId, date.value, date.value)).items
}

async function load() {
  if (admin.value) {
    const first = await doctors.list()
    const all = [...first.items]
    for (let page = 2; page <= Math.ceil(first.total / first.pageSize); page++) {
      all.push(...(await doctors.list(page)).items)
    }
    profiles.value = all
    select(all[0])
  } else {
    select(await doctors.self())
  }
  await loadSlots()
}

function selectDoctor() {
  return run(async () => {
    select(profiles.value.find(profile => profile.doctorId === selection.value))
    await loadSlots()
  })
}

function changeDoctorStatus() {
  const profile = selected.value
  if (!admin.value || !editable.value || !profile || !lifecycle.value) return
  if (lifecycle.value === 'disable' && !lifecycleReason.value.trim()) return
  return run(async () => {
    const result = lifecycle.value === 'disable'
      ? await doctors.disable(profile.doctorId, profile.version, lifecycleReason.value.trim(), key('doctor-status'))
      : await doctors.enable(profile.doctorId, profile.version, key('doctor-status'))
    profiles.value = profiles.value.map(item => item.doctorId === result.doctorId ? result : item)
    select(result)
    await loadSlots()
  })
}

function pickQualification(event: Event) {
  qualification.value = (event.target as HTMLInputElement).files?.[0]
  qualificationId.value = undefined
  requestKeys.delete('upload')
  requestKeys.delete('profile')
}

function saveProfile() {
  if (!editable.value) return
  return run(async () => {
    const current = selected.value
    const values = { specialties: specialties.value.trim(), introduction: introduction.value.trim() }
    if (!admin.value && current) {
      selected.value = await doctors.updateSelf({ ...values, version: current.version })
      return
    }
    if (!admin.value) return
    if (qualification.value && !qualificationId.value) {
      qualificationId.value = (await doctors.uploadQualification(qualification.value, key('upload'))).id
    }
    const body = { ...values, doctorName: name.value.trim(), title: title.value.trim(), qualificationFileId: qualificationId.value }
    const result = current ? await doctors.update(current.doctorId, { ...body, version: current.version })
      : await doctors.create({ ...body, userId: userId.value.trim() }, key('profile'))
    profiles.value = current ? profiles.value.map(profile => profile.doctorId === result.doctorId ? result : profile)
      : [...profiles.value, result]
    select(result)
    await loadSlots()
  })
}

function downloadQualification() {
  const current = selected.value
  const fileId = current?.qualificationFileId
  if (!admin.value || !current || !fileId) return
  return run(async () => {
    const result = await doctors.qualificationTicket(fileId, current.doctorId, createWriteOperation())
    const url = new URL(result.url)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ApiError(502, 'INVALID_DOWNLOAD_URL', '无效的下载地址')
    const link = document.createElement('a')
    link.href = url.href
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.click()
  })
}

function createSlot() {
  const profile = selected.value
  if (!profile) return
  return run(async () => {
    await doctors.createSlot({
      doctorId: profile.doctorId, date: date.value,
      startAt: shanghaiDateTime(date.value, start.value), endAt: shanghaiDateTime(date.value, end.value),
      capacity: capacity.value,
    }, key('create-slot'))
    requestKeys.delete('create-slot')
    await loadSlots()
  })
}

function selectSlot(slot: StaffSlotView) {
  activeSlot.value = slot
  nextCapacity.value = slot.capacity
  closeReason.value = ''
  requestKeys.delete('status')
}

function mutateSlot(action: 'capacity' | 'status') {
  const slot = activeSlot.value
  if (!slot) return
  return run(async () => {
    if (action === 'capacity') await doctors.capacity(slot.slotId, nextCapacity.value, slot.version)
    else if (slot.status === 'OPEN') await doctors.close(slot.slotId, slot.version, closeReason.value.trim(), key('status'))
    else await doctors.open(slot.slotId, slot.version, key('status'))
    requestKeys.delete('status')
    await loadSlots()
  })
}

const time = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false })
watch(date, () => requestKeys.delete('create-slot'))
onMounted(() => run(load))
</script>

<template>
  <div class="doctor-schedule" :aria-busy="busy">
    <ApiErrorNotice v-if="error" :error="error" />
    <section class="panel">
      <h2>医生资料</h2>
      <label v-if="admin">医生
        <select v-model="selection" aria-label="医生" :disabled="busy" @change="selectDoctor">
          <option value="">{{ editable ? '新建医生资料' : '选择医生' }}</option>
          <option v-for="profile in profiles" :key="profile.doctorId" :value="profile.doctorId">{{ profile.doctorName }}</option>
        </select>
      </label>
      <p v-if="selected && !admin">{{ selected.doctorName }} {{ selected.title }}</p>
      <p v-if="selected">医生状态 {{ selected.status === 'ACTIVE' ? '启用' : '停用' }}</p>
      <p v-if="error?.code === 'UNFINISHED_APPOINTMENTS' && typeof error.data?.pendingCount === 'number'" role="status">未处理预约 {{ error.data.pendingCount }} 笔</p>
      <button v-if="error?.code === 'VERSION_CONFLICT'" type="button" :disabled="busy" @click="run(load)">重新读取医生资料</button>
      <form v-if="editable && (admin || selected)" @submit.prevent="saveProfile" @input="requestKeys.delete('profile')">
        <label v-if="admin && !selected">医生账号编号<input v-model="userId" required inputmode="numeric" pattern="[1-9][0-9]*"></label>
        <label v-if="admin">医生姓名<input v-model="name" required maxlength="64"></label>
        <label v-if="admin">职称<input v-model="title" maxlength="64"></label>
        <label>专长<input v-model="specialties" maxlength="255"></label>
        <label>介绍<textarea v-model="introduction" maxlength="10000" /></label>
        <label v-if="admin">资质文件<input ref="qualificationInput" type="file" accept="image/png,image/jpeg" @change="pickQualification"></label>
        <button type="submit" :disabled="busy">保存资料</button>
      </form>
      <dl v-else-if="selected">
        <dt>职称</dt><dd>{{ selected.title || '未填写' }}</dd>
        <dt>专长</dt><dd>{{ selected.specialties || '未填写' }}</dd>
        <dt>介绍</dt><dd>{{ selected.introduction || '未填写' }}</dd>
      </dl>
      <button v-if="admin && selected?.qualificationFileId" type="button" :disabled="busy" @click="downloadQualification">下载资质</button>
      <button v-if="admin && editable && selected && !lifecycle" type="button" :disabled="busy"
        @click="lifecycle = selected.status === 'ACTIVE' ? 'disable' : 'enable'; requestKeys.delete('doctor-status')">{{ selected.status === 'ACTIVE' ? '停用医生' : '启用医生' }}</button>
      <form v-if="admin && editable && selected && lifecycle" @submit.prevent="changeDoctorStatus" @input="requestKeys.delete('doctor-status')">
        <p>{{ lifecycle === 'disable' ? '确认停用该医生？存在未终结预约时须先处理。' : '确认启用该医生？' }}</p>
        <label v-if="lifecycle === 'disable'">停用原因<textarea v-model="lifecycleReason" required maxlength="500" :disabled="busy" /></label>
        <button type="submit" :disabled="busy">{{ lifecycle === 'disable' ? '确认停用医生' : '确认启用医生' }}</button>
        <button type="button" :disabled="busy" @click="lifecycle = undefined; lifecycleReason = ''">取消启停操作</button>
      </form>
    </section>
    <section v-if="canSchedule" class="panel">
      <h2>排班</h2>
      <form class="row" @submit.prevent="run(loadSlots)">
        <label>排班日期（北京时间）<input v-model="date" type="date" required></label>
        <button type="submit" :disabled="busy">查询时段</button>
      </form>
      <p v-if="!slots.length">当前查询无时段。</p>
      <div v-else class="table-wrap">
        <table>
          <caption>排班时段</caption>
          <thead><tr><th>时间</th><th>已占 / 容量</th><th>状态</th><th>操作</th></tr></thead>
          <tbody><tr v-for="slot in slots" :key="slot.slotId">
            <td>{{ time.format(new Date(slot.startAt)) }}–{{ time.format(new Date(slot.endAt)) }}</td>
            <td>{{ slot.occupiedCount }} / {{ slot.capacity }}</td>
            <td>{{ slot.status === 'CLOSED' ? '已关闭' : slot.availableCount === 0 ? '已满额' : '开放' }}</td>
            <td><button type="button" :disabled="busy" @click="selectSlot(slot)">调整时段</button></td>
          </tr></tbody>
        </table>
      </div>
      <form class="row" @submit.prevent="createSlot" @input="requestKeys.delete('create-slot')">
        <label>开始<input v-model="start" type="time" required></label>
        <label>结束<input v-model="end" type="time" required></label>
        <label>容量<input v-model.number="capacity" type="number" min="1" required></label>
        <button type="submit" :disabled="busy">新建时段</button>
      </form>
      <template v-if="activeSlot">
        <form class="row" @submit.prevent="mutateSlot('capacity')">
          <label>新容量<input v-model.number="nextCapacity" type="number" min="1" required></label>
          <button type="submit" :disabled="busy">保存容量</button>
        </form>
        <form @submit.prevent="mutateSlot('status')" @input="requestKeys.delete('status')">
          <p v-if="activeSlot.status === 'OPEN'">关闭后停止接受新预约，现有 {{ activeSlot.occupiedCount }} 个名额继续保留。</p>
          <label v-if="activeSlot.status === 'OPEN'">关闭原因<input v-model="closeReason" required maxlength="500"></label>
          <button type="submit" :disabled="busy">{{ activeSlot.status === 'OPEN' ? '关闭时段' : '开放时段' }}</button>
        </form>
      </template>
    </section>
  </div>
</template>

<style scoped>
.doctor-schedule { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(24rem, 100%), 1fr)); gap: 1rem; align-items: start; }
.doctor-schedule > :first-child[role="alert"] { grid-column: 1 / -1; }
.panel { min-width: 0; display: grid; gap: .75rem; padding: 1rem; border: 1px solid #dce6df; border-radius: .65rem; background: white; }
form, label { display: grid; gap: .45rem; }
h2, p, dl { margin: 0; }
h2 { font-size: 1.15rem; }
dd { margin: 0 0 .4rem; overflow-wrap: anywhere; }
.row { display: flex; align-items: end; flex-wrap: wrap; gap: .5rem; }
.row input[type="number"] { width: 5rem; }
.table-wrap { overflow: auto; }
table { width: 100%; border-collapse: collapse; text-align: left; white-space: nowrap; }
caption { text-align: left; font-weight: 600; }
th, td { padding: .4rem; border-bottom: 1px solid #e6eee9; }
input, select, textarea, button { min-width: 0; font: inherit; border: 1px solid #a5b5ac; border-radius: .4rem; padding: .45rem .65rem; background: white; color: #173d30; }
button { justify-self: start; cursor: pointer; }
button:disabled { opacity: .55; }
</style>
