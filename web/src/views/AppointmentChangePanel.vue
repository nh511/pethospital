<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { createWriteOperation, type ApiError } from '../api/client'
import { appointmentChanges, changeActions, changeLabels, displayChangeStatus, mayPropose, type ChangeAction } from '../api/appointment-changes'
import { doctors } from '../api/doctors'
import type { AppointmentChangeAccepted, AppointmentChangeHistoryItem, AppointmentChangeHistoryPage, AppointmentReadSummary, StaffSlotView } from '../generated/api-types'

const props = defineProps<{ appointment: AppointmentReadSummary; canAct: boolean; disabled: boolean }>()
const emit = defineEmits<{ accepted: [result: AppointmentChangeAccepted] }>()
const time = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' })
const format = (iso: string) => time.format(new Date(iso))
const labels = { accept: '接受改期', reject: '拒绝改期', withdraw: '撤回申请' }
const history = ref<AppointmentChangeHistoryPage>()
const expanded = ref(false)
const busy = ref(false)
const error = ref<ApiError>()
const message = ref('')
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined
const pages = computed(() => Math.max(1, Math.ceil((history.value?.total ?? 0) / (history.value?.pageSize ?? 20))))
const proposing = ref(false)
const responding = ref<{ item: AppointmentChangeHistoryItem; action: ChangeAction }>()
const reason = ref('')
const slotDate = ref('')
const slots = ref<StaffSlotView[]>([])
const slotId = ref('')
let operation: ReturnType<typeof createWriteOperation> | undefined
const proposeAllowed = computed(() => mayPropose(props.appointment, props.canAct, now.value)
  && history.value?.page === 1 && !history.value.items.some(item => displayChangeStatus(item, now.value) === 'OPEN'))
const responseAllowed = computed(() => !!responding.value && changeActions(responding.value.item, props.canAct, now.value)
  .includes(responding.value.action))

onMounted(() => { timer = setInterval(() => { now.value = Date.now() }, 1000) })
onUnmounted(() => clearInterval(timer))
watch(slotDate, () => {
  slots.value = []
  slotId.value = ''
  operation = undefined
})

async function run(task: () => Promise<void>) {
  if (busy.value || props.disabled) return
  busy.value = true
  error.value = undefined
  message.value = ''
  try {
    await task()
  } catch (failure) {
    error.value = failure as ApiError
  } finally {
    busy.value = false
  }
}

function reset() {
  proposing.value = false
  responding.value = undefined
  slotDate.value = ''
  slots.value = []
  slotId.value = ''
  reason.value = ''
  operation = undefined
}

function load(page = 1) {
  return run(async () => {
    reset()
    history.value = await appointmentChanges.list(props.appointment.id, page)
    expanded.value = true
  })
}

function proposal() {
  reset()
  error.value = undefined
  proposing.value = true
}

function response(item: AppointmentChangeHistoryItem, action: ChangeAction) {
  reset()
  error.value = undefined
  responding.value = { item, action }
}

function loadSlots() {
  if (!slotDate.value) return
  const date = slotDate.value
  return run(async () => {
    const result = await doctors.slots(props.appointment.doctorId, date, date)
    if (slotDate.value !== date) return
    const original = Date.parse(props.appointment.scheduledStartAt)
    slots.value = result.items.filter(slot => slot.status === 'OPEN' && slot.availableCount > 0
      && Date.parse(slot.startAt) > Date.now() && Date.parse(slot.startAt) !== original)
    if (!slots.value.length) message.value = '所选日期暂无可用的新时段。'
  })
}

function submitProposal() {
  if (!proposeAllowed.value || !slotId.value || !reason.value.trim()) return
  return run(async () => {
    operation ??= createWriteOperation()
    await appointmentChanges.create(props.appointment.id, {
      version: props.appointment.version, newSlotId: slotId.value, reason: reason.value.trim(),
    }, operation)
    reset()
    history.value = await appointmentChanges.list(props.appointment.id, 1)
    message.value = '改期申请已提交。'
  })
}

function submitResponse() {
  const current = responding.value
  if (!current || !responseAllowed.value || (current.action === 'reject' && !reason.value.trim())) return
  return run(async () => {
    operation ??= createWriteOperation()
    const result = await appointmentChanges.respond(current.item.id, current.action, current.item.version, reason.value.trim(), operation)
    reset()
    if ('scheduledStartAt' in result) emit('accepted', result)
    history.value = await appointmentChanges.list(props.appointment.id, history.value?.page ?? 1)
    message.value = labels[current.action] + '成功。'
  })
}
</script>

