import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createDecipheriv, randomUUID } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { runDocker, sql, readEnv, sha256, s3, clinicalVersions, tableCounts } from './local-backup-lib.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const output = path.join(root, 'server/target/m1606')
const stateFile = path.join(root, '.local/m1606-recovery.json')
const backup = JSON.parse(await fs.readFile(path.join(root, '.local/m1606-backup.json'), 'utf8'))
const encrypted = await fs.readFile(backup.backupFile), key = await fs.readFile(backup.keyFile)
assert.equal(sha256(encrypted), backup.encryptedSha256)
assert.equal(encrypted.subarray(0, 5).toString(), 'PHBK1')
const decipher = createDecipheriv('aes-256-gcm', key, encrypted.subarray(5, 17)); decipher.setAuthTag(encrypted.subarray(17, 33))
let data
try { data = JSON.parse(gunzipSync(Buffer.concat([decipher.update(encrypted.subarray(33)), decipher.final()]), { maxOutputLength: 256 * 1024 * 1024 })) }
catch { throw new Error('备份解密/认证失败；恢复未开始，不输出明文') }
assert.equal(data.run, backup.run)
assert.equal(data.sourceProject, 'pet-hospital')
let state
try { state = JSON.parse(await fs.readFile(stateFile, 'utf8')) }
catch (error) { if (error.code !== 'ENOENT') throw error; state = { run: backup.run, keys: {}, objectKeys: [], jobs: [], startedAt: Date.now() } }
assert.equal(state.run, backup.run)
if (state.verified && state.workersReturnedDisabled) { console.log('本次隔离恢复已通过，保留原结果，不重复导入或重启。'); process.exit(0) }
async function save() { await fs.writeFile(stateFile + '.tmp', JSON.stringify(state, null, 2) + '\n'); await fs.rename(stateFile + '.tmp', stateFile) }
await save()
const project = 'pet-hospital-recovery-m1606', mysql = project + '-mysql-1', origin = 'http://127.0.0.1:18081'
const envFile = path.join(root, '.local/recovery-m1606.env')
const secretsDirectory = path.join(root, '.local/recovery-m1606')
await fs.mkdir(secretsDirectory, { recursive: true })
async function persistentFile(name, text) {
  const file = path.join(secretsDirectory, name)
  try { assert.equal(sha256(await fs.readFile(file)), sha256(text), 'existing recovery key must match encrypted backup') }
  catch (error) { if (error.code !== 'ENOENT') throw error; await fs.writeFile(file, text, { flag: 'wx', mode: 0o600 }) }
}
await persistentFile('jwt-private.pem', data.recoveryKeys.privateKey)
await persistentFile('jwt-public.pem', data.recoveryKeys.publicKey)
if (!state.environmentPrepared) {
  const config = await readEnv(path.join(root, '.local/delivery.env'))
  config.DELIVERY_SECRETS_PATH = secretsDirectory.replaceAll('\\', '/')
  config.PROFILE_PHONE_KEY_BASE64 = data.recoveryKeys.phoneKey ?? ''
  config.RECOVERY_WORKER_ENABLED = 'false'
  await fs.writeFile(envFile, Object.entries(config).map(([name, value]) => `${name}=${value}`).join('\n') + '\n', { flag: 'wx', mode: 0o600 })
  state.environmentPrepared = true; await save()
}
const composeArguments = ['compose', '--project-directory', root, '-p', project, '--env-file', envFile,
  '--env-file', path.join(root, '.local/delivery-images.env'), '-f', path.join(root, 'infra/prod.compose.yaml'), '-f', path.join(root, 'infra/recovery.compose.yaml')]
