import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { docker } from './local-backup-lib.mjs'
import { fileURLToPath } from 'node:url'

// Only fictional diet/activity observations are sent to the real provider.
// Persistent keys and clientMessageId make resuming a verification read existing turns.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stateFile = path.join(root, '.local/m1603-attempt.json')
const output = path.join(root, 'server/target/m1603')
try {
  const previous = JSON.parse(await fs.readFile(path.join(output, 'result.json'), 'utf8'))
  if (previous.verified === true) {
    console.log('固定真实RAG演示已完成，保留原报告；未新增模型调用。')
    process.exit(0)
  }
} catch (error) { if (error.code !== 'ENOENT') throw error }
const access = JSON.parse(await fs.readFile(path.join(root, '.local/demo-access.json'), 'utf8'))
let state
try { state = JSON.parse(await fs.readFile(stateFile, 'utf8')) }
catch (error) { if (error.code !== 'ENOENT') throw error; state = { run: randomUUID(), keys: {}, steps: {} } }
await fs.mkdir(output, { recursive: true })
async function save() {
  await fs.writeFile(stateFile + '.tmp', JSON.stringify(state, null, 2) + '\n')
  await fs.rename(stateFile + '.tmp', stateFile)
}
async function key(name) { if (!state.keys[name]) { state.keys[name] = randomUUID(); await save() } return state.keys[name] }
const tokens = {}
async function api(actor, method, endpoint, body, operation, expected = 200) {
  const response = await fetch('http://127.0.0.1:8080/api/v1' + endpoint, {
    method, headers: { 'Content-Type': 'application/json',
      ...(tokens[actor] ? { Authorization: 'Bearer ' + tokens[actor] } : {}),
      ...(actor === 'admin' || actor === 'doctor' ? { Origin: 'http://127.0.0.1:5173' } : {}),
      ...(operation ? { 'Idempotency-Key': await key(operation) } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60000),
  })
  const envelope = await response.json()
  assert.equal(response.status, expected, `${method} ${endpoint}: ${envelope.code}`)
  assert.equal(envelope.code, 'OK')
  return envelope.data
}
async function step(name, action) {
  if (!(name in state.steps)) { state.steps[name] = await action(); await save() }
  return state.steps[name]
}
function localCalls(sessionId) {
  assert.match(sessionId, /^[1-9][0-9]*$/)
  // Local read-only evidence. Do not grant the demo admin privileged clinical audit access.
  // Input snapshots stay in memory and are never printed or saved to the report.
  const sql = `SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT('id',CAST(id AS CHAR),'kind',call_kind,
    'provider',provider,'model',model,'status',status,'promptTokens',prompt_tokens,
    'completionTokens',completion_tokens,'cachedTokens',cached_tokens,'latencyMs',latency_ms,
    'inputSnapshot',input_snapshot_json)),JSON_ARRAY()) FROM ai_call_log WHERE session_id=${sessionId};`
  const value = execFileSync(docker, ['exec', '-i', 'pet-hospital-mysql-1', 'sh', '-c',
    'MYSQL_PWD="$MYSQL_PASSWORD" mysql --default-character-set=utf8mb4 -h 127.0.0.1 -u "$MYSQL_USER" "$MYSQL_DATABASE" -N -B --raw'],
  { input: sql, encoding: 'utf8', windowsHide: true, maxBuffer: 2 * 1024 * 1024 })
  return JSON.parse(value.trim())
}
for (const actor of ['admin', 'doctor', 'owner']) {
  const login = await api(actor, 'POST', actor === 'owner' ? '/auth/user/login' : '/auth/web/login',
    { username: access[actor], password: access.password })
  tokens[actor] = login.accessToken
  if (actor === 'owner') {
    if (state.ownerUserId) assert.equal(state.ownerUserId, login.user.id, 'resume same fictional account')
    state.ownerUserId = login.user.id
  }
}
await save()
const knowledge = '/staff/knowledge'
const content = '毕业设计流程验证用虚构观察资料，不是医疗诊断或临床指南。记录宠物每天的饮食和活动观察：每天在相同时间填写日期、食物种类、提供量、剩余量、饮水观察及记录者备注；将活动分为玩耍、散步、休息，记录活动起止时间、持续分钟和与平日差异。用同一张表连续记录，保持单位一致，区分实际观察与未知情况，不凭单次变化判断疾病。不自行诊断、不提供处方或用药建议。记录可供线下兽医沟通参考。'
const questions = [
  '这是毕业设计虚构资料。请依据给出的观察记录资料，简要说明如何记录宠物每天的饮食和活动观察，不需要诊断或用药建议。',
  '继续上一轮的饮食和活动记录话题，请结合提供的资料，说明怎样在同一张表中记录剩余食物和玩耍分钟数，便于连续几天比较；仅使用虚构资料，不诊断、不用药。',
]
const title = label => `M1603 ${label}（虚构观察资料）`
const profile = '282583d976e07fd471f4701e15d20d0b15420790d84a3540bbc190686f3e1307'
async function prepareDocument(label, speciesCode) {
  const document = await step(label + '-document', () => api('admin', 'POST', knowledge + '/documents',
    { title: title(label), speciesCode, categoryCode: 'OBSERVATION', tags: ['M1603', '虚构资料'] }, label + '-document', 201))
  const version = await step(label + '-version', () => api('admin', 'POST', `${knowledge}/documents/${document.documentId}/versions`,
    { content, sourceTitle: '毕业设计合成观察表，仅作功能验证', sourceUrl: 'https://example.org/graduation/m1603-fictional-observation' }, label + '-version', 201))
  const url = `${knowledge}/versions/${version.knowledgeVersionId}`
  const submitted = await step(label + '-submit', async () => {
    const current = await api('admin', 'GET', url)
    return api('admin', 'POST', url + '/submit-review', { version: current.metadata.version }, label + '-submit')
  })
  assert.equal(submitted.reviewStatus, 'IN_REVIEW')
  const approved = await step(label + '-approve', () => api('doctor', 'POST', url + '/review',
    { version: submitted.version, decision: 'APPROVE', reviewNote: '仅批准虚构观察记录在毕业设计中验证流程，不代表医学有效性。' }, label + '-approve'))
  assert.equal(approved.reviewStatus, 'APPROVED')
  const job = await step(label + '-index', () => api('admin', 'POST', url + '/index-jobs',
    { version: approved.version, embeddingProfile: profile }, label + '-index', 202))
  let status
  const deadline = Date.now() + 90000
  do {
    status = await api('admin', 'GET', knowledge + '/index-jobs/' + job.jobId)
    if (status.status === 'FAILED') throw new Error(`Index ${label} failed: ${status.errorCode}; no automatic retry`)
    if (status.status !== 'READY') await new Promise(resolve => setTimeout(resolve, 1200))
  } while (status.status !== 'READY' && Date.now() < deadline)
  assert.equal(status.status, 'READY')
  assert.ok(status.expectedChunks > 0 && status.expectedChunks === status.indexedChunks)
  return { ...document, knowledgeVersionId: version.knowledgeVersionId, jobId: job.jobId, chunks: status.indexedChunks }
}
async function publish(label, document) {
  return step(label + '-publish', async () => {
    const current = await api('admin', 'GET', `${knowledge}/documents/${document.documentId}`)
    return api('admin', 'POST', `${knowledge}/documents/${document.documentId}/publish`,
      { version: current.version, knowledgeVersionId: document.knowledgeVersionId }, label + '-publish')
  })
}
const unpublished = await prepareDocument('CAT-unpublished', 'CAT')
const wrongSpecies = await prepareDocument('DOG-published', 'DOG')
await publish('DOG-published', wrongSpecies)
const target = await prepareDocument('CAT-published', 'CAT')
const search = () => api('admin', 'POST', knowledge + '/search-preview', { query: questions[0], speciesCode: 'CAT', topK: 10 }, 'search-' + randomUUID())
const beforePublication = await step('before-publication', search)
assert.ok(beforePublication.candidates.every(item => ![unpublished.documentId, wrongSpecies.documentId, target.documentId].includes(item.documentId)))
await publish('CAT-published', target)
const found = await step('after-publication', search)
assert.equal(found.status, 'FOUND')
assert.ok(found.candidates.some(item => item.documentId === target.documentId), 'published real BGE/Qdrant candidate')
assert.ok(found.candidates.every(item => ![unpublished.documentId, wrongSpecies.documentId].includes(item.documentId)))
console.log('真实审核、BGE索引、Qdrant发布和物种/未发布过滤已通过。')

const policies = await api('owner', 'GET', '/policies/current')
const policy = policies.items.find(item => item.purpose === 'AI_SERVICE')
assert.ok(policy)
await step('consent', () => api('owner', 'POST', '/me/consents',
  { purpose: 'AI_SERVICE', policyVersion: policy.policyVersion, noticeHash: policy.noticeHash, action: 'ACCEPT' }, 'consent'))
const pet = await step('pet', () => api('owner', 'POST', '/pets', { name: 'RAG演示猫', speciesCode: 'CAT', sex: 'UNKNOWN', neutered: 'UNKNOWN', ownerHealthNotes: '明确虚构，只验证饮食和活动观察记录流程。' }, 'pet', 201))
const session = await step('session', () => api('owner', 'POST', '/ai/sessions', { petId: pet.id, title: 'RAG两轮真实演示（虚构资料）' }, 'session', 201))
async function turn(label, sessionId, text, screeningAnswers = {}) {
  const clientMessageId = await key(label + '-client')
  const accepted = await step(label + '-accepted', () => api('owner', 'POST', `/ai/sessions/${sessionId}/messages`,
    { clientMessageId, content: text, screeningAnswers }, label + '-send', 202))
  let detail
  const deadline = Date.now() + 150000
  do {
    detail = await api('owner', 'GET', '/ai/messages/' + accepted.userMessageId)
    if (['FAILED', 'FAILED_UNKNOWN'].includes(detail.processingStatus)) throw new Error(`${label}: ${detail.processingStatus}/${detail.errorCode}; retained message, no paid retry`)
    if (detail.processingStatus !== 'COMPLETED') await new Promise(resolve => setTimeout(resolve, 1000))
  } while (detail.processingStatus !== 'COMPLETED' && Date.now() < deadline)
  assert.equal(detail.processingStatus, 'COMPLETED')
  assert.equal(detail.reply.disclaimer, 'AI 生成可能有误，请以线下诊断为主')
  return detail
}
const turns = []
for (let i = 0; i < questions.length; i++) {
  const detail = await turn('round-' + (i + 1), session.sessionId, questions[i])
  assert.equal(detail.reply.source, 'MODEL')
  assert.ok(detail.reply.content.trim())
  assert.ok(detail.references.some(item => item.documentId === target.documentId), 'real reference retained')
  assert.ok(detail.references.every(item => ![unpublished.documentId, wrongSpecies.documentId].includes(item.documentId)))
  turns.push(detail)
  console.log(`真实DeepSeek第${i + 1}轮完成；消息已保存，不自动重新调用。`)
}
const calls = localCalls(session.sessionId).filter(item => item.kind === 'GENERATION')
assert.equal(calls.length, 2, 'exactly two paid generations for two fixed turns')
assert.ok(calls.every(item => item.status === 'COMPLETED' && item.provider === 'DEEPSEEK'))
const second = calls.find(item => item.inputSnapshot?.messages?.at(-1)?.content === questions[1])
assert.ok(second, 'identify second outbound prompt by exact fixed current question')
assert.ok(second.inputSnapshot.messages.some(item => item.role === 'user' && item.content === questions[0]), 'previous user turn in actual prompt')
assert.ok(second.inputSnapshot.messages.some(item => item.role === 'assistant'), 'previous real model response in prompt')
assert.ok(calls.every(item => item.inputSnapshot.referenceChunkIds.length > 0))

const doctorProfile = await api('doctor', 'GET', '/staff/doctor-profile')
const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + 86400000))
const slot = await step('slot', async () => {
  const rows = await api('doctor', 'GET', `/staff/slots?fromDate=${date}&toDate=${date}`)
  let start = Date.parse(date + 'T10:00:00+08:00')
  for (const row of [...rows.items].sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))) {
    if (start < Date.parse(row.endAt) && start + 1800000 > Date.parse(row.startAt)) start = Date.parse(row.endAt)
  }
  assert.equal(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(start)), date)
  return api('doctor', 'POST', '/staff/slots', { doctorId: doctorProfile.doctorId, date, startAt: new Date(start).toISOString(), endAt: new Date(start + 1800000).toISOString(), capacity: 1 }, 'slot', 201)
})
const appointment = await step('appointment', () => api('owner', 'POST', '/appointments', { petId: pet.id,
  doctorId: doctorProfile.doctorId, slotId: slot.slotId, aiSessionId: session.sessionId, chiefComplaint: '虚构资料：展示两轮饮食活动观察记录与医生协同。' }, 'appointment', 201))
