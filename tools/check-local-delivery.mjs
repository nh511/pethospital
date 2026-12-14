import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { deflateSync } from 'node:zlib'
import { docker } from './local-backup-lib.mjs'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const output = path.join(root, 'server/target/m1605')
const stateFile = path.join(root, '.local/delivery/check-state.json')
const origin = 'http://127.0.0.1:18080'
let state
try { state = JSON.parse(await fs.readFile(stateFile, 'utf8')) }
catch (error) { if (error.code !== 'ENOENT') throw error; state = { username: 'delivery_fixture_owner', password: randomBytes(24).toString('base64url') } }
async function save() { await fs.writeFile(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 }) }
await save()
let token
async function api(method, endpoint, body, expected = 200, key = randomUUID()) {
  const multipart = body instanceof FormData
  const response = await fetch(origin + '/api/v1' + endpoint, { method,
    headers: { ...(multipart ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Idempotency-Key': key },
    ...(body === undefined ? {} : { body: multipart ? body : JSON.stringify(body) }), signal: AbortSignal.timeout(20000) })
  const result = await response.json()
  assert.equal(response.status, expected, `${method} ${endpoint}: ${result.code}`)
  assert.equal(result.code, 'OK')
  return result.data
}
const services = ['mysql', 'qdrant', 'storage', 'embedding', 'backend', 'web']
const containers = JSON.parse(execFileSync(docker, ['inspect', ...services.map(name => `pet-hospital-delivery-${name}-1`)], { encoding: 'utf8', windowsHide: true }))
for (const item of containers) {
  assert.equal(item.State.Health?.Status, 'healthy', item.Name)
  for (const addresses of Object.values(item.NetworkSettings.Ports ?? {})) {
    for (const address of addresses ?? []) {
      assert.equal(item.Name, '/pet-hospital-delivery-web-1')
      assert.equal(address.HostIp, '127.0.0.1')
      assert.equal(address.HostPort, '18080')
    }
  }
}
const bindings = containers.flatMap(item => Object.values(item.NetworkSettings.Ports ?? {}).flatMap(value => value ?? []))
assert.equal(bindings.length, 1)
const schema = execFileSync(docker, ['exec', 'pet-hospital-delivery-mysql-1', 'sh', '-c',
  'MYSQL_PWD="$MYSQL_PASSWORD" mysql -h 127.0.0.1 -u "$MYSQL_USER" "$MYSQL_DATABASE" -N -B -e "SELECT COUNT(*),SUM(success=1) FROM flyway_schema_history WHERE version IS NOT NULL; SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name<>\'flyway_schema_history\';"'],
{ encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/)
assert.equal(schema[0], '8\t8')
assert.equal(schema[1], '33')
function migrationFingerprint() {
  return execFileSync(docker, ['exec', '-i', 'pet-hospital-delivery-mysql-1', 'sh', '-c',
    'MYSQL_PWD="$MYSQL_PASSWORD" mysql -h 127.0.0.1 -u "$MYSQL_USER" "$MYSQL_DATABASE" -N -B'],
  { input: "SELECT SHA2(GROUP_CONCAT(CONCAT(version,':',checksum,':',installed_on) ORDER BY installed_rank),256) FROM flyway_schema_history WHERE version IS NOT NULL;", encoding: 'utf8', windowsHide: true }).trim()
}
if (process.argv.includes('--verify-restart')) {
  const before = migrationFingerprint()
  execFileSync(docker, ['restart', 'pet-hospital-delivery-backend-1'], { windowsHide: true, stdio: 'ignore' })
  const deadline = Date.now() + 120000
  let ready = false
  do {
    const health = execFileSync(docker, ['inspect', 'pet-hospital-delivery-backend-1', '--format', '{{.State.Health.Status}}'], { encoding: 'utf8', windowsHide: true }).trim()
    ready = health === 'healthy'
    if (!ready) await new Promise(resolve => setTimeout(resolve, 1000))
  } while (!ready && Date.now() < deadline)
  assert.ok(ready, 'isolated backend restart must regain actual health')
  assert.equal(migrationFingerprint(), before, 'restart does not reapply existing migrations')
  state.restartVerified = true; await save()
}
const html = await fetch(origin + '/doctor/appointments')
assert.equal(html.status, 200, 'SPA deep link')
assert.match(await html.text(), /<div id="app"><\/div>/)
const policies = await api('GET', '/policies/current')
const policy = policies.items.find(item => item.purpose === 'PRIVACY')
assert.ok(policy)
if (!state.registered) {
  await api('POST', '/auth/user/register', { username: state.username, password: state.password,
    displayName: '隔离部署虚构主人', privacyPolicyVersion: policy.policyVersion }, 201)
  state.registered = true; await save()
}
const login = await api('POST', '/auth/user/login', { username: state.username, password: state.password })
token = login.accessToken
assert.equal(typeof login.expiresIn, 'number')
assert.equal(typeof login.user.id, 'string')
function png() {
  function chunk(type, bytes) {
    const payload = Buffer.concat([Buffer.from(type), bytes]); let crc = 0xffffffff
    for (const byte of payload) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0) }
    const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length)
    const checksum = Buffer.alloc(4); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
    return Buffer.concat([size, payload, checksum])
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(2, 0); header.writeUInt32BE(2, 4); header[8] = 8; header[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.alloc(14))), chunk('IEND', Buffer.alloc(0))])
}
const bytes = png()
if (!state.fileId) {
  const form = new FormData()
  form.append('purpose', new Blob(['HEALTH_LOG'], { type: 'text/plain' }))
  form.append('file', new Blob([bytes], { type: 'image/png' }), 'delivery-fixture.png')
  const file = await api('POST', '/files', form, 201)
  state.fileId = file.id; assert.equal(file.status, 'READY'); assert.ok(state.fileId); await save()
}
const ticket = await api('POST', `/files/${state.fileId}/download-ticket`, {})
assert.equal(new URL(ticket.url).origin, origin, 'public signer origin is identical to browser origin')
assert.match(new URL(ticket.url).pathname, /^\/pet-private\//)
const download = await fetch(ticket.url)
assert.equal(download.status, 200, 'real signed request passes through Nginx with original Host/path/query')
const actual = Buffer.from(await download.arrayBuffer())
assert.deepEqual(actual.subarray(0, 8), bytes.subarray(0, 8), 'server safely re-encodes PNG')
assert.match(state.fileId, /^[1-9][0-9]*$/)
const storedHash = execFileSync(docker, ['exec', '-i', 'pet-hospital-delivery-mysql-1', 'sh', '-c',
  'MYSQL_PWD="$MYSQL_PASSWORD" mysql -h 127.0.0.1 -u "$MYSQL_USER" "$MYSQL_DATABASE" -N -B'],
{ input: `SELECT sha256 FROM file_object WHERE id=${state.fileId} AND status='READY';`, encoding: 'utf8', windowsHide: true }).trim()
const actualHash = createHash('sha256').update(actual).digest('hex')
assert.equal(actualHash, storedHash, 'download is byte-identical to validated stored object')
const unsigned = new URL(ticket.url); unsigned.search = ''
assert.equal((await fetch(unsigned)).status, 403, 'private object is not publicly downloadable')
const logText = execFileSync(docker, ['logs', '--tail', '500', 'pet-hospital-delivery-web-1'], { encoding: 'utf8', windowsHide: true })
assert.ok(logText.includes('GET /pet-private/'), 'actual object requests reach safe Nginx access log')
assert.equal((logText.match(/X-Amz-Signature=|Bearer eyJ/g) ?? []).length, 0, 'logs must not retain signatures or tokens')
const require = createRequire(path.join(root, 'web/package.json'))
const { chromium } = require('@playwright/test')
const browser = await chromium.launch({ channel: 'chrome' })
await fs.mkdir(output, { recursive: true })
try {
  const page = await browser.newPage()
  await page.goto(origin + '/login')
  await page.getByRole('button', { name: '登录', exact: true }).waitFor()
  await page.screenshot({ path: path.join(output, 'same-origin-web.png'), fullPage: true })
} finally { await browser.close() }
const report = { verified: true, origin, services: containers.map(item => ({ name: item.Name.slice(1), imageId: item.Image, health: item.State.Health.Status })),
  onlyLoopbackEntry: true, successfulMigrations: 8, tables: 33, spaDeepLink: true,
  migrationsUnchangedAcrossRestart: state.restartVerified === true,
  actualLogin: true, numericExpiresIn: true, stringUserId: true, sameOriginSignedDownload: true,
  unsignedDownloadDenied: true, signedQueriesAbsentFromAccessLog: true, fileId: state.fileId, fileSha256: actualHash }
await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n')
console.log('六服务健康、33表/8迁移、真实登录、同源签名附件及存储哈希和私有访问拒绝全部通过。')
