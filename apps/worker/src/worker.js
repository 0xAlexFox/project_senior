import { createPool, assertSchema } from '@converter/backend/db'
import { PgBoss } from 'pg-boss'

const pool = createPool(process.env.DATABASE_URL)
const boss = new PgBoss({
  connectionString: process.env.DATABASE_URL,
  schema: 'app_queue',
  migrate: false,
})
boss.on('error', (error) => {
  const code =
    typeof error.code === 'string' && /^[A-Z0-9]{1,10}$/.test(error.code)
      ? error.code
      : 'UNKNOWN'
  process.stderr.write(`Queue background error: ${code}\n`)
})
try {
  await assertSchema(pool)
  await boss.start()
  process.stdout.write(
    'Worker foundation ready; conversion handlers are TASK-03\n',
  )
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
  await boss.stop()
  await pool.end()
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await boss.stop()
    await pool.end()
  })
}
