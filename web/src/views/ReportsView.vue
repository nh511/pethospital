<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import type { ApiError } from '../api/client'
import { localLogTime } from '../api/operations-logs'
import { reports, reportValue, reportWindowError, type ReportFilter } from '../api/reports'
import type { ReportOverview, ReportAppointments, ReportAiUsage, ReportDoctors, ReportPetDistribution, ReportContentDistribution, ReportModelUsage, ReportWorkload } from '../generated/api-types'
import ReportMetricCard from '../components/ReportMetricCard.vue'
import ReportChart from '../components/ReportChart.vue'
import ReportFrame from '../components/ReportFrame.vue'
import { session } from '../session'

const route = useRoute()
const admin = computed(() => route.path === '/admin/reports' && session.roles.value.includes('ADMIN'))
const doctor = computed(() => ['/doctor', '/doctor/reports/workload'].includes(route.path) && session.roles.value.includes('DOCTOR'))
type Kind = keyof typeof reports
const kind = ref<Kind>('overview')
const options: Array<{ kind: Kind; label: string; permission?: string }> = [
  { kind: 'overview', label: '医院概览' }, { kind: 'appointments', label: '预约统计' }, { kind: 'ai', label: 'AI 使用与转化' },
  { kind: 'doctors', label: '医生工作量' }, { kind: 'pets', label: '宠物分布' }, { kind: 'content', label: '健康内容浏览' },
  { kind: 'modelUsage', label: '模型用量', permission: 'ai:call-logs:read' },
]
const allowedOptions = computed(() => options.filter(item => !item.permission || session.can(item.permission)))
const now = new Date()
const from = ref(localLogTime(new Date(now.getTime() - 30 * 86400000)))
const to = ref(localLogTime(now))
const granularity = ref<ReportFilter['granularity']>('DAY')
const pending = ref(false)
const error = ref<ApiError>()
const validation = computed(() => reportWindowError(from.value, to.value))
const overview = ref<ReportOverview>()
const appointments = ref<ReportAppointments>()
const ai = ref<ReportAiUsage>()
const doctors = ref<ReportDoctors>()
const pets = ref<ReportPetDistribution>()
const content = ref<ReportContentDistribution>()
const modelUsage = ref<ReportModelUsage>()
const workload = ref<ReportWorkload>()
const statusLabels: Record<string, string> = { PENDING: '待确认', CONFIRMED: '已确认', IN_CONSULTATION: '诊疗中', COMPLETED: '已完成', CANCELLED: '已取消', REJECTED: '已拒绝', NO_SHOW: '爽约' }
const ageLabels: Record<string, string> = { UNDER_1_YEAR: '不足1岁', '1_TO_6_YEARS': '1至6岁', '7_YEARS_AND_OVER': '7岁及以上', UNKNOWN: '未知' }
function clear() {
  overview.value = undefined; appointments.value = undefined; ai.value = undefined; doctors.value = undefined
  pets.value = undefined; content.value = undefined; modelUsage.value = undefined; workload.value = undefined
}
async function load() {
  if (pending.value || validation.value || !admin.value && !doctor.value) return
  const selected = doctor.value ? 'workload' : kind.value
  if (admin.value && !allowedOptions.value.some(item => item.kind === selected)) return
  pending.value = true
  error.value = undefined
  clear()
  const filter: ReportFilter = { from: new Date(from.value).toISOString(), to: new Date(to.value).toISOString(), granularity: granularity.value }
  try {
    switch (selected) {
      case 'overview': overview.value = await reports.overview(filter); break
      case 'appointments': appointments.value = await reports.appointments(filter); break
      case 'ai': ai.value = await reports.ai(filter); break
      case 'doctors': doctors.value = await reports.doctors(filter); break
      case 'pets': pets.value = await reports.pets(filter); break
      case 'content': content.value = await reports.content(filter); break
      case 'modelUsage': modelUsage.value = await reports.modelUsage(filter); break
      case 'workload': workload.value = await reports.workload(filter); break
    }
  } catch (failure) { error.value = failure as ApiError }
  finally { pending.value = false }
}
onMounted(load)
</script>