await step('confirmed', () => api('doctor', 'POST', `/staff/appointments/${appointment.id}/confirm`, { version: appointment.version }, 'confirm'))
const transcript = await api('doctor', 'GET', `/staff/appointments/${appointment.id}/ai-session`)
assert.equal(transcript.session.sessionId, session.sessionId)
assert.equal(transcript.messages.items.filter(item => item.role === 'ASSISTANT').length, 2)
assert.ok(transcript.references.some(item => item.reference.documentId === target.documentId))

const ruleBase = '/staff/triage-rules'
const rule = await step('emergency-rule', () => api('admin', 'POST', ruleBase, { ruleCode: 'M1603_SEIZURE', speciesCode: 'CAT',
  title: 'M1603虚构急症短路验证', predicate: { schemaVersion: '1', applicableSpecies: ['CAT'], expression: { fact: 'SYMPTOM', code: 'SEIZURE', operator: 'IS_PRESENT' } },
  riskLevel: 'EMERGENCY', fixedAdvice: '功能验证：请立即联系宠物医院；这是虚构测试场景，不是诊断。', sourceUrl: 'https://example.org/graduation/fictional-triage-fixture' }, 'emergency-rule', 201))
const submittedRule = await step('emergency-submit', () => api('admin', 'POST', `${ruleBase}/${rule.ruleId}/submit-review`, { version: rule.version }, 'emergency-submit'))
const approvedRule = await step('emergency-approve', () => api('doctor', 'POST', `${ruleBase}/${rule.ruleId}/review`, { version: submittedRule.version, decision: 'APPROVE', reviewNote: '仅用于明确虚构的流程短路验证。' }, 'emergency-approve'))
await step('emergency-enable', () => api('admin', 'POST', `${ruleBase}/${rule.ruleId}/enable`, { version: approvedRule.version }, 'emergency-enable'))
const emergencyText = '毕业设计虚构测试：猫咪现在正在抽搐。'
const preview = await api('admin', 'POST', ruleBase + '/test', { speciesCode: 'CAT', content: emergencyText, screeningAnswers: {} }, 'emergency-preview')
assert.ok(preview.results.some(item => item.ruleId === rule.ruleId && item.outcome === 'MATCHED'))
const emergencySession = await step('emergency-session', () => api('owner', 'POST', '/ai/sessions', { petId: pet.id, title: '急症零外呼（虚构测试）' }, 'emergency-session', 201))
const emergency = await turn('emergency', emergencySession.sessionId, emergencyText)
assert.equal(emergency.reply.source, 'RULE')
assert.equal(emergency.reply.riskLevel, 'EMERGENCY')
const emergencyCalls = localCalls(emergencySession.sessionId)
assert.equal(emergencyCalls.length, 0, 'no model call on emergency rule path')
await step('emergency-disable', async () => {
  const current = await api('admin', 'GET', `${ruleBase}/${rule.ruleId}`)
  return api('admin', 'POST', `${ruleBase}/${rule.ruleId}/disable`, { version: current.version, reason: '独立虚构短路验证结束，保留审核历史。' }, 'emergency-disable')
})
await step('offline', async () => {
  const current = await api('admin', 'GET', `${knowledge}/documents/${target.documentId}`)
  return api('admin', 'POST', `${knowledge}/documents/${target.documentId}/offline`, { version: current.version, reason: '真实下架过滤与旧引用保留验证。' }, 'offline')
})
const afterOffline = await step('after-offline', search)
assert.ok(afterOffline.candidates.every(item => ![unpublished.documentId, wrongSpecies.documentId, target.documentId].includes(item.documentId)))
const retained = await api('owner', 'GET', '/ai/messages/' + turns[0].messageId)
assert.deepEqual(retained.references, turns[0].references, 'offline does not mutate previous reference snapshots')
await publish('CAT-restored', target)

