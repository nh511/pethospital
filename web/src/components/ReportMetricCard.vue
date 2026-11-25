<script setup lang="ts">
import { computed } from 'vue'
import { reportValue } from '../api/reports'
import type { ReportMetric } from '../generated/api-types'
const props = withDefaults(defineProps<{ label: string; metric: ReportMetric; definition: string; unit?: 'count' | 'percent' | 'ms' }>(), { unit: 'count' })
const value = computed(() => reportValue(props.metric))
const formatted = computed(() => {
  if (value.value === null) return props.metric.denominator != null && Number(props.metric.denominator) === 0 ? '暂无数据' : '未知'
  if (props.unit === 'percent') return (value.value * 100).toFixed(2) + '%'
  return value.value.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + (props.unit === 'ms' ? ' ms' : '')
})
</script>

<template>
  <article class="metric">
    <h3>{{ label }}</h3>
    <strong>{{ formatted }}</strong>
    <p>{{ definition }}</p>
    <p v-if="metric.denominator != null">分子 {{ metric.numerator }} · 分母 {{ metric.denominator }}</p>
  </article>
</template>

<style scoped>
.metric { padding: 1rem; border: 1px solid #d2ded6; border-radius: .4rem; } h3 { margin: 0 0 .6rem; font-size: 1rem; }
strong { font-size: 1.6rem; color: #245c48; } p { margin: .6rem 0 0; color: #53665b; line-height: 1.5; }
</style>
