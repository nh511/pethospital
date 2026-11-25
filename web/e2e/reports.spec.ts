import { expect, test } from '@playwright/test'

const metadata = { timezone: 'Asia/Shanghai', from: '2026-11-01T00:00:00+08:00', to: '2026-11-19T00:00:00+08:00', generatedAt: '2026-11-19T12:00:00+08:00', cohortBasis: null }
const zero = { numerator: 0, denominator: null, value: 0 }
const absent = { numerator: 0, denominator: 0, value: null }
const aiOverview = { sessions: zero, owners: zero, turns: zero, completedTurns: zero }

test('all hospital reports render ECharts with explicit cohorts, mature conversion and unknown usage', async ({ page }) => {
  const failures: string[] = []
  page.on('pageerror', error => failures.push(error.message))
  const profile = { id: '1', displayName: '报表管理员', roles: ['ADMIN'], version: 0, phoneMasked: null, avatarFileId: null, permissions: ['ai:call-logs:read'] }
  const endpoints = new Set<string>()
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    let data: unknown
    if (path.startsWith('/admin/reports/')) endpoints.add(path)
    data = path === '/auth/web/login' ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile : path === '/me/menus' ? []
      : path === '/admin/reports/overview' ? { metadata, newAccounts: zero, activeAccounts: zero, newPets: zero, newAppointments: zero, currentPendingAppointments: zero, ai: aiOverview }
      : path === '/admin/reports/ai' ? { metadata, usage: aiOverview, emergencyRate: absent, sevenDayAppointmentConversion: absent }
      : path === '/admin/reports/appointments' ? {
        createdCohort: { metadata: { ...metadata, cohortBasis: 'CREATED' }, total: zero, confirmationRate: absent, statusCounts: [] },
        scheduledCohort: { metadata: { ...metadata, cohortBasis: 'SCHEDULED' }, total: zero, completionRate: absent, cancellationRate: absent, noShowRate: absent, unresolved: zero, statusCounts: [] }, trend: [],
      }
      : path === '/admin/reports/doctors' ? { metadata, items: [] }
      : path === '/admin/reports/pets' ? { metadata, snapshotDate: '2026-11-19', activePets: zero, species: [{ code: 'UNKNOWN', count: zero }], ages: [], symptoms: [] }
      : path === '/admin/reports/content' ? { metadata, totalViews: zero, trend: [], guideRanking: [] }
      : path === '/admin/reports/model-usage' ? { metadata, items: [{ provider: 'FIXTURE', model: 'fixture-model', callKind: 'GENERATION', successRate: absent,
        latencySamples: 0, p50LatencyMilliseconds: null, p95LatencyMilliseconds: null, promptTokens: { total: null, knownCalls: 0 }, completionTokens: { total: 0, knownCalls: 1 }, cachedTokens: { total: null, knownCalls: 0 } }] }
      : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', data, traceId: 'report-fixture' } })
  })
  await page.goto('/admin/reports')
  await page.getByLabel('账号', { exact: true }).fill('fixture-reports')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: '医院概览', exact: true })).toBeVisible()
  await expect(page.locator('canvas').first()).toBeVisible()
  for (const kind of ['appointments', 'ai', 'doctors', 'pets', 'content', 'modelUsage']) {
    await page.getByLabel('报表类型', { exact: true }).selectOption(kind)
    await page.getByRole('button', { name: '查询报表', exact: true }).click()
    if (kind === 'appointments') {
      await expect(page.getByText('统计队列 按创建时间', { exact: true })).toBeVisible()
      await expect(page.getByText('统计队列 按预约开始时间', { exact: true })).toBeVisible()
    } else if (kind === 'ai') {
      const conversion = page.getByRole('article').filter({ has: page.getByRole('heading', { name: '成熟七天预约转化率', exact: true }) })
      await expect(conversion.getByText('暂无数据', { exact: true })).toBeVisible()
      await expect(conversion.getByText(/已满七天.*同主人、同宠物/)).toBeVisible()
      await expect(conversion.getByText('分子 0 · 分母 0', { exact: true })).toBeVisible()
    } else if (kind === 'modelUsage') {
      await expect(page.getByText(/输入 Token 未知.*输出 Token 0.*缓存 Token 未知/)).toBeVisible()
      await expect(page.getByText(/P50 未知.*P95 未知/)).toBeVisible()
    }
    await expect(page.getByRole('button', { name: '查询报表', exact: true })).toBeEnabled()
  }
  expect(endpoints.size).toBe(7)
  expect(failures).toEqual([])
})

test('doctor home only requests its own workload and does not expose hospital or another doctor selection', async ({ page }) => {
  const profile = { id: '2', displayName: '医生夹具', roles: ['DOCTOR'], version: 0, phoneMasked: null, avatarFileId: null, permissions: [] }
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace('/api/v1', '')
    expect(path).not.toMatch(/^\/admin\/reports/)
    expect(url.searchParams.has('doctorId')).toBe(false)
    const data = path === '/auth/web/login' ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile : path === '/me/menus' ? []
      : path === '/staff/reports/workload' ? { metadata, doctorId: '12', completed: zero, currentPending: zero, privateOtherDoctorName: '其他医生夹具' } : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', data, traceId: 'workload-fixture' } })
  })
  await page.goto('/doctor')
  await page.getByLabel('账号', { exact: true }).fill('fixture-doctor')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: '本人工作量', exact: true }).last()).toBeVisible()
  await expect(page.getByRole('heading', { name: '本人完成量', exact: true })).toBeVisible()
  await expect(page.getByLabel('报表类型', { exact: true })).toHaveCount(0)
  await expect(page.getByText('其他医生夹具', { exact: true })).toHaveCount(0)
})
