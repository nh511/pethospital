import { expect, test } from '@playwright/test'

test('approved conditions are read-only and dry preview labels negated and unknown evidence with revision', async ({ page }) => {
  const profile = { id: '1', displayName: '管理员', roles: ['ADMIN'], version: 0, phoneMasked: null, avatarFileId: null, permissions: [] }
  const rule = { ruleId: '21', ruleCode: 'PREVIEW_EXAMPLE', revisionNo: 2, speciesCode: 'CAT', title: '已批准示例',
    predicate: { schemaVersion: '1', applicableSpecies: ['CAT'],
      expression: { fact: 'SYMPTOM', code: 'SEIZURE', operator: 'IS_PRESENT' } },
    riskLevel: 'UNKNOWN', fixedAdvice: '界面验收夹具', sourceUrl: 'https://example.org/test', reviewStatus: 'APPROVED',
    enabled: true, version: 3 }
  let previewCalls = 0
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (path === '/staff/triage-rules/test') {
      previewCalls++
      const negated = route.request().postDataJSON().content === '否定样例'
      await route.fulfill({ json: { code: 'OK', data: { speciesCode: 'CAT', evaluatedCount: 1, matchedCount: 0, results: [{
        ruleId: '21', ruleCode: rule.ruleCode, revisionNo: 2, riskLevel: 'UNKNOWN', fixedAdvice: '联调',
        outcome: negated ? 'NOT_MATCHED' : 'UNKNOWN', truth: negated ? 'FALSE' : 'UNKNOWN', coverageLimited: false,
        evidence: [{ fact: 'SYMPTOM', code: 'SEIZURE', operator: 'IS_PRESENT',
          observedState: negated ? 'ABSENT' : 'MISSING', result: negated ? 'FALSE' : 'UNKNOWN', excerpt: '' }],
      }] } } })
      return
    }
    const data = path === '/auth/web/login' ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile : path === '/me/menus' ? []
      : path === '/staff/triage-rules' ? { items: [rule], total: 1, page: 1, pageSize: 20 }
      : path === '/staff/triage-rules/21' ? rule : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', message: '成功', data, traceId: 'triage-fixture' } })
  })
  await page.goto('/admin/triage-rules')
  await page.getByLabel('账号', { exact: true }).fill('admin-fixture')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('button', { name: '打开 已批准示例' }).click()
  await expect(page.getByLabel('条件代码', { exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '编辑草稿', exact: true })).toHaveCount(0)
  const preview = page.getByRole('region', { name: '规则预览' })
  await preview.getByLabel('样例描述').fill('否定样例')
  await preview.getByRole('button', { name: '运行预览' }).click()
  await expect(preview.getByRole('heading', { name: 'PREVIEW_EXAMPLE · 修订 2' })).toBeVisible()
  await expect(preview.getByText('未命中（FALSE）')).toBeVisible()
  await expect(preview.getByText(/明确否定.*ABSENT/)).toBeVisible()
  await preview.getByLabel('样例描述').fill('未知样例')
  await preview.getByRole('button', { name: '运行预览' }).click()
  await expect(preview.getByText('未知（UNKNOWN）')).toBeVisible()
  await expect(preview.getByText(/未观察到.*MISSING/)).toBeVisible()
  expect(previewCalls).toBe(2)
})
