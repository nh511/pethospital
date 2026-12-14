import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { sql, readEnv, sha256 } from './local-backup-lib.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const access = JSON.parse(await fs.readFile(path.join(root, '.local/demo-access.json'), 'utf8'))
const stateFile = path.join(root, '.local/release-check.json'), origin = 'http://127.0.0.1:8080'
const artifact = sha256(await fs.readFile(path.join(root, 'server/target/pet-hospital-0.1.0-SNAPSHOT.jar')))
let state
try { state = JSON.parse(await fs.readFile(stateFile, 'utf8')) }
catch (error) { if (error.code !== 'ENOENT') throw error; state = { username: 'release_fixture_' + randomUUID().slice(0, 8), password: randomBytes(24).toString('base64url') } }
async function save() { await fs.writeFile(stateFile, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 }) }
await save()
const tokens = {}
async function api(actor, method, endpoint, body, operation, expected = 200) {
  const response = await fetch(origin + '/api/v1' + endpoint, { method,
    headers: { 'Content-Type': 'application/json', ...(tokens[actor] ? { Authorization: 'Bearer ' + tokens[actor] } : {}),
      ...(operation ? { 'Idempotency-Key': operation } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000) })
  const result = await response.json()
  assert.equal(response.status, expected, `${method} ${endpoint}: ${result.code}`)
  assert.equal(result.code, 'OK'); return result.data
}
const owner = await api('owner', 'POST', '/auth/user/login', { username: access.owner, password: access.password })
tokens.owner = owner.accessToken
const before = await api('owner', 'GET', '/me')
try {
  if (process.argv.includes('--wait-for-restart')) {
    console.log('独立Bearer会话已准备，等待本机后端实际重启；不会输出Token。')
    const deadline = Date.now() + 180000
    let down = false, back = false
    do {
      let up = false
      try { up = (await fetch(origin + '/actuator/health', { signal: AbortSignal.timeout(1000) })).ok } catch { /* observe actual downtime */ }
      if (!up) down = true
      if (down && up) back = true
      if (!back) await new Promise(resolve => setTimeout(resolve, 500))
    } while (!back && Date.now() < deadline)
    assert.ok(down && back, 'must observe actual service restart and recovery')
  }
  const after = await api('owner', 'GET', '/me')
  assert.equal(after.version, before.version)
  assert.equal(after.phoneMasked, before.phoneMasked)
  assert.match(owner.user.id, /^[1-9][0-9]*$/)
  const attachment = JSON.parse(sql('pet-hospital-mysql-1', `SELECT JSON_OBJECT('fileId',CAST(b.file_id AS CHAR),'versionId',CAST(v.id AS CHAR),'hash',f.sha256)
    FROM file_binding b JOIN medical_record_version v ON v.id=b.business_id JOIN file_object f ON f.id=b.file_id
    WHERE b.business_type='MEDICAL_VERSION' AND b.owner_user_id=${owner.user.id} AND v.revision_no=1 ORDER BY v.id LIMIT 1;`))
  const operation = randomUUID(), body = { businessType: 'MEDICAL_VERSION', businessId: attachment.versionId }
  await api('owner', 'POST', `/files/${attachment.fileId}/download-ticket`, body, operation)
  const renewed = await api('owner', 'POST', `/files/${attachment.fileId}/download-ticket`, body, operation)
  const response = await fetch(renewed.url); assert.equal(response.status, 200)
  assert.equal(sha256(Buffer.from(await response.arrayBuffer())), attachment.hash)
  assert.equal(sql('pet-hospital-mysql-1', `SELECT COUNT(*) FROM audit_log WHERE actor_user_id=${owner.user.id} AND operation_key='${operation}';`), '1')
  const policies = await api('fixture', 'GET', '/policies/current')
  const privacy = policies.items.find(item => item.purpose === 'PRIVACY'); assert.ok(privacy)
  if (!state.registered) {
    await api('fixture', 'POST', '/auth/user/register', { username: state.username, password: state.password,
      displayName: '虚构手机号加密验证账号', privacyPolicyVersion: privacy.policyVersion }, undefined, 201)
    state.registered = true; await save()
  }
  const fixture = await api('fixture', 'POST', '/auth/user/login', { username: state.username, password: state.password })
  tokens.fixture = fixture.accessToken
  assert.match(fixture.user.id, /^[1-9][0-9]*$/)
  let profile = await api('fixture', 'GET', '/me')
  const phone = '13000000000' // Explicit fictional fixture; never sent to SMS or a model.
  if (state.checkedArtifact !== artifact) {
    profile = await api('fixture', 'PATCH', '/me', { version: profile.version, phone })
  }
  assert.equal(profile.phoneMasked, '130****0000')
  const bytes = Buffer.from(sql('pet-hospital-mysql-1', `SELECT HEX(phone_cipher) FROM sys_user WHERE id=${fixture.user.id};`), 'hex')
  assert.equal(bytes[0], 1)
  assert.ok(!bytes.includes(Buffer.from(phone)), 'database must not store fixture phone as plaintext')
  let profileKeys = {}
  try { profileKeys = await readEnv(path.join(root, '.local/profile-phone.env')) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  const config = { ...profileKeys, ...await readEnv(path.join(root, '.env')) }
  config.PROFILE_PHONE_KEY_BASE64 ||= profileKeys.PROFILE_PHONE_KEY_BASE64
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(config.PROFILE_PHONE_KEY_BASE64, 'base64'), bytes.subarray(1, 13))
  cipher.setAuthTag(bytes.subarray(bytes.length - 16))
  const plaintext = Buffer.concat([cipher.update(bytes.subarray(13, bytes.length - 16)), cipher.final()]).toString()
  assert.ok(plaintext === phone, 'actual server ciphertext authenticates with configured persistent key')
  state.checkedArtifact = artifact; await save()
  assert.equal((await fetch('http://127.0.0.1:5173')).status, 200)
  const report = { verified: true, artifactSha256: artifact, checkedAt: new Date().toISOString(),
    oldBearerSurvivesActualRestart: process.argv.includes('--wait-for-restart'), ownerProfileUnchanged: true,
    repeatedTicket200: true, oneTicketAudit: true, actualOriginalPdfHash: attachment.hash,
    phonePersistentKeyConfigured: true, fictionalProfileEncryptedAtRest: true, authenticatedDecryptionRoundtrip: true,
    webStatus: 200, noModelCall: true }
  await fs.mkdir(path.join(root, 'server/target/m1607'), { recursive: true })
  await fs.writeFile(path.join(root, 'server/target/m1607/runtime.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('本机新版本验证通过：重启会话、原版PDF同键续签、虚构手机号加密/解密及Web正常；原主人资料未改。')
} finally {
  for (const actor of ['fixture', 'owner']) if (tokens[actor]) await api(actor, 'POST', '/auth/logout')
}
