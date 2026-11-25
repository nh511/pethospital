import { expect, test } from '@playwright/test'
import { embeddingProfile } from '../src/api/knowledge-index'

test('failed index retries a new job, RUNNING full counts stay unpublished, READY permits publish and preview explains no candidates', async ({ page }) => {
  const profile = { id: '1', displayName: '管理员', roles: ['ADMIN'], version: 0, phoneMasked: null, avatarFileId: null, permissions: [] }
  const doc = { documentId: '61', title: '索引夹具', status: 'DRAFT', activeVersionId: null as string | null, version: 4 }
  const version = { knowledgeVersionId: '71', documentId: '61', versionNo: 1, reviewStatus: 'APPROVED', version: 2 }
  const base = { knowledgeVersionId: '71', embeddingProfile, expectedChunks: 2, attemptNo: 1, errorCode: null }
  let polls = 0
  let publications = 0
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    const body = route.request().method() === 'POST' ? route.request().postDataJSON() : undefined
    let data: unknown
    if (path === '/staff/knowledge/versions/71/index-jobs') {
      expect(body).toEqual({ version: 2, embeddingProfile })
      data = { jobId: '92' }
    } else if (path === '/staff/knowledge/documents/61/publish') {
      expect(body).toEqual({ knowledgeVersionId: '71', version: 4 })
      publications++
      doc.status = 'PUBLISHED'; doc.activeVersionId = '71'; doc.version++
      data = doc
    } else if (path === '/staff/knowledge/search-preview') {
      expect(body).toEqual({ query: '不存在的知识', speciesCode: 'CAT', topK: 5 })
      data = { status: 'INSUFFICIENT', message: '资料不足', candidates: [] }
    } else data = ['/auth/web/login', '/auth/refresh'].includes(path) ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile : path === '/me/menus' ? []
      : path === '/staff/knowledge/documents' ? { items: [doc], total: 1, page: 1, pageSize: 20 }
      : path === '/staff/knowledge/documents/61' ? doc
      : path === '/staff/knowledge/documents/61/versions' ? { items: [version], total: 1, page: 1, pageSize: 20 }
      : path === '/staff/knowledge/versions/71' ? { metadata: version, content: '合成正文' }
      : path === '/staff/knowledge/index-jobs/91' ? { ...base, jobId: '91', status: 'FAILED', indexedChunks: 1, errorCode: 'FIXTURE_BATCH_FAILED' }
      : path === '/staff/knowledge/index-jobs/92' ? { ...base, jobId: '92', status: ++polls > 1 ? 'READY' : 'RUNNING', indexedChunks: 2, attemptNo: 2 } : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', data, traceId: 'knowledge-index-fixture' } })
  })
  await page.goto('/admin/knowledge/index?jobId=91')
  await page.getByLabel('账号', { exact: true }).fill('fixture-admin')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: '索引失败', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '发布所选版本', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: '创建重试任务', exact: true }).click()
  await expect(page.getByRole('heading', { name: '正在索引', exact: true })).toBeVisible()
  await expect(page.getByText('已索引 2 / 2 个片段', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '发布所选版本', exact: true })).toBeDisabled()
  await expect(page.getByRole('heading', { name: '索引就绪', exact: true })).toBeVisible()
  await expect(page.getByText('发布状态 未发布', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '发布所选版本', exact: true }).click()
  await page.getByRole('button', { name: '确认发布', exact: true }).click()
  await expect(page.getByText('知识版本已发布。', { exact: true })).toBeVisible()
  expect(publications).toBe(1)
  await page.getByLabel('检索问题', { exact: true }).fill('不存在的知识')
  await page.getByRole('button', { name: '运行知识检索', exact: true }).click()
  await expect(page.getByText('资料不足，暂无可用知识片段。', { exact: true })).toBeVisible()
  await page.context().addCookies([{ name: '__Host-pet_csrf', value: 'a'.repeat(43), url: 'https://127.0.0.1/', secure: true }])
  await page.reload()
  await expect(page.getByRole('heading', { name: '索引就绪', exact: true })).toBeVisible()
  await expect(page.getByText('当前发布版本 ID 71', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '发布所选版本', exact: true })).toBeDisabled()
})
