import { createPool, assertSchema } from '@converter/backend/db'
import { hashPassword } from '@converter/backend/auth-crypto'
import { createTelegramBot } from '@converter/backend/telegram'
import { createApp } from './app.js'
import { createStorage } from '@converter/backend/storage'
import { PgBoss } from 'pg-boss'

const pool = createPool(process.env.DATABASE_URL)
if (!process.env.STORAGE_ROOT) throw new Error('STORAGE_ROOT is required')
const storage = createStorage(process.env.STORAGE_ROOT)
const boss = new PgBoss({
  connectionString: process.env.DATABASE_URL,
  schema: 'app_queue',
  migrate: false,
})
const publicOrigin = process.env.PUBLIC_ORIGIN
const authSecret = process.env.AUTH_SECRET
if (
  !publicOrigin ||
  !authSecret ||
  authSecret.length < 32 ||
  authSecret === 'replace-with-at-least-32-random-characters'
)
  throw new Error('PUBLIC_ORIGIN and a 32-character AUTH_SECRET are required')
const origin = new URL(publicOrigin)
const apiHost = process.env.API_HOST ?? '127.0.0.1'
const insecureLocal = process.env.ALLOW_INSECURE_LOCALHOST === '1'
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]'])
const secureCookies = !(
  insecureLocal &&
  origin.protocol === 'http:' &&
  localHosts.has(origin.hostname) &&
  localHosts.has(apiHost)
)
if (origin.protocol !== 'https:' && secureCookies)
  throw new Error(
    'PUBLIC_ORIGIN must use HTTPS outside explicit localhost mode',
  )
const telegramValues = [
  process.env.TELEGRAM_BOT_TOKEN,
  process.env.TELEGRAM_BOT_USERNAME,
  process.env.TELEGRAM_WEBHOOK_SECRET,
]
if (telegramValues.some(Boolean) && !telegramValues.every(Boolean))
  throw new Error('Telegram configuration must be complete')
const telegramEnabled = telegramValues.every(Boolean)
if (
  telegramEnabled &&
  (!/^[A-Za-z0-9_]{5,32}$/.test(process.env.TELEGRAM_BOT_USERNAME) ||
    process.env.TELEGRAM_WEBHOOK_SECRET.length < 32)
)
  throw new Error('Telegram configuration is invalid')
const app = createApp({
  pool,
  config: {
    authSecret,
    publicOrigin: origin.origin,
    secureCookies,
    dummyPasswordHash: await hashPassword('not-a-real-user-password'),
    telegramEnabled,
    telegramBotUsername: process.env.TELEGRAM_BOT_USERNAME,
    telegramWebhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET,
    conversion: { storage, boss },
  },
  telegram: telegramEnabled
    ? createTelegramBot(process.env.TELEGRAM_BOT_TOKEN)
    : {
        async sendMessage() {
          throw new Error('Telegram unavailable')
        },
      },
})
try {
  await assertSchema(pool)
  await boss.start()
  await app.listen({
    host: apiHost,
    port: Number(process.env.API_PORT ?? 3000),
  })
} catch (error) {
  app.log.error(error)
  process.exitCode = 1
  await app.close()
  await boss.stop()
  await pool.end()
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await app.close()
    await boss.stop()
    await pool.end()
  })
}
