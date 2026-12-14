import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const secrets = new Set()
assert.ok(fs.existsSync(path.join(root, '.env')), '需要本机.env作为实际凭据检查来源，不输出其内容')
for (const name of ['.env', '.local/demo-services.env', '.local/profile-phone.env', '.local/delivery.env', '.local/recovery-m1606.env']) {
  const file = path.join(root, name)
  if (!fs.existsSync(file)) continue
  for (const row of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = row.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/)
    if (!match || !/(PASSWORD|SECRET|TOKEN|API_KEY|ACCESS_KEY|KEY_BASE64)/.test(match[1])) continue
    const value = match[2].trim().replace(/^(['"])(.*)\1$/, '$2')
    if (value.length >= 8 && !value.includes('CHANGE_ME')) secrets.add(value)
  }
}
for (const name of ['.local/jwt-private.pem', '.local/delivery/jwt-private.pem', '.local/recovery-m1606/jwt-private.pem']) {
  const file = path.join(root, name)
  if (fs.existsSync(file)) secrets.add(fs.readFileSync(file, 'utf8').trim())
}
const access = path.join(root, '.local/demo-access.json')
if (fs.existsSync(access)) {
  const password = JSON.parse(fs.readFileSync(access, 'utf8').replace(/^\uFEFF/, '')).password
  assert.ok(typeof password === 'string' && password.length >= 12, '演示密码来源格式不符合预期')
  secrets.add(password)
}
const deliveryAccess = path.join(root, '.local/delivery/check-state.json')
if (fs.existsSync(deliveryAccess)) {
  const password = JSON.parse(fs.readFileSync(deliveryAccess, 'utf8')).password
  assert.ok(typeof password === 'string' && password.length >= 12)
  secrets.add(password)
}
const releaseAccess = path.join(root, '.local/release-check.json')
if (fs.existsSync(releaseAccess)) {
  const password = JSON.parse(fs.readFileSync(releaseAccess, 'utf8')).password
  assert.ok(typeof password === 'string' && password.length >= 12)
  secrets.add(password)
}
assert.ok(secrets.size > 0, '没有可用于比对的本机凭据，不能报告检查通过')
const result = { sourceFiles: 0, xmlFiles: 0, localJsonReports: 0,
  sourceCredentialMatches: 0, productionSensitiveLoggingMatches: 0,
  reportCredentialMatches: 0, reportSensitivePatternMatches: 0 }
const containsSecret = text => [...secrets].some(value => text.includes(value))
const ignored = new Set(['.git', '.local', '.tools', 'node_modules', 'target', 'dist', '.pnpm-store',
  '.venv', '__pycache__', '.pytest_cache', 'test-results', 'playwright-report'])
function scanSources(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (ignored.has(entry.name) || entry.name === 'project.private.config.json'
      || entry.name.startsWith('.env') && entry.name !== '.env.example') continue
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) scanSources(file)
    else if (/\.(md|java|ts|mjs|js|json|xml|sql|vue|yml|yaml|ps1|py|sh|toml|txt|conf|wxml|wxss|css|html)$/.test(entry.name)
      || entry.name.endsWith('Dockerfile')) {
      const text = fs.readFileSync(file, 'utf8')
      result.sourceFiles++
      if (containsSecret(text)) result.sourceCredentialMatches++
      if (path.relative(root, file).replaceAll('\\', '/').startsWith('server/src/main/')) {
        result.productionSensitiveLoggingMatches += (text.match(
          /(?:console\.(?:log|debug)|log(?:ger)?\.(?:info|debug|warn|error))[^\r\n]*(?:password|secret|refreshToken|accessToken|authorization|apiKey)/gi) ?? []).length
      }
    }
  }
}
scanSources(root)
for (const name of ['server/target/surefire-reports', 'server/target/failsafe-reports',
  'server/target/local-demo', 'server/target/m1602', 'server/target/m1603', 'server/target/m1605', 'server/target/m1606', 'server/target/m1607']) {
  const directory = path.join(root, name)
  if (!fs.existsSync(directory)) continue
  for (const entry of fs.readdirSync(directory)) {
    const xml = /^TEST-.*\.xml$/.test(entry)
    const localJson = !name.endsWith('-reports') && entry.endsWith('.json')
    if (!xml && !localJson) continue
    const text = fs.readFileSync(path.join(directory, entry), 'utf8')
    if (xml) result.xmlFiles++
    if (localJson) result.localJsonReports++
    if (containsSecret(text)) result.reportCredentialMatches++
    result.reportSensitivePatternMatches += (text.match(/Bearer eyJ|[?&]X-Amz-Signature=|sk-[A-Za-z0-9]{24,}/g) ?? []).length
  }
}
const output = path.join(root, 'server/target/local-demo/sensitive-scan.json')
fs.mkdirSync(path.dirname(output), { recursive: true })
fs.writeFileSync(output, JSON.stringify({ scope: '真实本机凭据字面量、生产敏感日志及报告敏感模式检查；不等同于完整隐私审计', ...result }, null, 2) + '\n')
console.log(JSON.stringify(result))
assert.equal(result.sourceCredentialMatches + result.productionSensitiveLoggingMatches
  + result.reportCredentialMatches + result.reportSensitivePatternMatches, 0, '存在敏感匹配，需在本机检查；不输出匹配内容')
