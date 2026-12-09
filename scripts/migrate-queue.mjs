import { PgBoss } from 'pg-boss'

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
const boss = new PgBoss({
  connectionString: process.env.DATABASE_URL,
  schema: 'app_queue',
  migrate: true,
})
boss.on('error', (error) => {
  const code =
    typeof error.code === 'string' && /^[A-Z0-9]{1,10}$/.test(error.code)
      ? error.code
      : 'UNKNOWN'
  process.stderr.write(`Queue migration error: ${code}\n`)
})
try {
  await boss.start()
  await boss.createQueue('conversion', { retryLimit: 0, expireInSeconds: 180 })
} finally {
  await boss.stop()
}
