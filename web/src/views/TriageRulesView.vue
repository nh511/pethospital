<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { createWriteOperation, type ApiError } from '../api/client'
import { emptyCondition, expressionError, readExpression, triageRules, type Species, type TriageExpression } from '../api/triage-rules'
import type { TriageRuleCreateInput, TriageRulePage, TriageRuleView } from '../generated/api-types'
import { session } from '../session'
import TriageConditionBuilder from './TriageConditionBuilder.vue'
import TriagePreviewPanel from './TriagePreviewPanel.vue'

const route = useRoute()
const admin = computed(() => route.path === '/admin/triage-rules' && session.roles.value.includes('ADMIN'))
const doctor = computed(() => route.path === '/doctor/triage-rules' && session.roles.value.includes('DOCTOR'))
type Form = Omit<TriageRuleCreateInput, 'predicate'>
type Action = 'submit' | 'enable' | 'disable' | 'approve' | 'reject'
const labels = { DRAFT: '草稿', IN_REVIEW: '审核中', APPROVED: '已批准', REJECTED: '已驳回' }
const actions = { submit: '提交审核', enable: '启用规则', disable: '停用规则', approve: '批准规则', reject: '驳回规则' }
const risks = { EMERGENCY: '急症', URGENT: '需尽快就诊', ROUTINE: '常规', UNKNOWN: '未确定' }
const current = ref<TriageRuleView>()
const form = ref<Form>()
const expression = ref<TriageExpression>()
const relatedSpecies = ref(false)
const copy = ref(false)
const result = ref<TriageRulePage>()
const code = ref('')
const filter = ref<TriageRuleView['reviewStatus'] | ''>('')
const applied = ref<{ code?: string; reviewStatus?: TriageRuleView['reviewStatus'] }>({})
const busy = ref(false)
const notice = ref('')
const error = ref<ApiError>()
const conflict = ref(false)
const action = ref<Action>()
const note = ref('')
let createKey: ReturnType<typeof createWriteOperation> | undefined
let actionKey: ReturnType<typeof createWriteOperation> | undefined
const validation = computed(() => expression.value ? expressionError(expression.value) : '')
const readOnlyExpression = computed(() => readExpression(current.value?.predicate.expression))
const canEdit = computed(() => admin.value && current.value
  && ['DRAFT', 'REJECTED'].includes(current.value.reviewStatus) && !!readOnlyExpression.value)
const canReview = computed(() => doctor.value && current.value?.reviewStatus === 'IN_REVIEW')

watch([form, expression, relatedSpecies], () => { createKey = undefined }, { deep: true, flush: 'sync' })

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
  result.value = await triageRules.list(page, applied.value.code, applied.value.reviewStatus)
}

function query() {
  return run(async () => {
    applied.value = { code: code.value.trim() || undefined, reviewStatus: filter.value || undefined }
    await load()
  })
}

function apply(item?: TriageRuleView) {
  current.value = item
  form.value = undefined
  expression.value = undefined
  conflict.value = false
  action.value = undefined
  note.value = ''
  actionKey = undefined
}

function select(id: string) {
  return run(async () => apply(await triageRules.detail(id)))
}

function edit(item?: TriageRuleView, asCopy = false) {
  if (!admin.value || (item && !readOnlyExpression.value)) return
  copy.value = asCopy
  action.value = undefined
  form.value = {
    ruleCode: item?.ruleCode ?? '', speciesCode: item?.speciesCode ?? 'CAT', title: item?.title ?? '',
    riskLevel: item?.riskLevel ?? 'UNKNOWN', fixedAdvice: item?.fixedAdvice ?? '', sourceUrl: item?.sourceUrl ?? '',
  }
  expression.value = item ? readExpression(item.predicate.expression) : emptyCondition()
  relatedSpecies.value = Array.isArray(item?.predicate.applicableSpecies) && item.predicate.applicableSpecies.length === 2
}

