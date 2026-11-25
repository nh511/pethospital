<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ApiErrorNotice from '../api/ApiErrorNotice.vue'
import type { ApiError } from '../api/client'
import { session } from '../session'
import { staffGuard, staffMenu, workspacePath } from '../staff-access'

const route = useRoute()
const router = useRouter()
const guard = staffGuard(session)
const error = ref<ApiError>()
const pending = ref(false)
const roleNames = { DOCTOR: '医生工作台', ADMIN: '管理员工作台' }
const menu = computed(() => staffMenu(session))
const workspaceLinks = computed(() => (session.state.role === 'ADMIN' ? [
  { path: '/admin/users', name: '账号管理', permission: 'admin:users:view' },
  { path: '/admin/rbac', name: '角色与菜单', permission: 'admin:rbac:view' },
  { path: '/admin/doctors', name: '医生资料与排班', permission: 'admin:doctors:view' },
  { path: '/admin/medical-records', name: '病历审计', permission: 'audit:read' },
  { path: '/admin/ai/sessions', name: 'AI 问诊审计', permission: 'ai-consult:audit' },
  { path: '/admin/audit-logs', name: '审计日志', permission: 'audit:read' },
  { path: '/admin/ai/call-logs', name: '模型调用元数据', permission: 'ai:call-logs:read' },
  { path: '/admin/reports', name: '医院报表', permission: undefined },
] : [
  { path: '/doctor/medical-records', name: '历史病历', permission: undefined },
  { path: '/doctor/reports/workload', name: '本人工作量', permission: undefined },
  { path: '/doctor/schedule', name: '个人资料与排班', permission: undefined },
])
  .filter(link => (!link.permission || session.can(link.permission)) && !menu.value.some(item => item.path === link.path)))
const heading = computed(() => menu.value.find(item => item.path === route.path)?.name ?? route.meta.title
  ?? (session.state.role ? roleNames[session.state.role] : '工作台'))

watch(() => session.state.profile, profile => {
  if (!profile) void router.replace('/login')
})

async function reload() {
  if (pending.value) return
  pending.value = true
  error.value = undefined
  try {
    await session.reload()
    const result = await guard(route)
    if (result !== true) await router.replace(result)
  } catch (failure) {
    error.value = failure as ApiError
  } finally {
    pending.value = false
  }
}

async function logout() {
  try {
    await session.logout()
  } catch (failure) {
    error.value = failure as ApiError
  }
  await router.replace('/login')
}
</script>

<template>
  <div class="staff-shell">
    <header class="staff-header">
      <strong>宠物医院工作台</strong>
      <span>{{ session.state.profile?.displayName }}</span>
      <button type="button" @click="logout">退出</button>
    </header>
    <aside class="staff-nav">
      <nav v-if="session.roles.value.length > 1" aria-label="角色切换">
        <RouterLink v-for="role in session.roles.value" :key="role" :to="role === 'ADMIN' ? '/admin' : '/doctor'">
          {{ roleNames[role] }}
        </RouterLink>
      </nav>
      <nav aria-label="后台菜单">
        <RouterLink :to="workspacePath(session)">工作台首页</RouterLink>
        <RouterLink v-if="!menu.some(item => item.path === workspacePath(session) + '/appointments')"
          :to="workspacePath(session) + '/appointments'">预约工作台</RouterLink>
        <RouterLink v-if="!menu.some(item => item.path === workspacePath(session) + '/pets')"
          :to="workspacePath(session) + '/pets'">宠物档案</RouterLink>
        <RouterLink v-if="!menu.some(item => item.path === workspacePath(session) + '/health/guides')"
          :to="workspacePath(session) + '/health/guides'">健康指南</RouterLink>
        <RouterLink v-if="!menu.some(item => item.path === workspacePath(session) + '/health/standards')"
          :to="workspacePath(session) + '/health/standards'">健康标准</RouterLink>
        <RouterLink v-if="!menu.some(item => item.path === workspacePath(session) + '/triage-rules')"
          :to="workspacePath(session) + '/triage-rules'">急症规则</RouterLink>
        <RouterLink v-if="!menu.some(item => item.path === workspacePath(session) + '/knowledge/documents')"
          :to="workspacePath(session) + '/knowledge/documents'">知识文档</RouterLink>
        <RouterLink v-if="!menu.some(item => item.path === workspacePath(session) + '/knowledge/index')"
          :to="workspacePath(session) + '/knowledge/index'">知识索引与检索</RouterLink>
        <RouterLink v-if="!menu.some(item => item.path === workspacePath(session) + '/notices')"
          :to="workspacePath(session) + '/notices'">我的通知</RouterLink>
        <RouterLink v-if="!menu.some(item => item.path === workspacePath(session) + '/profile')"
          :to="workspacePath(session) + '/profile'">个人资料</RouterLink>
        <RouterLink v-for="link in workspaceLinks" :key="link.path" :to="link.path">{{ link.name }}</RouterLink>
        <RouterLink v-for="item in menu" :key="item.id" :to="item.path">{{ item.name }}</RouterLink>
      </nav>
    </aside>
    <main class="staff-content">
      <div class="staff-heading">
        <h1>{{ heading }}</h1>
        <button v-if="session.can('profile:view')" type="button" :disabled="pending" @click="reload">刷新权限</button>
      </div>
      <ApiErrorNotice v-if="error" :error="error" />
      <RouterView v-slot="{ Component }">
        <component :is="Component" v-if="Component" :key="route.path" />
        <p v-else-if="route.path !== workspacePath(session)">此菜单的业务页面尚未开放。</p>
        <p v-else-if="menu.length === 0 && workspaceLinks.length === 0">当前角色暂无已分配的菜单。</p>
      </RouterView>
    </main>
  </div>
</template>

<style scoped>
.staff-shell { min-height: 100vh; display: grid; grid-template: auto 1fr / minmax(12rem, 16rem) 1fr; }
.staff-header { grid-column: 1 / -1; display: flex; align-items: center; gap: 1rem; padding: 1rem 1.5rem; background: #173d30; color: white; }
.staff-header strong { margin-right: auto; }
.staff-nav { padding: 1.2rem; background: white; border-right: 1px solid #dce6df; }
nav { display: grid; gap: .4rem; margin-bottom: 1rem; }
a { color: #245c48; padding: .5rem .65rem; border-radius: .4rem; text-decoration: none; }
a.router-link-exact-active { color: #173d30; background: #dbeee5; font-weight: 600; }
.staff-content { padding: 1.5rem; }
.staff-heading { display: flex; justify-content: space-between; align-items: center; gap: 1rem; }
button { border: 1px solid #a5b5ac; border-radius: .4rem; padding: .45rem .8rem; background: white; color: #173d30; font: inherit; cursor: pointer; }
@media (max-width: 660px) {
  .staff-shell { grid-template: auto auto 1fr / 1fr; }
  .staff-nav { border-right: 0; border-bottom: 1px solid #dce6df; }
}
</style>