// Real Chrome renders the persisted reviewer, indexing and doctor transcript pages.
const require = createRequire(path.join(root, 'web/package.json'))
const { chromium } = require('@playwright/test')
const browser = await chromium.launch({ channel: 'chrome' })
try {
  async function pageFor(actor, url) {
    const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5173', viewport: { width: 1366, height: 950 } })
    const page = await context.newPage()
    await page.goto(url)
    await page.getByLabel('账号', { exact: true }).fill(access[actor])
    await page.getByLabel('密码', { exact: true }).fill(access.password)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await page.locator('.staff-header').waitFor()
    return page
  }
  const admin = await pageFor('admin', '/admin/knowledge/index?jobId=' + target.jobId)
  await admin.getByRole('heading', { name: '索引就绪', exact: true }).waitFor()
  await admin.getByText('发布状态 已发布', { exact: true }).waitFor()
  await admin.screenshot({ path: path.join(output, 'knowledge-index.png'), fullPage: true })
  const doctor = await pageFor('doctor', '/doctor/knowledge/documents')
  await doctor.getByRole('button', { name: '打开 ' + title('CAT-published'), exact: true }).click()
  await doctor.getByRole('button', { name: '打开第 1 版', exact: true }).click()
  await doctor.getByRole('region', { name: '正文版本', exact: true }).getByText('已批准', { exact: true }).waitFor()
  await doctor.screenshot({ path: path.join(output, 'knowledge-approved.png'), fullPage: true })
  await doctor.goto('/doctor/appointments')
  await doctor.getByRole('button', { name: '查看 ' + appointment.appointmentNo, exact: true }).click()
  await doctor.getByRole('button', { name: '读取关联问诊记录', exact: true }).click()
  await doctor.getByRole('heading', { name: '问诊回复', exact: true }).first().waitFor()
  assert.equal(await doctor.getByRole('heading', { name: '问诊回复', exact: true }).count(), 2)
  await doctor.getByText('AI 生成可能有误，请以线下诊断为主', { exact: true }).first().waitFor()
  for (const entry of await doctor.locator('details').all()) if ((await entry.textContent()).includes('历史引用')) await entry.evaluate(node => { node.open = true })
  await doctor.screenshot({ path: path.join(output, 'doctor-linked-transcript.png'), fullPage: true })
} finally { await browser.close() }
const report = { verified: true, fictional: true, completedAt: new Date().toISOString(),
  mode: '真实本机业务API、审核、BGE/Qdrant、DeepSeek与Chrome页面；无替身，无直接SQL修改业务状态',
  target, unpublished, wrongSpecies, petId: pet.id, sessionId: session.sessionId,
  appointmentId: appointment.id, appointmentNo: appointment.appointmentNo,
  rounds: turns.map(item => ({ messageId: item.messageId, replyId: item.reply.id, source: item.reply.source,
    referenceCount: item.references.length, disclaimerPresent: true })),
  calls: calls.map(({ id, kind, provider, model, status, promptTokens, completionTokens, cachedTokens, latencyMs }) =>
    ({ id, kind, provider, model, status, promptTokens, completionTokens, cachedTokens, latencyMs })),
  previousRoundInActualPrompt: true, unpublishedAndSpeciesFiltered: true, offlineFiltered: true,
  oldReferencesRetained: true, emergencySessionId: emergencySession.sessionId, emergencyCalls: emergencyCalls.length,
  screenshots: ['knowledge-index.png', 'knowledge-approved.png', 'doctor-linked-transcript.png'] }
await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n')
console.log('M16-03真实正常链与急症/下架检查完成，报告及截图已保存；服务故障独立验证另留证。')
