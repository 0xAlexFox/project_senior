import { createPool, assertSchema } from '@converter/backend/db'
import { createApp } from './app.js'

const pool = createPool(process.env.DATABASE_URL)
const app = createApp()
try {
  await assertSchema(pool)
  await app.listen({
    host: process.env.API_HOST ?? '127.0.0.1',
    port: Number(process.env.API_PORT ?? 3000),
  })
} catch (error) {
  app.log.error(error)
  process.exitCode = 1
  await app.close()
  await pool.end()
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await app.close()
    await pool.end()
  })
}
