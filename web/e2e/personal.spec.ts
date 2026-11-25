import { expect, test } from '@playwright/test'

test('own notifications become read and profile upload is saved with its version before password change returns to login', async ({ page }) => {
  const profile = { id: '1', displayName: '管理员', roles: ['ADMIN'], permissions: [], phoneMasked: null, avatarFileId: null as string | null, version: 4 }
  const notice = { id: '81', noticeType: 'APPOINTMENT_CREATED', title: '本人预约通知', body: '合成通知正文', resourceType: 'APPOINTMENT', resourceId: '91',
    readAt: null as string | null, createdAt: '2026-11-19T01:00:00Z' }
  let passwords = 0
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    let data: unknown
    if (path === '/files') {
      expect(route.request().postData()).toContain('AVATAR')
      await new Promise(resolve => setTimeout(resolve, 500))
      data = { id: '31', originalName: 'avatar.png', mimeType: 'image/png', sizeBytes: '5', purpose: 'AVATAR', status: 'READY' }
    } else if (path === '/me' && route.request().method() === 'PATCH') {
      expect(route.request().postDataJSON()).toEqual({ displayName: '资料更新夹具', version: 4, avatarFileId: '31' })
      profile.displayName = '资料更新夹具'; profile.avatarFileId = '31'; profile.version++
      data = profile
    } else if (path === '/me/change-password') {
      expect(route.request().postDataJSON()).toEqual({ oldPassword: 'fixture-before', newPassword: 'fixture-after' })
      passwords++
      data = { passwordChanged: true }
    } else if (path === '/notices/81/read') {
      expect(route.request().headers()['idempotency-key']).toBeTruthy()
      notice.readAt = '2026-11-19T01:01:00Z'
      data = { id: '81', readAt: notice.readAt }
    } else data = path === '/auth/web/login' ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile : path === '/me/menus' ? []
      : path === '/notices' ? { items: [notice], total: 1, page: 1, pageSize: 20 } : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', data, traceId: 'personal-fixture' } })
  })
  await page.goto('/admin/notices')
  await page.getByLabel('账号', { exact: true }).fill('fixture-admin')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('button', { name: '标记已读 本人预约通知', exact: true }).click()
  await expect(page.getByRole('article').getByText('已读', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '标记已读 本人预约通知', exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: '个人资料', exact: true }).click()
  await page.getByLabel('显示名称', { exact: true }).fill('资料更新夹具')
  await page.getByLabel('头像图片', { exact: true }).setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: Buffer.from('fixture') })
  await expect(page.getByRole('button', { name: '保存个人资料', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '上传头像', exact: true }).click()
  await expect(page.getByRole('progressbar', { name: '上传进度', exact: true })).toBeVisible()
  await expect(page.getByText('头像已上传，保存资料后生效。', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '保存个人资料', exact: true }).click()
  await expect(page.getByText('个人资料已保存。', { exact: true })).toBeVisible()
  await page.getByLabel('原密码', { exact: true }).fill('fixture-before')
  await page.getByLabel('新密码', { exact: true }).fill('fixture-after')
  await page.getByLabel('确认新密码', { exact: true }).fill('mismatch')
  await expect(page.getByRole('button', { name: '确认修改密码', exact: true })).toBeDisabled()
  await page.getByLabel('确认新密码', { exact: true }).fill('fixture-after')
  await page.getByRole('button', { name: '确认修改密码', exact: true }).click()
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible()
  expect(passwords).toBe(1)
})
