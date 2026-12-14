import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const directory = path.join(root, 'doc/tasks')
const tasks = []
for (const name of fs.readdirSync(directory).filter(name => name.endsWith('.md')).sort()) {
  const file = path.join(directory, name), text = fs.readFileSync(file, 'utf8')
  for (const section of text.split(/(?=^### M\d{2}-\d{2}\s*$)/m).slice(1)) {
    const task = section.match(/^- \[([ x])\] (M\d{2}-\d{2}) (.+)$/m)
    if (!task) continue
    const links = [...section.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)]
      .filter(match => match[2].includes('evidence/'))
      .map(match => ({ label: match[1], target: path.resolve(directory, match[2].split('#')[0]) }))
    for (const link of links) assert.ok(fs.existsSync(link.target), `${task[2]} evidence link is missing`)
    if (task[1] === 'x') assert.ok(links.length > 0, `${task[2]} has no actual evidence link`)
    tasks.push({ id: task[2], title: task[3].trim(), completed: task[1] === 'x', module: task[2].slice(0, 3), name, links })
  }
}
tasks.sort((a, b) => a.id.localeCompare(b.id))
assert.equal(tasks.length, 136)
assert.equal(new Set(tasks.map(task => task.id)).size, 136)
const completed = tasks.filter(task => task.completed).length
let markdown = `# 验收证据索引\n\n由\`node tools/evidence-index.mjs\`从现有任务页的实际证据链接生成，不猜同名文件。当前勾选${completed}/136项；模块状态以[总体进度](../tasks/progress.md)及最终验收为准。历史证据中的计数/版本保留当时事实，最新运行态与修复另列，不把历史报告冒充本次重跑。\n\n最新集成证据：\n\n- [接口/表/功能追溯](M16-01.md)\n- [完整临床闭环](M16-02.md)\n- [真实RAG/模型与医生协同](M16-03.md)\n- [权限并发矩阵](M16-04.md)\n- [本机隔离部署](M16-05.md)\n- [加密备份与重启恢复](M16-06.md)\n- [下载票据重放修复](file-ticket-replay.md)\n\n`
for (const module of [...new Set(tasks.map(task => task.module))]) {
  const rows = tasks.filter(task => task.module === module)
  markdown += `## ${module}（${rows.filter(task => task.completed).length}/${rows.length}）\n\n| 任务 | 状态 | 实际证据 |\n|---|---|---|\n`
  for (const row of rows) {
    const evidence = row.links.map(link => `[${link.label.replaceAll('|', '／')}](${path.relative(path.join(root, 'doc/evidence'), link.target).replaceAll('\\', '/')})`).join('、') || '待验收'
    markdown += `| [${row.id} ${row.title.replaceAll('|', '／')}](../tasks/${row.name}#${row.id.toLowerCase()}) | ${row.completed ? '已验收' : '未勾选'} | ${evidence} |\n`
  }
  markdown += '\n'
}
const target = path.join(root, 'doc/evidence/README.md')
if (process.argv.includes('--check')) assert.ok(fs.existsSync(target) && fs.readFileSync(target, 'utf8') === markdown, '证据索引过期，请运行生成命令')
else fs.writeFileSync(target, markdown)
console.log(`证据索引：${completed}/136，完成项均有真实存在的任务证据链接。`)
