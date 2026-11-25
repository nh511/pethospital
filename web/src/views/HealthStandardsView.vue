<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { createWriteOperation, type ApiError } from '../api/client'
import { healthStandards, rangeError } from '../api/health-standards'
import type { HealthStandardCreateInput, HealthStandardPage, HealthStandardView } from '../generated/api-types'
import { session } from '../session'

const route = useRoute()
const doctor = computed(() => route.path === '/doctor/health/standards' && session.roles.value.includes('DOCTOR'))
const admin = computed(() => route.path === '/admin/health/standards' && session.roles.value.includes('ADMIN'))
type Ranges = 'ageMinMonths' | 'ageMaxMonths' | 'referenceMin' | 'referenceMax'
type Form = Omit<HealthStandardCreateInput, Ranges> & Record<Ranges, string | number>
const form = ref<Form>()
const result = ref<HealthStandardPage>()
const current = ref<HealthStandardView>()
const queryStatus = ref<HealthStandardView['status'] | ''>('')
const queryKeyword = ref('')
const activeFilter = ref<{ status?: HealthStandardView['status']; keyword?: string }>({})
const pending = ref(false)
const error = ref<ApiError>()
const notice = ref('')
const confirmingOffline = ref(false)
const reason = ref('')
const conflict = ref(false)
const statusLabels = { DRAFT: '待发布', PUBLISHED: '已发布', OFFLINE: '已下架' }
let createKey: ReturnType<typeof createWriteOperation> | undefined
let publishKey: ReturnType<typeof createWriteOperation> | undefined
let offlineKey: ReturnType<typeof createWriteOperation> | undefined
const ageError = computed(() => form.value ? rangeError(form.value.ageMinMonths, form.value.ageMaxMonths, '年龄') : '')
const referenceError = computed(() => form.value ? rangeError(form.value.referenceMin, form.value.referenceMax, '参考区间') : '')

function begin(selected?: HealthStandardView) {
  if (!doctor.value) return
  form.value = {
    name: selected?.name ?? '', speciesCode: selected?.speciesCode ?? 'CAT',
    ageMinMonths: selected?.ageMinMonths?.toString() ?? '', ageMaxMonths: selected?.ageMaxMonths?.toString() ?? '',
    metricCode: selected?.metricCode ?? '', unit: selected?.unit ?? '',
    referenceMin: selected?.referenceMin?.toString() ?? '', referenceMax: selected?.referenceMax?.toString() ?? '',
    description: selected?.description ?? '', conditionsNote: selected?.conditionsNote ?? '', sourceNote: selected?.sourceNote ?? '',
  }
  createKey = undefined
}

function apply(item?: HealthStandardView) {
  current.value = item
  form.value = undefined
  conflict.value = false
  confirmingOffline.value = false
  reason.value = ''
  publishKey = undefined
  offlineKey = undefined
}

async function run(task: () => Promise<void>) {
  if (pending.value) return
  pending.value = true
  error.value = undefined
  notice.value = ''
  try {
    await task()
  } catch (failure) {
    const problem = failure as ApiError
    if (problem.code === 'VERSION_CONFLICT') conflict.value = true
    error.value = problem
  } finally {
    pending.value = false
  }
}

async function load(page = 1) {
  result.value = await healthStandards.list(page, activeFilter.value.status, activeFilter.value.keyword)
}

function search() {
  return run(async () => {
    activeFilter.value = { status: queryStatus.value || undefined, keyword: queryKeyword.value.trim() || undefined }
    await load()
  })
}

function select(id: string) {
  return run(async () => apply(await healthStandards.detail(id)))
}

