import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const credentials = JSON.parse(await fs.readFile(path.join(root, '.local/demo-access.json'), 'utf8'))
const attemptPath = path.join(root, '.local/ai-demo-attempt.json')
const reportPath = path.join(root, 'server/target/local-demo/ai-smoke.json')
const content = '这是毕业设计功能验证。请简要说明如何记录宠物每天的饮食和活动观察，不要给出疾病诊断或用药建议。'
let token
async function api(method, endpoint, body, key) {
  const response = await fetch(`http://127.0.0.1:8080/api/v1${endpoint}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(key ? { 'Idempotency-Key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000),
  })
  const result = await response.json()
  if (!response.ok || result.code !== 'OK') throw new Error(`${method} ${endpoint}: HTTP ${response.status}, code=${result.code}`)
  return result.data
}
try {
  const old = JSON.parse(await fs.readFile(reportPath, 'utf8'))
  if (old.verified === true) { console.log('This fixed AI demonstration already passed; no additional model call was made.'); process.exit(0) }
} catch (error) { if (error.code !== 'ENOENT') throw error }
const login = await api('POST', '/auth/user/login', { username: credentials.owner, password: credentials.password })
token = login.accessToken
let attempt
try { attempt = JSON.parse(await fs.readFile(attemptPath, 'utf8')) }
catch (error) {
  if (error.code !== 'ENOENT') throw error
  attempt = { ownerUserId: login.user.id, petKey: randomUUID(), sessionKey: randomUUID(), messageKey: randomUUID(), clientMessageId: randomUUID() }
}
assert.equal(attempt.ownerUserId, login.user.id, 'resume only the same demonstration owner')
async function save() {
  await fs.writeFile(`${attemptPath}.tmp`, JSON.stringify(attempt, null, 2))
  await fs.rename(`${attemptPath}.tmp`, attemptPath)
}
await save()
const policies = await api('GET', '/policies/current')
const policy = policies.items.find(item => item.purpose === 'AI_SERVICE')
assert.ok(policy, 'current AI notice')
const consent = await api('POST', '/me/consents', { purpose: 'AI_SERVICE', policyVersion: policy.policyVersion, noticeHash: policy.noticeHash, action: 'ACCEPT' }, randomUUID())
assert.equal(consent.effective, true, 'explicit AI notice acceptance for this fictional demonstration')
if (!attempt.petId) {
  const pet = await api('POST', '/pets', { name: '毕设演示猫', speciesCode: 'CAT', sex: 'UNKNOWN', neutered: 'UNKNOWN', ownerHealthNotes: '仅用于毕业设计流程展示的虚构资料。' }, attempt.petKey)
  attempt.petId = pet.id; await save()
}
if (!attempt.sessionId) {
  const session = await api('POST', '/ai/sessions', { petId: attempt.petId, title: '本机真实AI演示（虚构资料）' }, attempt.sessionKey)
  attempt.sessionId = session.sessionId; await save()
}
if (!attempt.messageId) {
  const accepted = await api('POST', `/ai/sessions/${attempt.sessionId}/messages`, { clientMessageId: attempt.clientMessageId, content,
    screeningAnswers: { consciousness: 'UNKNOWN', breathingDifficulty: 'UNKNOWN', uncontrolledBleeding: 'UNKNOWN', suspectedPoisoning: 'UNKNOWN' } }, attempt.messageKey)
  attempt.messageId = accepted.userMessageId; await save()
}
console.log('Fixed fictional message is queued; only status reads follow, with no automatic model retry.')
const deadline = Date.now() + 100000
let detail
let previous
while (Date.now() < deadline) {
  detail = await api('GET', `/ai/messages/${attempt.messageId}`)
  if (previous !== detail.processingStatus) { console.log(`AI processing status: ${detail.processingStatus}`); previous = detail.processingStatus }
  if (detail.processingStatus === 'COMPLETED') break
  if (['FAILED', 'FAILED_UNKNOWN'].includes(detail.processingStatus)) throw new Error(`AI turn ended with ${detail.processingStatus}; code=${detail.errorCode}; no automatic retry`)
  await new Promise(resolve => setTimeout(resolve, 800))
}
assert.equal(detail?.processingStatus, 'COMPLETED', 'real worker must complete the turn')
assert.equal(detail.reply?.source, 'MODEL', 'a rule result cannot pass this model-backed reply check')
assert.ok(detail.reply?.content?.trim(), 'actual provider-backed visible reply')
assert.equal(detail.reply?.disclaimer, 'AI 生成可能有误，请以线下诊断为主', 'production fixed disclaimer must be present verbatim')
const report = { verified: true, mode: '本机真实DeepSeek，用户已授权的固定虚构资料', providerHost: 'api.deepseek.com',
  petId: attempt.petId, sessionId: attempt.sessionId, userMessageId: attempt.messageId, replyId: detail.reply.id,
  source: detail.reply.source, riskLevel: detail.reply.riskLevel, disclaimerPresent: true, generationNo: detail.generationNo }
await fs.mkdir(path.dirname(reportPath), { recursive: true })
await fs.writeFile(reportPath, JSON.stringify(report, null, 2))
await fs.writeFile(path.join(root, '.local/ai-demo-response.txt'), detail.reply.content)
console.log('Real AI demonstration passed. The reply is retained locally; no Key or token was printed.')