<template>
  <div class="reports" :aria-busy="pending">
    <form @submit.prevent="load">
      <fieldset :disabled="pending">
        <div class="row">
          <label v-if="admin">报表类型<select v-model="kind" aria-label="报表类型"><option v-for="item in allowedOptions" :key="item.kind" :value="item.kind">{{ item.label }}</option></select></label>
          <label>开始时间<input v-model="from" type="datetime-local" required></label>
          <label>结束时间<input v-model="to" type="datetime-local" required></label>
          <label>分桶粒度<select v-model="granularity" aria-label="分桶粒度"><option value="DAY">日</option><option value="WEEK">周</option><option value="MONTH">月</option></select></label>
        </div>
        <p>时间按当前设备时区输入，报表按 Asia/Shanghai 自然周期分桶，范围最多 366 天。</p>
        <p v-if="validation" role="alert">{{ validation }}</p>
        <button type="submit" :disabled="!!validation">查询报表</button>
      </fieldset>
    </form>
    <ApiErrorNotice v-if="error" :error="error" />
    <ReportFrame v-if="overview" title="医院概览" :metadata="overview.metadata">
      <div class="metrics">
        <ReportMetricCard label="新增账号" :metric="overview.newAccounts" definition="按账号创建时间归期。" />
        <ReportMetricCard label="活跃账号" :metric="overview.activeAccounts" definition="区间内成功登录审计的去重账号。" />
        <ReportMetricCard label="新增宠物" :metric="overview.newPets" definition="按宠物建档时间归期。" />
        <ReportMetricCard label="新增预约" :metric="overview.newAppointments" definition="按预约创建时间归期。" />
        <ReportMetricCard label="当前待确认" :metric="overview.currentPendingAppointments" definition="生成时刻未过确认截止的待确认预约，与查询区间独立。" />
      </div>
      <ReportChart title="新增与活跃数量" definition="分别统计查询区间内的新增账号、成功登录去重账号、建档宠物和新建预约。"
        :categories="['新增账号', '活跃账号', '新增宠物', '新增预约']" :series="[{ name: '数量', values: [overview.newAccounts, overview.activeAccounts, overview.newPets, overview.newAppointments].map(reportValue) }]" />
      <ReportChart title="AI 使用概览" definition="按用户消息创建时间归期，会话和主人分别去重，完成轮次只计已保存的最终回复。"
        :categories="['会话', '主人', '轮次', '完成轮次']" :series="[{ name: '数量', values: [overview.ai.sessions, overview.ai.owners, overview.ai.turns, overview.ai.completedTurns].map(reportValue) }]" />
    </ReportFrame>
    <template v-if="appointments">
      <ReportFrame title="预约创建批次" :metadata="appointments.createdCohort.metadata">
        <div class="metrics">
          <ReportMetricCard label="创建批次数量" :metric="appointments.createdCohort.total" definition="创建时间位于查询区间的预约总数。" />
          <ReportMetricCard label="预约确认率" :metric="appointments.createdCohort.confirmationRate" unit="percent" definition="首次确认过的预约 / 创建批次总数，确认后取消仍保留在分母。" />
        </div>
        <ReportChart title="创建批次当前状态" definition="同一创建批次按当前预约主状态统计。" :categories="appointments.createdCohort.statusCounts.map(item => statusLabels[item.status] ?? item.status)"
          :series="[{ name: '预约数', values: appointments.createdCohort.statusCounts.map(item => Number(item.count)) }]" />
      </ReportFrame>
      <ReportFrame title="已结束时段批次" :metadata="appointments.scheduledCohort.metadata">
        <div class="metrics">
          <ReportMetricCard label="时段批次数量" :metric="appointments.scheduledCohort.total" definition="开始时间位于区间且生成时刻时段已结束的预约，分母含未终结预约。" />
          <ReportMetricCard label="完成率" :metric="appointments.scheduledCohort.completionRate" unit="percent" definition="已完成 / 已结束时段批次总数。" />
          <ReportMetricCard label="取消率" :metric="appointments.scheduledCohort.cancellationRate" unit="percent" definition="已取消 / 已结束时段批次总数。" />
          <ReportMetricCard label="爽约率" :metric="appointments.scheduledCohort.noShowRate" unit="percent" definition="已标记爽约 / 已结束时段批次总数。" />
          <ReportMetricCard label="未终结预约" :metric="appointments.scheduledCohort.unresolved" definition="同一已结束时段批次中尚未进入终态的预约。" />
        </div>
        <ReportChart title="预约趋势" definition="同一时间桶分别统计新建预约和已结束时段预约，采用各自队列时间。" kind="line"
          :categories="appointments.trend.map(item => item.bucket.label)" :series="[{ name: '新建预约', values: appointments.trend.map(item => Number(item.createdCount)) }, { name: '已结束时段', values: appointments.trend.map(item => Number(item.scheduledEndedCount)) }]" />
      </ReportFrame>
    </template>
    <ReportFrame v-if="ai" title="AI 使用与转化" :metadata="ai.metadata">
      <div class="metrics">
        <ReportMetricCard label="问诊会话" :metric="ai.usage.sessions" definition="按区间内用户消息去重会话。" />
        <ReportMetricCard label="问诊主人" :metric="ai.usage.owners" definition="按区间内用户消息去重主人。" />
        <ReportMetricCard label="问诊轮次" :metric="ai.usage.turns" definition="区间内用户消息轮次。" />
        <ReportMetricCard label="完成轮次" :metric="ai.usage.completedTurns" definition="同轮用户消息完成且最终回复已持久化。" />
        <ReportMetricCard label="急症占比" :metric="ai.emergencyRate" unit="percent" definition="急症轮次 / 已处理且有风险结果的轮次。" />
        <ReportMetricCard label="成熟七天预约转化率" :metric="ai.sevenDayAppointmentConversion" unit="percent" definition="区间内创建且已满七天的会话为分母。七天内同主人、同宠物的显式关联预约计入分子，每会话最多一次。" />
      </div>
      <ReportChart title="AI 问诊数量" definition="按用户消息归期，会话与主人去重，完成轮次只使用一份持久最终回复。"
        :categories="['会话', '主人', '轮次', '完成轮次']" :series="[{ name: '数量', values: [ai.usage.sessions, ai.usage.owners, ai.usage.turns, ai.usage.completedTurns].map(reportValue) }]" />
    </ReportFrame>
    <ReportFrame v-if="doctors" title="医生工作量" :metadata="doctors.metadata">
      <ReportChart title="医生完成量" definition="按完成时间归期，待确认以生成时刻未超截止为准。" :categories="doctors.items.map(item => item.doctorName)"
        :series="[{ name: '完成量', values: doctors.items.map(item => reportValue(item.completed)) }, { name: '当前待确认', values: doctors.items.map(item => reportValue(item.currentPending)) }]" />
      <article v-for="item in doctors.items" :key="item.doctorId"><h3>{{ item.doctorName }}</h3>
        <ReportMetricCard label="平均首次确认耗时" :metric="item.averageConfirmationMilliseconds" unit="ms" definition="按首次确认时间归期，累计首次确认毫秒 / 已确认样本数。" />
      </article>
    </ReportFrame>
    <ReportFrame v-if="pets" title="宠物分布" :metadata="pets.metadata">
      <p>当前 ACTIVE 宠物快照日期 {{ pets.snapshotDate }}。物种和年龄是当前快照，症状按查询区间归期。</p>
      <ReportMetricCard label="当前在册宠物" :metric="pets.activePets" definition="当前 ACTIVE 状态宠物总数。" />
      <ReportChart title="物种分布" definition="当前在册宠物按物种归类，空值归入未知。" :categories="pets.species.map(item => item.code === 'UNKNOWN' ? '未知' : item.code)" :series="[{ name: '宠物数', values: pets.species.map(item => reportValue(item.count)) }]" />
      <ReportChart title="年龄分布" definition="按快照日期计算月龄，缺失或未来生日归入未知。" :categories="pets.ages.map(item => ageLabels[item.code] ?? item.code)" :series="[{ name: '宠物数', values: pets.ages.map(item => reportValue(item.count)) }]" />
      <ReportChart title="症状代码排行" definition="区间内有效分诊症状代码按问诊轮次去重，展示前20项。" :categories="pets.symptoms.map(item => item.code)" :series="[{ name: '轮次', values: pets.symptoms.map(item => reportValue(item.count)) }]" />
    </ReportFrame>
    <ReportFrame v-if="content" title="健康内容浏览" :metadata="content.metadata">
      <ReportMetricCard label="去重浏览量" :metric="content.totalViews" definition="按浏览事件首次记录时间归期，历史浏览保留原指南归属。" />
      <ReportChart title="指南浏览趋势" definition="按上海浏览日期及所选自然周期分桶。" kind="line" :categories="content.trend.map(item => item.bucket.label)" :series="[{ name: '浏览量', values: content.trend.map(item => reportValue(item.views)) }]" />
      <ReportChart title="指南浏览排行" definition="查询区间的去重浏览量排行，展示前20项并保留下架内容历史。" :categories="content.guideRanking.map(item => item.title)" :series="[{ name: '浏览量', values: content.guideRanking.map(item => reportValue(item.views)) }]" />
    </ReportFrame>
    <ReportFrame v-if="modelUsage && session.can('ai:call-logs:read')" title="模型用量" :metadata="modelUsage.metadata">
      <p>按调用完成时间归期，重试独立计数，失败和结果未知均进入成功率分母。耗时分位数使用有观测样本的最近秩。</p>
      <ReportChart title="模型成功率" definition="已完成调用 / 已结束调用，零分母显示暂无数据。" unit="%" :categories="modelUsage.items.map(item => item.provider + ' · ' + item.model + ' · ' + item.callKind)"
        :series="[{ name: '成功率', values: modelUsage.items.map(item => reportValue(item.successRate) == null ? null : reportValue(item.successRate)! * 100) }]" />
      <article v-for="item in modelUsage.items" :key="item.provider + item.model + item.callKind">
        <h3>{{ item.provider }} · {{ item.model }} · {{ item.callKind }}</h3>
        <ReportMetricCard label="调用成功率" :metric="item.successRate" unit="percent" definition="已完成 / 已结束调用，重试各自计入。" />
        <p>耗时样本 {{ item.latencySamples }} · P50 {{ item.p50LatencyMilliseconds == null ? '未知' : item.p50LatencyMilliseconds + ' ms' }} · P95 {{ item.p95LatencyMilliseconds == null ? '未知' : item.p95LatencyMilliseconds + ' ms' }}</p>
        <p>输入 Token {{ item.promptTokens.total ?? '未知' }}（已知调用 {{ item.promptTokens.knownCalls }}）。输出 Token {{ item.completionTokens.total ?? '未知' }}（已知调用 {{ item.completionTokens.knownCalls }}）。缓存 Token {{ item.cachedTokens.total ?? '未知' }}（已知调用 {{ item.cachedTokens.knownCalls }}）。</p>
      </article>
    </ReportFrame>
    <ReportFrame v-if="workload" title="本人工作量" :metadata="workload.metadata">
      <div class="metrics">
        <ReportMetricCard label="本人完成量" :metric="workload.completed" definition="当前医生按预约完成时间归期。" />
        <ReportMetricCard label="本人当前待确认" :metric="workload.currentPending" definition="当前医生在生成时刻未超过确认截止的待确认预约，与查询区间独立。" />
      </div>
      <ReportChart title="本人预约工作量" definition="由当前登录医生身份确定统计范围。" :categories="['完成量', '当前待确认']" :series="[{ name: '预约数', values: [workload.completed, workload.currentPending].map(reportValue) }]" />
    </ReportFrame>
  </div>
</template>

<style scoped>
.reports { max-width: 90rem; } .row { display: flex; flex-wrap: wrap; gap: 1rem; } label { display: grid; gap: .4rem; margin: .6rem 0; }
input, select { font: inherit; padding: .5rem; } fieldset { border: 1px solid #d2ded6; padding: 1rem; }
.metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 1rem; }
button { padding: .5rem .8rem; } article { margin: 1.5rem 0; }
</style>
