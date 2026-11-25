import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'

const password = process.env.M1402_FIXTURE_PASSWORD
assert.ok(password, 'M1402_FIXTURE_PASSWORD is required')
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:4173' })
  const page = await context.newPage()
  await page.goto('/admin/accounts')
  await page.waitForURL('**/login?**')

  async function login(username) {
    await page.getByLabel('账号', { exact: true }).fill(username)
    await page.getByLabel('密码', { exact: true }).fill(password)
    const response = page.waitForResponse(value => value.url().endsWith('/api/v1/auth/web/login'))
    await page.getByRole('button', { name: '登录', exact: true }).click()
    return response
  }

  assert.equal((await login('m1402_user')).status(), 403)
  await page.getByRole('alert').waitFor()
  assert.equal((await login('m1402_staff')).status(), 200)
  await page.waitForURL('**/admin/accounts')
  await page.getByRole('heading', { name: '账号工作区', exact: true }).waitFor()
  const cookies = await context.cookies()
  const refreshCookie = cookies.find(cookie => cookie.name === '__Host-pet_refresh')
  assert.ok(refreshCookie?.httpOnly && refreshCookie.secure && refreshCookie.sameSite === 'Strict')
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), [])

  const refresh = page.waitForResponse(value => value.url().endsWith('/api/v1/auth/refresh'))
  await page.reload()
  assert.equal((await refresh).status(), 200)
  await page.getByRole('heading', { name: '账号工作区', exact: true }).waitFor()
  await page.getByRole('link', { name: '医生工作台', exact: true }).click()
  await page.getByRole('heading', { name: '医生工作台', exact: true }).waitFor()
  await page.goto('/doctor/unassigned')
  await page.getByRole('heading', { name: '无权访问', exact: true }).waitFor()
  await page.getByRole('link', { name: '返回工作台' }).click()
  await page.getByRole('heading', { name: '医生工作台', exact: true }).waitFor()
  if (process.env.M1403_VERIFY_ACCOUNTS === 'true') {
    await page.getByRole('link', { name: '管理员工作台', exact: true }).click()
    await page.getByRole('link', { name: '账号管理', exact: true }).click()
    await page.getByRole('button', { name: '查看 Ordinary fixture', exact: true }).click()
    await page.getByRole('button', { name: '停用', exact: true }).click()
    await page.getByLabel('原因').fill('Fixture pending appointment')
    await page.getByRole('button', { name: '确认停用' }).click()
    await page.getByText('未处理预约 1 笔', { exact: false }).waitFor()
    await page.getByRole('button', { name: '取消', exact: true }).click()
    await page.getByRole('button', { name: '开通账号', exact: true }).click()
    await page.getByLabel('账号', { exact: true }).fill('m1403_new_doctor')
    await page.getByLabel('姓名', { exact: true }).fill('测试新医生')
    await page.getByLabel('联系电话（可选）', { exact: true }).fill('13800138000')
    await page.getByLabel('初始密码', { exact: true }).fill(password)
    await page.getByRole('button', { name: '确认开通账号', exact: true }).click()
    await page.getByRole('heading', { name: '测试新医生', exact: true }).waitFor()
    const text = await page.getByRole('table', { name: '医院账号' }).innerText()
    assert.ok(text.includes('138****8000') && !text.includes('13800138000') && !text.includes(password))
    await page.getByRole('button', { name: '纠正资料', exact: true }).click()
    await page.getByLabel('姓名', { exact: true }).fill('测试更正医生')
    await page.getByRole('button', { name: '确认纠正资料', exact: true }).click()
    await page.getByRole('heading', { name: '测试更正医生', exact: true }).waitFor()
    for (const [action, requiresReason, request] of [
      ['停用', true, 'disable'], ['启用', false, 'enable'], ['重置密码', true, 'reset-password'],
    ]) {
      await page.getByRole('button', { name: action, exact: true }).click()
      if (requiresReason) await page.getByLabel('原因').fill('Fixture lifecycle')
      if (action === '重置密码') await page.getByLabel('临时密码').fill(password + '-reset')
      const lifecycle = page.waitForResponse(value => value.url().endsWith('/' + request))
      await page.getByRole('button', { name: '确认' + action, exact: true }).click()
      assert.equal((await lifecycle).status(), 200)
      await page.getByRole('button', { name: '确认' + action, exact: true }).waitFor({ state: 'hidden' })
    }
    console.log('M1403 live browser: account list, masking, conflict, create, edit and lifecycle passed')
  }
  if (process.env.M1404_VERIFY_RBAC === 'true') {
    await page.getByRole('link', { name: '管理员工作台', exact: true }).click()
    await page.getByRole('link', { name: '角色与菜单', exact: true }).click()
    await page.getByRole('combobox', { name: '角色列表', exact: true }).selectOption('-1103')
    await page.getByRole('button', { name: '保存角色权限', exact: true }).waitFor()
    await page.getByRole('combobox', { name: '菜单节点', exact: true }).selectOption('140206')
    await page.getByRole('combobox', { name: '上级菜单', exact: true }).selectOption('140210')
    const cycle = page.waitForResponse(value => value.url().endsWith('/admin/menus/140206') && value.request().method() === 'PATCH')
    await page.getByRole('button', { name: '保存菜单', exact: true }).click()
    assert.equal((await cycle).status(), 400)
    await page.getByRole('alert').getByText('菜单父子关系不能形成循环', { exact: false }).waitFor()

    await page.getByLabel('用户编号', { exact: true }).fill('140202')
    await page.getByRole('button', { name: '读取用户角色', exact: true }).click()
    await page.getByRole('checkbox', { name: '管理员', exact: true }).uncheck()
    const protectedRole = page.waitForResponse(value => value.url().endsWith('/admin/users/140202/roles') && value.request().method() === 'PUT')
    await page.getByRole('button', { name: '保存用户角色', exact: true }).click()
    assert.equal((await protectedRole).status(), 409)
    await page.getByRole('alert').getByText('不能移除最后一个有效管理员', { exact: false }).waitFor()

    const other = await browser.newContext({ baseURL: 'http://127.0.0.1:4173' })
    try {
      const loginResult = await other.request.post('/api/v1/auth/web/login', {
        data: { username: 'm1402_staff', password },
      })
      assert.equal(loginResult.status(), 200)
      const { data } = await loginResult.json()
      const updated = await other.request.patch('/api/v1/admin/roles/-1103', {
        headers: { Authorization: 'Bearer ' + data.accessToken },
        data: { name: '已更新管理员', version: 0 },
      })
      assert.equal(updated.status(), 200)
    } finally {
      await other.close()
    }
    await page.getByLabel('角色名称', { exact: true }).fill('未保存角色名')
    const stale = page.waitForResponse(value => value.url().endsWith('/admin/roles/-1103') && value.request().method() === 'PATCH')
    await page.getByRole('button', { name: '保存角色', exact: true }).click()
    assert.equal((await stale).status(), 409)
    await page.getByRole('button', { name: '重新读取服务器版本', exact: true }).click()
    await page.getByRole('option', { name: '已更新管理员（ADMIN）', exact: true }).waitFor({ state: 'attached' })
    assert.equal(await page.getByLabel('角色名称', { exact: true }).inputValue(), '已更新管理员')
    console.log('M1404 live browser: role menu and assignment reads, cycle, last admin and version conflict passed')
  }
  if (process.env.M1405_VERIFY_SCHEDULE === 'true') {
    await page.getByRole('link', { name: '个人资料与排班', exact: true }).click()
    await page.getByLabel('介绍', { exact: true }).fill('测试本人介绍')
    assert.equal(await page.getByRole('combobox').count(), 0)
    const profile = page.waitForResponse(value => value.url().endsWith('/staff/doctor-profile') && value.request().method() === 'PATCH')
    await page.getByRole('button', { name: '保存资料', exact: true }).click()
    assert.equal((await profile).status(), 200)
    await page.getByLabel('排班日期（北京时间）', { exact: true }).fill('2035-01-01')
    await page.getByRole('button', { name: '查询时段', exact: true }).click()
    const table = page.getByRole('table', { name: '排班时段', exact: true })
    const full = table.getByRole('row').filter({ hasText: '已满额' })
    await full.waitFor()
    const displayed = (await full.getByRole('cell').first().innerText()).split('–')
    await page.getByLabel('开始', { exact: true }).fill(displayed[0])
    await page.getByLabel('结束', { exact: true }).fill(displayed[1])
    const overlap = page.waitForResponse(value => value.url().endsWith('/staff/slots') && value.request().method() === 'POST')
    await page.getByRole('button', { name: '新建时段', exact: true }).click()
    const overlapResult = await overlap
    assert.equal(overlapResult.status(), 409, (await overlapResult.json()).code)
    await page.getByRole('alert').getByText('该医生已有重叠时段', { exact: false }).waitFor()
    await table.getByRole('button', { name: '调整时段' }).click()
    await page.getByLabel('关闭原因', { exact: true }).fill('Fixture close')
    await page.getByRole('button', { name: '关闭时段', exact: true }).click()
    await table.getByText('已关闭', { exact: true }).waitFor()
    await table.getByText('1 / 1', { exact: true }).waitFor()
    await table.getByRole('button', { name: '调整时段' }).click()
    await page.getByLabel('新容量', { exact: true }).fill('2')
    await page.getByRole('button', { name: '保存容量', exact: true }).click()
    await table.getByText('1 / 2', { exact: true }).waitFor()
    await table.getByRole('button', { name: '调整时段' }).click()
    await page.getByRole('button', { name: '开放时段', exact: true }).click()
    await table.getByText('开放', { exact: true }).waitFor()
    await page.getByLabel('开始', { exact: true }).fill('21:00')
    await page.getByLabel('结束', { exact: true }).fill('21:30')
    await page.getByRole('button', { name: '新建时段', exact: true }).click()
    await table.getByText('21:00–21:30', { exact: true }).waitFor()
    await page.getByRole('link', { name: '管理员工作台', exact: true }).click()
    await page.getByRole('link', { name: '医生资料与排班', exact: true }).click()
    await page.getByLabel('医生姓名', { exact: true }).fill('医生资料联调')
    await page.getByLabel('资质文件', { exact: true }).setInputFiles({
      name: 'qualification.png', mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWfcAAAAASUVORK5CYII=', 'base64'),
    })
    const upload = page.waitForResponse(value => value.url().endsWith('/api/v1/files') && value.request().method() === 'POST')
    const save = page.waitForResponse(value => value.url().endsWith('/admin/doctors/140301') && value.request().method() === 'PATCH')
    await page.getByRole('button', { name: '保存资料', exact: true }).click()
    assert.equal((await upload).status(), 201)
    assert.equal((await save).status(), 200)
    const download = page.waitForResponse(value => value.url().endsWith('/download-ticket'))
    await page.getByRole('button', { name: '下载资质', exact: true }).click()
    const ticket = await download
    assert.equal(ticket.status(), 200)
    const { data } = await ticket.json()
    const object = await context.request.get(data.url)
    assert.equal(object.status(), 200)
    assert.ok((await object.body()).subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    console.log('M1405 live browser: self profile, overlap, slot mutations, preserved occupancy and private qualification passed')
  }
  if (process.env.M1406_VERIFY_APPOINTMENTS === 'true') {
    await page.getByRole('link', { name: '预约工作台', exact: true }).click()
    await page.getByRole('table', { name: '全院预约', exact: true }).waitFor()
    await page.getByRole('button', { name: '查看 APT-M1403-140304', exact: true }).click()
    assert.equal(await page.getByRole('button', { name: '确认预约', exact: true }).count(), 0)
    const doctor = await browser.newContext({ baseURL: 'http://127.0.0.1:4173' })
    try {
      const doctorPage = await doctor.newPage()
      await doctorPage.goto('/doctor/appointments')
      await doctorPage.getByLabel('账号', { exact: true }).fill('m1406_doctor')
      await doctorPage.getByLabel('密码', { exact: true }).fill(password)
      await doctorPage.getByRole('button', { name: '登录', exact: true }).click()
      const table = doctorPage.getByRole('table', { name: '本人预约', exact: true })
      await table.getByText('APT-M1403-140304', { exact: true }).waitFor()
      assert.equal(await table.getByText('APT-M1406-OTHER', { exact: true }).count(), 0)
      await doctorPage.getByRole('button', { name: '查看 APT-M1403-140304', exact: true }).click()
      await doctorPage.getByRole('button', { name: '确认预约', exact: true }).click()
      const confirmed = doctorPage.waitForResponse(value => value.url().endsWith('/140304/confirm'))
      await doctorPage.getByRole('button', { name: '确认提交', exact: true }).click()
      assert.equal((await confirmed).status(), 200)
      await table.getByText('已确认', { exact: true }).waitFor()
      await doctorPage.getByRole('button', { name: '取消预约', exact: true }).click()
      await doctorPage.getByLabel('原因', { exact: true }).fill('Fixture cancellation')
      const cancelled = doctorPage.waitForResponse(value => value.url().endsWith('/140304/cancel'))
      await doctorPage.getByRole('button', { name: '确认提交', exact: true }).click()
      assert.equal((await cancelled).status(), 200)
      await table.getByText('已取消', { exact: true }).waitFor()
    } finally {
      await doctor.close()
    }
    await page.getByRole('link', { name: '工作台首页', exact: true }).click()
    console.log('M1406 live browser: administrator scope, own doctor scope, confirmation and cancellation passed')
  }
  if (process.env.M1407_VERIFY_CHANGES === 'true') {
    const doctor = await browser.newContext({ baseURL: 'http://127.0.0.1:4173' })
    try {
      const doctorPage = await doctor.newPage()
      await doctorPage.goto('/doctor/appointments')
      await doctorPage.getByLabel('账号', { exact: true }).fill('m1406_doctor')
      await doctorPage.getByLabel('密码', { exact: true }).fill(password)
      await doctorPage.getByRole('button', { name: '登录', exact: true }).click()
      await doctorPage.getByRole('button', { name: '查看 APT-M1403-140304', exact: true }).click()
      const details = doctorPage.getByRole('region', { name: 'APT-M1403-140304', exact: true })
      const original = await details.locator('dl dd').nth(3).innerText()
      await doctorPage.getByRole('button', { name: '查看改期历史', exact: true }).click()
      await doctorPage.getByRole('button', { name: '接受改期', exact: true }).click()
      const full = doctorPage.waitForResponse(value => value.url().endsWith('/140709/accept'))
      await doctorPage.getByRole('button', { name: '确认接受改期', exact: true }).click()
      const fullResult = await full
      assert.equal(fullResult.status(), 409)
      assert.equal((await fullResult.json()).code, 'SLOT_FULL')
      await doctorPage.getByRole('alert').getByText('目标时段已满').waitFor()
      assert.equal(await details.locator('dl dd').nth(3).innerText(), original)

      const admin = await browser.newContext({ baseURL: 'http://127.0.0.1:4173' })
      try {
        const loginResult = await admin.request.post('/api/v1/auth/web/login', {
          data: { username: 'm1402_staff', password },
        })
        assert.equal(loginResult.status(), 200)
        const { data } = await loginResult.json()
        const capacity = await admin.request.patch('/api/v1/staff/slots/140701', {
          headers: { Authorization: 'Bearer ' + data.accessToken }, data: { capacity: 2, version: 0 },
        })
        assert.equal(capacity.status(), 200)
      } finally {
        await admin.close()
      }
      const accepted = doctorPage.waitForResponse(value => value.url().endsWith('/140709/accept'))
      await doctorPage.getByRole('button', { name: '确认接受改期', exact: true }).click()
      const acceptedResult = await accepted
      assert.equal(acceptedResult.status(), 200)
      assert.equal((await acceptedResult.json()).data.newSlotId, '140701')
      await details.locator('dl dd').nth(3).getByText('19:00', { exact: false }).waitFor()
      assert.equal(await details.locator('dl dd').first().innerText(), '待确认')
      await doctorPage.getByRole('button', { name: '申请改期', exact: true }).click()
      await doctorPage.getByLabel('新就诊日期（北京时间）', { exact: true }).fill('2035-01-01')
      await doctorPage.getByRole('button', { name: '查询新时段', exact: true }).click()
      await doctorPage.getByRole('combobox', { name: '新时段', exact: true }).selectOption('140702')
      await doctorPage.getByLabel('改期原因', { exact: true }).fill('Fixture request')
      await doctorPage.getByRole('button', { name: '提交改期申请', exact: true }).click()
      await doctorPage.getByRole('button', { name: '撤回申请', exact: true }).click()
      assert.equal(await doctorPage.getByRole('button', { name: '接受改期', exact: true }).count(), 0)
      await doctorPage.getByRole('button', { name: '确认撤回申请', exact: true }).click()
      await doctorPage.getByText('已撤回', { exact: true }).waitFor()
      await doctorPage.getByText('已过期', { exact: true }).waitFor()
      console.log('M1407 live browser: full target rollback, successful acceptance, doctor proposal, withdrawal and expiry passed')
    } finally {
      await doctor.close()
    }
  }
  if (process.env.M1408_VERIFY_MEDICAL === 'true') {
    const doctor = await browser.newContext({ baseURL: 'http://127.0.0.1:4173' })
    try {
      const doctorPage = await doctor.newPage()
      await doctorPage.goto('/doctor/appointments')
      await doctorPage.getByLabel('账号', { exact: true }).fill('m1406_doctor')
      await doctorPage.getByLabel('密码', { exact: true }).fill(password)
      await doctorPage.getByRole('button', { name: '登录', exact: true }).click()
      const show = () => doctorPage.getByRole('button', { name: '查看 APT-M1403-140304', exact: true }).click()
      await show()
      await doctorPage.getByRole('heading', { name: '诊疗病历', exact: true }).waitFor()
      const finish = doctorPage.getByRole('button', { name: '完成接诊', exact: true })
      assert.equal(await finish.isEnabled(), false)
      await doctorPage.getByLabel('临床主诉', { exact: true }).fill('测试临床主诉')
      await doctorPage.getByLabel('检查结果', { exact: true }).fill('测试检查结果')
      await doctorPage.getByLabel('诊断', { exact: true }).fill('医生填写的测试诊断')
      await doctorPage.getByLabel('治疗方案', { exact: true }).fill('测试治疗方案')
      await doctorPage.getByRole('button', { name: '添加药物', exact: true }).click()
      for (const [field, value] of [['药名', '测试药名'], ['剂量', '测试剂量'], ['频次', '测试频次'], ['疗程', '测试疗程']]) {
        await doctorPage.getByLabel(field, { exact: true }).fill(value)
      }
      const image = await doctorPage.evaluate(() => {
        const canvas = document.createElement('canvas')
        canvas.width = 2
        canvas.height = 2
        return canvas.toDataURL('image/png').split(',')[1]
      })
      await doctorPage.getByLabel('选择附件', { exact: true }).setInputFiles({
        name: 'medical-fixture.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64'),
      })
      const uploaded = doctorPage.waitForResponse(value => value.url().endsWith('/api/v1/files') && value.request().method() === 'POST')
      await doctorPage.getByRole('button', { name: '上传附件', exact: true }).click()
      const file = await uploaded
      assert.equal(file.status(), 201)
      const attachmentId = (await file.json()).data.id
      await doctorPage.getByText('medical-fixture.png', { exact: true }).waitFor()
      await doctorPage.getByRole('button', { name: '保存草稿', exact: true }).click()
      await doctorPage.getByText('草稿已保存。', { exact: true }).waitFor()
      await doctorPage.reload()
      await show()
      await doctorPage.getByText('附件 ' + attachmentId, { exact: true }).waitFor()
      assert.equal(await doctorPage.getByLabel('诊断', { exact: true }).inputValue(), '医生填写的测试诊断')
      await finish.click()
      const completed = doctorPage.waitForResponse(value => value.url().endsWith('/140304/complete'))
      await doctorPage.getByRole('button', { name: '确认提交病历', exact: true }).click()
      const result = await completed
      assert.equal(result.status(), 200)
      const completion = (await result.json()).data
      assert.equal(completion.appointment.status, 'COMPLETED')
      await doctorPage.getByRole('table', { name: '本人预约', exact: true }).getByText('已完成', { exact: true }).waitFor()
      assert.equal(await finish.count(), 0)
      console.log('M1408 live browser: upload, draft reload and atomic completion passed')
      if (process.env.M1409_VERIFY_HISTORY === 'true') {
        await doctorPage.getByRole('link', { name: '查看正式病历', exact: true }).click()
        await doctorPage.getByRole('heading', { name: '病历 ' + completion.medicalRecordId, exact: true }).waitFor()
        await doctorPage.getByRole('button', { name: '修订病历', exact: true }).click()
        await doctorPage.getByLabel('修订原因', { exact: true }).fill('Fixture medical correction')
        await doctorPage.getByLabel('诊断', { exact: true }).fill('医生修订的测试诊断')
        await doctorPage.getByRole('button', { name: '移除附件 ' + attachmentId, exact: true }).click()
        await doctorPage.getByLabel('修订附件', { exact: true }).setInputFiles({
          name: 'medical-revision-fixture.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64'),
        })
        const uploadedRevision = doctorPage.waitForResponse(value => value.url().endsWith('/api/v1/files') && value.request().method() === 'POST')
        await doctorPage.getByRole('button', { name: '上传修订附件', exact: true }).click()
        const revisionFile = await uploadedRevision
        assert.equal(revisionFile.status(), 201)
        const revisionFileId = (await revisionFile.json()).data.id
        assert.notEqual(revisionFileId, attachmentId)
        await doctorPage.getByRole('button', { name: '移除附件 ' + revisionFileId, exact: true }).waitFor()
        const revised = doctorPage.waitForResponse(value => value.url().endsWith('/revisions'))
        await doctorPage.getByRole('button', { name: '提交修订', exact: true }).click()
        assert.equal((await revised).status(), 200)
        await doctorPage.getByText('修订已提交。', { exact: true }).waitFor()
        await doctorPage.getByRole('button', { name: '下载本版附件 ' + revisionFileId, exact: true }).waitFor()
        await doctorPage.getByRole('button', { name: '第 1 版', exact: true }).click()
        const ticket = doctorPage.waitForResponse(value => value.url().endsWith('/' + attachmentId + '/download-ticket'))
        await doctorPage.getByRole('button', { name: '下载本版附件 ' + attachmentId, exact: true }).click()
        const ticketResult = await ticket
        assert.equal(ticketResult.status(), 200)
        const object = await doctor.request.get((await ticketResult.json()).data.url)
        assert.equal(object.status(), 200)
        assert.ok((await object.body()).subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
        await page.goto('/admin/medical-records?recordId=' + completion.medicalRecordId)
        await page.getByRole('heading', { name: '病历 ' + completion.medicalRecordId, exact: true }).waitFor()
        assert.equal(await page.getByRole('button', { name: '修订病历', exact: true }).count(), 0)
        await page.getByRole('region', { name: '当前正式病历', exact: true }).getByText('医生修订的测试诊断', { exact: true }).waitFor()
        console.log('M1409 live browser: authored revision, old-version attachment and administrator read-only passed')
      }
    } finally {
      await doctor.close()
    }
  }
  if (process.env.M1410_VERIFY_PETS === 'true') {
    const doctor = await browser.newContext({ baseURL: 'http://127.0.0.1:4173' })
    try {
      const doctorPage = await doctor.newPage()
      await doctorPage.goto('/doctor/appointments')
      await doctorPage.getByLabel('账号', { exact: true }).fill('m1406_doctor')
      await doctorPage.getByLabel('密码', { exact: true }).fill(password)
      await doctorPage.getByRole('button', { name: '登录', exact: true }).click()
      const show = () => doctorPage.getByRole('button', { name: '查看 APT-M1403-140304', exact: true }).click()
      await show()
      await doctorPage.getByRole('heading', { name: 'APT-M1403-140304', exact: true }).waitFor()
      assert.equal(await doctorPage.getByRole('link', { name: '查看宠物档案', exact: true }).count(), 0)
      await doctorPage.goto('/doctor/pets?petId=140302')
      await doctorPage.getByText('当前无法查看该宠物档案。', { exact: false }).waitFor()
      await doctorPage.goto('/doctor/pets?petId=141001')
      await doctorPage.getByText('当前无法查看该宠物档案。', { exact: false }).waitFor()
      await doctorPage.goto('/doctor/appointments')
      await show()
      await doctorPage.getByRole('button', { name: '确认预约', exact: true }).click()
      await doctorPage.getByRole('button', { name: '确认提交', exact: true }).click()
      await doctorPage.getByRole('link', { name: '查看宠物档案', exact: true }).click()
      await doctorPage.getByRole('region', { name: '健康日志', exact: true }).getByText('Fixture owner observation').waitFor()
      await doctorPage.getByRole('region', { name: '正式病历', exact: true }).getByRole('link').waitFor()
    } finally {
      await doctor.close()
    }
    await page.getByRole('link', { name: '管理员工作台', exact: true }).click()
    await page.getByRole('link', { name: '宠物档案', exact: true }).click()
    await page.getByRole('button', { name: '查看 Fixture pet', exact: true }).click()
    await page.getByRole('button', { name: '纠正基础资料', exact: true }).click()
    await page.getByLabel('名称', { exact: true }).fill('Fixture renamed pet')
    await page.getByLabel('纠正原因', { exact: true }).fill('Fixture correction reason')
    const corrected = page.waitForResponse(value => value.url().endsWith('/admin/pets/140302') && value.request().method() === 'PATCH')
    await page.getByRole('button', { name: '保存纠正', exact: true }).click()
    assert.equal((await corrected).status(), 200)
    await page.getByRole('heading', { name: 'Fixture renamed pet', exact: true }).waitFor()
    await page.getByRole('button', { name: '审计查询健康日志', exact: true }).click()
    await page.getByRole('region', { name: '健康日志', exact: true }).getByText('Fixture owner observation').waitFor()
    assert.equal(await page.getByRole('region', { name: '正式病历', exact: true }).count(), 0)
    console.log('M1410 live browser: pending and expired scope, approved care, owner log and audited correction passed')
  }
  if (process.env.M1411_VERIFY_AUDIT === 'true') {
    const doctor = await browser.newContext({ baseURL: 'http://127.0.0.1:4173' })
    try {
      const doctorPage = await doctor.newPage()
      await doctorPage.goto('/doctor/appointments')
      await doctorPage.getByLabel('账号', { exact: true }).fill('m1406_doctor')
      await doctorPage.getByLabel('密码', { exact: true }).fill(password)
      await doctorPage.getByRole('button', { name: '登录', exact: true }).click()
      await doctorPage.getByRole('button', { name: '查看 APT-M1411-UNLINKED', exact: true }).click()
      await doctorPage.getByRole('button', { name: '读取关联问诊记录', exact: true }).click()
      await doctorPage.getByText('当前预约无可读取的关联问诊记录。', { exact: true }).waitFor()
      await doctorPage.getByRole('button', { name: '查看 APT-M1403-140304', exact: true }).click()
      await doctorPage.getByRole('heading', { name: 'APT-M1403-140304', exact: true }).waitFor()
      const linked = doctorPage.waitForResponse(value => value.url().includes('/140304/ai-session?'))
      await doctorPage.getByRole('button', { name: '读取关联问诊记录', exact: true }).click()
      const linkedResult = await linked
      assert.equal(linkedResult.status(), 200)
      assert.equal((await linkedResult.json()).data.references.length, 1)
      await doctorPage.getByText('AI 生成可能有误，请以线下诊断为主。', { exact: true }).waitFor()
      await doctorPage.getByText('历史引用 · Fixture original title', { exact: true }).click()
      await doctorPage.getByText('Fixture offline snapshot', { exact: true }).waitFor()
    } finally {
      await doctor.close()
    }
    await page.getByRole('link', { name: '管理员工作台', exact: true }).click()
    await page.getByRole('link', { name: 'AI 问诊审计', exact: true }).click()
    await page.getByRole('button', { name: '查看问诊 141101', exact: true }).click()
    await page.getByText('历史引用 · Fixture original title', { exact: true }).click()
    await page.getByText('Fixture offline snapshot', { exact: true }).waitFor()
    await page.getByText('AI 生成可能有误，请以线下诊断为主。', { exact: true }).waitFor()
    await page.getByText('DEEPSEEK deepseek-flash', { exact: false }).waitFor()
    assert.equal(await page.getByText('Fixture internal context', { exact: false }).count(), 0)
    const plain = await browser.newContext({ baseURL: 'http://127.0.0.1:4173' })
    try {
      const loginResult = await plain.request.post('/api/v1/auth/web/login', {
        data: { username: 'm1411_plain', password },
      })
      assert.equal(loginResult.status(), 200)
      const { data } = await loginResult.json()
      const rejected = await plain.request.get('/api/v1/admin/ai/sessions', {
        headers: { Authorization: 'Bearer ' + data.accessToken },
      })
      assert.equal(rejected.status(), 403)
      const plainPage = await plain.newPage()
      await plainPage.goto('/admin/ai/sessions')
      await plainPage.getByRole('heading', { name: '无权访问', exact: true }).waitFor()
    } finally {
      await plain.close()
    }
    console.log('M1411 live browser: linked and missing sessions, offline snapshots and restricted audit passed')
  }
  const logout = page.waitForResponse(value => value.url().endsWith('/api/v1/auth/logout'))
  await page.getByRole('button', { name: '退出' }).click()
  assert.equal((await logout).status(), 200)
  await page.waitForURL('**/login')
  assert.equal((await context.cookies()).some(cookie => cookie.name === '__Host-pet_refresh'), false)
  console.log('M1402 live browser: login, reload, role navigation, route denial and logout passed')
} finally {
  await browser.close()
}
