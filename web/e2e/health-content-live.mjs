import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'

const password = process.env.PET_HEALTH_WEB_FIXTURE_PASSWORD
assert.ok(password, 'PET_HEALTH_WEB_FIXTURE_PASSWORD is required')

async function signIn(page, url, username) {
  await page.goto(url)
  await page.getByLabel('账号', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.waitForURL('**' + url)
}

async function verifyGuides(admin, doctor) {
  await signIn(admin, '/admin/health/guides', 'health_fixture_admin')
  await admin.getByRole('button', { name: '新建指南', exact: true }).click()
  await admin.getByLabel('标题', { exact: true }).fill('指南联调夹具')
  await admin.getByLabel('分类代码', { exact: true }).fill('CARE')
  await admin.getByLabel('正文', { exact: true }).fill('<p onclick="window.guideRisk=true">联调正文 &amp; 来源</p><script>window.guideRisk=true</script>')
  await admin.getByLabel('来源说明', { exact: true }).fill('合成来源')
  const bytes = await admin.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 2
    canvas.height = 2
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await admin.getByLabel('封面图片').setInputFiles({
    name: 'guide-cover.png', mimeType: 'image/png', buffer: Buffer.from(bytes, 'base64'),
  })
  const upload = admin.waitForResponse(response => response.url().endsWith('/api/v1/files') && response.request().method() === 'POST')
  await admin.getByRole('button', { name: '上传封面', exact: true }).click()
  assert.equal((await upload).status(), 201)
  await admin.getByText('封面已上传，保存后生效。', { exact: true }).waitFor()
  const create = admin.waitForResponse(response => response.url().endsWith('/staff/health/guides') && response.request().method() === 'POST')
  await admin.getByRole('button', { name: '保存指南', exact: true }).click()
  const created = await create
  assert.equal(created.status(), 201)
  const { data: guide } = await created.json()
  assert.match(guide.body, /联调正文 &amp; 来源/)
  assert.doesNotMatch(guide.body, /script|onclick/)
  const publish = admin.waitForResponse(response => response.url().endsWith('/publish'))
  await admin.getByRole('button', { name: '发布指南', exact: true }).click()
  assert.equal((await publish).status(), 200)
  await admin.getByText('指南已发布。', { exact: true }).waitFor()
  const login = await admin.request.post('/api/v1/auth/user/login', { data: { username: 'health_fixture_owner', password } })
  assert.equal(login.status(), 200)
  const headers = { Authorization: 'Bearer ' + (await login.json()).data.accessToken }
  const publicUrl = '/api/v1/health/guides/' + guide.guideId
  assert.equal((await admin.request.get(publicUrl, { headers })).status(), 200)
  await admin.getByRole('button', { name: '下架指南', exact: true }).click()
  await admin.getByLabel('下架原因').fill('真实联调下架')
  const offline = admin.waitForResponse(response => response.url().endsWith('/offline'))
  await admin.getByRole('button', { name: '确认下架', exact: true }).click()
  assert.equal((await offline).status(), 200)
  await admin.getByText('指南已下架。', { exact: true }).waitFor()
  assert.equal((await admin.request.get(publicUrl, { headers })).status(), 404)
  await signIn(doctor, '/doctor/health/guides', 'health_fixture_doctor')
  await doctor.getByRole('button', { name: '打开 指南联调夹具' }).click()
  await doctor.getByRole('region', { name: '安全预览' }).getByText('联调正文 & 来源', { exact: true }).waitFor()
  assert.equal(await doctor.getByRole('button', { name: '新建指南', exact: true }).count(), 0)
  assert.equal(await doctor.getByRole('button', { name: '发布指南', exact: true }).count(), 0)
  console.log('M1412 live browser: cover storage, sanitized HTML, public lifecycle and doctor read-only passed')
}

async function verifyStandards(admin, doctor) {
  await signIn(doctor, '/doctor/health/standards', 'health_fixture_doctor')
  async function createStandard(name, ranged) {
    await doctor.getByRole('button', { name: '新建标准', exact: true }).click()
    await doctor.getByLabel('标准名称', { exact: true }).fill(name)
    await doctor.getByLabel('指标代码', { exact: true }).fill('HEALTH_FIXTURE')
    if (ranged) {
      await doctor.getByLabel('最低月龄', { exact: true }).fill('0')
      await doctor.getByLabel('最高月龄', { exact: true }).fill('24')
    }
    await doctor.getByLabel('单位', { exact: true }).fill('kg')
    await doctor.getByLabel('参考下界', { exact: true }).fill('1.25')
    await doctor.getByLabel('参考上界', { exact: true }).fill('2.75')
    await doctor.getByLabel('说明', { exact: true }).fill('合成指标说明')
    await doctor.getByLabel('适用条件', { exact: true }).fill('仅用于页面联调的条件')
    await doctor.getByLabel('来源说明', { exact: true }).fill('测试来源')
    const response = doctor.waitForResponse(value => value.url().endsWith('/staff/health/standards') && value.request().method() === 'POST')
    await doctor.getByRole('button', { name: '保存标准', exact: true }).click()
    const saved = await response
    assert.equal(saved.status(), 201)
    const { data } = await saved.json()
    assert.equal(data.ageMinMonths, ranged ? 0 : null)
    assert.equal(data.status, 'DRAFT')
    await doctor.getByText('已保存，等待发布。', { exact: true }).waitFor()
    return data.standardId
  }

  const unrestricted = await createStandard('不限月龄标准', false)
  const restricted = await createStandard('限定月龄标准', true)
  await signIn(admin, '/admin/health/standards', 'health_fixture_admin')
  for (const name of ['不限月龄标准', '限定月龄标准']) {
    await admin.getByRole('button', { name: '打开 ' + name }).click()
    await admin.getByRole('region', { name: '标准详情' }).getByText('仅用于页面联调的条件', { exact: true }).waitFor()
    assert.equal(await admin.getByRole('button', { name: '编辑标准', exact: true }).count(), 0)
    const publish = admin.waitForResponse(value => value.url().endsWith('/publish'))
    await admin.getByRole('button', { name: '发布标准', exact: true }).click()
    assert.equal((await publish).status(), 200)
    await admin.getByText('标准已发布。', { exact: true }).waitFor()
  }
  const owner = await admin.request.post('/api/v1/auth/user/login', { data: { username: 'health_fixture_owner', password } })
  assert.equal(owner.status(), 200)
  const headers = { Authorization: 'Bearer ' + (await owner.json()).data.accessToken }
  const url = '/api/v1/health/standards?speciesCode=CAT&metricCode=HEALTH_FIXTURE'
  async function standardsAt(age) {
    const response = await admin.request.get(url + (age == null ? '' : '&ageMonths=' + age), { headers })
    assert.equal(response.status(), 200)
    return (await response.json()).data.map(standard => standard.standardId)
  }
  assert.deepEqual(await standardsAt(null), [unrestricted])
  assert.deepEqual(new Set(await standardsAt(0)), new Set([unrestricted, restricted]))
  await admin.getByRole('button', { name: '下架标准', exact: true }).click()
  await admin.getByLabel('下架原因').fill('核验下架状态')
  await admin.getByRole('button', { name: '确认下架', exact: true }).click()
  await admin.getByText('标准已下架。', { exact: true }).waitFor()
  assert.deepEqual(await standardsAt(0), [unrestricted])
  await doctor.getByRole('button', { name: '打开 不限月龄标准' }).click()
  await doctor.getByRole('button', { name: '编辑标准', exact: true }).click()
  await doctor.getByLabel('说明', { exact: true }).fill('更新后的合成说明')
  await doctor.getByRole('button', { name: '保存标准', exact: true }).click()
  await doctor.getByText('已保存，等待发布。', { exact: true }).waitFor()
  assert.deepEqual(await standardsAt(null), [])
  console.log('M1413 live browser: doctor editing, admin publishing, unknown age applicability and offline passed')
}

async function verifyTriage(admin, doctor) {
  await signIn(admin, '/admin/triage-rules', 'health_fixture_admin')
  await admin.getByRole('button', { name: '新建草稿', exact: true }).click()
  await admin.getByLabel('草稿代码', { exact: true }).fill('TRIAGE_WEB_FIXTURE')
  await admin.getByLabel('规则标题', { exact: true }).fill('规则审核联调夹具')
  await admin.getByLabel('固定建议', { exact: true }).fill('仅用于规则页面测试。')
  await admin.getByLabel('来源 URL', { exact: true }).fill('https://example.org/fixture-only')
  await admin.getByRole('combobox', { name: '节点类型', exact: true }).selectOption('GROUP')
  await admin.getByLabel('条件代码', { exact: true }).fill('SEIZURE')
  await admin.getByRole('button', { name: '新增子条件', exact: true }).click()
  await admin.getByRole('combobox', { name: '节点类型', exact: true }).last().selectOption('SCREENING')
  await admin.getByLabel('条件代码', { exact: true }).last().fill('fixtureItem')
  await admin.getByLabel('答案代码', { exact: true }).fill('YES')
  const save = admin.waitForResponse(response => response.url().endsWith('/staff/triage-rules') && response.request().method() === 'POST')
  await admin.getByRole('button', { name: '保存草稿', exact: true }).click()
  const created = await save
  assert.equal(created.status(), 201)
  const { data: rule } = await created.json()
  assert.equal(rule.predicate.expression.children.length, 2)
  await admin.getByRole('button', { name: '提交审核', exact: true }).click()
  await admin.getByRole('button', { name: '确认提交审核', exact: true }).click()
  await admin.getByText('提交审核成功。', { exact: true }).waitFor()
  await signIn(doctor, '/doctor/triage-rules', 'health_fixture_doctor')
  await doctor.getByRole('button', { name: '打开 规则审核联调夹具' }).click()
  await doctor.getByRole('button', { name: '批准规则', exact: true }).click()
  await doctor.getByLabel('审核意见', { exact: true }).fill('仅用于审核流程联调。')
  await doctor.getByRole('button', { name: '确认批准规则', exact: true }).click()
  await doctor.getByText('批准规则成功。', { exact: true }).waitFor()
  await admin.getByRole('button', { name: '打开 规则审核联调夹具' }).click()
  const detail = admin.getByRole('region', { name: '急症规则详情' })
  const condition = detail.getByLabel('条件代码', { exact: true }).first()
  await condition.waitFor()
  assert.equal(await condition.isEnabled(), false)
  assert.equal(await detail.getByRole('button', { name: '编辑草稿', exact: true }).count(), 0)
  await admin.getByRole('button', { name: '启用规则', exact: true }).click()
  await admin.getByRole('button', { name: '确认启用规则', exact: true }).click()
  await admin.getByText('启用规则成功。', { exact: true }).waitFor()
  const preview = admin.getByRole('region', { name: '规则预览' })
  await preview.getByLabel('样例描述').fill('猫咪今天没有抽搐')
  await preview.getByRole('button', { name: '运行预览' }).click()
  await preview.getByRole('heading', { name: 'TRIAGE_WEB_FIXTURE · 修订 1' }).waitFor()
  await preview.getByText('未命中（FALSE）', { exact: true }).waitFor()
  await preview.getByText(/明确否定.*ABSENT/).waitFor()
  await preview.getByLabel('样例描述').fill('其他情况说不清')
  await preview.getByRole('button', { name: '运行预览' }).click()
  await preview.getByText('未知（UNKNOWN）', { exact: true }).waitFor()
  await preview.getByText(/SEIZURE.*MISSING/).waitFor()
  await admin.getByRole('button', { name: '停用规则', exact: true }).click()
  await admin.getByLabel('停用原因').fill('结束联调')
  await admin.getByRole('button', { name: '确认停用规则', exact: true }).click()
  await admin.getByText('停用规则成功。', { exact: true }).waitFor()
  await preview.getByRole('button', { name: '运行预览' }).click()
  await preview.getByText('评估 0 条，命中 0 条。', { exact: true }).waitFor()
  console.log('M1414 live browser: structured rule, approval, enable/disable, evidence and dry preview passed')
}

async function verifyKnowledge(admin, doctor) {
  await signIn(admin, '/admin/knowledge/documents', 'health_fixture_admin')
  await admin.getByRole('button', { name: '新建知识文档', exact: true }).click()
  await admin.getByLabel('文档标题', { exact: true }).fill('知识审核联调夹具')
  await admin.getByLabel('分类代码', { exact: true }).fill('CARE')
  await admin.getByLabel('标签', { exact: true }).fill('合成来源,页面验收')
  await admin.getByRole('button', { name: '保存文档信息', exact: true }).click()
  await admin.getByText('文档信息已保存。', { exact: true }).waitFor()
  await admin.getByRole('button', { name: '新增正文版本', exact: true }).click()
  await admin.getByLabel('来源标题', { exact: true }).fill('合成附件来源')
  await admin.getByLabel('知识正文', { exact: true }).fill('第一版合成知识正文')
  const bytes = await admin.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 2
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await admin.getByLabel('来源附件', { exact: true }).setInputFiles({ name: 'source.png', mimeType: 'image/png', buffer: Buffer.from(bytes, 'base64') })
  await admin.getByRole('button', { name: '上传来源附件', exact: true }).click()
  await admin.getByText('来源附件已上传，保存后生效。', { exact: true }).waitFor()
  const create = admin.waitForResponse(value => /\/documents\/\d+\/versions$/.test(value.url()) && value.request().method() === 'POST')
  await admin.getByRole('button', { name: '保存正文版本', exact: true }).click()
  const created = await create
  assert.equal(created.status(), 201)
  const { data: version } = await created.json()
  await admin.getByText('正文版本已更新。', { exact: true }).waitFor()
  await admin.getByRole('button', { name: '提交医生审核', exact: true }).click()
  await admin.getByRole('region', { name: '正文版本' }).getByText('待医生审核', { exact: true }).waitFor()
  assert.equal(await admin.getByRole('button', { name: '确认审核决定' }).count(), 0)
  const session = await admin.request.post('/api/v1/auth/web/login', { data: { username: 'health_fixture_admin', password }, headers: { Origin: 'http://127.0.0.1:4173' } })
  assert.equal(session.status(), 200)
  const headers = { Authorization: 'Bearer ' + (await session.json()).data.accessToken, 'Idempotency-Key': 'knowledge-admin-forbidden-fixture' }
  assert.equal((await admin.request.post('/api/v1/staff/knowledge/versions/' + version.knowledgeVersionId + '/review', {
    headers, data: { version: 1, decision: 'APPROVE' },
  })).status(), 403)
  const versionUrl = '/api/v1/staff/knowledge/versions/' + version.knowledgeVersionId
  const sourceFileId = (await (await admin.request.get(versionUrl, { headers })).json()).data.metadata.sourceFileId
  const adminTicket = await admin.request.post('/api/v1/files/' + sourceFileId + '/download-ticket', {
    headers: { ...headers, 'Idempotency-Key': 'knowledge-admin-source-download' },
    data: { businessType: 'KNOWLEDGE_VERSION', businessId: version.knowledgeVersionId },
  })
  assert.equal(adminTicket.status(), 200)
  const adminDownload = await admin.request.get((await adminTicket.json()).data.url)
  assert.equal(adminDownload.status(), 200)
  const sanitizedSource = await adminDownload.body()
  assert.deepEqual(sanitizedSource.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))

  await signIn(doctor, '/doctor/knowledge/documents', 'health_fixture_doctor')
  async function openReview() {
    await doctor.getByRole('button', { name: '打开 知识审核联调夹具' }).click()
    await doctor.getByRole('button', { name: '打开第 1 版' }).click()
    await doctor.getByRole('button', { name: '确认审核决定', exact: true }).waitFor()
    assert.equal(await doctor.getByRole('button', { name: '编辑正文草稿', exact: true }).count(), 0)
  }
  await openReview()
  const ticket = doctor.waitForResponse(value => value.url().endsWith('/download-ticket'))
  const popupPromise = doctor.waitForEvent('popup')
  await doctor.getByRole('button', { name: '下载来源附件', exact: true }).click()
  const response = await ticket
  assert.equal(response.status(), 200)
  const { data: download } = await response.json()
  const popup = await popupPromise
  await popup.close()
  const downloaded = await doctor.request.get(download.url)
  assert.equal(downloaded.status(), 200)
  assert.deepEqual(await downloaded.body(), sanitizedSource)
  await doctor.getByLabel('审核决定', { exact: true }).selectOption('REJECT')
  await doctor.getByLabel('审核意见', { exact: true }).fill('补充合成正文')
  await doctor.getByRole('button', { name: '确认审核决定', exact: true }).click()
  await doctor.getByRole('region', { name: '正文版本' }).getByText('已驳回', { exact: true }).waitFor()
  await admin.getByRole('button', { name: '打开第 1 版' }).click()
  await admin.getByRole('button', { name: '编辑正文草稿', exact: true }).click()
  await admin.getByLabel('知识正文', { exact: true }).fill('补充后的合成正文')
  await admin.getByRole('button', { name: '保存正文版本', exact: true }).click()
  await admin.getByRole('region', { name: '正文版本' }).getByText('草稿', { exact: true }).waitFor()
  await admin.getByRole('button', { name: '提交医生审核', exact: true }).click()
  await admin.getByRole('region', { name: '正文版本' }).getByText('待医生审核', { exact: true }).waitFor()
  await openReview()
  await doctor.getByLabel('审核决定', { exact: true }).selectOption('APPROVE')
  await doctor.getByRole('button', { name: '确认审核决定', exact: true }).click()
  await doctor.getByRole('region', { name: '正文版本' }).getByText('已批准', { exact: true }).waitFor()
  await admin.getByRole('button', { name: '打开第 1 版' }).click()
  await admin.getByRole('region', { name: '正文版本' }).getByText('已批准', { exact: true }).waitFor()
  assert.equal(await admin.getByRole('button', { name: '编辑正文草稿', exact: true }).count(), 0)
  await admin.getByText('当前尚无发布版本。', { exact: true }).waitFor()

  await admin.getByRole('button', { name: '打开 Published fixture' }).click()
  await admin.getByRole('button', { name: '编辑文档信息', exact: true }).click()
  for (const name of ['物种代码', '分类代码', '标签']) assert.equal(await admin.getByLabel(name, { exact: true }).isDisabled(), true)
  await admin.getByRole('button', { name: '取消编辑', exact: true }).click()
  await admin.getByRole('button', { name: '打开第 1 版' }).click()
  await admin.getByRole('button', { name: '新增正文版本', exact: true }).click()
  await admin.getByLabel('知识正文', { exact: true }).fill('新草稿保留旧版发布指针')
  await admin.getByRole('button', { name: '保存正文版本', exact: true }).click()
  await admin.getByText('正文版本已更新。', { exact: true }).waitFor()
  await admin.getByText('当前发布版本 ID 141209', { exact: true }).waitFor()
  const stored = await admin.request.get('/api/v1/staff/knowledge/documents/141208', { headers })
  assert.equal(stored.status(), 200)
  assert.equal((await stored.json()).data.activeVersionId, '141209')
  console.log('M1415 live browser: source upload/download bytes, admin rejection, doctor reject/edit/approve and preserved publication pointer passed')
}

