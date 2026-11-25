<script setup lang="ts">
import type { ReportMetadata } from '../generated/api-types'
defineProps<{ title: string; metadata: ReportMetadata }>()
</script>
<template>
  <section class="report-frame">
    <h2>{{ title }}</h2>
    <p>统计时区 {{ metadata.timezone }} · 左闭右开 {{ metadata.from }} 至 {{ metadata.to }}</p>
    <p v-if="metadata.cohortBasis">统计队列 {{ metadata.cohortBasis === 'CREATED' ? '按创建时间' : '按预约开始时间' }}</p>
    <p>生成时间 {{ metadata.generatedAt }}</p>
    <slot />
  </section>
</template>
<style scoped>.report-frame { margin: 2rem 0; } p { color: #53665b; font-size: .9rem; overflow-wrap: anywhere; }</style>
