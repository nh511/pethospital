import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(root, 'web/package.json'))
const { chromium } = require('@playwright/test')
const access = JSON.parse(await fs.readFile(path.join(root, '.local/demo-access.json'), 'utf8'))
const format = instant => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(instant).map(item => [item.type, item.value]))
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` }
}
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5173', viewport: { width: 1366, height: 900 } })
  const page = await context.newPage()
  await page.goto('/login')
  await page.getByLabel('账号', { exact: true }).fill(access.doctor)
  await page.getByLabel('密码', { exact: true }).fill(access.password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.locator('.staff-header').waitFor()
  await page.goto('/doctor/schedule')
  await page.getByRole('heading', { name: '排班', exact: true }).waitFor()
  const startAt = Math.ceil(Date.now() / 60000) * 60000 + 12 * 60000
  const start = format(startAt)
  const end = format(startAt + 30 * 60000)
  assert.equal(start.date, end.date, 'prepare a single-day slot; retry tomorrow if near midnight')
  await page.getByLabel('排班日期（北京时间）', { exact: true }).fill(start.date)
  const query = page.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/v1/staff/slots')
  await page.getByRole('button', { name: '查询时段', exact: true }).click()
  const listed = await query
  assert.equal(listed.status(), 200)
  const rows = (await listed.json()).data.items
  let slot = rows.find(item => item.status === 'OPEN' && item.availableCount > 0 && Date.parse(item.startAt) > Date.now() + 5 * 60000)
  if (!slot) {
    let candidate = startAt
    for (const item of [...rows].sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))) {
      if (candidate < Date.parse(item.endAt) && candidate + 30 * 60000 > Date.parse(item.startAt)) {
        candidate = Date.parse(item.endAt)
      }
    }
    const availableStart = format(candidate)
    const availableEnd = format(candidate + 30 * 60000)
    assert.equal(availableStart.date, start.date, 'no same-day gap remains; preserve existing slots')
    assert.equal(availableEnd.date, start.date, 'a slot must end on the selected demonstration day')
    await page.getByLabel('开始', { exact: true }).fill(availableStart.time)
    await page.getByLabel('结束', { exact: true }).fill(availableEnd.time)
    await page.getByLabel('容量', { exact: true }).fill('2')
    const created = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/staff/slots')
    await page.getByRole('button', { name: '新建时段', exact: true }).click()
    const response = await created
    assert.equal(response.status(), 201, 'real doctor creates an available slot through Web')
    slot = (await response.json()).data
  }
  await page.getByRole('table', { name: '排班时段' }).waitFor()
  const output = path.join(root, 'server/target/local-demo')
  await page.screenshot({ path: path.join(output, 'web-demo-schedule.png'), fullPage: true })
  await fs.writeFile(path.join(root, '.local/demo-appointment-slot.json'), JSON.stringify({ date: start.date, slot }, null, 2))
  console.log('Actual doctor Web schedule is ready; slot details are in .local/demo-appointment-slot.json.')
  await context.close()
} finally { await browser.close() }
