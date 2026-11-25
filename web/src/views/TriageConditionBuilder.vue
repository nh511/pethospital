<script setup lang="ts">
import { computed } from 'vue'
import { emptyCondition, type TriageExpression } from '../api/triage-rules'

const node = defineModel<TriageExpression>({ required: true })
const props = withDefaults(defineProps<{ depth?: number; readonly?: boolean }>(), { depth: 1, readonly: false })
const kind = computed(() => 'children' in node.value ? 'GROUP' : node.value.fact)

function choose(event: Event) {
  const current = node.value
  const code = 'code' in current ? current.code : ''
  const value = (event.target as HTMLSelectElement).value
  switch (value) {
    case 'GROUP': node.value = { operator: 'ALL', children: [current] }; break
    case 'SYMPTOM': node.value = { fact: 'SYMPTOM', operator: 'IS_PRESENT', code }; break
    case 'DURATION_MINUTES': node.value = { fact: 'DURATION_MINUTES', operator: 'GTE', code, value: '' }; break
    case 'SCREENING': node.value = { fact: 'SCREENING', operator: 'EQ', code, value: '' }; break
  }
}

function screeningOperator(event: Event) {
  const current = node.value
  if (!('fact' in current) || current.fact !== 'SCREENING') return
  node.value = (event.target as HTMLSelectElement).value === 'IN'
    ? { fact: 'SCREENING', operator: 'IN', code: current.code, values: current.operator === 'EQ' ? [current.value] : current.values }
    : { fact: 'SCREENING', operator: 'EQ', code: current.code, value: current.operator === 'IN' ? current.values[0] ?? '' : current.value }
}
</script>

<template>
  <fieldset class="condition" :disabled="readonly">
    <legend>{{ 'children' in node ? '条件组' : '条件' }}</legend>
    <label>节点类型<select :value="kind" @change="choose">
      <option v-if="props.depth < 5 || kind === 'GROUP'" value="GROUP">条件组</option>
      <option value="SYMPTOM">症状</option><option value="SCREENING">筛查答案</option>
      <option value="DURATION_MINUTES">持续分钟</option>
    </select></label>
    <template v-if="'children' in node">
      <label>组合方式<select v-model="node.operator"><option value="ALL">全部满足</option><option value="ANY">任一满足</option></select></label>
      <div v-for="(_, index) in node.children" :key="index" class="child">
        <TriageConditionBuilder v-model="node.children[index]" :depth="depth + 1" :readonly="readonly" />
        <button v-if="!readonly && node.children.length > 1" type="button"
          :aria-label="'移除第 ' + (index + 1) + ' 个条件'" @click="node.children.splice(index, 1)">移除</button>
      </div>
      <button v-if="!readonly && depth < 5" type="button" :disabled="node.children.length >= 20"
        @click="node.children.push(emptyCondition())">新增子条件</button>
    </template>
    <template v-else>
      <label>条件代码<input v-model="node.code" maxlength="64" pattern="[A-Za-z][A-Za-z0-9_]*" required></label>
      <p v-if="node.fact === 'SYMPTOM'">条件：症状存在</p>
      <template v-else-if="node.fact === 'DURATION_MINUTES'">
        <label>比较<select v-model="node.operator"><option value="GTE">大于或等于</option><option value="LTE">小于或等于</option></select></label>
        <label>分钟<input v-model.number="node.value" type="number" min="0" max="525600" step="1" required></label>
      </template>
      <template v-else>
        <label>比较<select :value="node.operator" @change="screeningOperator">
          <option value="EQ">等于</option><option value="IN">属于任一选项</option>
        </select></label>
        <label v-if="node.operator === 'EQ'">答案代码<input v-model="node.value" maxlength="64" pattern="[A-Za-z][A-Za-z0-9_]*" required></label>
        <template v-else>
          <div v-for="(_, index) in node.values" :key="index" class="values">
            <label>选项 {{ index + 1 }}<input v-model="node.values[index]" maxlength="64" pattern="[A-Za-z][A-Za-z0-9_]*" required></label>
            <button v-if="!readonly && node.values.length > 1" type="button" @click="node.values.splice(index, 1)">移除选项</button>
          </div>
          <button v-if="!readonly" type="button" :disabled="node.values.length >= 20" @click="node.values.push('')">新增选项</button>
        </template>
      </template>
    </template>
  </fieldset>
</template>

<style scoped>
.condition, .child, label { display: grid; gap: .45rem; }
.condition { min-width: 0; margin: 0; padding: .6rem; border: 1px solid #dce6df; border-radius: .4rem; }
.child { margin-inline-start: .5rem; }
.values { display: flex; align-items: end; gap: .5rem; }
p { margin: 0; }
button, input, select { font: inherit; padding: .35rem .55rem; border: 1px solid #a5b5ac; border-radius: .35rem; background: white; color: #173d30; }
button { justify-self: start; cursor: pointer; }
</style>