function save() {
  const draft = form.value
  if (!admin.value || !draft || !expression.value || validation.value || conflict.value) return
  const predicate = { schemaVersion: '1', applicableSpecies: relatedSpecies.value ? ['CAT', 'DOG'] : [draft.speciesCode],
    expression: expression.value }
  const fields = {
    speciesCode: draft.speciesCode, title: draft.title.trim(), riskLevel: draft.riskLevel,
    sourceUrl: draft.sourceUrl.trim(), fixedAdvice: draft.fixedAdvice.trim(), predicate,
  }
  return run(async () => {
    const item = current.value
    if (item && !copy.value && !canEdit.value) return
    apply(item && !copy.value
      ? await triageRules.edit(item.ruleId, { ...fields, version: item.version })
      : await triageRules.create({ ...fields, ruleCode: draft.ruleCode.trim() }, createKey ??= createWriteOperation()))
    notice.value = '规则草稿已保存。'
    await load(result.value?.page)
  })
}

function prepare(next: Action) {
  action.value = next
  actionKey = undefined
  note.value = ''
}

function commit() {
  const item = current.value
  const selected = action.value
  if (!item || !selected || conflict.value) return
  const reason = note.value.trim()
  if ((selected === 'disable' || selected === 'reject') && !reason) return
  if ((selected === 'approve' || selected === 'reject') ? !canReview.value : !admin.value) return
  return run(async () => {
    const { ruleId, version } = item
    actionKey ??= createWriteOperation()
    let revised: TriageRuleView
    switch (selected) {
      case 'submit': revised = await triageRules.submit(ruleId, version, actionKey); break
      case 'enable': revised = await triageRules.enable(ruleId, version, actionKey); break
      case 'disable': revised = await triageRules.disable(ruleId, version, reason, actionKey); break
      default: revised = await triageRules.review(ruleId, version, selected === 'approve' ? 'APPROVE' : 'REJECT', reason, actionKey)
    }
    apply(revised)
    notice.value = actions[selected] + '成功。'
    await load(result.value?.page)
  })
}

const speciesNames: Record<Species, string> = { CAT: '猫', DOG: '犬' }
onMounted(() => run(() => load()))
</script>

