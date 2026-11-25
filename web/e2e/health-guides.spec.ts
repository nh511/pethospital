import { expect, test } from '@playwright/test'

test('guide preview removes executable markup and cover failure or a version conflict prevents publishing', async ({ page }) => {
  const profile = { id: '1', displayName: '管理员', roles: ['ADMIN'], version: 0, phoneMasked: null, avatarFileId: null, permissions: [] }
  const guide = { guideId: '11', title: '测试指南', speciesCode: 'CAT', categoryCode: 'CARE',
    version: 4, body: '<p>测试正文</p>', sourceNote: '测试来源', status: 'DRAFT', coverFileId: '24' }
  let latest = guide
  let publishes = 0
  const content = '<script>window.guideRisk=true</script><p onclick="window.guideRisk=true"><strong>安全正文</strong></p>'
    + '<img src="/unexpected-guide-image" onerror="window.guideRisk=true"><a href="javascript:void 0">链接</a>'
  const posts: { version: number; body: string }[] = []
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (path === '/files') {
      await route.fulfill({ status: 503, json: { code: 'STORAGE_UNAVAILABLE', message: '测试上传失败', traceId: 'guide-upload' } })
      return
    }
    if (path.endsWith('/publish')) publishes++
    if (path === '/staff/health/guides/11' && route.request().method() === 'PATCH') {
      posts.push(route.request().postDataJSON())
      latest = { ...guide, title: '服务器更新标题', version: 5 }
      await route.fulfill({ status: 409, json: { code: 'VERSION_CONFLICT', message: '指南已更新', traceId: 'guide-conflict' } })
      return
    }
    const data = path === '/auth/web/login' ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile
      : path === '/me/menus' ? []
      : path === '/staff/health/guides' ? { items: [latest], total: 1, page: 1, pageSize: 20 }
      : path === '/staff/health/guides/11' ? latest : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', message: '成功', data, traceId: 'guide-fixture' } })
  })
  await page.goto('/admin/health/guides')
  await page.getByLabel('账号', { exact: true }).fill('admin-fixture')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('button', { name: '打开 测试指南' }).click()
  const publish = page.getByRole('button', { name: '发布指南', exact: true })
  await expect(publish).toBeEnabled()
  await page.getByLabel('封面图片').setInputFiles({ name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('fixture') })
  await page.getByRole('button', { name: '上传封面', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('测试上传失败')
  await expect(publish).toBeDisabled()
  await page.getByRole('button', { name: '取消选择封面', exact: true }).click()
  await page.getByLabel('正文', { exact: true }).fill(content)
  const preview = page.getByRole('region', { name: '安全预览' })
  await expect(preview.locator('strong')).toHaveText('安全正文')
  await preview.getByText('安全正文').click()
  await expect(preview.locator('script,img,[onclick],[onerror],a[href]')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.has(window, 'guideRisk'))).toBe(false)
  await page.getByRole('button', { name: '保存指南', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('指南已更新')
  await expect(page.getByLabel('正文', { exact: true })).toHaveValue(content)
  await expect(publish).toBeDisabled()
  await page.getByRole('button', { name: '查看服务器最新版' }).click()
  await expect(page.getByRole('region', { name: '服务器最新版' })).toContainText('服务器更新标题')
  await expect(page.getByLabel('正文', { exact: true })).toHaveValue(content)
  expect(posts).toEqual([{ version: 4, body: content }])
  expect(publishes).toBe(0)
})
