import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(root, 'web/package.json'))
const { chromium } = require('@playwright/test')
const access = JSON.parse(await fs.readFile(path.join(root, '.local/demo-access.json'), 'utf8'))
const ai = JSON.parse(await fs.readFile(path.join(root, '.local/ai-demo-attempt.json'), 'utf8'))
const output = path.join(root, 'server/target/local-demo')
const reportPath = path.join(output, 'clinic-smoke.json')
function fictionalPdf() {
  const stream = 'BT /F1 12 Tf 24 150 Td (Fictional graduation demo attachment) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ]
  let body = '%PDF-1.4\n'
  const offsets = [0]
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(body))
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const xref = Buffer.byteLength(body)
  body += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`
  body += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  body += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body)
}
try {
  const report = JSON.parse(await fs.readFile(reportPath, 'utf8'))
  if (report.verified) { console.log('This fixed clinic demonstration already passed; no appointment or medical record was changed.'); process.exit(0) }
} catch (error) { if (error.code !== 'ENOENT') throw error }
let token
async function ownerApi(method, endpoint, body) {
  const response = await fetch(`http://127.0.0.1:8080/api/v1${endpoint}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(method === 'GET' ? {} : { 'Idempotency-Key': randomUUID() }) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000),
  })
  const result = await response.json()
  assert.equal(response.ok && result.code === 'OK', true, `${method} ${endpoint}: ${response.status}/${result.code}`)
  return result.data
}
const login = await ownerApi('POST', '/auth/user/login', { username: access.owner, password: access.password })
assert.equal(login.user.id, ai.ownerUserId)
token = login.accessToken
let appointment
const waitUntil = Date.now() + (process.argv.includes('--wait-for-appointment') ? 120000 : 0)
do {
  const appointments = await ownerApi('GET', '/appointments?page=1&pageSize=100')
  appointment = appointments.items.find(item => item.petId === ai.petId && ['PENDING', 'CONFIRMED', 'IN_CONSULTATION'].includes(item.status))
  if (appointment || Date.now() >= waitUntil) break
  await new Promise(resolve => setTimeout(resolve, 1000))
} while (Date.now() < waitUntil)
assert.ok(appointment, 'First submit one appointment for the fictional demonstration cat in WeChat developer tools.')
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5173', viewport: { width: 1366, height: 900 } })
  const page = await context.newPage()
  await page.goto('/login')
  await page.getByLabel('账号', { exact: true }).fill(access.doctor)
  await page.getByLabel('密码', { exact: true }).fill(access.password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.locator('.staff-header').waitFor()
  await page.goto('/doctor/appointments')
  await page.getByRole('button', { name: `查看 ${appointment.appointmentNo}`, exact: true }).click()
  if (appointment.status === 'PENDING') {
    await page.getByRole('button', { name: '确认预约', exact: true }).click()
    const confirmed = page.waitForResponse(response => response.url().endsWith(`/${appointment.id}/confirm`))
    await page.getByRole('button', { name: '确认提交', exact: true }).click()
    assert.equal((await confirmed).status(), 200)
  }
  if (appointment.status !== 'IN_CONSULTATION') {
    const allowedAt = Date.parse(appointment.scheduledStartAt) - 15 * 60000
    assert.ok(Number.isFinite(allowedAt), 'the real appointment must contain its scheduled start')
    if (Date.now() < allowedAt) {
      assert.ok(allowedAt - Date.now() <= 40 * 60000, 'appointment is too far in the future; resume near its real start window')
      console.log('Actual appointment confirmed; waiting for the server-defined 15-minute early-start window.')
      while (Date.now() < allowedAt) await new Promise(resolve => setTimeout(resolve, Math.min(5000, allowedAt - Date.now())))
      await page.reload()
      await page.getByRole('button', { name: `查看 ${appointment.appointmentNo}`, exact: true }).click()
    }
    await page.getByRole('button', { name: '开始诊疗', exact: true }).click()
    const started = page.waitForResponse(response => response.url().endsWith(`/${appointment.id}/start`))
    await page.getByRole('button', { name: '确认提交', exact: true }).click()
    assert.equal((await started).status(), 200)
  }
  await page.getByRole('heading', { name: '诊疗病历', exact: true }).waitFor()
  const diagnosis = '毕设演示记录，不构成真实临床诊断'
  for (const [label, value] of [['临床主诉', '虚构流程演示主诉'], ['检查结果', '虚构演示检查记录，不是真实检查结果'], ['诊断', diagnosis], ['治疗方案', '仅用于系统流程展示，不包含真实治疗建议']]) {
    await page.getByLabel(label, { exact: true }).fill(value)
  }
  const uploaded = fictionalPdf()
  await page.getByLabel('选择附件', { exact: true }).setInputFiles({ name: 'demo-check.pdf', mimeType: 'application/pdf', buffer: uploaded })
  await page.getByRole('button', { name: '上传附件', exact: true }).click()
  await page.getByText('demo-check.pdf', { exact: true }).waitFor()
  await page.getByRole('button', { name: '保存草稿', exact: true }).click()
  await page.getByText('草稿已保存。', { exact: true }).waitFor()
  await page.reload()
  await page.getByRole('button', { name: `查看 ${appointment.appointmentNo}`, exact: true }).click()
  assert.equal(await page.getByLabel('诊断', { exact: true }).inputValue(), diagnosis)
  await page.screenshot({ path: path.join(output, 'web-demo-draft.png'), fullPage: true })
  await page.getByRole('button', { name: '完成接诊', exact: true }).click()
  const completion = page.waitForResponse(response => response.url().endsWith(`/${appointment.id}/complete`))
  await page.getByRole('button', { name: '确认提交病历', exact: true }).click()
  const response = await completion
  assert.equal(response.status(), 200)
  const result = (await response.json()).data
  assert.equal(result.appointment.status, 'COMPLETED')
  const recordId = result.medicalRecordId
  await page.getByRole('link', { name: '查看正式病历', exact: true }).click()
  await page.getByRole('heading', { name: `病历 ${recordId}`, exact: true }).waitFor()
  await page.getByRole('button', { name: '修订病历', exact: true }).click()
  await page.getByLabel('修订原因', { exact: true }).fill('虚构演示更正，用于检查版本追溯')
  await page.getByLabel('诊断', { exact: true }).fill(`${diagnosis}（修订）`)
  await page.getByRole('button', { name: '提交修订', exact: true }).click()
  await page.getByText('修订已提交。', { exact: true }).waitFor()
  await page.screenshot({ path: path.join(output, 'web-demo-medical-history.png'), fullPage: true })
  const current = await ownerApi('GET', `/medical-records/${recordId}`)
  assert.equal(current.record.status, 'SUBMITTED')
  assert.equal(current.content.medicalRecord.diagnosis, `${diagnosis}（修订）`)
  const history = await ownerApi('GET', `/medical-records/${recordId}/versions?page=1&pageSize=20`)
  assert.equal(Number(history.total), 2)
  const original = history.items.find(item => item.revisionNo === 1)
  assert.equal(original.after.medicalRecord.diagnosis, diagnosis)
  const fileId = original.after.attachmentIds[0]
  assert.ok(fileId)
  const ticket = await ownerApi('POST', `/files/${fileId}/download-ticket`, { businessType: 'MEDICAL_VERSION', businessId: original.id })
  const download = await fetch(ticket.url, { signal: AbortSignal.timeout(15000) })
  assert.equal(download.status, 200)
  const received = Buffer.from(await download.arrayBuffer())
  assert.equal(received.equals(uploaded), true, 'real private object bytes must match the uploaded passive PDF')
  const finalAppointment = await ownerApi('GET', `/appointments/${appointment.id}`)
  assert.equal(finalAppointment.appointment.status, 'COMPLETED')
  const report = { verified: true, mode: '小程序人工预约+真实Chrome医生操作+真实MySQL/S3', appointmentId: appointment.id, appointmentNo: appointment.appointmentNo,
    petId: ai.petId, recordId, revisions: 2, originalVersionId: original.id, fileId,
    fileSha256: createHash('sha256').update(received).digest('hex'), status: 'COMPLETED', fictional: true }
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
  console.log('Actual clinic flow passed: confirmed, started, draft persisted, submitted, revised, and owner downloaded original-version bytes.')
  await context.close()
} finally { await browser.close() }
