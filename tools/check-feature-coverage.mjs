import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = name => fs.readFileSync(path.join(root, name), 'utf8').replace(/^\uFEFF/, '')
const relative = name => path.relative(root, name).replaceAll('\\', '/')
const tasks = new Map()
for (const name of fs.readdirSync(path.join(root, 'doc/tasks')).filter(name => name.endsWith('.md'))) {
  const file = `doc/tasks/${name}`
  for (const match of read(file).matchAll(/^### (M\d{2}-\d{2})\s*\r?\n([\s\S]*?)(?=^### M\d{2}-\d{2}|^## |$(?![\s\S]))/gm)) {
    const [, id, body] = match
    const state = body.match(/^- \[([ x])\] M\d{2}-\d{2} (.+)$/m)
    if (!state) continue
    assert.ok(!tasks.has(id), `重复任务 ${id}`)
    const evidence = [...body.matchAll(/\]\(([^)#]*evidence\/[^)#]+\.md)(?:#[^)]*)?\)/g)]
      .map(item => relative(path.resolve(root, path.dirname(file), item[1])))
    tasks.set(id, { id, done: state[1] === 'x', title: state[2], file, evidence: [...new Set(evidence)] })
  }
}
assert.equal(tasks.size, 136)
const features = read('docs/01-functional-spec.md').split(/\r?\n/).map(line => line.split('|').map(value => value.trim()))
  .filter(columns => /^F\d{2}$/.test(columns[1] ?? '')).map(columns => ({ id: columns[1], description: columns[3] }))
const matrix = JSON.parse(read('doc/coverage/feature-matrix.json'))
assert.deepEqual(matrix.map(item => item.id).sort(), features.map(item => item.id).sort())
assert.equal(matrix.length, 19)
const gaps = []
const checked = new Map()
function task(id) {
  if (checked.has(id)) return checked.get(id)
  const item = tasks.get(id)
  if (!item?.done) gaps.push(`${id}:任务不存在或尚未验收`)
  if (!item?.evidence.length) gaps.push(`${id}:没有实际证据链接`)
  for (const file of item?.evidence ?? []) {
    if (!fs.existsSync(path.join(root, file)) || read(file).trim().length < 100) gaps.push(`${id}:证据文件缺失或内容不足 ${file}`)
  }
  checked.set(id, item)
  return item
}
const suites = []
for (const directory of ['server/target/surefire-reports', 'server/target/failsafe-reports']) {
  for (const filename of fs.readdirSync(path.join(root, directory)).filter(name => /^TEST-.*\.xml$/.test(name))) {
    const file = `${directory}/${filename}`
    const attrs = read(file).match(/<testsuite\b([^>]*)>/)?.[1]
    assert.ok(attrs, `无法读取实际测试报告 ${file}`)
    const values = Object.fromEntries([...attrs.matchAll(/([\w:.-]+)="([^"]*)"/g)].map(match => [match[1], match[2]]))
    suites.push({ file, name: values.name, tests: Number(values.tests), failures: Number(values.failures),
      errors: Number(values.errors), skipped: Number(values.skipped), timestamp: values.timestamp })
  }
}
const document = JSON.parse(read('doc/openapi.yaml'))
const operations = Object.entries(document.paths).flatMap(([route, item]) => Object.entries(item)
  .filter(([verb]) => ['get', 'post', 'put', 'patch', 'delete'].includes(verb))
  .map(([verb, operation]) => {
    const owner = operation['x-owner-task']
    const responsible = task(owner)
    const names = owner === 'M01-06' ? ['FoundationTest', 'HospitalLocationTest']
      : owner === 'M03-02' ? ['M0302IT', 'M0302LiveIT'] : [owner.replace('-', '') + 'IT', owner.replace('-', '') + 'Test']
    const tests = suites.filter(suite => names.some(name => suite.name.endsWith('.' + name)))
    if (!tests.length || tests.some(suite => suite.tests <= 0 || suite.failures || suite.errors || suite.skipped)) gaps.push(`${verb.toUpperCase()} ${route}:缺少通过的责任测试套件`)
    if (operation['x-implementation-status'] !== 'IMPLEMENTED') gaps.push(`${verb.toUpperCase()} ${route}:尚未实现`)
    return { operation: `${verb.toUpperCase()} ${route}`, owner, evidence: responsible?.evidence ?? [], tests,
      testScope: '责任任务的实际通过套件；不推定逐HTTP动作命中次数或分支覆盖率' }
  }))
assert.equal(operations.length, 158)
const coverage = matrix.map(item => {
  assert.ok(item.backendTasks.length && item.pageTasks.length, `${item.id}必须同时有后端和页面`)
  return { ...features.find(feature => feature.id === item.id),
    backend: item.backendTasks.map(task), pages: item.pageTasks.map(task),
    operations: operations.filter(operation => item.backendTasks.includes(operation.owner)).map(operation => operation.operation) }
})
const structure = JSON.parse(read('server/target/local-demo/static-coverage-precheck.json'))
const database = JSON.parse(read('server/target/local-demo/mysql-schema-precheck.json'))
assert.equal(structure.runtime?.registeredCount, 158, '须先核对实际运行态158接口')
assert.deepEqual(structure.runtime.missing, [])
assert.deepEqual(structure.runtime.extra, [])
assert.deepEqual(structure.runtime.numericIds, [])
assert.deepEqual(structure.runtime.numericIdParameters, [])
assert.deepEqual([...database.tables].sort(), [...structure.tables].sort(), '当前真实数据库表名必须逐项对应DDL')
assert.equal(database.tables.length, 33)
assert.equal(database.migrations.length, 8)
assert.ok(database.migrations.every(item => item.success), '当前8条迁移必须全部成功')
const report = {
  scope: 'M16-01功能、责任任务、证据和实际测试报告追溯；页面证据的真实服务/单元边界见各记录，端到端闭环另由M16-02/03验收',
  featureCount: coverage.length, operationCount: operations.length, gaps, features: coverage, operations,
  structure: { registeredOperations: structure.runtime.registeredCount, tables: database.tables,
    migrations: database.migrations, numericIdentifierFields: 0, numericIdentifierParameters: 0 },
  routeInvocationCoverage: { measured: false, reason: 'JUnit套件通过不能换算为每个HTTP动作的独立调用命中率；未将未计量误报为零未测' },
}
fs.mkdirSync(path.join(root, 'doc/coverage'), { recursive: true })
fs.writeFileSync(path.join(root, 'doc/coverage/M16-01.json'), JSON.stringify(report, null, 2) + '\n')
const lines = ['# M16-01功能与证据追溯', '', report.scope, '',
  `功能${report.featureCount}/19，方法路径${report.operationCount}/158，差异${gaps.length}项。`, '',
  '当前真实MySQL33表与DDL逐项一致、8条迁移成功；实际运行态158条路径无差异，自动文档ID元数据正确。', '',
  '| 功能 | 后端任务 | 必要页面任务 | 证据 |', '|---|---|---|---|']
for (const item of coverage) {
  const evidence = [...new Set([...item.backend, ...item.pages].flatMap(task => task?.evidence ?? []))]
  lines.push(`| ${item.id} | ${item.backend.map(task => task?.id).join('、')} | ${item.pages.map(task => task?.id).join('、')} | ${evidence.map(file => `[${path.basename(file, '.md')}](../../${file})`).join('、')} |`)
}
lines.push('', '## 差异与计量边界', '', ...(gaps.length ? gaps.map(gap => `- ${gap}`) : ['- 未发现缺失/未验收责任任务、缺失证据、未实现接口或缺少通过责任套件的接口。']),
  '- 本报告列出每项方法路径的责任套件及XML时间；历史套件不冒充本次重新执行。',
  '- 逐HTTP动作调用计数/分支覆盖率未单独计量，不据套件通过宣称每个HTTP动作均已全面端到端实测。',
  '- 小程序页面单元/原生编译、真实Web联调和M15-12人工结果分别见对应记录，未将wx替身当成真实页面。', '')
fs.writeFileSync(path.join(root, 'doc/coverage/M16-01.md'), lines.join('\n'))
console.log(JSON.stringify({ features: coverage.length, operations: operations.length, linkedTasks: checked.size, gaps }))
assert.equal(gaps.length, 0, '存在覆盖差异，不能据此验收M16-01')
