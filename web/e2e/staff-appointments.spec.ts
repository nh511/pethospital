import { expect, test } from '@playwright/test'

test('appointment actions use server permissions and a double click produces one stale write', async ({ page }) => {
  let writes = 0
  let version = 2
  const profile = {
    id: '1', displayName: '测试医生', roles: ['DOCTOR'], version: 0, phoneMasked: null, avatarFileId: null, permissions: [],
  }
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    const summary = {
      id: '14', appointmentNo: 'APT-FIXTURE', doctorId: '1', doctorName: profile.displayName,
      petId: '4', petName: '测试宠物', status: version === 2 ? 'PENDING' : 'CANCELLED', version,
      scheduledStartAt: '2035-01-01T01:00:00Z', scheduledEndAt: '2035-01-01T01:30:00Z',
      confirmDeadlineAt: '2034-12-31T01:00:00Z', createdAt: '2026-11-13T00:00:00Z',
      allowedActions: version === 2 ? ['REJECT'] : [],
    }
    if (path === '/staff/appointments/14/reject') {
      writes++
      expect(route.request().postDataJSON()).toEqual({ version: 2, reason: '排班冲突' })
      expect(route.request().headers()['idempotency-key']).toBeTruthy()
      version = 3
      await route.fulfill({ status: 409, json: {
        code: 'VERSION_CONFLICT', message: '预约已更新，请刷新', data: null, traceId: 'appointment-fixture',
      } })
      return
    }
    const data = path === '/auth/web/login' ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile
      : path === '/me/menus' ? []
      : path === '/staff/appointments' ? { items: [summary], total: 1, page: 1, pageSize: 20 }
      : path === '/staff/appointments/14' ? { appointment: summary, chiefComplaint: '测试主诉', terminalReason: null }
      : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', message: '成功', data, traceId: 'appointment-fixture' } })
  })
  await page.goto('/doctor/appointments')
  await page.getByLabel('账号', { exact: true }).fill('doctor-fixture')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('table', { name: '本人预约' })).toContainText('待确认')
  await page.getByRole('button', { name: '查看 APT-FIXTURE' }).click()
  await expect(page.getByRole('button', { name: '确认预约', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '拒绝预约', exact: true }).click()
  await page.getByLabel('原因', { exact: true }).fill('排班冲突')
  await page.getByRole('button', { name: '确认提交', exact: true }).dblclick()
  await expect(page.getByRole('alert')).toContainText('预约已更新，请刷新')
  expect(writes).toBe(1)
  await page.getByRole('button', { name: '刷新预约详情', exact: true }).click()
  await expect(page.getByRole('region', { name: 'APT-FIXTURE' })).toContainText('已取消')
  await expect(page.getByRole('button', { name: '拒绝预约', exact: true })).toHaveCount(0)
})
