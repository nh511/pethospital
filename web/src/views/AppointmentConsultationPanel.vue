<script setup lang="ts">
import { computed, ref } from 'vue'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import type { ApiError } from '../api/client'
import { consultationDisclaimer, consultationTranscripts } from '../api/consultation-transcripts'
import type { AiConsultationTranscriptReference, AiMessageView } from '../generated/api-types'
import ConsultationMessages from './ConsultationMessages.vue'

const props = defineProps<{ appointmentId: string; clinicalReference?: boolean; disabled?: boolean }>()
const messages = ref<AiMessageView[]>([])
const references = ref<AiConsultationTranscriptReference[]>([])
const afterSeq = ref(0)
const hasMore = ref(false)
const loaded = ref(false)
const missing = ref(false)
const busy = ref(false)
const error = ref<ApiError>()
const showOwner = ref(false)
const visibleMessages = computed(() => props.clinicalReference && !showOwner.value
  ? messages.value.filter(item => item.role === 'ASSISTANT' && item.processingStatus === 'COMPLETED')
  : messages.value)

async function load() {
  if (busy.value || props.disabled) return
  busy.value = true
  error.value = undefined
  missing.value = false
  try {
    const page = await consultationTranscripts.forAppointment(props.appointmentId, afterSeq.value)
    messages.value.push(...page.messages.items)
    references.value.push(...page.references)
    afterSeq.value = page.messages.nextAfterSeq
    hasMore.value = page.messages.hasMore
    loaded.value = true
  } catch (failure) {
    const problem = failure as ApiError
    if (problem.status === 404 || problem.status === 403) {
      messages.value = []
      references.value = []
      afterSeq.value = 0
      hasMore.value = false
      loaded.value = false
      missing.value = true
    } else {
      error.value = problem
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="consultation" :aria-label="clinicalReference ? 'AI问诊参考' : '关联问诊记录'">
    <h3>{{ clinicalReference ? 'AI 问诊参考' : '关联问诊记录' }}</h3>
    <p>{{ consultationDisclaimer }}</p>
    <button v-if="!loaded || hasMore" type="button" :disabled="busy || disabled" @click="load">
      {{ loaded ? '加载更多问诊消息' : clinicalReference ? '读取关联问诊参考' : '读取关联问诊记录' }}
    </button>
    <p v-if="missing" role="status">当前预约无可读取的关联问诊记录。</p>
    <ApiErrorNotice v-if="error" :error="error" />
    <label v-if="loaded && clinicalReference"><input v-model="showOwner" type="checkbox"> 同时查看主人问诊消息</label>
    <ConsultationMessages v-if="loaded" :messages="visibleMessages" :references="references" />
  </section>
</template>

<style scoped>
.consultation { display: grid; gap: .55rem; border-top: 1px solid #dce6df; padding-top: .75rem; }
h3, p { margin: 0; }
button { justify-self: start; padding: .4rem .65rem; border: 1px solid #a5b5ac; border-radius: .4rem; background: white; color: #173d30; font: inherit; cursor: pointer; }
button:disabled { opacity: .55; }
</style>
