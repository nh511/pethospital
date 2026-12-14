import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const directory = path.join(root, '.local/delivery')
const envFile = path.join(root, '.local/delivery.env')
const models = path.join(root, '.local/embedding/models')
await fs.access(path.join(models, '7999e1d3359715c523056ef9478215996d62a620/model.safetensors'))
await fs.mkdir(directory, { recursive: true })
try {
  await fs.access(envFile)
  await fs.access(path.join(directory, 'jwt-private.pem'))
  await fs.access(path.join(directory, 'jwt-public.pem'))
  console.log('保留已有隔离部署配置和密钥，不覆盖原.env。')
  process.exit(0)
} catch (error) { if (error.code !== 'ENOENT') throw error }
// An interrupted preparation must be inspected instead of replacing persistent keys.
for (const name of ['jwt-private.pem', 'jwt-public.pem']) {
  try { await fs.access(path.join(directory, name)); assert.fail('已有部分部署密钥，先检查中断状态；拒绝覆盖') }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}
const keys = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
await fs.writeFile(path.join(directory, 'jwt-private.pem'), keys.privateKey, { flag: 'wx', mode: 0o600 })
await fs.writeFile(path.join(directory, 'jwt-public.pem'), keys.publicKey, { flag: 'wx', mode: 0o600 })
const secret = () => randomBytes(32).toString('hex')
const config = { MYSQL_DATABASE: 'pethospital_delivery', MYSQL_USER: 'deliveryapp',
  MYSQL_PASSWORD: secret(), MYSQL_ROOT_PASSWORD: secret(), QDRANT_API_KEY: secret(),
  S3_ACCESS_KEY: 'delivery' + randomBytes(8).toString('hex'), S3_SECRET_KEY: secret(),
  EMBEDDING_INTERNAL_TOKEN: secret(), PROFILE_PHONE_KEY_BASE64: randomBytes(32).toString('base64'),
  DELIVERY_MODELS_PATH: models.replaceAll('\\', '/'), DELIVERY_SECRETS_PATH: directory.replaceAll('\\', '/') }
await fs.writeFile(envFile, Object.entries(config).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', { flag: 'wx', mode: 0o600 })
console.log('已生成隔离部署随机凭据和持久JWT密钥；原.env和原数据未修改，未输出凭据。')
