import { PgBoss } from 'pg-boss'

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
const boss = new PgBoss({
  connectionString: process.env.DATABASE_URL,
  schema: 'app_queue',
  migrate: true,
})
try {
  await boss.start()
} finally {
  await boss.stop()
}
