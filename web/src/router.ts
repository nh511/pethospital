import { createRouter, createWebHistory } from 'vue-router'
import { session } from './session'
import { staffGuard } from './staff-access'

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: () => import('./App.vue') },
    { path: '/login', component: () => import('./views/LoginView.vue') },
    {
      path: '/admin/doctors',
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, permission: 'admin:doctors:view', title: '医生资料与排班' },
      children: [{ path: '', component: () => import('./views/DoctorScheduleView.vue') }],
    },
    {
      path: '/doctor/schedule',
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, rolePage: true, title: '个人资料与排班' },
      children: [{ path: '', component: () => import('./views/DoctorScheduleView.vue') }],
    },
    ...['/doctor/appointments', '/admin/appointments'].map(path => ({
      path,
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, rolePage: true, title: '预约工作台' },
      children: [{ path: '', component: () => import('./views/StaffAppointmentsView.vue') }],
    })),
    {
      path: '/doctor/medical-records',
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, rolePage: true, title: '历史病历' },
      children: [{ path: '', component: () => import('./views/MedicalHistoryView.vue') }],
    },
    ...['/doctor/pets', '/admin/pets'].map(path => ({
      path,
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, rolePage: true, title: '宠物档案' },
      children: [{ path: '', component: () => import('./views/PetWorkspaceView.vue') }],
    })),
    ...['/doctor/health/guides', '/admin/health/guides'].map(path => ({
      path,
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, rolePage: true, title: '健康指南' },
      children: [{ path: '', component: () => import('./views/HealthGuidesView.vue') }],
    })),
    ...['/doctor/health/standards', '/admin/health/standards'].map(path => ({
      path,
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, rolePage: true, title: '健康标准' },
      children: [{ path: '', component: () => import('./views/HealthStandardsView.vue') }],
    })),
    ...['/doctor/triage-rules', '/admin/triage-rules'].map(path => ({
      path,
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, rolePage: true, title: '急症规则' },
      children: [{ path: '', component: () => import('./views/TriageRulesView.vue') }],
    })),
    ...['/doctor/knowledge/documents', '/admin/knowledge/documents'].map(path => ({
      path,
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, rolePage: true, title: '知识文档' },
      children: [{ path: '', component: () => import('./views/KnowledgeDocumentsView.vue') }],
    })),
    ...['/doctor/knowledge/index', '/admin/knowledge/index'].map(path => ({
      path,
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, rolePage: true, title: '知识索引与检索' },
      children: [{ path: '', component: () => import('./views/KnowledgeIndexView.vue') }],
    })),
    ...['/doctor', '/admin'].flatMap(home => [
      { suffix: '/notices', title: '我的通知', view: () => import('./views/NoticesView.vue') },
      { suffix: '/profile', title: '个人资料', view: () => import('./views/ProfileView.vue') },
    ].map(item => ({
      path: home + item.suffix,
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, rolePage: true, title: item.title },
      children: [{ path: '', component: item.view }],
    }))),
    ...[
      { path: '/admin/audit-logs', permission: 'audit:read', title: '审计日志' },
      { path: '/admin/ai/call-logs', permission: 'ai:call-logs:read', title: '模型调用元数据' },
    ].map(item => ({
      path: item.path,
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, permission: item.permission, title: item.title },
      children: [{ path: '', component: () => import('./views/OperationsLogsView.vue') }],
    })),
    ...['/admin/reports', '/doctor/reports/workload'].map(path => ({
      path,
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, rolePage: true, title: path.startsWith('/admin') ? '医院报表' : '本人工作量' },
      children: [{ path: '', component: () => import('./views/ReportsView.vue') }],
    })),
    {
      path: '/admin/medical-records',
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, permission: 'audit:read', title: '病历审计' },
      children: [{ path: '', component: () => import('./views/MedicalHistoryView.vue') }],
    },
    {
      path: '/admin/ai/sessions',
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, permission: 'ai-consult:audit', title: 'AI 问诊审计' },
      children: [{ path: '', component: () => import('./views/ConsultationAuditView.vue') }],
    },
    {
      path: '/doctor',
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, rolePage: true, title: '本人工作量' },
      children: [{ path: '', component: () => import('./views/ReportsView.vue') }],
    },
    { path: '/doctor/:section(.*)*', component: () => import('./views/StaffLayout.vue'), meta: { staff: true } },
    {
      path: '/admin/users',
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, permission: 'admin:users:view', title: '账号管理' },
      children: [{ path: '', component: () => import('./views/AdminUsersView.vue') }],
    },
    {
      path: '/admin/rbac',
      component: () => import('./views/StaffLayout.vue'),
      meta: { staff: true, permission: 'admin:rbac:view', title: '角色与菜单' },
      children: [{ path: '', component: () => import('./views/RbacView.vue') }],
    },
    { path: '/admin/:section(.*)*', component: () => import('./views/StaffLayout.vue'), meta: { staff: true } },
    { path: '/forbidden', component: () => import('./views/ForbiddenView.vue') },
    { path: '/:unmatched(.*)*', redirect: '/forbidden' },
  ],
})

router.beforeEach(staffGuard(session))
