import { expect, test } from '@playwright/test'

test('published knowledge classifications and approved text stay locked while an independent draft keeps the active pointer', async ({ page }) => {
  const profile = { id: '1', displayName: '管理员', roles: ['ADMIN'], version: 0, phoneMasked: null, avatarFileId: null, permissions: [] }
  const doc = { documentId: '61', title: '已发布文档', speciesCode: 'CAT', categoryCode: 'CARE', tags: ['已审核标签'],
    status: 'PUBLISHED', activeVersionId: '71', creatorUserId: '1', version: 4 }
  const approved = { knowledgeVersionId: '71', documentId: '61', versionNo: 1, sourceTitle: '已批准来源',
    sourceUrl: 'https://example.org/source', sourceFileId: null, reviewStatus: 'APPROVED', version: 2, publishedAt: '2026-11-18T08:00:00Z' }
  const draft = { ...approved, knowledgeVersionId: '72', versionNo: 2, reviewStatus: 'DRAFT', publishedAt: null, version: 0 }
  let created = false
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (path === '/staff/knowledge/documents/61/versions' && route.request().method() === 'POST') {
      expect(route.request().headers()['idempotency-key']).toBeTruthy()
      expect(route.request().postDataJSON().content).toBe('独立新草稿')
      created = true
      await route.fulfill({ status: 201, json: { code: 'OK', data: { documentId: '61', knowledgeVersionId: '72', versionNo: 2, version: 0 } } })
      return
    }
    const data = path === '/auth/web/login' ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile : path === '/me/menus' ? []
      : path === '/staff/knowledge/documents' ? { items: [doc], total: 1, page: 1, pageSize: 20 }
      : path === '/staff/knowledge/documents/61' ? doc
      : path === '/staff/knowledge/documents/61/versions' ? { items: created ? [draft, approved] : [approved], total: created ? 2 : 1, page: 1, pageSize: 20 }
      : path === '/staff/knowledge/versions/71' ? { metadata: approved, content: '<script>window.knowledgeRisk=true</script>' }
      : path === '/staff/knowledge/versions/72' ? { metadata: draft, content: '独立新草稿' } : undefined
    expect(data).toBeDefined()
    if (path === '/staff/knowledge/versions/71') await new Promise(resolve => setTimeout(resolve, 500))
    await route.fulfill({ json: { code: 'OK', data, traceId: 'knowledge-fixture' } })
  })
  await page.goto('/admin/knowledge/documents')
  await page.getByLabel('账号', { exact: true }).fill('fixture-admin')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('button', { name: '打开 已发布文档' }).click()
  await page.getByRole('button', { name: '编辑文档信息', exact: true }).click()
  for (const name of ['物种代码', '分类代码', '标签']) await expect(page.getByLabel(name, { exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '取消编辑', exact: true }).click()
  await page.getByRole('button', { name: '打开第 1 版' }).click()
  await expect(page.getByText('<script>window.knowledgeRisk=true</script>', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).knowledgeRisk)).toBeUndefined()
  await expect(page.getByRole('button', { name: '编辑正文草稿', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '确认审核决定', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '打开第 1 版' }).click()
  await expect(page.getByRole('button', { name: '新增正文版本', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '新增正文版本', exact: true }).click()
  await page.getByLabel('知识正文', { exact: true }).fill('独立新草稿')
  await page.getByRole('button', { name: '保存正文版本', exact: true }).click()
  await expect(page.getByText('正文版本已更新。', { exact: true })).toBeVisible()
  await expect(page.getByText('当前发布版本 ID 71', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '打开第 2 版' })).toBeVisible()
})
