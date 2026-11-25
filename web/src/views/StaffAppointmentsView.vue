<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { createWriteOperation, type ApiError } from '../api/client'
import { appointmentActions, appointmentStatuses, staffAppointments, supportedActions, type AppointmentAction } from '../api/staff-appointments'
import type { AppointmentChangeAccepted, AppointmentReadDetail, AppointmentReadPage, AppointmentStatus, MedicalCompleted } from '../generated/api-types'
import { session } from '../session'
import AppointmentChangePanel from './AppointmentChangePanel.vue'
import AppointmentConsultationPanel from './AppointmentConsultationPanel.vue'
import MedicalDraftPanel from './MedicalDraftPanel.vue'

const route = useRoute()
const data = ref<AppointmentReadPage>()
const detail = ref<AppointmentReadDetail>()
const status = ref<AppointmentStatus | ''>('')
const date = ref('')
const error = ref<ApiError>()
const pending = ref(false)
const action = ref<AppointmentAction>()
const reason = ref('')
const notice = ref('')
const completedRecord = ref<{ appointmentId: string; recordId: string }>()
const details = computed(() => detail.value?.appointment)
const pages = computed(() => Math.max(1, Math.ceil((data.value?.total ?? 0) / (data.value?.pageSize ?? 20))))
const statusConflict = computed(() => error.value?.code === 'VERSION_CONFLICT')
const allHospital = computed(() => route.path.startsWith('/admin/') || session.roles.value.includes('ADMIN'))
const displayTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short',
})
let operation: ReturnType<typeof createWriteOperation> | undefined

async function run(task: () => Promise<void>) {
  if (pending.value) return
  pending.value = true
  error.value = undefined
  notice.value = ''
  try {
    await task()
  } catch (failure) {
    error.value = failure as ApiError
  } finally {
    pending.value = false
  }
}

async function load(page = 1) {
  data.value = await staffAppointments.list(page, status.value || undefined, date.value || undefined)
}

function resetAction(next?: AppointmentAction) {
  action.value = next
  operation = undefined
  reason.value = ''
}

function show(id: string) {
  return run(async () => {
    resetAction()
    if (details.value?.id !== id) detail.value = undefined
    detail.value = await staffAppointments.detail(id)
  })
}

function changed(result: AppointmentChangeAccepted) {
  if (!detail.value || detail.value.appointment.id !== result.appointmentId) return
  const { appointment } = detail.value
  detail.value.appointment = {
    ...appointment, scheduledStartAt: result.scheduledStartAt,
    scheduledEndAt: result.scheduledEndAt, version: result.appointmentVersion,
  }
  return run(async () => {
    resetAction()
    detail.value = await staffAppointments.detail(appointment.id)
    await load(data.value?.page)
  })
}

function completed(result: MedicalCompleted) {
  if (!detail.value || detail.value.appointment.id !== result.appointment.id) return
  const { appointment } = detail.value
  completedRecord.value = { appointmentId: appointment.id, recordId: result.medicalRecordId }
  detail.value = {
    ...detail.value, completedAt: result.appointment.completedAt,
    appointment: { ...appointment, version: result.appointment.version, status: result.appointment.status, allowedActions: [] },
  }
  return run(async () => {
    notice.value = appointmentStatuses[result.appointment.status]
    await load(data.value?.page)
  })
}

function submit() {
  const current = details.value
  const selected = action.value
  if (!current || !selected || !supportedActions(current).includes(selected) || statusConflict.value) return
  if (appointmentActions[selected].reason && !reason.value.trim()) return
  return run(async () => {
    operation ??= createWriteOperation()
    const result = await staffAppointments.act(current.id, selected, current.version, reason.value.trim(), operation)
    resetAction()
    notice.value = appointmentStatuses[result.status]
    detail.value = await staffAppointments.detail(current.id)
    await load(data.value?.page)
  })
}

onMounted(() => run(load))
</script>

