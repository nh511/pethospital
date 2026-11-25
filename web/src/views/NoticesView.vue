<script setup lang="ts">
import { onMounted, ref } from 'vue'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import { createWriteOperation, type ApiError } from '../api/client'
import { personal } from '../api/personal'
import type { NoticePage } from '../generated/api-types'

const result = ref<NoticePage>()
const filter = ref('ALL')
const pending = ref(false)
const error = ref<ApiError>()
const keys = new Map<string, ReturnType<typeof createWriteOperation>>()
async function run(task: () => Promise<void>) {
  if (pending.value) return
  pending.value = true
  error.value = undefined
  try { await task() } catch (failure) { error.value = failure as ApiError }
  finally { pending.value = false }
}
async function load(page = 1) {
  result.value = await personal.notices(page, filter.value === 'ALL' ? undefined : filter.value === 'UNREAD')
}
function markRead(id: string) {
  return run(async () => {
    let key = keys.get(id)
    if (!key) { key = createWriteOperation(); keys.set(id, key) }
    await personal.readNotice(id, key)
    await load(result.value?.page)
    if (result.value && !result.value.items.length && result.value.page > 1) await load(result.value.page - 1)
    keys.delete(id)
  })
}
onMounted(() => run(() => load()))
</script>

<template>
  <section aria-label="本人通知" :aria-busy="pending">
    <h2>本人通知</h2>
    <ApiErrorNotice v-if="error" :error="error" />
    <form @submit.prevent="run(() => load())">
      <label>阅读状态<select v-model="filter" aria-label="阅读状态" :disabled="pending">
        <option value="ALL">全部</option><option value="UNREAD">未读</option><option value="READ">已读</option>
      </select></label>
      <button type="submit" :disabled="pending">筛选通知</button>
    </form>
    <p v-if="result && !result.items.length">暂无符合条件的通知。</p>
    <article v-for="item in result?.items" :key="item.id">
      <h3>{{ item.title }}</h3>
      <p>{{ item.body }}</p>
      <time>{{ new Date(item.createdAt).toLocaleString('zh-CN') }}</time>
      <p>{{ item.readAt ? '已读' : '未读' }}</p>
      <button v-if="!item.readAt" type="button" :disabled="pending" :aria-label="'标记已读 ' + item.title" @click="markRead(item.id)">标记已读</button>
    </article>
    <div v-if="result && result.total > result.pageSize">
      <button type="button" :disabled="pending || result.page <= 1" @click="run(() => load(result!.page - 1))">上一页</button>
      <button type="button" :disabled="pending || result.page * result.pageSize >= result.total" @click="run(() => load(result!.page + 1))">下一页</button>
    </div>
  </section>
</template>

<style scoped>
section { max-width: 65rem; } article { padding: 1rem 0; border-bottom: 1px solid #d2ded6; }
form { display: flex; gap: .6rem; } button, select { font: inherit; padding: .5rem .8rem; } time { color: #64746c; }
</style>
