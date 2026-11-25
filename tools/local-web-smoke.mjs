import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(root, 'web/package.json'))
const { chromium } = require('@playwright/test')
const credentials = JSON.parse(await fs.readFile(path.join(root, '.local/demo-access.json'), 'utf8'))
const output = path.join(root, 'server/target/local-demo')
await fs.mkdir(output, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome' })
const results = []
try {
  for (const [role, username] of [['admin', credentials.admin], ['doctor', credentials.doctor]]) {
    const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5173', viewport: { width: 1366, height: 900 } })
    try {
      const page = await context.newPage()
      await page.goto('/login')
      await page.getByLabel('账号', { exact: true }).fill(username)
      await page.getByLabel('密码', { exact: true }).fill(credentials.password)
      const response = page.waitForResponse(value => value.url().endsWith('/api/v1/auth/web/login'))
      await page.getByRole('button', { name: '登录', exact: true }).click()
      assert.equal((await response).status(), 200, `${role} actual login`)
      await page.locator('.staff-header').waitFor()
      assert.match(new URL(page.url()).pathname, role === 'admin' ? /^\/admin/ : /^\/doctor/)
      const refresh = page.waitForResponse(value => value.url().endsWith('/api/v1/auth/refresh'))
      await page.reload()
      assert.equal((await refresh).status(), 200, `${role} actual refresh`)
      await page.locator('.staff-header').waitFor()
      await page.screenshot({ path: path.join(output, `web-${role}.png`), fullPage: true })
      if (role === 'admin') {
        await page.goto('/admin/doctors')
        const doctorSelect = page.locator('select').filter({ has: page.locator('option', { hasText: '演示医生' }) }).first()
        await doctorSelect.selectOption({ label: '演示医生' })
        assert.ok(await doctorSelect.inputValue(), 'real doctor selected')
        await page.screenshot({ path: path.join(output, 'web-doctors.png'), fullPage: true })
      } else {
        await page.goto('/doctor/schedule')
        await page.getByRole('heading', { name: '个人资料与排班', exact: true }).first().waitFor()
      }
      const cookies = await context.cookies()
      const refreshCookie = cookies.find(item => item.name === '__Host-pet_refresh')
      assert.ok(refreshCookie?.secure && refreshCookie.httpOnly)
      assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), [])
      await page.getByRole('button', { name: '退出', exact: true }).click()
      await page.waitForURL('**/login')
      results.push({ role, login: true, refresh: true, workspace: true, logout: true })
    } finally { await context.close() }
  }
  await fs.writeFile(path.join(output, 'web-smoke.json'), JSON.stringify({ mode: '本机真实Chrome与真实后端', results }, null, 2))
  console.log(`Local Web smoke passed: ${results.length} roles, real login/refresh/workspace/logout.`)
} finally { await browser.close() }