<template>
  <div class="appointments" :aria-busy="pending">
    <form class="row" @submit.prevent="run(() => load())">
      <label>状态<select v-model="status">
        <option value="">全部</option>
        <option v-for="(name, code) in appointmentStatuses" :key="code" :value="code">{{ name }}</option>
      </select></label>
      <label>就诊日期（北京时间）<input v-model="date" type="date"></label>
      <button type="submit" :disabled="pending">查询</button>
    </form>
    <ApiErrorNotice v-if="error" :error="error" />
    <button v-if="statusConflict && details" type="button" :disabled="pending" @click="show(details.id)">刷新预约详情</button>
    <p v-if="notice" role="status">预约{{ notice }}</p>
    <div v-if="data?.items.length" class="table-wrap">
      <table>
        <caption>{{ allHospital ? '全院预约' : '本人预约' }}</caption>
        <thead><tr><th scope="col">预约编号</th><th scope="col">宠物</th><th scope="col">医生</th><th scope="col">就诊时间</th><th scope="col">状态</th><th scope="col">操作</th></tr></thead>
        <tbody><tr v-for="item in data.items" :key="item.id">
          <td>{{ item.appointmentNo }}</td><td>{{ item.petName }}</td><td>{{ item.doctorName }}</td>
          <td>{{ displayTime.format(new Date(item.scheduledStartAt)) }}</td><td>{{ appointmentStatuses[item.status] }}</td>
          <td><button type="button" :disabled="pending" :aria-label="`查看 ${item.appointmentNo}`" @click="show(item.id)">查看</button></td>
        </tr></tbody>
      </table>
    </div>
    <p v-else-if="data">当前条件下暂无预约。</p>
    <nav v-if="data && pages > 1" class="row" aria-label="预约分页">
      <button type="button" :disabled="pending || data.page <= 1" @click="run(() => load((data?.page ?? 1) - 1))">上一页</button>
      <span>{{ data.page }} / {{ pages }}</span>
      <button type="button" :disabled="pending || data.page >= pages" @click="run(() => load((data?.page ?? 1) + 1))">下一页</button>
    </nav>
    <section v-if="detail && details" class="panel" aria-labelledby="appointment-heading">
      <h2 id="appointment-heading">{{ details.appointmentNo }}</h2>
      <dl>
        <dt>预约状态</dt><dd>{{ appointmentStatuses[details.status] }}</dd>
        <dt>宠物</dt><dd>{{ details.petName }}</dd>
        <dt>医生</dt><dd>{{ details.doctorName }}</dd>
        <dt>就诊时间</dt><dd>{{ displayTime.format(new Date(details.scheduledStartAt)) }}</dd>
        <dt>主诉</dt><dd>{{ detail.chiefComplaint }}</dd>
        <template v-if="detail.terminalReason"><dt>处理原因</dt><dd>{{ detail.terminalReason }}</dd></template>
      </dl>
      <div class="row">
        <button v-for="allowed in supportedActions(details)" :key="allowed" type="button" :disabled="pending || statusConflict"
          @click="resetAction(allowed)">{{ appointmentActions[allowed].label }}</button>
      </div>
      <RouterLink v-if="!allHospital && details.status === 'COMPLETED' && details.petId"
        :to="{ path: '/doctor/medical-records', query: completedRecord?.appointmentId === details.id
          ? { recordId: completedRecord.recordId } : { petId: details.petId } }">查看正式病历</RouterLink>
      <RouterLink v-if="!allHospital && details.petId && ['CONFIRMED', 'IN_CONSULTATION', 'COMPLETED'].includes(details.status)"
        :to="{ path: '/doctor/pets', query: { petId: details.petId } }">查看宠物档案</RouterLink>
      <form v-if="action" @submit.prevent="submit">
        <p>确认{{ appointmentActions[action].label }}？</p>
        <label v-if="appointmentActions[action].reason">原因<textarea v-model="reason" required maxlength="500" @input="operation = undefined" /></label>
        <div class="row">
          <button type="submit" :disabled="pending || statusConflict">确认提交</button>
          <button type="button" :disabled="pending" @click="resetAction()">返回</button>
        </div>
      </form>
      <AppointmentChangePanel :key="details.id" :appointment="details" :can-act="!allHospital"
        :disabled="pending" @accepted="changed" />
      <MedicalDraftPanel v-if="!allHospital && details.status === 'IN_CONSULTATION' && details.allowedActions.includes('COMPLETE')"
        :key="details.id" :detail="detail" :disabled="pending" @completed="completed" />
      <AppointmentConsultationPanel v-if="!allHospital && ['CONFIRMED', 'COMPLETED'].includes(details.status)"
        :key="details.id" :appointment-id="details.id" :disabled="pending" />
    </section>
  </div>
</template>

<style scoped>
.appointments, form, label { display: grid; gap: .7rem; }
.row { display: flex; align-items: end; flex-wrap: wrap; gap: .6rem; }
.table-wrap { overflow: auto; border: 1px solid #dce6df; border-radius: .65rem; background: white; }
table { width: 100%; border-collapse: collapse; text-align: left; white-space: nowrap; }
caption { text-align: left; padding: .75rem; font-weight: 600; }
th, td { padding: .55rem .75rem; border-top: 1px solid #e6eee9; }
th { background: #edf4f0; }
button, select, input, textarea { font: inherit; border: 1px solid #a5b5ac; border-radius: .4rem; padding: .45rem .65rem; background: white; color: #173d30; }
button { cursor: pointer; justify-self: start; }
button:disabled { opacity: .55; }
.panel { display: grid; gap: .8rem; padding: 1rem; border: 1px solid #dce6df; border-radius: .65rem; background: white; }
h2, p, dl { margin: 0; }
dl { display: grid; grid-template-columns: auto 1fr; gap: .4rem .8rem; }
dd { margin: 0; overflow-wrap: anywhere; }
</style>