async function verifyIndex(admin, doctor) {
  await signIn(admin, '/admin/knowledge/index', 'health_fixture_admin')
  const preview = admin.getByRole('region', { name: '知识检索预览' })
  await preview.getByLabel('检索问题', { exact: true }).fill('如何鼓励猫咪多喝水？')
  await preview.getByRole('button', { name: '运行知识检索', exact: true }).click()
  await preview.getByText('资料不足，暂无可用知识片段。', { exact: true }).waitFor()
  await admin.getByRole('button', { name: '选择文档 Index fixture', exact: true }).click()
  await admin.getByRole('button', { name: '选择第 1 版', exact: true }).click()
  assert.equal(await admin.getByRole('button', { name: '发布所选版本', exact: true }).isDisabled(), true)
  const creation = admin.waitForResponse(value => value.url().endsWith('/index-jobs') && value.request().method() === 'POST')
  await admin.getByRole('button', { name: '创建或恢复索引任务', exact: true }).click()
  const created = await creation
  assert.equal(created.status(), 202)
  const { data: task } = await created.json()
  await admin.getByRole('heading', { name: '索引就绪', exact: true }).waitFor({ timeout: 90000 })
  await admin.getByText('发布状态 未发布', { exact: true }).waitFor()
  await preview.getByRole('button', { name: '运行知识检索', exact: true }).click()
  await preview.getByText('资料不足，暂无可用知识片段。', { exact: true }).waitFor()
  await admin.reload()
  await admin.getByRole('heading', { name: '索引就绪', exact: true }).waitFor()
  assert.match(admin.url(), new RegExp('jobId=' + task.jobId))
  await admin.getByRole('button', { name: '发布所选版本', exact: true }).click()
  await admin.getByRole('button', { name: '确认发布', exact: true }).click()
  await admin.getByText('知识版本已发布。', { exact: true }).waitFor()
  await preview.getByLabel('检索问题', { exact: true }).fill('如何鼓励猫咪多喝水？')
  await preview.getByRole('button', { name: '运行知识检索', exact: true }).click()
  await preview.getByRole('heading', { name: 'Index fixture', exact: true }).waitFor()
  await preview.getByText(/知识版本 141211/).waitFor()
  await signIn(doctor, '/doctor/knowledge/index?jobId=' + task.jobId, 'health_fixture_doctor')
  await doctor.getByRole('heading', { name: '索引就绪', exact: true }).waitFor()
  assert.equal(await doctor.getByRole('button', { name: '发布所选版本', exact: true }).count(), 0)
  assert.equal(await doctor.getByRole('button', { name: '创建或恢复索引任务', exact: true }).count(), 0)
  const doctorPreview = doctor.getByRole('region', { name: '知识检索预览' })
  await doctorPreview.getByLabel('检索问题', { exact: true }).fill('如何鼓励猫咪多喝水？')
  await doctorPreview.getByRole('button', { name: '运行知识检索', exact: true }).click()
  await doctorPreview.getByRole('heading', { name: 'Index fixture', exact: true }).waitFor()
  await admin.getByRole('button', { name: '下架知识文档', exact: true }).click()
  await admin.getByLabel('下架原因', { exact: true }).fill('真实索引联调结束')
  await admin.getByRole('button', { name: '确认下架', exact: true }).click()
  await admin.getByText('知识文档已下架。', { exact: true }).waitFor()
  await preview.getByRole('button', { name: '运行知识检索', exact: true }).click()
  await preview.getByText('资料不足，暂无可用知识片段。', { exact: true }).waitFor()
  console.log('M1416 live browser: pinned BGE/Qdrant index, durable polling, READY before publication, retrieval visibility, doctor read-only and offline passed')
}

