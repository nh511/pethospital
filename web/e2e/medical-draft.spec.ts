import { expect, test } from '@playwright/test'

test('clinical editor retains entries on failure and only completes on server success', async ({ page }) => {
  let saves = 0
  let completions = 0
  let completionKey: string | undefined
  let status = 'IN_CONSULTATION'
  const profile = {
    id: '1', displayName: '测试医生', roles: ['DOCTOR'], version: 0, phoneMasked: null, avatarFileId: null, permissions: [],
  }
  const summary = () => ({
    id: '14', appointmentNo: 'APT-DRAFT', doctorId: '1', doctorName: profile.displayName,
    petId: '4', petName: '测试宠物', status, version: 8, scheduledStartAt: '2035-01-01T01:00:00Z',
    scheduledEndAt: '2035-01-01T01:30:00Z', confirmDeadlineAt: '2034-12-31T01:00:00Z',
    createdAt: '2026-11-13T00:00:00Z', allowedActions: status === 'IN_CONSULTATION' ? ['COMPLETE'] : [],
  })
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (path === '/staff/appointments/14/medical-draft' && route.request().method() === 'PUT') {
      saves++
      const body = route.request().postDataJSON()
      expect(body).toMatchObject({ version: 0, medicalRecord: { diagnosis: '医生填写的测试诊断' }, attachmentIds: [] })
      await route.fulfill({ json: { code: 'OK', data: { draft: { version: 1 } }, traceId: 'draft-fixture' } })
      return
    }
    if (path === '/staff/appointments/14/complete') {
      completions++
      const body = route.request().postDataJSON()
      expect(body).toMatchObject({ version: 8, recordVersion: 1, medicalRecord: { diagnosis: '医生填写的测试诊断' } })
      const key = route.request().headers()['idempotency-key']
      expect(key).toMatch(/^[A-Za-z0-9-]{16,64}$/)
      completionKey ??= key
      expect(key).toBe(completionKey)
      if (completions === 1) {
        await route.fulfill({ status: 503, json: { code: 'SERVICE_UNAVAILABLE', message: '稍后重试', data: null, traceId: 'draft-fixture' } })
      } else {
        status = 'COMPLETED'
        await route.fulfill({ json: { code: 'OK', data: {
          appointment: { id: '14', version: 9, status, completedAt: '2026-11-18T07:00:00Z' },
          medicalRecordId: '914', revisionNo: 1,
        }, traceId: 'draft-fixture' } })
      }
      return
    }
    const data = path === '/auth/web/login' ? { accessToken: 'fixture-access', expiresIn: 300, sessionId: '1', user: profile }
      : path === '/me' ? profile
      : path === '/me/menus' ? []
      : path === '/staff/appointments' ? { items: [summary()], total: 1, page: 1, pageSize: 20 }
      : path === '/staff/appointments/14' ? { appointment: summary(), chiefComplaint: '主人自述测试内容', terminalReason: null }
      : path.endsWith('/medical-draft') ? { draft: null }
      : path.endsWith('/ai-session') ? { references: [], messages: {
        items: [{ id: '001', role: 'ASSISTANT', source: 'MODEL', processingStatus: 'COMPLETED', content: '测试 AI 参考内容' }],
        nextAfterSeq: 1, hasMore: false,
      } }
      : undefined
    expect(data).toBeDefined()
    await route.fulfill({ json: { code: 'OK', message: '成功', data, traceId: 'draft-fixture' } })
  })

  await page.goto('/doctor/appointments')
  await page.getByLabel('账号', { exact: true }).fill('doctor-fixture')
  await page.getByLabel('密码', { exact: true }).fill('fixture-only')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('button', { name: '查看 APT-DRAFT' }).click()
  const complete = page.getByRole('button', { name: '完成接诊', exact: true })
  await expect(complete).toBeDisabled()
  await expect(page.getByRole('region', { name: '用户自述' })).toContainText('主人自述测试内容')
  await page.getByRole('button', { name: '读取关联问诊参考' }).click()
  await expect(page.getByRole('region', { name: 'AI问诊参考' })).toContainText('测试 AI 参考内容')
  const diagnosis = page.getByLabel('诊断', { exact: true })
  await expect(diagnosis).toHaveValue('')
  await page.getByLabel('临床主诉').fill('医生录入的测试主诉')
  await page.getByLabel('检查结果').fill('医生录入的测试检查')
  await diagnosis.fill('医生填写的测试诊断')
  await page.getByLabel('治疗方案').fill('医生录入的测试方案')
  await page.getByRole('button', { name: '保存草稿', exact: true }).click()
  await expect(page.getByText('草稿已保存。', { exact: true })).toBeVisible()
  await complete.click()
  const confirm = page.getByRole('button', { name: '确认提交病历', exact: true })
  await confirm.click()
  await expect(page.getByRole('alert')).toContainText('稍后重试')
  await expect(diagnosis).toHaveValue('医生填写的测试诊断')
  await expect(page.getByRole('table')).toContainText('诊疗中')
  await confirm.click()
  await expect(page.getByRole('table')).toContainText('已完成')
  await expect(diagnosis).toHaveCount(0)
  expect(saves).toBe(1)
  expect(completions).toBe(2)
})
