import { expect, test } from '@playwright/test'

test('doctor obtains associated references only by appointment and sees a permanent disclaimer', async ({ page }) => {
  const profile = { id: '1', displayName: '测试医生', roles: ['DOCTOR'], version: 0,
    phoneMasked: null, avatarFileId: null, permissions: [] }
  const row = (id: string) => ({
    id, appointmentNo: 'APT-AI-' + id, doctorId: '1', doctorName: profile.displayName, petId: '4', petName: '测试宠物',
    status: 'CONFIRMED', version: 2, scheduledStartAt: '2035-01-01T01:00:00Z', scheduledEndAt: '2035-01-01T01:30:00Z',
    confirmDeadlineAt: '2034-12-31T01:00:00Z', createdAt: '2026-11-13T00:00:00Z', allowedActions: [],
  })
  const linkedReads: string[] = []
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (path.endsWith('/ai-session')) linkedReads.push(path)
    if (path === '/staff/appointments/14/ai-session') {
      await route.fulfill({ status: 404, json: { code: 'AI_SESSION_NOT_FOUND', message: '会话不存在', data: null, traceId: 'ai-fixture' } })
      return
    }
    const data = path === '/auth/web/login' ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile
      : path === '/me/menus' ? []
      : path === '/staff/appointments' ? { items: [row('14'), row('15')], total: 2, page: 1, pageSize: 20 }
      : ['/staff/appointments/14', '/staff/appointments/15'].includes(path)
        ? { appointment: row(path.split('/').at(-1)!), chiefComplaint: '测试主诉', terminalReason: null }
      : path === '/staff/appointments/15/ai-session' ? {
        session: { sessionId: '41' },
        messages: { items: [{ id: '42', role: 'ASSISTANT', content: '公开回复', riskLevel: 'UNKNOWN',
          answer: { riskReasons: ['公开风险原因'], reasoning_content: ['隐藏推理内容'] } }], nextAfterSeq: 1, hasMore: false },
        references: [{ assistantMessageId: '42', reference: { id: '45', title: '原指南', source: '历史来源', content: '下架前参考快照' } }],
      }
      : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', message: '成功', data, traceId: 'ai-fixture' } })
  })
  await page.goto('/doctor/appointments')
  await page.getByLabel('账号', { exact: true }).fill('doctor-fixture')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('button', { name: '查看 APT-AI-14' }).click()
  await expect(page.getByText('AI 生成可能有误，请以线下诊断为主。')).toBeVisible()
  await page.getByRole('button', { name: '读取关联问诊记录' }).click()
  await expect(page.getByRole('status')).toContainText('无可读取的关联问诊记录')
  await page.getByRole('button', { name: '查看 APT-AI-15' }).click()
  await page.getByRole('button', { name: '读取关联问诊记录' }).click()
  await expect(page.getByText('公开风险原因', { exact: true })).toBeVisible()
  await expect(page.getByText('隐藏推理内容', { exact: true })).toHaveCount(0)
  await page.getByText('历史引用 · 原指南', { exact: true }).click()
  await expect(page.getByText('下架前参考快照', { exact: true })).toBeVisible()
  expect(linkedReads).toEqual(['/staff/appointments/14/ai-session', '/staff/appointments/15/ai-session'])
})