async function verifyPersonal(admin, doctor) {
  await signIn(admin, '/admin/notices', 'health_fixture_admin')
  await admin.getByRole('heading', { name: 'Admin fixture notice', exact: true }).waitFor()
  assert.equal(await admin.getByRole('heading', { name: 'Owner fixture notice', exact: true }).count(), 0)
  await admin.getByRole('button', { name: '标记已读 Admin fixture notice', exact: true }).click()
  await admin.getByRole('article').getByText('已读', { exact: true }).waitFor()
  await admin.getByLabel('阅读状态', { exact: true }).selectOption('UNREAD')
  await admin.getByRole('button', { name: '筛选通知', exact: true }).click()
  await admin.getByText('暂无符合条件的通知。', { exact: true }).waitFor()
  const login = await admin.request.post('/api/v1/auth/web/login', {
    data: { username: 'health_fixture_admin', password }, headers: { Origin: 'http://127.0.0.1:4173' },
  })
  assert.equal(login.status(), 200)
  const headers = { Authorization: 'Bearer ' + (await login.json()).data.accessToken }
  const forbidden = await admin.request.post('/api/v1/notices/141214/read', {
    headers: { ...headers, 'Idempotency-Key': 'personal-owner-notice-forbidden' },
  })
  assert.equal(forbidden.status(), 404)
  await signIn(doctor, '/doctor/notices', 'health_fixture_doctor')
  await doctor.getByRole('heading', { name: 'Doctor fixture notice', exact: true }).waitFor()
  assert.equal(await doctor.getByRole('heading', { name: 'Admin fixture notice', exact: true }).count(), 0)

  await admin.getByRole('link', { name: '个人资料', exact: true }).click()
  await admin.getByLabel('显示名称', { exact: true }).fill('Personal profile fixture')
  await admin.getByLabel('新手机号', { exact: true }).fill('13000000000')
  const bytes = await admin.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 2
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await admin.getByLabel('头像图片', { exact: true }).setInputFiles({ name: 'avatar.png', mimeType: 'image/png', buffer: Buffer.from(bytes, 'base64') })
  assert.equal(await admin.getByRole('button', { name: '保存个人资料', exact: true }).isDisabled(), true)
  await admin.getByRole('button', { name: '上传头像', exact: true }).click()
  await admin.getByText('头像已上传，保存资料后生效。', { exact: true }).waitFor()
  await admin.getByRole('button', { name: '保存个人资料', exact: true }).click()
  await admin.getByText('个人资料已保存。', { exact: true }).waitFor()
  await admin.getByText('当前手机号 130****0000', { exact: true }).waitFor()
  const operations = []
  for (let click = 0; click < 2; click++) {
    const ticket = admin.waitForResponse(value => value.url().endsWith('/download-ticket'))
    const popupPromise = admin.waitForEvent('popup')
    await admin.getByRole('button', { name: '下载当前头像', exact: true }).click()
    const response = await ticket
    assert.equal(response.status(), 200)
    operations.push(response.request().headers()['idempotency-key'])
    assert.equal(response.request().postDataJSON().businessType, 'USER_AVATAR')
    const popup = await popupPromise
    await popup.close()
    const file = await admin.request.get((await response.json()).data.url)
    assert.equal(file.status(), 200)
    assert.deepEqual((await file.body()).subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  }
  assert.notEqual(operations[0], operations[1])
  const nextPassword = 'New-' + password
  await admin.getByLabel('原密码', { exact: true }).fill(password)
  await admin.getByLabel('新密码', { exact: true }).fill(nextPassword)
  await admin.getByLabel('确认新密码', { exact: true }).fill(nextPassword)
  const changed = admin.waitForResponse(value => value.url().endsWith('/me/change-password'))
  await admin.getByRole('button', { name: '确认修改密码', exact: true }).click()
  assert.equal((await changed).status(), 200)
  await admin.getByRole('button', { name: '登录', exact: true }).waitFor()
  assert.equal((await admin.request.get('/api/v1/me', { headers })).status(), 401)
  await admin.getByLabel('账号', { exact: true }).fill('health_fixture_admin')
  await admin.getByLabel('密码', { exact: true }).fill(nextPassword)
  await admin.getByRole('button', { name: '登录', exact: true }).click()
  await admin.getByRole('link', { name: '我的通知', exact: true }).waitFor()
  console.log('M1417 live browser: owner-isolated notices, persisted read, avatar upload/download, masked phone and password session revocation passed')
}

async function verifyLogs(operations, plain) {
  await signIn(plain, '/admin', 'health_fixture_admin')
  assert.equal(await plain.getByRole('link', { name: '审计日志', exact: true }).count(), 0)
  assert.equal(await plain.getByRole('link', { name: '模型调用元数据', exact: true }).count(), 0)
  const login = await plain.request.post('/api/v1/auth/web/login', {
    data: { username: 'health_fixture_admin', password }, headers: { Origin: 'http://127.0.0.1:4173' },
  })
  assert.equal(login.status(), 200)
  const headers = { Authorization: 'Bearer ' + (await login.json()).data.accessToken }
  for (const path of ['/admin/audit-logs', '/admin/ai/call-logs']) {
    assert.equal((await plain.request.get('/api/v1' + path, { headers })).status(), 403)
  }
  await plain.goto('/admin/audit-logs')
  await plain.waitForURL('**/forbidden')

  await signIn(operations, '/admin/audit-logs', 'health_fixture_ops')
  await operations.getByLabel('操作代码', { exact: true }).fill('FIXTURE_LOG_ACTION')
  const auditResponse = operations.waitForResponse(value => value.url().includes('/admin/audit-logs?'))
  await operations.getByRole('button', { name: '查询日志', exact: true }).click()
  const audited = await auditResponse
  assert.equal(audited.status(), 200)
  const auditJson = await audited.json()
  assert.equal(Number(auditJson.data.total), 1)
  assert.doesNotMatch(JSON.stringify(auditJson), /context-marker|X-Amz-Signature|fixture-secret-operation/)
  await operations.getByRole('cell', { name: 'FIXTURE_LOG_ACTION', exact: true }).waitFor()
  await operations.getByRole('cell', { name: '192.0.2.*', exact: true }).waitFor()
  const originalStart = await operations.getByLabel('开始时间', { exact: true }).inputValue()
  await operations.getByLabel('开始时间', { exact: true }).fill('2026-01-01T00:00')
  await operations.getByText('查询时间范围最多为 31 天', { exact: true }).waitFor()
  assert.equal(await operations.getByRole('button', { name: '查询日志', exact: true }).isDisabled(), true)
  await operations.getByLabel('开始时间', { exact: true }).fill(originalStart)
  const callResponse = operations.waitForResponse(value => value.url().includes('/admin/ai/call-logs?'))
  await operations.getByRole('link', { name: '模型调用元数据', exact: true }).click()
  const called = await callResponse
  assert.equal(called.status(), 200)
  assert.equal(new URL(called.url()).searchParams.get('includeContext'), 'false')
  const callJson = await called.json()
  assert.equal(Number(callJson.data.total), 1)
  assert.doesNotMatch(JSON.stringify(callJson), /context-marker|X-Amz-Signature|hidden-provider-marker/)
  await operations.getByRole('cell', { name: 'LOCAL_BGE · fixture-bge', exact: true }).waitFor()
  await operations.getByRole('cell', { name: '未知', exact: true }).waitFor()
  assert.equal(await operations.getByRole('button', { name: /删除日志|修改日志/ }).count(), 0)
  assert.doesNotMatch(await operations.locator('main').innerText(), /context-marker|X-Amz-Signature|hidden-provider-marker/)
  console.log('M1418 live browser: ordinary admin denied, separate log permissions, bounded windows, masked audit and context-free call metadata passed')
}

async function verifyReports(admin, doctor) {
  const errors = []
  admin.on('pageerror', error => errors.push(error.message))
  doctor.on('pageerror', error => errors.push(error.message))
  await signIn(admin, '/admin/reports', 'health_fixture_ops')
  await admin.getByRole('heading', { name: '医院概览', exact: true }).waitFor()
  await admin.locator('canvas').first().waitFor()
  const headings = { appointments: '预约创建批次', ai: 'AI 使用与转化', doctors: '医生工作量', pets: '宠物分布', content: '健康内容浏览', modelUsage: '模型用量' }
  for (const kind of ['appointments', 'ai', 'doctors', 'pets', 'content', 'modelUsage']) {
    await admin.getByLabel('报表类型', { exact: true }).selectOption(kind)
    const requested = admin.waitForResponse(value => value.url().includes('/api/v1/admin/reports/'))
    await admin.getByRole('button', { name: '查询报表', exact: true }).click()
    assert.equal((await requested).status(), 200)
    await admin.getByRole('heading', { name: headings[kind], exact: true }).waitFor()
    if (kind === 'ai') {
      const conversion = admin.getByRole('article').filter({ has: admin.getByRole('heading', { name: '成熟七天预约转化率', exact: true }) })
      await conversion.getByText('暂无数据', { exact: true }).waitFor()
      await conversion.getByText('分子 0 · 分母 0', { exact: true }).waitFor()
    }
    if (kind === 'doctors') await admin.getByRole('heading', { name: 'Other fixture doctor', exact: true }).waitFor()
    if (kind === 'modelUsage') await admin.getByText(/输入 Token 0.*输出 Token 未知.*缓存 Token 0/).waitFor()
  }
  await signIn(doctor, '/doctor', 'health_fixture_doctor')
  const completed = doctor.getByRole('article').filter({ has: doctor.getByRole('heading', { name: '本人完成量', exact: true }) })
  await completed.getByText('1', { exact: true }).waitFor()
  assert.doesNotMatch(await doctor.locator('main').innerText(), /Other fixture doctor/)
  assert.equal(await doctor.getByLabel('报表类型', { exact: true }).count(), 0)
  const login = await doctor.request.post('/api/v1/auth/web/login', { data: { username: 'health_fixture_doctor', password }, headers: { Origin: 'http://127.0.0.1:4173' } })
  assert.equal(login.status(), 200)
  const headers = { Authorization: 'Bearer ' + (await login.json()).data.accessToken }
  const filter = new URLSearchParams({ from: new Date(Date.now() - 30 * 86400000).toISOString(), to: new Date().toISOString(), granularity: 'DAY' })
  const workload = await doctor.request.get('/api/v1/staff/reports/workload?' + filter, { headers })
  assert.equal(workload.status(), 200)
  const { data } = await workload.json()
  assert.equal(data.doctorId, '141207')
  assert.equal(Number(data.completed.value), 1)
  assert.equal((await doctor.request.get('/api/v1/staff/reports/workload?' + filter + '&doctorId=141228', { headers })).status(), 400)
  assert.equal((await doctor.request.get('/api/v1/admin/reports/doctors?' + filter, { headers })).status(), 403)
  assert.deepEqual(errors, [])
  console.log('M1419 live browser: seven hospital reports, ECharts, mature zero denominator, unknown tokens and own doctor workload passed')
}

async function verifySchedule(admin, doctor) {
  await signIn(doctor, '/doctor/schedule', 'health_fixture_doctor')
  await doctor.getByLabel('介绍', { exact: true }).fill('本人排班联调介绍')
  assert.equal(await doctor.getByRole('combobox').count(), 0)
  await doctor.getByRole('button', { name: '保存资料', exact: true }).click()
  await doctor.getByRole('button', { name: '保存资料', exact: true }).waitFor({ state: 'visible' })
  await doctor.getByLabel('排班日期（北京时间）', { exact: true }).fill('2035-01-01')
  await doctor.getByRole('button', { name: '查询时段', exact: true }).click()
  const table = doctor.getByRole('table', { name: '排班时段', exact: true })
  await table.getByText('09:00–09:30', { exact: true }).waitFor()
  await table.getByText('已满额', { exact: true }).waitFor()
  await doctor.getByLabel('开始', { exact: true }).fill('09:00')
  await doctor.getByLabel('结束', { exact: true }).fill('09:30')
  const overlap = doctor.waitForResponse(value => value.url().endsWith('/staff/slots') && value.request().method() === 'POST')
  await doctor.getByRole('button', { name: '新建时段', exact: true }).click()
  assert.equal((await overlap).status(), 409)
  await doctor.getByRole('alert').getByText('该医生已有重叠时段', { exact: false }).waitFor()
  await table.getByRole('button', { name: '调整时段', exact: true }).click()
  await doctor.getByLabel('新容量', { exact: true }).fill('1')
  const insufficient = doctor.waitForResponse(value => value.url().endsWith('/staff/slots/141235') && value.request().method() === 'PATCH')
  await doctor.getByRole('button', { name: '保存容量', exact: true }).click()
  const capacityFailure = await insufficient
  assert.equal(capacityFailure.status(), 409)
  assert.equal((await capacityFailure.json()).code, 'CAPACITY_BELOW_OCCUPIED')
  await doctor.getByRole('alert').waitFor()
  await doctor.getByLabel('关闭原因', { exact: true }).fill('真实排班联调关闭')
  await doctor.getByRole('button', { name: '关闭时段', exact: true }).click()
  await table.getByText('已关闭', { exact: true }).waitFor()
  await table.getByText('2 / 2', { exact: true }).waitFor()
  const owner = await doctor.request.post('/api/v1/auth/user/login', { data: { username: 'health_fixture_owner', password } })
  assert.equal(owner.status(), 200)
  const headers = { Authorization: 'Bearer ' + (await owner.json()).data.accessToken }
  for (const id of ['141238', '141239']) {
    const appointment = await doctor.request.get('/api/v1/appointments/' + id, { headers })
    assert.equal(appointment.status(), 200)
    assert.equal((await appointment.json()).data.appointment.status, 'PENDING')
  }
  await table.getByRole('button', { name: '调整时段', exact: true }).click()
  await doctor.getByLabel('新容量', { exact: true }).fill('3')
  await doctor.getByRole('button', { name: '保存容量', exact: true }).click()
  await table.getByText('2 / 3', { exact: true }).waitFor()
  await table.getByRole('button', { name: '调整时段', exact: true }).click()
  await doctor.getByRole('button', { name: '开放时段', exact: true }).click()
  await table.getByText('开放', { exact: true }).waitFor()
  await doctor.getByLabel('开始', { exact: true }).fill('21:00')
  await doctor.getByLabel('结束', { exact: true }).fill('21:30')
  const creation = doctor.waitForResponse(value => value.url().endsWith('/staff/slots') && value.request().method() === 'POST')
  await doctor.getByRole('button', { name: '新建时段', exact: true }).click()
  const created = await creation
  assert.equal(created.status(), 201)
  assert.equal((await created.json()).data.startAt, '2035-01-01T13:00:00Z')
  await table.getByText('21:00–21:30', { exact: true }).waitFor()

  await signIn(admin, '/admin/doctors', 'health_fixture_admin')
  const bytes = await admin.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 2
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await admin.getByLabel('医生姓名', { exact: true }).fill('资质联调医生')
  await admin.getByLabel('资质文件', { exact: true }).setInputFiles({ name: 'qualification.png', mimeType: 'image/png', buffer: Buffer.from(bytes, 'base64') })
  const saved = admin.waitForResponse(value => value.url().endsWith('/admin/doctors/141207') && value.request().method() === 'PATCH')
  await admin.getByRole('button', { name: '保存资料', exact: true }).click()
  assert.equal((await saved).status(), 200)
  const ticket = admin.waitForResponse(value => value.url().endsWith('/download-ticket'))
  const popupPromise = admin.waitForEvent('popup')
  await admin.getByRole('button', { name: '下载资质', exact: true }).click()
  const response = await ticket
  assert.equal(response.status(), 200)
  assert.equal(response.request().postDataJSON().businessType, 'QUALIFICATION')
  const popup = await popupPromise
  await popup.close()
  const file = await admin.request.get((await response.json()).data.url)
  assert.equal(file.status(), 200)
  assert.deepEqual((await file.body()).subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  console.log('M1405 live browser: UTC slots, overlap/capacity conflicts, preserved appointments, self profile and authorized qualification passed')
}

async function verifyClinic(admin, doctor) {
  const otherContext = await doctor.context().browser().newContext({ baseURL: 'http://127.0.0.1:4173' })
  const other = await otherContext.newPage()
  const errors = []
  for (const page of [admin, doctor, other]) {
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {
      if (/\b(Unhandled|Uncaught)\b/i.test(message.text())) errors.push(message.text())
    })
  }
  try {
    await signIn(admin, '/admin/appointments', 'health_fixture_ops')
    await admin.getByRole('link', { name: '联合验收预约', exact: true }).waitFor()
    await admin.getByRole('button', { name: '查看 WEB-CLINIC-ONE', exact: true }).waitFor()
    await admin.getByRole('button', { name: '查看 WEB-CLINIC-TWO', exact: true }).waitFor()
    await admin.getByRole('button', { name: '查看 WEB-CLINIC-ONE', exact: true }).click()
    assert.equal(await admin.getByRole('button', { name: '确认预约', exact: true }).count(), 0)

    await signIn(doctor, '/doctor/appointments', 'health_fixture_doctor')
    await doctor.getByRole('link', { name: '本人预约联调', exact: true }).waitFor()
    await doctor.getByRole('button', { name: '查看 WEB-CLINIC-ONE', exact: true }).waitFor()
    assert.equal(await doctor.getByRole('button', { name: '查看 WEB-CLINIC-TWO', exact: true }).count(), 0)
    await signIn(other, '/doctor/appointments', 'health_fixture_other_doctor')
    await other.getByRole('link', { name: '本人预约联调', exact: true }).waitFor()
    await other.getByRole('button', { name: '查看 WEB-CLINIC-TWO', exact: true }).waitFor()
    assert.equal(await other.getByRole('button', { name: '查看 WEB-CLINIC-ONE', exact: true }).count(), 0)
    const otherLogin = await other.request.post('/api/v1/auth/web/login', { data: { username: 'health_fixture_other_doctor', password }, headers: { Origin: 'http://127.0.0.1:4173' } })
    assert.equal(otherLogin.status(), 200)
    const otherHeaders = { Authorization: 'Bearer ' + (await otherLogin.json()).data.accessToken }
    assert.equal((await other.request.get('/api/v1/staff/appointments/141244', { headers: otherHeaders })).status(), 404)
    const ownerLogin = await other.request.post('/api/v1/auth/user/login', { data: { username: 'health_fixture_owner', password } })
    assert.equal(ownerLogin.status(), 200)
    const ownerHeaders = { Authorization: 'Bearer ' + (await ownerLogin.json()).data.accessToken }
    const proposal = await other.request.post('/api/v1/appointments/141245/change-requests', {
      headers: { ...ownerHeaders, 'Idempotency-Key': 'm1420-owner-change-fixture' }, data: { version: 0, newSlotId: '141248', reason: '联合验收主人申请' },
    })
    assert.equal(proposal.status(), 201)
    await other.getByRole('button', { name: '查看 WEB-CLINIC-TWO', exact: true }).click()
    await other.getByRole('button', { name: '查看改期历史', exact: true }).click()
    await other.getByRole('button', { name: '接受改期', exact: true }).click()
    const acceptance = other.waitForResponse(value => value.url().endsWith('/accept'))
    await other.getByRole('button', { name: '确认接受改期', exact: true }).click()
    const accepted = await acceptance
    assert.equal(accepted.status(), 200)
    assert.equal((await accepted.json()).data.newSlotId, '141248')

    await doctor.getByRole('button', { name: '查看 WEB-CLINIC-ONE', exact: true }).click()
    for (const [label, endpoint] of [['确认预约', 'confirm'], ['开始诊疗', 'start']]) {
      await doctor.getByRole('button', { name: label, exact: true }).click()
      const mutation = doctor.waitForResponse(value => value.url().endsWith('/141244/' + endpoint))
      await doctor.getByRole('button', { name: '确认提交', exact: true }).click()
      assert.equal((await mutation).status(), 200)
    }
    await doctor.getByRole('heading', { name: '诊疗病历', exact: true }).waitFor()
    for (const [label, value] of [['临床主诉', '联合验收主诉'], ['检查结果', '联合验收检查'], ['诊断', '联合验收诊断'], ['治疗方案', '联合验收治疗']]) {
      await doctor.getByLabel(label, { exact: true }).fill(value)
    }
    const bytes = await doctor.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 2
      return canvas.toDataURL('image/png').split(',')[1]
    })
    await doctor.getByLabel('选择附件', { exact: true }).setInputFiles({ name: 'clinic.png', mimeType: 'image/png', buffer: Buffer.from(bytes, 'base64') })
    await doctor.getByRole('button', { name: '上传附件', exact: true }).click()
    await doctor.getByText('clinic.png', { exact: true }).waitFor()
    await doctor.getByRole('button', { name: '保存草稿', exact: true }).click()
    await doctor.getByText('草稿已保存。', { exact: true }).waitFor()
    await doctor.reload()
    await doctor.getByRole('button', { name: '查看 WEB-CLINIC-ONE', exact: true }).click()
    await doctor.getByLabel('诊断', { exact: true }).waitFor()
    assert.equal(await doctor.getByLabel('诊断', { exact: true }).inputValue(), '联合验收诊断')
    await doctor.getByRole('button', { name: '完成接诊', exact: true }).click()
    const completion = doctor.waitForResponse(value => value.url().endsWith('/141244/complete'))
    await doctor.getByRole('button', { name: '确认提交病历', exact: true }).click()
    const completed = await completion
    assert.equal(completed.status(), 200)
    const result = (await completed.json()).data
    assert.equal(result.appointment.status, 'COMPLETED')
    await doctor.getByRole('link', { name: '查看正式病历', exact: true }).click()
    await doctor.getByRole('heading', { name: '病历 ' + result.medicalRecordId, exact: true }).waitFor()
    await doctor.getByRole('button', { name: '修订病历', exact: true }).click()
    await doctor.getByLabel('修订原因', { exact: true }).fill('联合验收补充诊断')
    await doctor.getByLabel('诊断', { exact: true }).fill('联合验收诊断修订')
    await doctor.getByRole('button', { name: '提交修订', exact: true }).click()
    await doctor.getByText('修订已提交。', { exact: true }).waitFor()
    assert.equal((await other.request.get('/api/v1/medical-records/' + result.medicalRecordId, { headers: otherHeaders })).status(), 404)
    const ownerRecord = await other.request.get('/api/v1/medical-records/' + result.medicalRecordId, { headers: ownerHeaders })
    assert.equal(ownerRecord.status(), 200)

    await admin.getByRole('link', { name: '病历审计', exact: true }).click()
    await admin.getByLabel('病历编号', { exact: true }).fill(result.medicalRecordId)
    await admin.getByRole('button', { name: '打开病历', exact: true }).click()
    await admin.getByRole('region', { name: '当前正式病历', exact: true }).getByText('联合验收诊断修订', { exact: true }).waitFor()
    assert.equal(await admin.getByRole('button', { name: '修订病历', exact: true }).count(), 0)
    await admin.getByRole('link', { name: '医生资料与排班', exact: true }).click()
    await admin.getByLabel('医生', { exact: true }).selectOption('141228')
    await admin.getByRole('button', { name: '停用医生', exact: true }).click()
    await admin.getByLabel('停用原因', { exact: true }).fill('联合验收停用保护')
    const blocked = admin.waitForResponse(value => value.url().endsWith('/admin/doctors/141228/disable'))
    await admin.getByRole('button', { name: '确认停用医生', exact: true }).click()
    assert.equal((await blocked).status(), 409)
    await admin.getByText('未处理预约 1 笔', { exact: true }).waitFor()
    await admin.getByRole('button', { name: '取消启停操作', exact: true }).click()
    await admin.getByLabel('医生', { exact: true }).selectOption('141207')
    await admin.getByRole('button', { name: '停用医生', exact: true }).click()
    await admin.getByLabel('停用原因', { exact: true }).fill('联合验收正常停用')
    const disabled = admin.waitForResponse(value => value.url().endsWith('/admin/doctors/141207/disable'))
    await admin.getByRole('button', { name: '确认停用医生', exact: true }).click()
    assert.equal((await disabled).status(), 200)
    await admin.getByText('医生状态 停用', { exact: true }).waitFor()
    await admin.getByRole('button', { name: '启用医生', exact: true }).click()
    const enabled = admin.waitForResponse(value => value.url().endsWith('/admin/doctors/141207/enable'))
    await admin.getByRole('button', { name: '确认启用医生', exact: true }).click()
    assert.equal((await enabled).status(), 200)
    await admin.getByText('医生状态 启用', { exact: true }).waitFor()
    await admin.getByRole('link', { name: '账号管理', exact: true }).click()
    await admin.getByRole('table', { name: '医院账号', exact: true }).waitFor()
    await admin.getByRole('link', { name: '角色与菜单', exact: true }).click()
    await admin.getByRole('heading', { name: '菜单树', exact: true }).waitFor()
    await admin.getByRole('link', { name: 'AI 问诊审计', exact: true }).click()
    await admin.getByRole('heading', { name: '问诊会话', exact: true }).waitFor()
    await doctor.getByRole('link', { name: '宠物档案', exact: true }).click()
    await doctor.getByRole('button', { name: '查看 Clinic fixture one', exact: true }).click()
    await doctor.getByRole('region', { name: '宠物基础资料', exact: true }).waitFor()
    assert.deepEqual(errors, [])
    console.log('M1420 live browser: two-doctor isolation, reschedule, confirmation/start, attached draft reload, record/revision, doctor lifecycle guards, admin read-only audit and menu entries passed')
  } finally {
    await otherContext.close()
  }
}

const verifiers = { guides: verifyGuides, standards: verifyStandards, triage: verifyTriage, knowledge: verifyKnowledge,
  index: verifyIndex, personal: verifyPersonal, logs: verifyLogs, reports: verifyReports, schedule: verifySchedule, clinic: verifyClinic }
const verify = verifiers[(process.argv[2] ?? 'Guides').toLowerCase()]
assert.ok(verify, 'Unknown live browser scenario')
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const options = { baseURL: 'http://127.0.0.1:4173' }
  const admin = await browser.newPage(options)
  const doctor = await browser.newPage(options)
  const unhandled = []
  for (const page of [admin, doctor]) {
    page.on('pageerror', error => unhandled.push(error.message))
    page.on('console', message => {
      if (/\b(Unhandled|Uncaught)\b/i.test(message.text())) unhandled.push(message.text())
    })
  }
  await verify(admin, doctor)
  assert.deepEqual(unhandled, [], 'The live browser emitted an unhandled error')
} finally {
  await browser.close()
}
