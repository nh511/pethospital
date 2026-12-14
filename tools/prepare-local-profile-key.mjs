import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { readEnv, sql } from './local-backup-lib.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const original = await readEnv(path.join(root, '.env'))
const target = path.join(root, '.local/profile-phone.env')
function valid(value) {
  assert.ok(typeof value === 'string' && Buffer.from(value, 'base64').length === 32
    && Buffer.from(value, 'base64').toString('base64').replace(/=+$/, '') === value.replace(/=+$/, ''), '手机号密钥须为有效32字节Base64；不输出密钥')
}
if (original.PROFILE_PHONE_KEY_BASE64) {
  valid(original.PROFILE_PHONE_KEY_BASE64)
  console.log('保留.env中已配置的手机号加密密钥。')
  process.exit(0)
}
try {
  const current = await readEnv(target)
  valid(current.PROFILE_PHONE_KEY_BASE64)
  console.log('保留已有.local手机号加密密钥，不生成替代材料。')
  process.exit(0)
} catch (error) { if (error.code !== 'ENOENT') throw error }
assert.equal(sql('pet-hospital-mysql-1', 'SELECT COUNT(*) FROM sys_user WHERE phone_cipher IS NOT NULL;'), '0',
  '已有手机号密文但找不到原密钥；必须恢复实际密钥，不能轮换冒充恢复')
await fs.writeFile(target, 'PROFILE_PHONE_KEY_BASE64=' + randomBytes(32).toString('base64') + '\n', { flag: 'wx', mode: 0o600 })
console.log('已为零历史密文的本机环境准备持久随机手机号密钥；.env和现有账号未修改。')