function save() {
  const draft = form.value
  if (!draft || !doctor.value || ageError.value || referenceError.value || conflict.value) return
  const optionalNumber = (value: string | number) => value === '' ? null : Number(value)
  const data = {
    name: draft.name.trim(), speciesCode: draft.speciesCode, metricCode: draft.metricCode,
    description: draft.description.trim(), sourceNote: draft.sourceNote.trim(), conditionsNote: draft.conditionsNote.trim(),
    unit: draft.unit?.trim() || null, ageMinMonths: optionalNumber(draft.ageMinMonths), ageMaxMonths: optionalNumber(draft.ageMaxMonths),
    referenceMin: optionalNumber(draft.referenceMin), referenceMax: optionalNumber(draft.referenceMax),
  }
  return run(async () => {
    const item = current.value
    apply(item ? await healthStandards.edit(item.standardId, { ...data, version: item.version })
      : await healthStandards.create(data, createKey ??= createWriteOperation()))
    notice.value = '已保存，等待发布。'
    await load(result.value?.page)
  })
}

function changeStatus(action: 'publish' | 'offline') {
  const item = current.value
  if (!item || !admin.value || conflict.value) return
  if (action === 'offline' && (item.status !== 'PUBLISHED' || !reason.value.trim())) return
  if (action === 'publish' && item.status === 'PUBLISHED') return
  return run(async () => {
    apply(action === 'publish'
      ? await healthStandards.publish(item.standardId, item.version, publishKey ??= createWriteOperation())
      : await healthStandards.offline(item.standardId, item.version, reason.value.trim(), offlineKey ??= createWriteOperation()))
    notice.value = action === 'publish' ? '标准已发布。' : '标准已下架。'
    await load(result.value?.page)
  })
}

onMounted(() => run(() => load()))
</script>

