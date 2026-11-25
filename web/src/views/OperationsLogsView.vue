<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import type { ApiError } from '../api/client'
import { localLogTime, logWindowError, operationsLogs, type AuditFilter, type CallFilter } from '../api/operations-logs'
import type { AiCallLogPage, AuditLogPage } from '../generated/api-types'
import { session } from '../session'

const route = useRoute()
const audit = computed(() => route.path === '/admin/audit-logs')
const authorized = computed(() => session.can(audit.value ? 'audit:read' : 'ai:call-logs:read'))
const now = new Date()
const from = ref(localLogTime(new Date(now.getTime() - 7 * 86400000)))
const to = ref(localLogTime(now))
const actorUserId = ref('')
const resourceType = ref('')
const resourceId = ref('')
const action = ref('')
const callKind = ref('')
const provider = ref('')
const model = ref('')
const status = ref('')
const auditResult = ref<AuditLogPage>()
const callResult = ref<AiCallLogPage>()
const pending = ref(false)
const error = ref<ApiError>()
const validation = computed(() => logWindowError(from.value, to.value))
const pageInfo = computed(() => audit.value ? auditResult.value : callResult.value)
let auditFilter: AuditFilter
let callFilter: CallFilter

async function load(page = 1) {
  if (!authorized.value || pending.value) return
  pending.value = true
  error.value = undefined
  try {
    if (audit.value) auditResult.value = await operationsLogs.audits(auditFilter, page)
    else callResult.value = await operationsLogs.calls(callFilter, page)
  } catch (failure) {
    error.value = failure as ApiError
    auditResult.value = undefined
    callResult.value = undefined
  } finally { pending.value = false }
}
function search() {
  if (validation.value || pending.value || !authorized.value) return
  const time = { from: new Date(from.value).toISOString(), to: new Date(to.value).toISOString() }
  auditFilter = { ...time, actorUserId: actorUserId.value || undefined, resourceType: resourceType.value.trim() || undefined,
    resourceId: resourceId.value || undefined, action: action.value.trim() || undefined }
  callFilter = { ...time, callKind: callKind.value || undefined, provider: provider.value.trim() || undefined,
    model: model.value.trim() || undefined, status: status.value || undefined }
  return load()
}
onMounted(search)
</script>

<template>
  <section v-if="authorized" class="logs" :aria-busy="pending" :aria-label="audit ? '审计日志' : '模型调用元数据'">
    <h2>{{ audit ? '审计日志' : '模型调用元数据' }}</h2>
    <form @submit.prevent="search">
      <fieldset :disabled="pending">
        <div class="row">
          <label>开始时间<input v-model="from" type="datetime-local" required></label>
          <label>结束时间<input v-model="to" type="datetime-local" required></label>
        </div>
        <p>按当前设备时区输入，查询范围最多 31 天，结束时间不包含在结果内。</p>
        <div v-if="audit" class="row">
          <label>操作人 ID<input v-model="actorUserId" inputmode="numeric" pattern="[1-9][0-9]*"></label>
          <label>资源类型<input v-model="resourceType" maxlength="64" pattern="[A-Z][A-Z0-9_]*"></label>
          <label>资源 ID<input v-model="resourceId" inputmode="numeric" pattern="[1-9][0-9]*"></label>
          <label>操作代码<input v-model="action" maxlength="128" pattern="[A-Z][A-Z0-9_]*"></label>
        </div>
        <div v-else class="row">
          <label>调用类型<select v-model="callKind" aria-label="调用类型"><option value="">全部</option><option value="GENERATION">生成</option><option value="SUMMARY">摘要</option><option value="EMBEDDING">向量</option></select></label>
          <label>提供商<input v-model="provider" maxlength="64"></label>
          <label>模型<input v-model="model" maxlength="128"></label>
          <label>调用状态<select v-model="status" aria-label="调用状态"><option value="">全部</option><option value="CALLING">调用中</option><option value="COMPLETED">已完成</option><option value="FAILED">已失败</option><option value="FAILED_UNKNOWN">结果未知</option></select></label>
        </div>
        <p v-if="validation" role="alert">{{ validation }}</p>
        <button type="submit" :disabled="!!validation">查询日志</button>
      </fieldset>
    </form>
    <ApiErrorNotice v-if="error" :error="error" />
    <p v-if="pageInfo && !pageInfo.items.length">暂无符合条件的日志。</p>
    <div v-if="auditResult?.items.length" class="table-scroll">
      <table><caption>操作轨迹</caption><thead><tr><th>时间</th><th>操作人</th><th>操作</th><th>资源</th><th>结果</th><th>脱敏 IP</th><th>请求编号</th></tr></thead>
        <tbody><tr v-for="item in auditResult.items" :key="item.id">
          <td>{{ new Date(item.createdAt).toLocaleString('zh-CN') }}</td><td>{{ item.actorType }} {{ item.actorUserId ?? '系统' }}</td><td>{{ item.action }}</td>
          <td>{{ item.resourceType }} {{ item.resourceId ?? '' }}</td><td>{{ item.result }}</td><td>{{ item.ipMasked ?? '未记录' }}</td><td>{{ item.traceId }}</td>
        </tr></tbody>
      </table>
    </div>
    <div v-if="callResult?.items.length" class="table-scroll">
      <table><caption>模型调用用量</caption><thead><tr><th>时间</th><th>调用</th><th>业务引用</th><th>类型</th><th>提供商与模型</th><th>状态</th><th>输入 Token</th><th>输出 Token</th><th>缓存 Token</th><th>延迟</th><th>错误代码</th></tr></thead>
        <tbody><tr v-for="item in callResult.items" :key="item.id">
          <td>{{ new Date(item.createdAt).toLocaleString('zh-CN') }}</td><td>{{ item.id }} · 第 {{ item.attemptNo }} 次</td><td>{{ item.businessRef }}</td><td>{{ item.callKind }}</td>
          <td>{{ item.provider }} · {{ item.model }}</td><td>{{ item.status }}</td>
          <td>{{ item.promptTokens ?? '未知' }}</td><td>{{ item.completionTokens ?? '未知' }}</td><td>{{ item.cachedTokens ?? '未知' }}</td>
          <td>{{ item.latencyMs == null ? '未知' : item.latencyMs + ' ms' }}</td><td>{{ item.errorCode ?? '无' }}</td>
        </tr></tbody>
      </table>
    </div>
    <div v-if="pageInfo && pageInfo.total > pageInfo.pageSize" class="row">
      <button type="button" :disabled="pending || pageInfo.page <= 1" @click="load(pageInfo!.page - 1)">上一页</button>
      <button type="button" :disabled="pending || pageInfo.page * pageInfo.pageSize >= pageInfo.total" @click="load(pageInfo!.page + 1)">下一页</button>
    </div>
  </section>
</template>

<style scoped>
.logs { max-width: 90rem; } .row { display: flex; flex-wrap: wrap; gap: 1rem; } label { display: grid; gap: .4rem; margin: .6rem 0; }
input, select { font: inherit; padding: .5rem; max-width: 100%; } fieldset { border: 1px solid #d2ded6; padding: 1rem; }
.table-scroll { overflow-x: auto; margin: 1.5rem 0; } table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: .65rem; border-bottom: 1px solid #d2ded6; overflow-wrap: anywhere; }
caption { text-align: left; margin-bottom: .8rem; font-weight: 600; } button { padding: .5rem .8rem; }
</style>
