import { expect, test } from '@playwright/test'

test('history keeps old attachments and presents stale inputs for manual re-entry', async ({ page }) => {
  let version = 1
  let attempts = 0
  const profile = {
    id: '1', displayName: '测试医生', roles: ['DOCTOR'], version: 0, phoneMasked: null, avatarFileId: null, permissions: [],
  }
  const original = {
    chiefComplaint: '测试主诉', examination: '测试检查', diagnosis: '原医生诊断', treatment: '测试方案',
    medications: [], allergies: [], chronicConditions: [], followupAdvice: null, followupAt: null,
  }
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (path === '/staff/medical-records/10/revisions') {
      attempts++
      expect(route.request().postDataJSON()).toMatchObject({
        version: 1, reason: '测试修订', medicalRecord: { diagnosis: '未保存诊断' }, attachmentIds: ['98'],
      })
      version = 2
      await route.fulfill({ status: 409, json: { code: 'VERSION_CONFLICT', message: '病历已更新，请刷新后重试', data: null, traceId: 'history-fixture' } })
      return
    }
    if (path === '/files/98/download-ticket') {
      expect(route.request().postDataJSON()).toEqual({ businessType: 'MEDICAL_VERSION', businessId: '50' })
      await route.fulfill({ status: 403, json: { code: 'FORBIDDEN', message: '测试票据拒绝', data: null, traceId: 'history-fixture' } })
      return
    }
    const prior = { medicalRecord: original, attachmentIds: ['98'] }
    const current = { medicalRecord: { ...original, diagnosis: '另一个会话的诊断' }, attachmentIds: ['99'] }
    const header = { id: '10', appointmentId: '7', petId: '8', doctorId: '5', doctorName: profile.displayName,
      status: 'SUBMITTED', submittedAt: '2026-11-18T00:00:00Z', version, revisionNo: version }
    const first = { id: '50', revisionNo: 1, doctorName: header.doctorName, reason: '首次提交',
      createdAt: header.submittedAt, before: null, after: prior, changedFields: ['attachmentIds'] }
    const latest = { ...first, id: '51', revisionNo: 2, reason: '并发会话', before: prior, after: current, changedFields: ['diagnosis', 'attachmentIds'] }
    const data = path === '/auth/web/login' ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile
      : path === '/me/menus' ? []
      : path === '/staff/doctor-profile' ? { doctorId: '5' }
      : path === '/medical-records/10' ? { record: header, content: version === 1 ? prior : current }
      : path === '/medical-records/10/versions' ? { items: version === 1 ? [first] : [latest, first], page: 1, pageSize: 20, total: version }
      : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', message: '成功', data, traceId: 'history-fixture' } })
  })

  await page.goto('/doctor/medical-records?recordId=10')
  await page.getByLabel('账号', { exact: true }).fill('doctor-fixture')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByLabel('病历编号')).toHaveValue('10')
  await page.getByRole('button', { name: '修订病历', exact: true }).click()
  await page.getByLabel('诊断', { exact: true }).fill('未保存诊断')
  await page.getByLabel('修订原因').fill('测试修订')
  await page.getByRole('button', { name: '提交修订' }).click()
  await expect(page.getByRole('alert')).toContainText('病历已更新')
  await expect(page.getByLabel('诊断', { exact: true })).toHaveValue('未保存诊断')
  await page.getByRole('button', { name: '读取最新版并保留本次输入' }).click()
  await expect(page.getByRole('region', { name: '冲突前输入' })).toContainText('未保存诊断')
  await expect(page.getByLabel('诊断', { exact: true })).toHaveValue('另一个会话的诊断')
  await expect(page.getByRole('button', { name: '提交修订' })).toBeDisabled()
  await page.getByRole('button', { name: '第 1 版', exact: true }).click()
  await page.getByRole('button', { name: '下载本版附件 98', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('测试票据拒绝')
  expect(attempts).toBe(1)
})