<template>
  <div class="standards" :aria-busy="pending">
    <ApiErrorNotice v-if="error" :error="error" />
    <p v-if="notice" role="status">{{ notice }}</p>
    <section aria-label="标准列表">
      <h2>标准列表</h2>
      <form class="row" @submit.prevent="search">
        <label>状态<select v-model="queryStatus"><option value="">全部</option>
          <option v-for="(label, code) in statusLabels" :key="code" :value="code">{{ label }}</option>
        </select></label>
        <label>名称关键词<input v-model="queryKeyword" maxlength="100"></label>
        <button type="submit" :disabled="pending">查询</button>
        <button v-if="doctor" type="button" :disabled="pending" @click="apply(); begin()">新建标准</button>
      </form>
      <p v-if="result && !result.items.length">暂无符合条件的标准。</p>
      <ul>
        <li v-for="item in result?.items" :key="item.standardId">
          <button type="button" :disabled="pending" :aria-label="'打开 ' + item.name" @click="select(item.standardId)">{{ item.name }}</button>
          <span>{{ statusLabels[item.status] }}</span>
        </li>
      </ul>
      <div v-if="result && result.total > result.pageSize" class="row">
        <button type="button" :disabled="pending || result.page <= 1" @click="run(() => load((result?.page ?? 1) - 1))">上一页</button>
        <button type="button" :disabled="pending || result.page * result.pageSize >= result.total" @click="run(() => load((result?.page ?? 1) + 1))">下一页</button>
      </div>
    </section>
    <section v-if="current || form" aria-label="标准详情">
      <h2>{{ current?.name ?? '新建标准' }}</h2>
      <p v-if="current">状态 {{ statusLabels[current.status] }} · 版本 {{ current.version }}</p>
      <dl v-if="current && !form">
        <dt>物种</dt><dd>{{ current.speciesCode }}</dd>
        <dt>适用月龄</dt><dd>{{ current.ageMinMonths == null ? '不限月龄' : `${current.ageMinMonths}–${current.ageMaxMonths} 月龄` }}</dd>
        <dt>指标</dt><dd>{{ current.metricCode }}</dd>
        <dt>单位</dt><dd>{{ current.unit || '未设单位' }}</dd>
        <dt>参考区间</dt><dd>{{ current.referenceMin == null ? '未设数值区间' : `${current.referenceMin}–${current.referenceMax}` }}</dd>
        <dt>说明</dt><dd>{{ current.description }}</dd>
        <dt>适用条件</dt><dd>{{ current.conditionsNote }}</dd>
        <dt>来源</dt><dd>{{ current.sourceNote }}</dd>
      </dl>
      <button v-if="doctor && current && !form" type="button" :disabled="pending" @click="begin(current)">编辑标准</button>
      <form v-if="doctor && form" @submit.prevent="save" @input="createKey = undefined">
        <fieldset :disabled="pending">
          <label>标准名称<input v-model="form.name" maxlength="128" required></label>
          <div class="row">
            <label>物种代码<input v-model="form.speciesCode" minlength="2" maxlength="32" pattern="[A-Za-z0-9_]+" required></label>
            <label>指标代码<input v-model="form.metricCode" minlength="2" maxlength="64" pattern="[A-Za-z0-9_]+" required></label>
            <label>单位<input v-model="form.unit" maxlength="32"></label>
          </div>
          <div class="row">
            <label>最低月龄<input v-model="form.ageMinMonths" type="number" min="0" max="2147483647" step="1"></label>
            <label>最高月龄<input v-model="form.ageMaxMonths" type="number" min="0" max="2147483647" step="1"></label>
          </div>
          <p v-if="ageError" role="alert">{{ ageError }}</p>
          <p v-else-if="form.ageMinMonths === '' && form.ageMaxMonths === ''">两项留空表示不限月龄，适用于年龄未知的宠物。</p>
          <div class="row">
            <label>参考下界<input v-model="form.referenceMin" type="number" min="-99999999.9999" max="99999999.9999" step="0.0001"></label>
            <label>参考上界<input v-model="form.referenceMax" type="number" min="-99999999.9999" max="99999999.9999" step="0.0001"></label>
          </div>
          <p v-if="referenceError" role="alert">{{ referenceError }}</p>
          <label>说明<textarea v-model="form.description" rows="3" maxlength="20000" required /></label>
          <label>适用条件<textarea v-model="form.conditionsNote" rows="2" maxlength="20000" required /></label>
          <label>来源说明<textarea v-model="form.sourceNote" rows="2" maxlength="1000" required /></label>
          <p v-if="current?.status === 'PUBLISHED'">保存后转为待发布，主人端将暂时看不到本标准。</p>
          <div class="row">
            <button type="submit" :disabled="!!ageError || !!referenceError || conflict">保存标准</button>
            <button type="button" @click="form = undefined">取消编辑</button>
          </div>
        </fieldset>
      </form>
      <button v-if="admin && current && current.status !== 'PUBLISHED'" type="button" :disabled="pending || conflict"
        @click="changeStatus('publish')">发布标准</button>
      <button v-if="admin && current?.status === 'PUBLISHED' && !confirmingOffline" type="button" :disabled="pending || conflict"
        @click="confirmingOffline = true">下架标准</button>
      <form v-if="admin && confirmingOffline" @submit.prevent="changeStatus('offline')" @input="offlineKey = undefined">
        <label>下架原因<textarea v-model="reason" :disabled="pending" maxlength="500" required /></label>
        <button type="submit" :disabled="pending || conflict">确认下架</button>
      </form>
      <button v-if="conflict && current" type="button" :disabled="pending" @click="select(current.standardId)">
        {{ form ? '放弃本次编辑并刷新' : '刷新标准' }}
      </button>
    </section>
  </div>
</template>

<style scoped>
.standards, section, form, fieldset, label { display: grid; gap: .65rem; }
section { padding: .8rem; border: 1px solid #dce6df; border-radius: .45rem; background: white; }
fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
.row { display: flex; flex-wrap: wrap; align-items: end; gap: .55rem; }
h2, p, ul, dl { margin: 0; }
h2 { font-size: 1.15rem; }
ul { display: grid; gap: .4rem; list-style: none; padding: 0; }
li { display: flex; align-items: center; gap: .5rem; }
dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: .45rem .7rem; }
dd { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
button, select, input, textarea { font: inherit; padding: .4rem .65rem; border: 1px solid #a5b5ac; border-radius: .4rem; background: white; color: #173d30; }
button { justify-self: start; cursor: pointer; }
button:disabled { opacity: .55; }
[role="alert"] { color: #a63629; }
</style>
