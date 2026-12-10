import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readFile, mkdtemp, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PgBoss } from 'pg-boss'
import { createPool, assertSchema } from '@converter/backend/db'
import { createStorage } from '@converter/backend/storage'
import { randomStorageKey } from '@converter/backend/conversions'
import {
  maintenance,
  processConversion,
} from '../../apps/worker/src/conversion-worker.js'
import { hashPassword } from '@converter/backend/auth-crypto'
import { createFakeTelegram } from '@converter/backend/telegram'
import { createApp } from '../../apps/api/src/app.js'

const origin = 'http://127.0.0.1:5173'

function multipart(file, filename, conversion, save) {
  const boundary = `conversion-${randomUUID()}`
  const fields = [
    ['conversion', Buffer.from(conversion)],
    ['file', file, filename],
  ]
  if (save !== undefined)
    fields.push(['save_to_profile', Buffer.from(String(save))])
  const chunks = []
  for (const [name, value, nameOfFile] of fields) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"${nameOfFile ? `; filename="${nameOfFile}"\r\nContent-Type: application/octet-stream` : ''}\r\n\r\n`,
      ),
    )
    chunks.push(value, Buffer.from('\r\n'))
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`))
  return {
    payload: Buffer.concat(chunks),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  }
}

test('TASK-03 PostgreSQL, HTTP, queue, isolated runner and private download', async () => {
  if (!process.env.DATABASE_URL || !process.env.RUNNER_IMAGE)
    throw new Error('DATABASE_URL and RUNNER_IMAGE are required')
  process.env.NODE_ENV = 'test'
  const root = await mkdtemp(join(tmpdir(), 'task03-flow-'))
  const storage = createStorage(join(root, 'storage'))
  const attempts = join(root, 'attempts')
  const pool = createPool(process.env.DATABASE_URL)
  const boss = new PgBoss({
    connectionString: process.env.DATABASE_URL,
    schema: 'app_queue',
    migrate: false,
  })
  const app = createApp({
    pool,
    telegram: createFakeTelegram(),
    config: {
      authSecret: 'synthetic-task03-secret-with-more-than-32-characters',
      publicOrigin: origin,
      secureCookies: false,
      dummyPasswordHash: await hashPassword('not-a-real-user-password'),
      telegramEnabled: false,
      conversion: { storage, boss },
    },
  })
  const cookies = new Map()
  let csrf
  let worker
  let userId
  async function cleanupSyntheticUsers() {
    const database = await pool.query('SELECT current_database() AS name')
    if (!database.rows[0].name.startsWith('task03_probe_'))
      throw new Error(
        'TASK-03 integration cleanup requires an isolated task03_probe_ database',
      )
    const { rows } = await pool.query(
      'SELECT id FROM users WHERE left(login,7)=$1',
      ['task03_'],
    )
    for (const { id } of rows) {
      const db = await pool.connect()
      try {
        await db.query('BEGIN')
        await db.query('SET CONSTRAINTS ALL DEFERRED')
        await db.query('DELETE FROM usage_counters WHERE user_id=$1', [id])
        await db.query('DELETE FROM upload_claims WHERE user_id=$1', [id])
        await db.query('DELETE FROM idempotency_records WHERE user_id=$1', [id])
        await db.query(
          'DELETE FROM quota_reservations WHERE job_id IN (SELECT id FROM conversion_jobs WHERE user_id=$1)',
          [id],
        )
        await db.query('DELETE FROM stored_files WHERE user_id=$1', [id])
        await db.query('DELETE FROM conversion_jobs WHERE user_id=$1', [id])
        await db.query('DELETE FROM recovery_codes WHERE user_id=$1', [id])
        await db.query('DELETE FROM sessions WHERE user_id=$1', [id])
        await db.query('DELETE FROM settings WHERE user_id=$1', [id])
        await db.query('DELETE FROM users WHERE id=$1', [id])
        await db.query('COMMIT')
      } catch (error) {
        await db.query('ROLLBACK')
        throw error
      } finally {
        db.release()
      }
    }
  }
  function remember(response) {
    for (const raw of [].concat(response.headers['set-cookie'] ?? [])) {
      const [pair] = raw.split(';')
      const at = pair.indexOf('=')
      if (at >= 0) cookies.set(pair.slice(0, at), pair.slice(at + 1))
    }
    return response
  }
  async function send(method, url, payload, headers = {}) {
    const response = await app.inject({
      method,
      url,
      payload,
      headers: {
        cookie: [...cookies]
          .map(([name, value]) => `${name}=${value}`)
          .join('; '),
        ...(method === 'GET' ? {} : { origin, 'x-csrf-token': csrf }),
        ...headers,
      },
    })
    return remember(response)
  }
  async function status(id) {
    return (await send('GET', `/api/app/conversions/${id}`)).json()
  }
  async function waitForSuccess(id) {
    const until = Date.now() + 60_000
    while (Date.now() < until) {
      const job = await status(id)
      if (job.status === 'succeeded') return job
      if (job.status === 'failed')
        assert.fail(`Conversion failed: ${job.error?.code}`)
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    assert.fail('Worker did not finish in 60 seconds')
  }
  async function waitForFailure(id) {
    const until = Date.now() + 30_000
    while (Date.now() < until) {
      const job = await status(id)
      if (job.status === 'failed') return job
      if (job.status === 'succeeded')
        assert.fail('Expected a failed conversion')
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    assert.fail('Worker did not report failure in 30 seconds')
  }
  try {
    await assertSchema(pool)
    await cleanupSyntheticUsers()
    await boss.start()
    await app.ready()
    csrf = (await send('GET', '/api/auth/session')).json().csrfToken
    const login = `task03_${randomUUID().replaceAll('-', '').slice(0, 12)}`
    const registered = await send(
      'POST',
      '/api/auth/register',
      {
        login,
        displayName: 'Synthetic Student',
        password: 'valid synthetic password 123',
      },
      { 'content-type': 'application/json' },
    )
    assert.equal(registered.statusCode, 201, registered.body)
    userId = registered.json().user.id
    const fixtures = new URL('../fixtures/task-00/', import.meta.url)
    const cases = [
      [
        'jpg_to_png',
        'gradient.jpg',
        'image/png',
        Buffer.from('89504e470d0a1a0a', 'hex'),
      ],
      [
        'png_to_jpg',
        'gradient.png',
        'image/jpeg',
        Buffer.from('ffd8ff', 'hex'),
      ],
      [
        'docx_to_pdf',
        'cyrillic-table.docx',
        'application/pdf',
        Buffer.from('%PDF-'),
      ],
    ]
    const [firstDirection, firstName] = cases[0]
    const firstBody = multipart(
      await readFile(new URL(firstName, fixtures)),
      firstName,
      firstDirection,
    )
    const cancelled = await send(
      'POST',
      '/api/app/conversions',
      firstBody.payload,
      {
        ...firstBody.headers,
        'idempotency-key': randomUUID(),
      },
    )
    assert.equal(cancelled.statusCode, 202, cancelled.body)
    const cancelledId = cancelled.json().id
    const cancel = await send(
      'POST',
      `/api/app/conversions/${cancelledId}/cancel`,
    )
    assert.equal(cancel.statusCode, 200, cancel.body)
    assert.equal(cancel.json().status, 'cancelled')
    const results = []
    for (const [conversion, filename, mime, signature] of cases) {
      const bytes = await readFile(new URL(filename, fixtures))
      const save = conversion === 'jpg_to_png' ? true : undefined
      const form = multipart(bytes, filename, conversion, save)
      const key = randomUUID()
      const created = await send('POST', '/api/app/conversions', form.payload, {
        ...form.headers,
        'idempotency-key': key,
      })
      assert.equal(created.statusCode, 202, created.body)
      const id = created.json().id
      if (save) {
        assert.equal(created.json().saveToProfile, true)
        const { rows } = await pool.query(
          'SELECT bytes,slots FROM quota_reservations WHERE job_id=$1',
          [id],
        )
        assert.equal(Number(rows[0].bytes), 50 * 1024 * 1024)
        assert.equal(rows[0].slots, 1)
      }
      if (!worker) {
        const replay = await send(
          'POST',
          '/api/app/conversions',
          form.payload,
          {
            ...form.headers,
            'idempotency-key': key,
          },
        )
        assert.equal(replay.statusCode, 200, replay.body)
        assert.equal(replay.json().id, id)
        const inherited = multipart(bytes, filename, conversion)
        const withoutFlag = await send(
          'POST',
          '/api/app/conversions',
          inherited.payload,
          {
            ...inherited.headers,
            'idempotency-key': key,
          },
        )
        assert.equal(withoutFlag.statusCode, 200, withoutFlag.body)
        const conflict = multipart(bytes, filename, conversion, false)
        const conflicting = await send(
          'POST',
          '/api/app/conversions',
          conflict.payload,
          {
            ...conflict.headers,
            'idempotency-key': key,
          },
        )
        assert.equal(conflicting.statusCode, 409, conflicting.body)
        assert.equal(conflicting.json().error.code, 'IDEMPOTENCY_CONFLICT')
        worker = spawn(process.execPath, ['apps/worker/src/worker.js'], {
          cwd: new URL('../../', import.meta.url),
          stdio: 'ignore',
          env: {
            ...process.env,
            STORAGE_ROOT: join(root, 'storage'),
            RUNNER_WORK_ROOT: attempts,
            RUNNER_IMAGE: process.env.RUNNER_IMAGE,
          },
        })
      }
      const completed = await waitForSuccess(id)
      assert.equal(completed.result.mimeType, mime)
      if (save) {
        assert.equal(completed.result.expiresAt, null)
        const { rows } = await pool.query(
          'SELECT count(*)::int AS count FROM quota_reservations WHERE job_id=$1',
          [id],
        )
        assert.equal(rows[0].count, 0)
      }
      const download = await send('GET', `/api/app/conversions/${id}/file`)
      assert.equal(download.statusCode, 200, download.body)
      assert.ok(
        download.rawPayload.subarray(0, signature.length).equals(signature),
      )
      results.push(id)
    }
    const badForm = multipart(
      Buffer.from('ffd8ff00000000', 'hex'),
      'broken.jpg',
      'jpg_to_png',
    )
    const invalid = await send(
      'POST',
      '/api/app/conversions',
      badForm.payload,
      {
        ...badForm.headers,
        'idempotency-key': randomUUID(),
      },
    )
    assert.equal(invalid.statusCode, 202, invalid.body)
    const failed = await waitForFailure(invalid.json().id)
    assert.equal(failed.error.code, 'INVALID_FILE')
    assert.equal(failed.attempts, 1)

    async function seed(input, statusValue, attemptCount, leaseUntil) {
      const id = randomUUID()
      const inputKey = randomStorageKey()
      const saved = await storage.putStream(inputKey, [input], 10 * 1024 * 1024)
      await pool.query(
        `INSERT INTO conversion_jobs(id,user_id,source,conversion,status,stage,attempts,
        lease_id,lease_until,input_key,input_hash,started_at)
        VALUES ($1,$2,'web','jpeg-to-png',$3,$4,$5,$6,$7,$8,$9,now())`,
        [
          id,
          userId,
          statusValue,
          statusValue === 'running' ? 'converting' : 'queued',
          attemptCount,
          statusValue === 'running' ? randomUUID() : null,
          leaseUntil,
          inputKey,
          saved.hash,
        ],
      )
      return id
    }
    const jpeg = await readFile(new URL('gradient.jpg', fixtures))
    const recoveredId = await seed(
      jpeg,
      'running',
      1,
      new Date(Date.now() - 1000),
    )
    await boss.send('conversion', { jobId: recoveredId }, { retryLimit: 0 })
    const recovered = await waitForSuccess(recoveredId)
    assert.equal(recovered.attempts, 2)
    await boss.send('conversion', { jobId: recoveredId }, { retryLimit: 0 })
    await new Promise((resolve) => setTimeout(resolve, 1000))
    assert.equal((await status(recoveredId)).attempts, 2)

    const infraId = await seed(jpeg, 'queued', 0, null)
    await processConversion(
      pool,
      storage,
      'localhost/absent-runner:task03',
      attempts,
      infraId,
    )
    const infra = await status(infraId)
    assert.equal(infra.status, 'failed')
    assert.equal(infra.error.code, 'INFRASTRUCTURE_ERROR')
    assert.equal(infra.attempts, 2)

    await pool.query(
      "UPDATE stored_files SET expires_at=now()-interval '1 second' WHERE job_id=$1",
      [results[1]],
    )
    const expired = await send('GET', `/api/app/conversions/${results[1]}/file`)
    assert.equal(expired.statusCode, 410)
    await maintenance(pool, boss, storage)
    const { rows: cleaned } = await pool.query(
      'SELECT physically_deleted_at FROM stored_files WHERE job_id=$1',
      [results[1]],
    )
    assert.ok(cleaned[0].physically_deleted_at)

    const orphanKey = randomStorageKey()
    await storage.putStream(orphanKey, [Buffer.from('synthetic orphan')], 100)
    const old = new Date(Date.now() - 16 * 60_000)
    await utimes(storage.pathFor(orphanKey), old, old)
    await maintenance(pool, boss, storage)
    await assert.rejects(storage.openRead(orphanKey), { code: 'ENOENT' })
    const foreign = await send('GET', `/api/app/conversions/${randomUUID()}`)
    assert.equal(foreign.statusCode, 404)
    assert.equal((await status(cancelledId)).status, 'cancelled')
    assert.equal(results.length, 3)

    worker.kill('SIGTERM')
    await new Promise((resolve) => worker.once('exit', resolve))
    worker = null
    const racing = await send(
      'POST',
      '/api/app/conversions',
      firstBody.payload,
      {
        ...firstBody.headers,
        'idempotency-key': randomUUID(),
      },
    )
    assert.equal(racing.statusCode, 202, racing.body)
    const racingId = racing.json().id
    let reachedPublish
    const atPublish = new Promise((resolve) => {
      reachedPublish = resolve
    })
    let allowPublish
    const publishGate = new Promise((resolve) => {
      allowPublish = resolve
    })
    const delayedStorage = {
      ...storage,
      async putStream(...args) {
        const saved = await storage.putStream(...args)
        reachedPublish()
        await publishGate
        return saved
      },
    }
    const racingWorker = processConversion(
      pool,
      delayedStorage,
      process.env.RUNNER_IMAGE,
      attempts,
      racingId,
    )
    try {
      await Promise.race([
        atPublish,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error('Runner did not reach publication')),
            30_000,
          ).unref(),
        ),
      ])
      const lateCancel = await send(
        'POST',
        `/api/app/conversions/${racingId}/cancel`,
      )
      assert.equal(lateCancel.statusCode, 200, lateCancel.body)
    } finally {
      allowPublish()
      await racingWorker
    }
    assert.equal((await status(racingId)).status, 'cancelled')
    const { rows: lateFiles } = await pool.query(
      'SELECT count(*)::int AS count FROM stored_files WHERE job_id=$1',
      [racingId],
    )
    assert.equal(lateFiles[0].count, 0)
    assert.equal(
      (await send('GET', `/api/app/conversions/${racingId}/file`)).statusCode,
      409,
    )
  } finally {
    if (worker && worker.exitCode === null) {
      worker.kill('SIGTERM')
      await new Promise((resolve) => {
        worker.once('exit', resolve)
        setTimeout(() => {
          worker.kill('SIGKILL')
          resolve()
        }, 5000).unref()
      })
    }
    await app.close()
    await boss.stop()
    if (userId) await cleanupSyntheticUsers()
    await pool.end()
    await rm(root, { recursive: true, force: true })
  }
})
