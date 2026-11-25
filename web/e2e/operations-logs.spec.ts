import { expect, test } from '@playwright/test'

test('log reader validates its time range and renders whitelisted metadata without signed addresses or input context', async ({ page }) => {
  const profile = { id: '1', displayName: '运维读取', roles: ['ADMIN'], version: 0, phoneMasked: null, avatarFileId: null,
    permissions: ['audit:read', 'ai:call-logs:read'] }
  let queries = 0
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace('/api/v1', '')
    let data: unknown
    if (path === '/admin/ai/call-logs') {
      queries++
      expect(url.searchParams.get('includeContext')).toBe('false')
      data = { items: [{ id: '91', callKind: 'EMBEDDING', businessRef: 'knowledge-index:71', generationNo: 0, attemptNo: 1,
        provider: 'LOCAL_BGE', model: 'model-fixture', status: 'COMPLETED', promptTokens: 0, completionTokens: null, cachedTokens: 0, latencyMs: 0,
        inputSnapshot: { private: 'context-marker', url: 'https://example.org/?X-Amz-Signature=fixture' },
        createdAt: '2026-11-19T01:00:00Z', providerRequestId: 'hidden-provider-id' }], total: 21,
        page: Number(url.searchParams.get('page')), pageSize: 20 }
    } else data = path === '/auth/web/login' ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile : path === '/me/menus' ? [] : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', data, traceId: 'log-fixture' } })
  })
  await page.goto('/admin/ai/call-logs')
  await page.getByLabel('账号', { exact: true }).fill('fixture-ops')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('cell', { name: 'LOCAL_BGE · model-fixture', exact: true })).toBeVisible()
  const row = page.getByRole('row').filter({ hasText: 'knowledge-index:71' })
  await expect(row.getByRole('cell', { name: '0', exact: true })).toHaveCount(2)
  await expect(row.getByRole('cell', { name: '未知', exact: true })).toHaveCount(1)
  await expect(page.getByText(/context-marker|X-Amz-Signature|hidden-provider-id/)).toHaveCount(0)
  await expect(page.getByRole('button', { name: /删除日志|修改日志/ })).toHaveCount(0)
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await expect.poll(() => queries).toBe(2)
  await page.getByLabel('开始时间', { exact: true }).fill('2026-01-01T00:00')
  await expect(page.getByText('查询时间范围最多为 31 天', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '查询日志', exact: true })).toBeDisabled()
  expect(queries).toBe(2)
})

test('ordinary administrator has no log menu or direct log access', async ({ page }) => {
  const profile = { id: '1', displayName: '普通管理员', roles: ['ADMIN'], version: 0, phoneMasked: null, avatarFileId: null, permissions: [] }
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    expect(path).not.toMatch(/audit-logs|call-logs/)
    const data = path === '/auth/web/login' ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile : path === '/me/menus' ? [] : undefined
    await route.fulfill({ json: { code: 'OK', data, traceId: 'log-forbidden-fixture' } })
  })
  await page.goto('/admin/ai/call-logs')
  await page.getByLabel('账号', { exact: true }).fill('fixture-admin')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/forbidden$/)
  await expect(page.getByRole('link', { name: '模型调用元数据', exact: true })).toHaveCount(0)
})
