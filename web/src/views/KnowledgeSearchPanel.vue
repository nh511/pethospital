<script setup lang="ts">
import { ref } from 'vue'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { createWriteOperation, type ApiError } from '../api/client'
import { knowledgeIndex } from '../api/knowledge-index'
import type { KnowledgeSearchResult } from '../generated/api-types'

const query = ref('')
const speciesCode = ref('CAT')
const topK = ref(5)
const pending = ref(false)
const error = ref<ApiError>()
const result = ref<KnowledgeSearchResult>()

async function search() {
  if (pending.value || !query.value.trim()) return
  pending.value = true
  error.value = undefined
  result.value = undefined
  try {
    result.value = await knowledgeIndex.search({ query: query.value.trim(), speciesCode: speciesCode.value, topK: topK.value }, createWriteOperation())
  } catch (failure) { error.value = failure as ApiError }
  finally { pending.value = false }
}
</script>

<template>
  <section aria-label="知识检索预览" :aria-busy="pending">
    <h2>知识检索预览</h2>
    <form @submit.prevent="search">
      <fieldset :disabled="pending">
        <label>检索物种<input v-model="speciesCode" required minlength="2" maxlength="32" pattern="[A-Za-z0-9_]+"></label>
        <label>检索问题<textarea v-model="query" rows="3" maxlength="480" required /></label>
        <label>候选数量<input v-model.number="topK" type="number" min="1" max="10" step="1" required></label>
        <button type="submit">运行知识检索</button>
      </fieldset>
    </form>
    <ApiErrorNotice v-if="error" :error="error" />
    <p v-if="result?.status === 'INSUFFICIENT' || result && !result.candidates.length" role="status">资料不足，暂无可用知识片段。</p>
    <article v-for="candidate in result?.candidates" :key="candidate.chunkId">
      <h3>{{ candidate.title }}</h3>
      <p>知识版本 {{ candidate.knowledgeVersionId }} · 片段 {{ candidate.chunkId }} · 相似度 {{ candidate.score.toFixed(4) }}</p>
      <p>来源 {{ candidate.sourceTitle }}</p>
      <p v-if="candidate.sourceUrl">{{ candidate.sourceUrl }}</p>
      <pre>{{ candidate.content }}</pre>
    </article>
  </section>
</template>

<style scoped>
section { margin: 2rem 0; } label { display: grid; gap: .4rem; margin: .8rem 0; }
input, textarea { font: inherit; padding: .55rem; } fieldset { border: 1px solid #d2ded6; padding: 1rem; }
pre { font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; } article { padding: 1rem; border-bottom: 1px solid #d2ded6; }
button { padding: .5rem .8rem; }
</style>
