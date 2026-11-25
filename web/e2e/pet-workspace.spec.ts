import { expect, test } from '@playwright/test'

test('doctor pet access clears stale data after the server denies the appointment window', async ({ page }) => {
  let allowed = true
  const profile = {
    id: '1', displayName: '测试医生', roles: ['DOCTOR'], version: 0, phoneMasked: null, avatarFileId: null, permissions: [],
  }
  const pet = { id: '25', name: '测试宠物', speciesCode: 'CAT', breed: null, sex: 'UNKNOWN',
    birthDate: null, neutered: 'UNKNOWN', status: 'ACTIVE' }
  const paged = (items: unknown[], total = items.length) => ({ items, total, page: 1, pageSize: 20 })
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (!allowed && path.startsWith('/staff/pets/25')) {
      await route.fulfill({ status: 404, json: { code: 'PET_NOT_FOUND', message: '宠物不存在', data: null, traceId: 'pet-fixture' } })
      return
    }
    const data = path === '/auth/web/login' ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile
      : path === '/me/menus' ? []
      : path === '/staff/pets' ? paged(allowed ? [pet] : [])
      : path === '/staff/pets/25' ? { pet, clinicalSummary: {
        latestWeight: { weightKg: 4.5, observedAt: '2026-11-18T00:00:00Z', sourceType: 'HEALTH_LOG' }, submittedHistory: null,
      } }
      : path === '/staff/pets/25/health-logs' ? paged([{
        id: '3', observedAt: '2026-11-18T00:00:00Z', weightKg: 4.5, symptomNote: '主人记录测试症状',
      }], 21)
      : path === '/staff/pets/25/medical-records' ? paged([{
        id: '9', revisionNo: 1, doctorName: '署名医生', submittedAt: '2026-11-18T00:00:00Z',
      }])
      : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', message: '成功', data, traceId: 'pet-fixture' } })
  })
  await page.goto('/doctor/pets?petId=25')
  await page.getByLabel('账号', { exact: true }).fill('doctor-fixture')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('region', { name: '健康日志' })).toContainText('主人记录测试症状')
  await expect(page.getByRole('region', { name: '正式病历' })).toContainText('医生已提交')
  await expect(page.getByRole('link', { name: /署名医生/ })).toHaveAttribute('href', '/doctor/medical-records?recordId=9')
  allowed = false
  await page.getByRole('button', { name: '下一页日志' }).click()
  await expect(page.getByRole('status')).toContainText('当前无法查看该宠物档案')
  await expect(page.getByText('暂无可查看的宠物。')).toBeVisible()
  await expect(page.getByRole('region', { name: '宠物基础资料' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '健康日志' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '正式病历' })).toHaveCount(0)
})