<template>
  <section class="changes" aria-label="改期申请" :aria-busy="busy">
    <h3>改期申请</h3>
    <div class="row">
      <button type="button" :disabled="busy || disabled" @click="load()">{{ expanded ? '刷新改期历史' : '查看改期历史' }}</button>
      <button v-if="proposeAllowed" type="button" :disabled="busy || disabled" @click="proposal">申请改期</button>
    </div>
    <ApiErrorNotice v-if="error" :error="error" />
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="expanded && !history?.items.length">暂无改期申请。</p>
    <ul v-if="history?.items.length">
      <li v-for="item in history.items" :key="item.id">
        <p><strong>{{ changeLabels[displayChangeStatus(item, now)] }}</strong> · {{ item.proposerType === 'DOCTOR' ? '医生' : '主人' }}发起</p>
        <p>{{ format(item.oldStartAt) }} 改至 {{ format(item.newStartAt) }}</p>
        <p>申请原因 {{ item.reason }}</p>
        <p v-if="item.responseReason">处理原因 {{ item.responseReason }}</p>
        <p v-if="displayChangeStatus(item, now) === 'OPEN'">截止 {{ format(item.expiresAt) }}</p>
        <div v-if="changeActions(item, canAct, now).length" class="row">
          <button v-for="available in changeActions(item, canAct, now)" :key="available" type="button"
            :disabled="busy || disabled" @click="response(item, available)">{{ labels[available] }}</button>
        </div>
      </li>
    </ul>
    <nav v-if="history && pages > 1" class="row" aria-label="改期历史分页">
      <button type="button" :disabled="busy || disabled || history.page <= 1" @click="load(history.page - 1)">上一页</button>
      <span>{{ history.page }} / {{ pages }}</span>
      <button type="button" :disabled="busy || disabled || history.page >= pages" @click="load(history.page + 1)">下一页</button>
    </nav>
    <div v-if="proposing" class="editor">
      <form class="row" @submit.prevent="loadSlots">
        <label>新就诊日期（北京时间）<input v-model="slotDate" type="date" :disabled="busy || disabled" required></label>
        <button type="submit" :disabled="busy || disabled">查询新时段</button>
      </form>
      <form v-if="slots.length" @submit.prevent="submitProposal" @input="operation = undefined">
        <label>新时段
          <select v-model="slotId" :disabled="busy || disabled" required>
            <option value="" disabled>选择时段</option>
            <option v-for="slot in slots" :key="slot.slotId" :value="slot.slotId">{{ format(slot.startAt) }} · 剩余 {{ slot.availableCount }}</option>
          </select>
        </label>
        <label>改期原因<textarea v-model="reason" :disabled="busy || disabled" required maxlength="500" /></label>
        <button type="submit" :disabled="busy || disabled || !proposeAllowed">提交改期申请</button>
      </form>
    </div>
    <form v-if="responding" class="editor" @submit.prevent="submitResponse" @input="operation = undefined">
      <p>确认{{ labels[responding.action] }}？</p>
      <label v-if="responding.action === 'reject'">拒绝原因<textarea v-model="reason" :disabled="busy || disabled" required maxlength="500" /></label>
      <button type="submit" :disabled="busy || disabled || !responseAllowed">确认{{ labels[responding.action] }}</button>
    </form>
    <button v-if="proposing || responding" type="button" :disabled="busy || disabled" @click="reset">关闭改期表单</button>
  </section>
</template>

<style scoped>
.changes, form, label, .editor { display: grid; gap: .55rem; }
.changes { border-top: 1px solid #dce6df; padding-top: .75rem; }
.row { display: flex; flex-wrap: wrap; align-items: end; gap: .5rem; }
h3, p { margin: 0; }
ul { display: grid; gap: .5rem; padding: 0; margin: 0; list-style: none; }
li, .editor { display: grid; gap: .45rem; background: #f5f7f6; padding: .7rem; border-radius: .4rem; }
button, input, select, textarea { font: inherit; max-width: 100%; padding: .4rem .65rem; border: 1px solid #a5b5ac; border-radius: .4rem; background: white; color: #173d30; }
button { justify-self: start; cursor: pointer; }
button:disabled { opacity: .55; }
</style>
