import { createPool, assertSchema } from '@converter/backend/db'
import { createStorage } from '@converter/backend/storage'
import { PgBoss } from 'pg-boss'
import { mkdir } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import {
  processConversion,
  maintenance,
  prewarmRunner,
} from './conversion-worker.js'

if (
  !process.env.STORAGE_ROOT ||
  !process.env.RUNNER_WORK_ROOT ||
  !process.env.RUNNER_IMAGE ||
  !isAbsolute(process.env.RUNNER_WORK_ROOT)
)
  throw new Error(
    'STORAGE_ROOT, absolute RUNNER_WORK_ROOT and RUNNER_IMAGE are required',
  )
const pool = createPool(process.env.DATABASE_URL)
const storage = createStorage(process.env.STORAGE_ROOT)
const workRoot = process.env.RUNNER_WORK_ROOT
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
  await mkdir(workRoot, { recursive: true, mode: 0o700 })
  await boss.start()
  await prewarmRunner(process.env.RUNNER_IMAGE)
  await maintenance(pool, boss, storage, { startup: true })
  await boss.work(
    'conversion',
    { batchSize: 1, pollingIntervalSeconds: 2 },
    async ([job]) => {
      await processConversion(
        pool,
        storage,
        process.env.RUNNER_IMAGE,
        workRoot,
        job.data.jobId,
      )
    },
  )
  const timer = setInterval(() => {
    void maintenance(pool, boss, storage).catch(() => {
      process.stderr.write('Conversion maintenance failed\n')
    })
  }, 60_000)
  timer.unref()
  process.stdout.write('Conversion worker ready\n')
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
