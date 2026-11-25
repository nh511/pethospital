<script setup lang="ts">
import { computed } from 'vue'
import { visibleAnswer } from '../api/consultation-transcripts'
import type { AiConsultationTranscriptReference, AiMessageView } from '../generated/api-types'

const props = defineProps<{ messages: AiMessageView[]; references: AiConsultationTranscriptReference[] }>()
const risk = { EMERGENCY: '急症', URGENT: '需尽快就诊', ROUTINE: '常规', UNKNOWN: '未确定' }
const referencesByMessage = computed(() => {
  const indexed = new Map<string, AiConsultationTranscriptReference[]>()
  for (const item of props.references) {
    const matches = indexed.get(item.assistantMessageId) ?? []
    matches.push(item)
    indexed.set(item.assistantMessageId, matches)
  }
  return indexed
})
</script>

<template>
  <p v-if="!messages.length">暂无可查看的问诊消息。</p>
  <ol v-else class="messages">
    <li v-for="message in messages" :key="message.id">
      <h3>{{ message.role === 'USER' ? '主人自述' : '问诊回复' }}</h3>
      <p v-if="message.riskLevel">风险判断 {{ risk[message.riskLevel] }}</p>
      <p class="text">{{ message.content }}</p>
      <div v-for="group in visibleAnswer(message.answer)" :key="group.label">
        <h4>{{ group.label }}</h4>
        <ul><li v-for="(entry, index) in group.items" :key="index">{{ entry }}</li></ul>
      </div>
      <p v-if="message.disclaimer">{{ message.disclaimer }}</p>
      <details v-for="{ reference } in referencesByMessage.get(message.id)" :key="reference.id">
        <summary>历史引用 · {{ reference.title }}</summary>
        <p v-if="reference.source">来源 {{ reference.source }}</p>
        <p class="text">{{ reference.content }}</p>
      </details>
    </li>
  </ol>
</template>

<style scoped>
.messages { padding: 0; list-style: none; display: grid; gap: .75rem; }
.messages > li { display: grid; gap: .45rem; border: 1px solid #dce6df; border-radius: .45rem; padding: .7rem; background: #f5f7f6; }
h3, h4, p, ul { margin: 0; }
h3 { font-size: 1rem; }
h4 { font-size: .95rem; }
.text { white-space: pre-wrap; overflow-wrap: anywhere; }
summary { color: #245c48; cursor: pointer; }
</style>
