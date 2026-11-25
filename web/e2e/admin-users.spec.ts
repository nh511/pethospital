import { expect, test } from '@playwright/test'

const account = {
  id: '702', username: 'doctor-fixture', displayName: '测试医生', phoneMasked: '138****0000',
  avatarFileId: null, status: 'ACTIVE', roles: ['DOCTOR'], version: 2,
  createdAt: '2026-11-13T00:00:00Z', updatedAt: '2026-11-13T00:00:00Z',
}

test('account actions follow permissions and show the original appointment conflict', async ({ page }) => {
  let canManage = false
  let disableCount = 0
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (path === '/admin/users/702/disable') {
      disableCount++
      expect(route.request().headers()['idempotency-key']).toMatch(/^[A-Za-z0-9-]{16,64}$/)
      expect(route.request().postDataJSON()).toEqual({ version: 2, reason: '账号调整' })
      await route.fulfill({
        status: 409,
        json: { code: 'UNFINISHED_APPOINTMENTS', message: '请先处理未终结预约',
          data: { pendingCount: 3, ownerPendingCount: 1, doctorPendingCount: 2 }, traceId: 'account-test' },
      })
      return
    }
    const profile = {
      id: '1', displayName: '测试管理员', roles: ['ADMIN'], version: 1, phoneMasked: null, avatarFileId: null,
      permissions: ['profile:view', 'admin:users:view', ...(canManage ? ['admin:users:manage'] : [])],
    }
    const data = path === '/auth/web/login'
      ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile
      : path === '/me/menus' ? []
      : path === '/admin/users' ? { items: [account], total: 1, page: 1, pageSize: 20 }
      : path === '/admin/users/702' ? account : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', message: '成功', data, traceId: 'account-test' } })
  })

  await page.goto('/admin/users')
  await page.getByLabel('账号', { exact: true }).fill('admin-fixture')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('table', { name: '医院账号' })).toContainText('138****0000')
  await expect(page.getByRole('button', { name: '开通账号' })).toHaveCount(0)
  await page.getByRole('button', { name: '查看 测试医生' }).click()
  await expect(page.getByRole('heading', { name: '测试医生' })).toBeVisible()
  await expect(page.getByRole('button', { name: '停用', exact: true })).toHaveCount(0)
  canManage = true
  await page.getByRole('button', { name: '刷新权限' }).click()
  await page.getByRole('button', { name: '停用', exact: true }).click()
  await page.getByLabel('原因').fill('账号调整')
  await page.getByRole('button', { name: '确认停用' }).click()
  await expect(page.getByRole('alert')).toContainText('请先处理未终结预约')
  await expect(page.getByRole('status')).toContainText('未处理预约 3 笔')
  expect(disableCount).toBe(1)
  await expect(page.getByRole('table')).toContainText('启用')
  await page.getByRole('button', { name: '取消' }).click()
  await page.getByRole('button', { name: '重置密码' }).click()
  await expect(page.getByLabel('临时密码')).toHaveAttribute('type', 'password')
  await expect(page.getByLabel('临时密码')).toHaveValue('')
})
