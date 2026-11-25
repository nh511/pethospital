<script setup lang="ts">
import { computed, ref } from 'vue'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { createWriteOperation, type ApiError } from '../api/client'
import { codePattern, triageRules, type Species } from '../api/triage-rules'
import type { TriageRulePreviewView } from '../generated/api-types'

const species = ref<Species>('CAT')
const content = ref('')
const answers = ref<{ code: string; value: string }[]>([])
const result = ref<TriageRulePreviewView>()
const busy = ref(false)
const error = ref<ApiError>()
const answerError = computed(() => {
  const codes = answers.value.map(item => item.code.trim())
  if (codes.some(code => !codePattern.test(code))) return '筛查项需要有效的代码'
  return new Set(codes).size < codes.length ? '筛查代码不能重复' : ''
})
const outcomes = { MATCHED: '命中', NOT_MATCHED: '未命中', UNKNOWN: '未知', NOT_APPLICABLE: '不适用' }
const states: Record<string, string> = {
  PRESENT: '明确存在', ABSENT: '明确否定', MISSING: '未观察到', UNKNOWN: '未知',
  HYPOTHETICAL: '假设描述', HISTORICAL_RESOLVED: '历史症状已结束',
}

async function preview() {
  if (busy.value || !content.value.trim() || answerError.value) return
  busy.value = true
  result.value = undefined
  error.value = undefined
  try {
    result.value = await triageRules.preview({
      speciesCode: species.value,
      content: content.value.trim(),
      screeningAnswers: Object.fromEntries(answers.value.map(item => [item.code.trim(), item.value.trim()])),
    }, createWriteOperation())
  } catch (failure) {
    error.value = failure as ApiError
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="panel" aria-label="规则预览">
    <h2>规则预览</h2>
    <p>仅评估已启用的规则。预览不计入实际问诊。</p>
    <form @submit.prevent="preview">
      <label>预览物种<select v-model="species" :disabled="busy"><option value="CAT">猫</option><option value="DOG">犬</option></select></label>
      <label>样例描述<textarea v-model="content" :disabled="busy" rows="3" required maxlength="4000" /></label>
      <div v-for="(item, index) in answers" :key="index" class="row">
        <label>筛查代码<input v-model="item.code" :disabled="busy" required pattern="[A-Za-z][A-Za-z0-9_]*" maxlength="64"></label>
        <label>样例答案<input v-model="item.value" :disabled="busy" required maxlength="64"></label>
        <button type="button" :disabled="busy" @click="answers.splice(index, 1)">删除筛查项</button>
      </div>
      <p v-if="answerError" role="alert">{{ answerError }}</p>
      <div class="row">
        <button type="button" :disabled="busy || answers.length >= 50" @click="answers.push({ code: '', value: '' })">添加筛查项</button>
        <button type="submit" :disabled="busy || !!answerError">运行预览</button>
      </div>
    </form>
    <ApiErrorNotice v-if="error" :error="error" />
    <template v-if="result">
      <p role="status">评估 {{ result.evaluatedCount }} 条，命中 {{ result.matchedCount }} 条。</p>
      <article v-for="rule in result.results" :key="rule.ruleId">
        <h3>{{ rule.ruleCode }} · 修订 {{ rule.revisionNo }}</h3>
        <p>{{ outcomes[rule.outcome] }}（{{ rule.truth }}）</p>
        <p v-if="rule.coverageLimited">规则覆盖有限</p>
        <p v-if="rule.outcome === 'MATCHED'">{{ rule.riskLevel }} · {{ rule.fixedAdvice }}</p>
        <ul>
          <li v-for="(evidence, index) in rule.evidence" :key="index">
            {{ evidence.code }} · {{ evidence.operator }} · {{ states[evidence.observedState] ?? evidence.observedState }}
            （{{ evidence.observedState }} / {{ evidence.result }}）
            <q v-if="evidence.excerpt">{{ evidence.excerpt }}</q>
          </li>
        </ul>
      </article>
    </template>
  </section>
</template>

<style scoped>
section, form, label, article { display: grid; gap: .55rem; }
section, article { padding: .8rem; border: 1px solid #dce6df; border-radius: .45rem; background: white; }
article { background: #f5f7f6; }
.row { display: flex; flex-wrap: wrap; align-items: end; gap: .5rem; }
h2, h3, p, ul { margin: 0; }
h2 { font-size: 1.15rem; }
h3 { font-size: 1rem; }
button, input, textarea, select { font: inherit; padding: .4rem .65rem; border: 1px solid #a5b5ac; border-radius: .4rem; background: white; color: #173d30; }
button { justify-self: start; cursor: pointer; }
button:disabled { opacity: .55; }
</style>
