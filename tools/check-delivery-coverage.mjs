import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = name => fs.readFileSync(path.join(root, name), 'utf8')
const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
const design = []
for (const line of read('docs/03-api-design.md').split(/\r?\n/)) {
  const columns = line.split('|').map(value => value.trim().replaceAll('`', ''))
  if (!columns[2]?.startsWith('/')) continue
  const verbs = columns[1].split('/')
  assert.ok(verbs.every(verb => methods.has(verb)), `未知设计方法：${columns[1]}`)
  for (const verb of verbs) design.push(`${verb} ${columns[2]}`)
}
const spec = JSON.parse(read('doc/openapi.yaml'))
const operations = []
for (const [route, item] of Object.entries(spec.paths)) {
  for (const [verb, operation] of Object.entries(item)) {
    if (!methods.has(verb.toUpperCase())) continue
    operations.push({ key: `${verb.toUpperCase()} ${route}`, ownerTask: operation['x-owner-task'],
      declaredStatus: operation['x-implementation-status'] })
  }
}
assert.equal(new Set(design).size, design.length, '设计中不得重复方法与路径')
const declared = new Set(design)
const actual = new Set(operations.map(item => item.key))
const missing = [...declared].filter(key => !actual.has(key))
const extra = [...actual].filter(key => !declared.has(key))
const migrationRoot = path.join(root, 'server/src/main/resources/db/migration')
const migrations = fs.readdirSync(migrationRoot).filter(name => /^V\d+__.*\.sql$/.test(name))
const tables = migrations.flatMap(name => [...fs.readFileSync(path.join(migrationRoot, name), 'utf8')
  .matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`?(\w+)/gi)].map(match => match[1]))
assert.equal(new Set(tables).size, tables.length, '基线DDL不得重复建表')
const report = {
  scope: '静态设计、契约及DDL对照；不代表运行时授权、迁移成功或页面联调验收',
  designCount: design.length, contractCount: operations.length,
  implementedDeclarations: operations.filter(item => item.declaredStatus === 'IMPLEMENTED').length,
  missing, extra, migrations, tableCount: tables.length, tables: tables.sort(), operations,
}
if (process.argv.includes('--runtime')) {
  const runtime = JSON.parse(read('server/target/local-demo/runtime-openapi-precheck.json').replace(/^\uFEFF/, ''))
  const registered = Object.entries(runtime.paths).flatMap(([route, item]) => {
    if (!route.startsWith('/api/v1/')) return []
    return Object.keys(item).filter(verb => methods.has(verb.toUpperCase()))
      .map(verb => `${verb.toUpperCase()} ${route.slice('/api/v1'.length)}`)
  })
  const identifier = name => name === 'id' || name.endsWith('Id') || name.endsWith('Ids')
  const numericIds = []
  for (const [name, schema] of Object.entries(runtime.components?.schemas ?? {})) {
    for (const [field, value] of Object.entries(schema.properties ?? {})) {
      const type = value.type === 'array' ? value.items?.type : value.type
      if (identifier(field) && type === 'integer') numericIds.push(`${name}.${field}`)
    }
  }
  const numericIdParameters = []
  for (const [route, item] of Object.entries(runtime.paths)) {
    for (const [verb, operation] of Object.entries(item)) {
      if (!methods.has(verb.toUpperCase())) continue
      for (const parameter of [...(item.parameters ?? []), ...(operation.parameters ?? [])]) {
        const schema = parameter.schema
        const type = schema?.type === 'array' ? schema.items?.type : schema?.type
        if (parameter.name && identifier(parameter.name) && type === 'integer') {
          numericIdParameters.push(`${verb.toUpperCase()} ${route} ${parameter.name}`)
        }
      }
    }
  }
  report.runtime = { scope: '真实Springdoc路由及ID类型，不代替权限、事务或客户端验收',
    registeredCount: registered.length, missing: design.filter(key => !registered.includes(key)),
    extra: registered.filter(key => !declared.has(key)), numericIds, numericIdParameters }
}
const output = path.join(root, 'server/target/local-demo/static-coverage-precheck.json')
fs.mkdirSync(path.dirname(output), { recursive: true })
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
assert.equal(design.length, 158)
assert.equal(operations.length, 158)
assert.deepEqual(missing, [])
assert.deepEqual(extra, [])
assert.equal(report.implementedDeclarations, 158)
assert.equal(tables.length, 33)
assert.equal(migrations.length, 8)
if (report.runtime) {
  assert.equal(report.runtime.registeredCount, 158)
  assert.deepEqual(report.runtime.missing, [])
  assert.deepEqual(report.runtime.extra, [])
  assert.deepEqual(report.runtime.numericIds, [])
  assert.deepEqual(report.runtime.numericIdParameters, [])
  console.log('真实Springdoc对照通过：158个路由无差异，模型及参数ID均未标为整数。')
}
console.log('静态对照通过：158个设计动作与契约一致，33张业务表，8个迁移；不代替权限、事务及页面验收。')
