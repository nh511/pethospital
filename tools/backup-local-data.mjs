import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { docker, runDocker, sql, readEnv, sha256, s3, xmlText, clinicalVersions, tableCounts } from './local-backup-lib.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stateFile = path.join(root, '.local/m1606-backup.json')
try {
  const old = JSON.parse(await fs.readFile(stateFile, 'utf8'))
  if (old.verified) { await fs.access(old.backupFile); await fs.access(old.keyFile); console.log('已有本次加密备份，保留原文件；未重复捕获数据。'); process.exit(0) }
} catch (error) { if (error.code !== 'ENOENT') throw error }
let profileKeys = {}
try { profileKeys = await readEnv(path.join(root, '.local/profile-phone.env')) }
catch (error) { if (error.code !== 'ENOENT') throw error }
const env = { ...profileKeys, ...await readEnv(path.join(root, '.env')) }
env.PROFILE_PHONE_KEY_BASE64 ||= profileKeys.PROFILE_PHONE_KEY_BASE64
const source = 'pet-hospital-mysql-1'
async function localKey(name, fileName) {
  const value = env[name]?.trim()
  if (value) {
    assert.ok(value.startsWith('file:'), 'persistent file JWT material is required for recovery')
    return value.startsWith('file://') ? fileURLToPath(value) : path.resolve(root, 'server', value.slice(5))
  }
  // Match JwtKeyMaterial discovery when Maven starts from server/.
  for (const directory of ['server/.local', '.local']) {
    const candidate = path.join(root, directory, fileName)
    try { await fs.access(candidate); return candidate } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  throw new Error('未找到实际持久JWT密钥；拒绝生成替代材料冒充恢复')
}
const recoveryKeys = { privateKey: await fs.readFile(await localKey('JWT_PRIVATE_KEY_LOCATION', 'jwt-private.pem'), 'utf8'),
  publicKey: await fs.readFile(await localKey('JWT_PUBLIC_KEY_LOCATION', 'jwt-public.pem'), 'utf8'),
  phoneKey: env.PROFILE_PHONE_KEY_BASE64 || null }
if (!recoveryKeys.phoneKey) assert.equal(sql(source, 'SELECT COUNT(*) FROM sys_user WHERE phone_cipher IS NOT NULL;'), '0', 'encrypted phone data requires its actual encryption key')
const config = { endpoint: 'http://127.0.0.1:8333', bucket: env.S3_BUCKET ?? 'pet-private', region: env.S3_REGION,
  accessKey: env.S3_ACCESS_KEY, secretKey: env.S3_SECRET_KEY }
const project = runDocker(['inspect', source, '--format', '{{index .Config.Labels "com.docker.compose.project"}}']).trim()
assert.equal(project, 'pet-hospital')
const backupDirectory = path.join(root, '.local/backups')
await fs.mkdir(path.join(backupDirectory, 'keys'), { recursive: true })
const run = randomUUID()
const backupFile = path.join(backupDirectory, run + '.phbk')
const keyFile = path.join(backupDirectory, 'keys', run + '.key')
const secret = randomBytes(32), iv = randomBytes(12)
// Keep only this source database briefly read-locked; the live services stay running.
const lock = spawn(docker, ['exec', '-i', source, 'sh', '-c',
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql --unbuffered --default-character-set=utf8mb4 -h 127.0.0.1 -u root -N -B'],
{ windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
let lockOutput = '', lockExpired = false
const ready = new Promise((resolve, reject) => {
  lock.on('error', () => reject(new Error('无法建立一致性只读锁')))
  lock.on('exit', code => { if (!lockOutput.includes('PHBK_LOCKED')) reject(new Error(`备份锁连接提前退出：${code}`)) })
  lock.stdout.on('data', chunk => { lockOutput += chunk.toString(); if (lockOutput.includes('PHBK_LOCKED')) resolve() })
  lock.stderr.on('data', () => { /* no credential or SQL output */ })
})
const lockTimer = setTimeout(() => { lockExpired = true; lock.stdin.end(); lock.kill() }, 60000)
lock.stdin.write("FLUSH TABLES WITH READ LOCK; SELECT 'PHBK_LOCKED';\n")
const startedAt = Date.now()
let dump, objects, inventory, versions, counts
try {
  await Promise.race([ready, new Promise((_, reject) => setTimeout(() => reject(new Error('备份锁等待超时')), 15000).unref())])
  const begin = Date.now()
  dump = runDocker(['exec', source, 'sh', '-c', 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqldump --default-character-set=utf8mb4 -h 127.0.0.1 -u root --single-transaction --skip-lock-tables --no-tablespaces --set-gtid-purged=OFF --hex-blob --skip-comments "$MYSQL_DATABASE"'])
  assert.ok(dump.includes('CREATE TABLE `medical_record_version`'))
  inventory = sql(source, "SELECT JSON_OBJECT('key',object_key,'hash',sha256) FROM file_object WHERE status='READY' AND deleted_at IS NULL ORDER BY object_key;")
    .split('\n').filter(Boolean).map(row => JSON.parse(row))
  versions = clinicalVersions(source)
  counts = tableCounts(source)
  if (!recoveryKeys.phoneKey) assert.equal(sql(source, 'SELECT COUNT(*) FROM sys_user WHERE phone_cipher IS NOT NULL;'), '0')
  assert.ok(versions.length >= 2, 'existing actual medical history must be backed up')
  const names = new Set()
  let continuation
  do {
    const xml = (await s3(config, 'GET', '', { 'list-type': '2', ...(continuation ? { 'continuation-token': continuation } : {}) })).toString()
    for (const match of xml.matchAll(/<Contents>[\s\S]*?<Key>([\s\S]*?)<\/Key>[\s\S]*?<\/Contents>/g)) names.add(xmlText(match[1]))
    continuation = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xmlText(xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/)?.[1] ?? '') : undefined
    if (continuation === '') throw new Error('S3分页缺少continuation token')
    assert.ok(names.size <= 1000, 'local bounded backup limit')
  } while (continuation)
  for (const item of inventory) assert.ok(names.has(item.key), 'READY file must exist in actual private storage')
  let total = 0; objects = []
  for (const key of [...names].sort()) {
    assert.ok(Date.now() - begin < 45000, 'release lock instead of taking an unbounded backup')
    const bytes = await s3(config, 'GET', key)
    total += bytes.length; assert.ok(total <= 256 * 1024 * 1024)
    const hash = sha256(bytes), metadata = inventory.find(item => item.key === key)
    if (metadata) assert.equal(hash, metadata.hash, 'actual object must match stored validation hash')
    objects.push({ key, hash, bytes: bytes.toString('base64') })
  }
  assert.ok(!lockExpired && lock.exitCode === null, 'capture must finish while the consistency lock remains held')
} finally {
  clearTimeout(lockTimer)
  lock.stdin.end('UNLOCK TABLES;\nquit\n')
  if (lock.exitCode === null) await Promise.race([new Promise(resolve => lock.once('exit', resolve)), new Promise(resolve => setTimeout(() => { lock.kill(); resolve() }, 3000).unref())])
}
const plaintext = gzipSync(Buffer.from(JSON.stringify({ format: 1, sourceProject: project, run, dump, inventory, versions, counts, objects, recoveryKeys })))
const cipher = createCipheriv('aes-256-gcm', secret, iv)
const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]), tag = cipher.getAuthTag()
const payload = Buffer.concat([Buffer.from('PHBK1'), iv, tag, encrypted])
function decrypt(value, key) {
  const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(5, 17)); decipher.setAuthTag(value.subarray(17, 33))
  return gunzipSync(Buffer.concat([decipher.update(value.subarray(33)), decipher.final()]), { maxOutputLength: 256 * 1024 * 1024 })
}
assert.equal(JSON.parse(decrypt(payload, secret)).run, run)
const corrupt = Buffer.from(payload); corrupt[corrupt.length - 1] ^= 1
assert.throws(() => decrypt(corrupt, secret), 'tampered encrypted backup must be rejected')
assert.throws(() => decrypt(payload, randomBytes(32)), 'wrong key must be rejected')
await fs.writeFile(keyFile, secret, { flag: 'wx', mode: 0o600 })
await fs.writeFile(backupFile, payload, { flag: 'wx', mode: 0o600 })
const result = { verified: true, run, backupFile, keyFile, algorithm: 'AES-256-GCM+gzip', encryptedSha256: sha256(payload),
  tables: counts.length, clinicalVersions: versions.length, objects: objects.length, readyFiles: inventory.length,
  tamperRejected: true, wrongKeyRejected: true, captureMs: Date.now() - startedAt, plaintextOnDisk: false }
await fs.writeFile(stateFile, JSON.stringify(result, null, 2) + '\n')
console.log(`加密备份完成：${counts.length}表、${versions.length}个病历版本、${objects.length}个真实私有对象；一致性锁已释放，未输出明文。`)
