import { expect, test } from '@playwright/test'

test('change history distinguishes the proposer, expiry and a full target from the appointment status', async ({ page }) => {
  let attempts = 0
  const profile = {
    id: '1', displayName: '测试医生', roles: ['DOCTOR'], version: 0, phoneMasked: null, avatarFileId: null, permissions: [],
  }
  const summary = {
    id: '14', appointmentNo: 'APT-CHANGE', doctorId: '1', doctorName: profile.displayName,
    petId: '4', petName: '测试宠物', status: 'CONFIRMED', version: 2,
    scheduledStartAt: '2035-01-01T01:00:00Z', scheduledEndAt: '2035-01-01T01:30:00Z',
    confirmDeadlineAt: '2034-12-31T01:00:00Z', createdAt: '2026-11-13T00:00:00Z', allowedActions: [],
  }
  const history = { appointmentId: '14', oldSlotId: '10', newSlotId: '11', status: 'OPEN', reason: '调整时间',
    oldStartAt: summary.scheduledStartAt, newStartAt: '2035-01-01T02:00:00Z', responseReason: null,
    createdAt: '2026-11-13T00:00:00Z', respondedAt: null, version: 3 }
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (path === '/change-requests/31/accept') {
      attempts++
      expect(route.request().postDataJSON()).toEqual({ version: 3 })
      await route.fulfill({ status: 409, json: { code: 'SLOT_FULL', message: '目标时段已满', data: null, traceId: 'change-fixture' } })
      return
    }
    const data = path === '/auth/web/login' ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile
      : path === '/me/menus' ? []
      : path === '/staff/appointments' ? { items: [summary], total: 1, page: 1, pageSize: 20 }
      : path === '/staff/appointments/14' ? { appointment: summary, chiefComplaint: '测试主诉', terminalReason: null }
      : path === '/staff/appointments/14/change-requests' ? { page: 1, pageSize: 20, total: 3, items: [
        { ...history, id: '31', proposerType: 'USER', expiresAt: '2034-12-31T01:00:00Z' },
        { ...history, id: '32', proposerType: 'DOCTOR', expiresAt: '2034-12-31T01:00:00Z' },
        { ...history, id: '33', proposerType: 'USER', expiresAt: '2020-01-01T00:00:00Z' },
      ] }
      : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', message: '成功', data, traceId: 'change-fixture' } })
  })
  await page.goto('/doctor/appointments')
  await page.getByLabel('账号', { exact: true }).fill('doctor-fixture')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('button', { name: '查看 APT-CHANGE' }).click()
  await page.getByRole('button', { name: '查看改期历史' }).click()
  const owner = page.getByRole('listitem').filter({ hasText: '主人发起' }).filter({ hasText: '待处理' })
  const doctor = page.getByRole('listitem').filter({ hasText: '医生发起' })
  const expired = page.getByRole('listitem').filter({ hasText: '已过期' })
  await expect(owner.getByRole('button', { name: '接受改期', exact: true })).toBeVisible()
  await expect(doctor.getByRole('button', { name: '撤回申请', exact: true })).toBeVisible()
  await expect(doctor.getByRole('button', { name: '接受改期', exact: true })).toHaveCount(0)
  await expect(expired.getByRole('button')).toHaveCount(0)
  const details = page.getByRole('region', { name: 'APT-CHANGE', exact: true })
  const scheduledTime = await details.locator('dl dd').nth(3).textContent()
  await owner.getByRole('button', { name: '接受改期', exact: true }).click()
  await page.getByRole('button', { name: '确认接受改期', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('目标时段已满')
  await expect(details.locator('dl dd').nth(3)).toHaveText(scheduledTime ?? '')
  await expect(details.locator('dl dd').first()).toHaveText('已确认')
  expect(attempts).toBe(1)
})