<template>
  <div class="rules" :aria-busy="busy">
    <ApiErrorNotice v-if="error" :error="error" />
    <p v-if="notice" role="status">{{ notice }}</p>
    <section class="panel" aria-label="急症规则列表">
      <h2>规则列表</h2>
      <form class="row" @submit.prevent="query">
        <label>规则代码<input v-model="code" maxlength="64"></label>
        <label>审核状态<select v-model="filter"><option value="">全部</option>
          <option v-for="(label, state) in labels" :key="state" :value="state">{{ label }}</option>
        </select></label>
        <button type="submit" :disabled="busy">查询</button>
        <button v-if="admin" type="button" :disabled="busy" @click="apply(); edit()">新建草稿</button>
      </form>
      <p v-if="result && !result.items.length">暂无符合条件的规则。</p>
      <ul>
        <li v-for="item in result?.items" :key="item.ruleId">
          <button type="button" :disabled="busy" :aria-label="'打开 ' + item.title" @click="select(item.ruleId)">{{ item.title }}</button>
          <span>{{ item.ruleCode }} · 修订 {{ item.revisionNo }} · {{ labels[item.reviewStatus] }}</span>
        </li>
      </ul>
      <div v-if="result && result.total > result.pageSize" class="row">
        <button type="button" :disabled="busy || result.page <= 1" @click="run(() => load((result?.page ?? 1) - 1))">上一页</button>
        <button type="button" :disabled="busy || result.page * result.pageSize >= result.total"
          @click="run(() => load((result?.page ?? 1) + 1))">下一页</button>
      </div>
    </section>
    <section v-if="current || form" class="panel" aria-label="急症规则详情">
      <h2>{{ current?.title ?? '新建草稿' }}</h2>
      <template v-if="current">
        <p>{{ current.ruleCode }} · 修订 {{ current.revisionNo }} · {{ labels[current.reviewStatus] }} · {{ current.enabled ? '已启用' : '未启用' }}</p>
        <dl v-if="!form">
          <dt>物种</dt><dd>{{ speciesNames[current.speciesCode] }}</dd><dt>风险级别</dt><dd>{{ risks[current.riskLevel] }}</dd>
          <dt>固定建议</dt><dd>{{ current.fixedAdvice }}</dd><dt>来源</dt><dd>{{ current.sourceUrl }}</dd>
          <template v-if="current.reviewNote"><dt>审核意见</dt><dd>{{ current.reviewNote }}</dd></template>
        </dl>
        <TriageConditionBuilder v-if="!form && readOnlyExpression" :model-value="readOnlyExpression" readonly />
        <div v-if="!form && !action" class="row">
          <button v-if="canEdit" type="button" :disabled="busy" @click="edit(current)">编辑草稿</button>
          <button v-if="admin && current.reviewStatus === 'APPROVED' && readOnlyExpression" type="button" :disabled="busy"
            @click="edit(current, true)">复制为新草稿</button>
          <button v-if="admin && current.reviewStatus === 'DRAFT'" type="button" :disabled="busy || conflict" @click="prepare('submit')">提交审核</button>
          <button v-if="canReview" type="button" :disabled="busy || conflict" @click="prepare('approve')">批准规则</button>
          <button v-if="canReview" type="button" :disabled="busy || conflict" @click="prepare('reject')">驳回规则</button>
          <button v-if="admin && current.reviewStatus === 'APPROVED' && !current.enabled" type="button" :disabled="busy || conflict"
            @click="prepare('enable')">启用规则</button>
          <button v-if="admin && current.enabled" type="button" :disabled="busy || conflict" @click="prepare('disable')">停用规则</button>
        </div>
      </template>
      <form v-if="admin && form && expression" @submit.prevent="save">
        <fieldset class="editor" :disabled="busy">
          <label>草稿代码<input v-model="form.ruleCode" :disabled="!!current && !copy" required pattern="[A-Za-z][A-Za-z0-9_]*" maxlength="64"></label>
          <label>规则标题<input v-model="form.title" required maxlength="128"></label>
          <div class="row">
            <label>物种<select v-model="form.speciesCode"><option v-for="(label, value) in speciesNames" :key="value" :value="value">{{ label }}</option></select></label>
            <label>风险级别<select v-model="form.riskLevel"><option v-for="(label, value) in risks" :key="value" :value="value">{{ label }}</option></select></label>
          </div>
          <label class="checkbox"><input v-model="relatedSpecies" type="checkbox">条件适用猫和犬</label>
          <TriageConditionBuilder v-model="expression" />
          <p v-if="validation" role="alert">{{ validation }}</p>
          <label>固定建议<textarea v-model="form.fixedAdvice" required maxlength="10000" rows="3" /></label>
          <label>来源 URL<input v-model="form.sourceUrl" required type="url" maxlength="1000"></label>
          <div class="row">
            <button type="submit" :disabled="!!validation || conflict">保存草稿</button>
            <button type="button" @click="form = undefined">取消编辑</button>
          </div>
        </fieldset>
      </form>
      <form v-if="action" @submit.prevent="commit" @input="actionKey = undefined">
        <p>确认{{ actions[action] }}？</p>
        <label v-if="['approve', 'reject', 'disable'].includes(action)">{{ action === 'disable' ? '停用原因' : '审核意见' }}
          <textarea v-model="note" :required="action !== 'approve'" :disabled="busy" maxlength="500" />
        </label>
        <div class="row">
          <button type="submit" :disabled="busy || conflict">确认{{ actions[action] }}</button>
          <button type="button" :disabled="busy" @click="action = undefined">取消操作</button>
        </div>
      </form>
      <button v-if="conflict && current" type="button" :disabled="busy" @click="select(current.ruleId)">
        {{ form ? '放弃本次修改并刷新' : '刷新规则' }}
      </button>
    </section>
    <TriagePreviewPanel />
  </div>
</template>

<style scoped>
.rules, .panel, form, .editor, label { display: grid; gap: .65rem; }
.panel { padding: .8rem; border: 1px solid #dce6df; border-radius: .45rem; background: white; }
.row { display: flex; flex-wrap: wrap; align-items: end; gap: .5rem; }
.checkbox { display: flex; align-items: center; }
.editor { border: 0; margin: 0; padding: 0; min-width: 0; }
h2, p, dl, ul { margin: 0; }
h2 { font-size: 1.15rem; }
ul { display: grid; gap: .4rem; list-style: none; padding: 0; }
li { display: flex; align-items: center; flex-wrap: wrap; gap: .5rem; }
dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: .45rem .7rem; }
dd { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
button, input, textarea, select { font: inherit; padding: .4rem .65rem; border: 1px solid #a5b5ac; border-radius: .4rem; background: white; color: #173d30; }
button { justify-self: start; cursor: pointer; }
button:disabled { opacity: .55; }
</style>