function compose(...args) { return runDocker([...composeArguments, ...args]) }
function checkTarget() {
  assert.equal(runDocker(['inspect', mysql, '--format', '{{index .Config.Labels "com.docker.compose.project"}}']).trim(), project)
  assert.notEqual(mysql, 'pet-hospital-mysql-1'); assert.notEqual(mysql, 'pet-hospital-delivery-mysql-1')
}
compose('config', '--quiet')
if (!state.databaseRestored) {
  console.log('启动全新恢复命名空间的数据服务；原演示和delivery组保持运行。')
  compose('up', '-d', '--wait', '--wait-timeout', '150', 'mysql', 'storage', 'qdrant', 'embedding')
  checkTarget()
  assert.equal(sql(mysql, 'SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE();'), '0', 'never overwrite an existing database')
  sql(mysql, data.dump, true)
  assert.deepEqual(tableCounts(mysql), data.counts, 'all 34 table row counts match the consistent snapshot before application startup')
  assert.deepEqual(clinicalVersions(mysql), data.versions, 'medical versions restored exactly')
  state.databaseRestored = true; await save()
}
checkTarget()
if (!state.initialStartup) {
  compose('up', '-d', '--wait', '--wait-timeout', '150')
  state.initialStartup = true; await save()
}
const config = await readEnv(envFile)
const storage = { endpoint: origin, bucket: 'pet-private', region: 'us-east-1', accessKey: config.S3_ACCESS_KEY, secretKey: config.S3_SECRET_KEY }
for (const object of data.objects) {
  const bytes = Buffer.from(object.bytes, 'base64'); assert.equal(sha256(bytes), object.hash)
  if (!state.objectKeys.includes(object.key)) {
    await s3(storage, 'PUT', object.key, {}, bytes)
    assert.equal(sha256(await s3(storage, 'GET', object.key)), object.hash)
    state.objectKeys.push(object.key); await save()
  }
}
console.log('MySQL和全部私有对象已真实恢复；34表计数与病历版本/对象哈希一致。')
const access = JSON.parse(await fs.readFile(path.join(root, '.local/demo-access.json'), 'utf8'))
const tokens = {}
async function operation(name) { if (!state.keys[name]) { state.keys[name] = randomUUID(); await save() } return state.keys[name] }
async function api(actor, method, endpoint, body, op, expected = 200) {
  const response = await fetch(origin + '/api/v1' + endpoint, { method,
    headers: { 'Content-Type': 'application/json', Origin: origin, ...(tokens[actor] ? { Authorization: 'Bearer ' + tokens[actor] } : {}),
      ...(op ? { 'Idempotency-Key': await operation(op) } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60000) })
  const envelope = await response.json()
  assert.equal(response.status, expected, `${method} ${endpoint}: ${envelope.code}`)
  assert.equal(envelope.code, 'OK'); return envelope.data
}
for (const actor of ['admin', 'owner']) {
  const login = await api(actor, 'POST', actor === 'owner' ? '/auth/user/login' : '/auth/web/login', { username: access[actor], password: access.password })
  tokens[actor] = login.accessToken
}
const recordId = data.versions[0].recordId
const history = await api('owner', 'GET', `/medical-records/${recordId}/versions`)
assert.equal(history.total, data.versions.filter(item => item.recordId === recordId).length)
const first = history.items.find(item => item.revisionNo === 1)
assert.ok(first)
const attachmentId = first.after.attachmentIds[0]
assert.ok(attachmentId)
const ticket = await api('owner', 'POST', `/files/${attachmentId}/download-ticket`, { businessType: 'MEDICAL_VERSION', businessId: first.id }, 'original-file-ticket')
assert.equal(new URL(ticket.url).origin, origin)
const download = await fetch(ticket.url); assert.equal(download.status, 200)
const originalHash = sha256(Buffer.from(await download.arrayBuffer()))
const hashInDatabase = sql(mysql, `SELECT sha256 FROM file_object WHERE id=${attachmentId};`)
assert.equal(originalHash, hashInDatabase)
function referenceFingerprint() {
  return sha256(sql(mysql, "SELECT id,knowledge_version_id,chunk_id,embedding_profile,title_snapshot,source_snapshot,content_snapshot FROM ai_reference ORDER BY id;"))
}
if (!state.referencesBefore) { state.referencesBefore = referenceFingerprint(); await save() }
const versions = sql(mysql, "SELECT CAST(id AS CHAR) FROM knowledge_version WHERE review_status='APPROVED' ORDER BY id;").split('\n').filter(Boolean)
assert.ok(versions.length >= 3)
for (const versionId of versions) {
  if (state.jobs.some(item => item.versionId === versionId)) continue
  const version = await api('admin', 'GET', '/staff/knowledge/versions/' + versionId)
  const receipt = await api('admin', 'POST', `/staff/knowledge/versions/${versionId}/index-jobs`,
    { version: version.metadata.version, embeddingProfile: '282583d976e07fd471f4701e15d20d0b15420790d84a3540bbc190686f3e1307' }, 'rebuild-' + versionId, 202)
  state.jobs.push({ versionId, jobId: receipt.jobId }); await save()
}
if (!state.restartFixturePrepared) {
  assert.equal(config.RECOVERY_WORKER_ENABLED, 'false', 'prepare lost leases before enabling recovery workers')
  const petId = sql(mysql, `SELECT CAST(p.id AS CHAR) FROM pet p JOIN sys_user u ON u.id=p.owner_user_id WHERE u.username='grad_demo_owner' AND p.status='ACTIVE' ORDER BY p.id LIMIT 1;`)
  assert.match(petId, /^[1-9][0-9]*$/)
  const session = await api('owner', 'POST', '/ai/sessions', { petId, title: '恢复重启未知外呼夹具（无真实调用）' }, 'lost-session', 201)
  const message = await api('owner', 'POST', `/ai/sessions/${session.sessionId}/messages`, { clientMessageId: await operation('lost-client'), content: '虚构恢复验证：只记录饮食和活动。', screeningAnswers: {} }, 'lost-message', 202)
  const callId = sql(mysql, 'SELECT CAST(COALESCE(MAX(id),0)+1 AS CHAR) FROM ai_call_log;')
  for (const id of [callId, message.userMessageId, session.sessionId, state.jobs[0].jobId]) assert.match(id, /^[1-9][0-9]*$/)
  sql(mysql, `UPDATE ai_message SET processing_status='PROCESSING',processing_token='m1606-lost-worker',lease_until=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 SECOND) WHERE id=${message.userMessageId};
    INSERT INTO ai_call_log(id,session_id,user_message_id,call_kind,business_ref,generation_no,provider,model,status,input_snapshot_json,started_at)
      VALUES(${callId},${session.sessionId},${message.userMessageId},'GENERATION','TURN:${message.userMessageId}',0,'DEEPSEEK','fixture-no-external-call','CALLING',JSON_OBJECT('fixture','M1606 unconfirmed outbound state; no actual provider request'),UTC_TIMESTAMP(3));
    UPDATE knowledge_index_job SET status='RUNNING',worker_token='m1606-lost-index-worker',lease_until=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 1 SECOND) WHERE id=${state.jobs[0].jobId};`)
  assert.equal(sql(mysql, "SELECT COUNT(*) FROM ai_message WHERE role='USER' AND processing_status IN ('QUEUED','PROCESSING');"), '1')
  state.lostMessageId = message.userMessageId; state.lostCallId = callId
  state.restartFixturePrepared = true; await save()
}
if (!state.workersRestarted) {
  const previousContainer = runDocker(['inspect', project + '-backend-1', '--format', '{{.Id}}']).trim()
  const text = await fs.readFile(envFile, 'utf8')
  assert.match(text, /^RECOVERY_WORKER_ENABLED=false$/m)
  await fs.writeFile(envFile, text.replace(/^RECOVERY_WORKER_ENABLED=false$/m, 'RECOVERY_WORKER_ENABLED=true'), { mode: 0o600 })
  compose('up', '-d', '--wait', '--wait-timeout', '150')
  const currentContainer = runDocker(['inspect', project + '-backend-1', '--format', '{{.Id}}']).trim()
  assert.notEqual(currentContainer, previousContainer, 'actual backend process/container restarted with preserved SQL state')
  state.workersRestarted = true; await save()
}
const deadline = Date.now() + 120000
let jobsReady = false
do {
  jobsReady = true
  for (const item of state.jobs) {
    const job = await api('admin', 'GET', '/staff/knowledge/index-jobs/' + item.jobId)
    if (job.status === 'FAILED') throw new Error('恢复索引失败：' + job.errorCode)
    if (job.status !== 'READY') jobsReady = false
    else assert.ok(job.indexedChunks > 0 && job.indexedChunks === job.expectedChunks)
  }
  if (!jobsReady) await new Promise(resolve => setTimeout(resolve, 1000))
} while (!jobsReady && Date.now() < deadline)
assert.ok(jobsReady)
assert.equal(sql(mysql, `SELECT processing_status FROM ai_message WHERE id=${state.lostMessageId};`), 'FAILED_UNKNOWN')
assert.equal(sql(mysql, `SELECT status FROM ai_call_log WHERE id=${state.lostCallId};`), 'FAILED_UNKNOWN')
assert.equal(sql(mysql, `SELECT COUNT(*) FROM ai_call_log WHERE user_message_id=${state.lostMessageId};`), '1', 'uncertain outbound does not auto-call again')
assert.equal(sql(mysql, `SELECT COUNT(*) FROM ai_message WHERE reply_to_id=${state.lostMessageId};`), '0')
assert.equal(sql(mysql, `SELECT COUNT(*) FROM knowledge_index_job WHERE id=${state.jobs[0].jobId} AND worker_token='m1606-lost-index-worker';`), '0')
const retrieval = await api('admin', 'POST', '/staff/knowledge/search-preview', { query: '如何记录宠物每天的饮食和活动观察', speciesCode: 'CAT', topK: 10 }, 'recovery-search')
assert.equal(retrieval.status, 'FOUND')
assert.ok(retrieval.candidates.every(item => item.speciesCode === 'CAT' || item.speciesCode === 'COMMON'))
assert.equal(referenceFingerprint(), state.referencesBefore, 'rebuilding vectors does not mutate old references')
assert.deepEqual(clinicalVersions(mysql), data.versions, 'original formal medical history remains immutable after restart')
const vectorCount = JSON.parse(runDocker(['exec', '-i', project + '-embedding-1', 'python', '-c',
  "import json,sys,urllib.request; c=json.load(sys.stdin); r=urllib.request.Request('http://qdrant:6333/collections/pet_knowledge_v1/points/count',data=b'{\"exact\":true}',headers={'api-key':c['key'],'Content-Type':'application/json'}); print(json.load(urllib.request.urlopen(r,timeout=5))['result']['count'])"], JSON.stringify({ key: config.QDRANT_API_KEY })))
const expectedChunks = Number(sql(mysql, "SELECT COUNT(*) FROM knowledge_chunk c WHERE EXISTS(SELECT 1 FROM knowledge_index_job j WHERE j.knowledge_version_id=c.knowledge_version_id AND j.status='READY' AND j.embedding_profile='282583d976e07fd471f4701e15d20d0b15420790d84a3540bbc190686f3e1307');"))
assert.equal(vectorCount, expectedChunks, 'rebuild has exact actual Qdrant point count')
for (const object of data.objects) assert.equal(sha256(await s3(storage, 'GET', object.key)), object.hash)
if (!state.workersReturnedDisabled) {
  const text = await fs.readFile(envFile, 'utf8')
  await fs.writeFile(envFile, text.replace(/^RECOVERY_WORKER_ENABLED=true$/m, 'RECOVERY_WORKER_ENABLED=false'), { mode: 0o600 })
  compose('up', '-d', '--wait', '--wait-timeout', '150')
  state.workersReturnedDisabled = true; await save()
}
const report = { verified: true, backupEncryptedSha256: backup.encryptedSha256, algorithm: backup.algorithm,
  recoveryProject: project, origin, sourcePreserved: true, restoredTableCountsExact: true, tablesIncludingFlyway: data.counts.length,
  medicalVersions: data.versions.length, medicalVersionHashesUnchanged: true, restoredObjects: data.objects.length,
  allObjectHashesExact: true, originalMedicalPdfSha256: originalHash, ownerHistoryAndPdfAccessible: true,
  actualQdrantPoints: vectorCount, expectedCurrentProfileChunks: expectedChunks, realIndexJobs: state.jobs.length,
  actualBackendRestart: true, lostIndexLeaseRecovered: true, uncertainAiStatus: 'FAILED_UNKNOWN',
  uncertainAiDidNotAutoRepeat: true, oldReferencesUnchanged: true, noRealModelCallDuringRecovery: true,
  recoveryWorkersDisabledAfterVerification: true,
  captureMs: backup.captureMs, recoveryMs: Date.now() - state.startedAt, completedAt: new Date().toISOString() }
await fs.mkdir(output, { recursive: true }); await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n')
state.verified = true; await save()
console.log('隔离恢复、病历双版/原PDF、真实向量重建及实际重启后的lease恢复/未知外呼停止全部通过。')
