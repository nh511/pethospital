import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { createHash, createHmac } from 'node:crypto'
import path from 'node:path'

export const docker = process.env.PET_DOCKER_PATH || (process.platform === 'win32' && process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, 'Programs/DockerDesktop/resources/bin/docker.exe') : 'docker')
export const sha256 = value => createHash('sha256').update(value).digest('hex')
export function runDocker(args, input) {
  const result = spawnSync(docker, args, { input, encoding: 'utf8', windowsHide: true, timeout: 180000, maxBuffer: 128 * 1024 * 1024 })
  // A failed dump can contain clinical data in stdout: never throw the native result.
  if (result.status !== 0) throw new Error(`Docker操作未成功，退出码=${result.status ?? 'unavailable'}；详细内容不回显`)
  return result.stdout
}
export function sql(container, statement, root = false) {
  assert.match(container, /^pet-hospital(?:-recovery-m1606|-delivery)?-mysql-1$/)
  const command = root
    ? 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql --default-character-set=utf8mb4 -h 127.0.0.1 -u root "$MYSQL_DATABASE" -N -B --raw'
    : 'MYSQL_PWD="$MYSQL_PASSWORD" mysql --default-character-set=utf8mb4 -h 127.0.0.1 -u "$MYSQL_USER" "$MYSQL_DATABASE" -N -B --raw'
  return runDocker(['exec', '-i', container, 'sh', '-c', command], statement).trim()
}
export async function readEnv(file) {
  const result = {}
  for (const row of (await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const match = row.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/)
    if (match) result[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2')
  }
  return result
}
const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase())
const hmac = (key, value) => createHmac('sha256', key).update(value).digest()
export async function s3(config, method, objectKey = '', query = {}, body) {
  const endpoint = new URL(config.endpoint)
  assert.equal(endpoint.hostname, '127.0.0.1', 'backup/restore only uses explicitly local storage')
  assert.ok(['8333', '18081'].includes(endpoint.port))
  const uri = '/' + encode(config.bucket) + '/' + objectKey.split('/').map(encode).join('/')
  const parameters = Object.entries(query).map(([key, value]) => [encode(key), encode(String(value))])
    .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)
    .map(([key, value]) => key + '=' + value).join('&')
  const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '')
  const day = date.slice(0, 8), region = config.region ?? 'us-east-1'
  const payloadHash = sha256(body ?? Buffer.alloc(0))
  const signed = 'host;x-amz-content-sha256;x-amz-date'
  const headers = `host:${endpoint.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${date}\n`
  const canonical = `${method}\n${uri}\n${parameters}\n${headers}\n${signed}\n${payloadHash}`
  const scope = `${day}/${region}/s3/aws4_request`
  const signingKey = hmac(hmac(hmac(hmac('AWS4' + config.secretKey, day), region), 's3'), 'aws4_request')
  const signature = createHmac('sha256', signingKey).update(`AWS4-HMAC-SHA256\n${date}\n${scope}\n${sha256(canonical)}`).digest('hex')
  const response = await fetch(endpoint.origin + uri + (parameters ? '?' + parameters : ''), {
    method, headers: { 'x-amz-date': date, 'x-amz-content-sha256': payloadHash,
      Authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKey}/${scope}, SignedHeaders=${signed}, Signature=${signature}` },
    ...(body === undefined ? {} : { body }), signal: AbortSignal.timeout(20000), redirect: 'error',
  })
  if (!response.ok) throw new Error(`本机S3操作${method}失败，HTTP ${response.status}；不输出对象内容或认证信息`)
  return Buffer.from(await response.arrayBuffer())
}
export function xmlText(value) {
  return value.replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#([0-9]+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}
export function clinicalVersions(container) {
  const value = sql(container, `SELECT JSON_OBJECT('id',CAST(id AS CHAR),'recordId',CAST(record_id AS CHAR),'revision',revision_no,
    'hash',SHA2(CONCAT(COALESCE(CAST(before_content_json AS CHAR),''),':',CAST(after_content_json AS CHAR),':',reason),256))
    FROM medical_record_version ORDER BY record_id,revision_no;`)
  return value ? value.split('\n').map(row => JSON.parse(row)) : []
}
export function tableCounts(container) {
  const names = sql(container, "SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() ORDER BY table_name;").split('\n')
  assert.ok(names.length >= 33)
  for (const name of names) assert.match(name, /^[a-z_]+$/)
  return sql(container, names.map(name => `SELECT JSON_OBJECT('table','${name}','count',COUNT(*)) FROM ${name}`).join(' UNION ALL ') + ';')
    .split('\n').map(row => JSON.parse(row))
}
