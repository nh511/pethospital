import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = async name => JSON.parse((await fs.readFile(path.join(root, name), 'utf8')).replace(/^\uFEFF/, ''))
const access = await read('.local/demo-access.json')
const clinic = await read('server/target/local-demo/clinic-smoke.json')
assert.equal(clinic.verified, true, '先完成固定虚构预约的病历演示')
const api = async (method, route, token, body) => {
  const response = await fetch(`http://127.0.0.1:8080/api/v1${route}`, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000),
  })
  const result = await response.json()
  assert.equal(response.status, 200, `${method} ${route} HTTP状态`)
  assert.equal(result.code, 'OK', `${method} ${route}业务结果`)
  return result.data
}
const login = () => api('POST', '/auth/user/login', null, { username: access.owner, password: access.password })
const before = await login()
let fresh
try {
  const acrossRestart = process.argv.includes('--across-restart')
  if (acrossRestart) {
    console.log('已持有重启前的专用测试会话，仅保存在内存；等待本机后端先停止再恢复。')
    const deadline = Date.now() + 120000
    let observedDown = false
    let recovered = false
    while (Date.now() < deadline) {
      let healthy = false
      try {
        const response = await fetch('http://127.0.0.1:8080/actuator/health', { signal: AbortSignal.timeout(1000) })
        healthy = response.ok && (await response.json()).status === 'UP'
      } catch { /* 预期的本机重启窗口，不输出连接或会话信息。 */ }
      if (!healthy) observedDown = true
      if (healthy && observedDown) { recovered = true; break }
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    assert.ok(observedDown && recovered, '须实际观察后端停止和恢复，不能把原进程健康当成重启成功')
  }
  const routes = ['/pets', '/doctors', '/ai/sessions', '/notices',
    `/pets/${clinic.petId}/health-logs`, `/pets/${clinic.petId}/medical-records`,
    `/medical-records/${clinic.recordId}/versions`]
  const checked = []
  for (const route of routes) {
    const page = await api('GET', `${route}?page=1&pageSize=20`, before.accessToken)
    assert.equal(typeof page.total, 'number', `${route} total类型`)
    assert.ok(Number.isInteger(page.total) && page.total >= 0, `${route} total范围`)
    if (route === '/pets') assert.ok(page.items.some(item => item.id === clinic.petId && typeof item.id === 'string'))
    if (route.endsWith('/versions')) assert.equal(page.total, 2)
    checked.push({ route, total: page.total, totalType: typeof page.total })
  }
  fresh = await login()
  assert.equal(typeof fresh.expiresIn, 'number')
  assert.ok(fresh.expiresIn > 0 && Number.isInteger(fresh.expiresIn))
  assert.equal(typeof fresh.user.id, 'string')
  const report = { verified: true, acrossRestart, beforeExpiryType: typeof before.expiresIn,
    afterExpiryType: typeof fresh.expiresIn, retainedBearerVerified: acrossRestart, checked }
  await fs.writeFile(path.join(root, 'server/target/local-demo/json-runtime-smoke.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('真实HTTP数字契约通过：7类分页、Token有效期及大整数ID；专用测试会话将独立退出。')
} finally {
  if (fresh) await api('POST', '/auth/logout', fresh.accessToken)
  await api('POST', '/auth/logout', before.accessToken)
}
