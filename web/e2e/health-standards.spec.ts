import { expect, test } from '@playwright/test'

test('doctor validates the numerical range and the saved standard returns to pending publication', async ({ page }) => {
  const profile = { id: '1', displayName: '医生', roles: ['DOCTOR'], version: 0, phoneMasked: null, avatarFileId: null, permissions: [] }
  let item = { standardId: '11', name: '测试标准', speciesCode: 'CAT', metricCode: 'FIXTURE', unit: 'kg',
    ageMinMonths: 0, ageMaxMonths: 24, referenceMin: 1, referenceMax: 2, description: '测试说明', conditionsNote: '测试条件',
    sourceNote: '测试来源', editorDoctorId: '3', version: 4, status: 'PUBLISHED' }
  let writes = 0
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (path === '/staff/health/standards/11' && route.request().method() === 'PATCH') {
      writes++
      expect(route.request().postDataJSON()).toMatchObject({ ageMinMonths: 0, ageMaxMonths: 24, referenceMin: 2, referenceMax: 4, version: 4 })
      item = { ...item, referenceMin: 2, referenceMax: 4, version: 5, status: 'DRAFT' }
    }
    const data = path === '/auth/web/login' ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile : path === '/me/menus' ? []
      : path === '/staff/health/standards' ? { items: [item], total: 1, page: 1, pageSize: 20 }
      : path === '/staff/health/standards/11' ? item : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', message: '成功', data, traceId: 'standard-fixture' } })
  })
  await page.goto('/doctor/health/standards')
  await page.getByLabel('账号', { exact: true }).fill('doctor-fixture')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('button', { name: '打开 测试标准' }).click()
  await page.getByRole('button', { name: '编辑标准' }).click()
  await page.getByLabel('参考下界', { exact: true }).fill('3')
  await expect(page.getByRole('alert')).toContainText('参考区间下界不能大于上界')
  await expect(page.getByRole('button', { name: '保存标准' })).toBeDisabled()
  await page.getByLabel('参考下界', { exact: true }).fill('2')
  await page.getByLabel('参考上界', { exact: true }).fill('4')
  await page.getByRole('button', { name: '保存标准' }).click()
  await expect(page.getByRole('region', { name: '标准详情' })).toContainText('状态 待发布')
  await expect(page.getByRole('button', { name: '发布标准' })).toHaveCount(0)
  expect(writes).toBe(1)
})
