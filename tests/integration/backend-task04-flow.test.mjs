import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PgBoss } from 'pg-boss'
import { createPool, assertSchema } from '@converter/backend/db'
import { hashPassword } from '@converter/backend/auth-crypto'
import { createStorage } from '@converter/backend/storage'
import { createFakeTelegram } from '@converter/backend/telegram'
import {
  prewarmRunner,
  processConversion,
} from '../../apps/worker/src/conversion-worker.js'
import { createApp } from '../../apps/api/src/app.js'

const origin = 'http://127.0.0.1:5173'

function multipart(file) {
  const boundary = `task04-${randomUUID()}`
  return {
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="conversion"\r\n\r\njpg_to_png\r\n`,
      ),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="save_to_profile"\r\n\r\ntrue\r\n`,
      ),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="photo.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`,
      ),
      file,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  }
}

test('TASK-04 key, external jobs, library quota and owner isolation', async () => {
  if (!process.env.DATABASE_URL || !process.env.RUNNER_IMAGE)
    throw new Error('DATABASE_URL and RUNNER_IMAGE are required')
  process.env.NODE_ENV = 'test'
  const root = await mkdtemp(join(tmpdir(), 'task04-flow-'))
  await mkdir(join(root, 'attempts'))
  const storage = createStorage(join(root, 'storage'))
  const pool = createPool(process.env.DATABASE_URL)
  try {
    const database = await pool.query('SELECT current_database() AS name')
    if (!database.rows[0].name.startsWith('task04_probe_'))
      throw new Error('TASK-04 test requires isolated task04_probe_ database')
  } catch (error) {
    await pool.end()
    await rm(root, { recursive: true, force: true })
    throw error
  }
  const boss = new PgBoss({
    connectionString: process.env.DATABASE_URL,
    schema: 'app_queue',
    migrate: false,
  })
  const app = createApp({
    pool,
    telegram: createFakeTelegram(),
    config: {
      authSecret: 'synthetic-task04-secret-with-more-than-32-characters',
      publicOrigin: origin,
      secureCookies: false,
      dummyPasswordHash: await hashPassword('not-a-real-user-password'),
      telegramEnabled: false,
      conversion: { storage, boss },
    },
  })
  const users = []
  function client() {
    const jar = new Map()
    let csrf
    async function send(method, url, payload, headers = {}) {
      const response = await app.inject({
        method,
        url,
        payload,
        headers: {
          cookie: [...jar].map(([key, value]) => `${key}=${value}`).join('; '),
          ...(method === 'GET' ? {} : { origin, 'x-csrf-token': csrf }),
          ...headers,
        },
      })
      for (const raw of [].concat(response.headers['set-cookie'] ?? [])) {
        const [pair] = raw.split(';')
        const at = pair.indexOf('=')
        if (at >= 0) jar.set(pair.slice(0, at), pair.slice(at + 1))
      }
      return response
    }
    return {
      send,
      async register() {
        csrf = (await send('GET', '/api/auth/session')).json().csrfToken
        const response = await send(
          'POST',
          '/api/auth/register',
          {
            login: `task04_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
            displayName: 'Synthetic Student',
            password: 'valid synthetic password 123',
          },
          { 'content-type': 'application/json' },
        )
        assert.equal(response.statusCode, 201, response.body)
        users.push(response.json().user.id)
      },
    }
  }
  async function cleanup() {
    for (const id of users) {
      const db = await pool.connect()
      try {
        await db.query('BEGIN')
        await db.query('SET CONSTRAINTS ALL DEFERRED')
        await db.query('DELETE FROM api_keys WHERE user_id=$1', [id])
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
  try {
    await assertSchema(pool)
    await boss.start()
    await app.ready()
    const first = client()
    await first.register()
    assert.equal(
      (await first.send('GET', '/api/app/api-key')).json().status,
      'none',
    )
    assert.equal((await first.send('POST', '/api/app/api-key')).statusCode, 403)
    const reauth = await first.send(
      'POST',
      '/api/auth/reauth',
      {
        password: 'valid synthetic password 123',
      },
      { 'content-type': 'application/json' },
    )
    assert.equal(reauth.statusCode, 200, reauth.body)
    const issued = await first.send('POST', '/api/app/api-key')
    assert.equal(issued.statusCode, 201)
    const key = issued.json().secret
    assert.match(key, /^cvk_[A-Za-z0-9_-]{12}\.[A-Za-z0-9_-]{43}$/)
    assert.equal(
      'secret' in (await first.send('GET', '/api/app/api-key')).json(),
      false,
    )
    async function external(method, url, payload, headers = {}, secret = key) {
      return app.inject({
        method,
        url,
        payload,
        headers: { authorization: `Bearer ${secret}`, ...headers },
      })
    }
    const formats = await external('GET', '/api/v1/formats')
    assert.equal(formats.statusCode, 200, formats.body)
    assert.equal(formats.json().formats.length, 3)
    const fixture = await readFile(
      new URL('../fixtures/task-00/gradient.jpg', import.meta.url),
    )
    const body = multipart(fixture)
    const created = await external(
      'POST',
      '/api/v1/conversions',
      body.payload,
      {
        ...body.headers,
        'idempotency-key': randomUUID(),
      },
    )
    assert.equal(created.statusCode, 202, created.body)
    assert.equal(created.json().source, 'api')
    const jobId = created.json().id
    await prewarmRunner(process.env.RUNNER_IMAGE)
    await processConversion(
      pool,
      storage,
      process.env.RUNNER_IMAGE,
      join(root, 'attempts'),
      jobId,
    )
    const done = await external('GET', `/api/v1/conversions/${jobId}`)
    assert.equal(done.json().status, 'succeeded', done.body)
    assert.match(done.json().result.downloadPath, /^\/api\/v1\//)
    assert.equal(
      (await external('GET', `/api/v1/conversions/${jobId}/file`)).statusCode,
      200,
    )
    const listed = await first.send('GET', '/api/app/files')
    assert.equal(listed.statusCode, 200, listed.body)
    assert.equal(listed.json().total, 1)
    assert.equal(listed.json().items[0].source, 'api')
    assert.equal(listed.json().quota.usedFiles, 1)
    assert.equal(listed.json().quota.reservedFiles, 0)
    const fileId = listed.json().items[0].id
    const found = await first.send(
      'POST',
      '/api/app/files/search',
      {
        query: 'conversion-',
      },
      { 'content-type': 'application/json' },
    )
    assert.equal(found.json().total, 1)
    const other = client()
    await other.register()
    assert.equal((await other.send('GET', '/api/app/files')).json().total, 0)
    assert.equal(
      (await other.send('GET', `/api/app/files/${fileId}/file`)).statusCode,
      404,
    )
    assert.equal(
      (await other.send('DELETE', `/api/app/files/${fileId}`)).statusCode,
      404,
    )
    assert.equal(
      (await first.send('GET', `/api/app/files/${fileId}/file`)).statusCode,
      200,
    )
    assert.equal(
      (await first.send('DELETE', `/api/app/files/${fileId}`)).statusCode,
      204,
    )
    assert.equal(
      (await first.send('GET', `/api/app/files/${fileId}/file`)).statusCode,
      404,
    )
    assert.equal(
      (await first.send('GET', '/api/app/files')).json().quota.usedFiles,
      0,
    )
    assert.equal(
      (await external('GET', `/api/v1/conversions/${jobId}/file`)).statusCode,
      410,
    )
    const replacement = await first.send('POST', '/api/app/api-key')
    assert.equal(replacement.statusCode, 201)
    assert.equal((await external('GET', '/api/v1/formats')).statusCode, 401)
    assert.equal(
      (
        await external(
          'GET',
          '/api/v1/formats',
          null,
          {},
          replacement.json().secret,
        )
      ).statusCode,
      200,
    )
    assert.equal(
      (await first.send('DELETE', '/api/app/api-key')).statusCode,
      200,
    )
    assert.equal(
      (
        await external(
          'GET',
          '/api/v1/formats',
          null,
          {},
          replacement.json().secret,
        )
      ).statusCode,
      401,
    )
    let checkedLimit = false
    for (let attempt = 0; attempt < 3 && !checkedLimit; attempt++) {
      const { rows } = await pool.query(
        `INSERT INTO usage_counters(user_id,bucket_start,category,used)
         VALUES($1,date_trunc('minute',now()),'http-minute',119)
         ON CONFLICT (user_id,bucket_start,category) DO UPDATE SET used=119
         RETURNING bucket_start`,
        [users[0]],
      )
      const allowed = await first.send('GET', `/api/app/conversions/${jobId}`)
      const limited = await first.send('GET', `/api/app/conversions/${jobId}`)
      const replay = await first.send('POST', '/api/app/conversions')
      const cancelled = await first.send(
        'POST',
        `/api/app/conversions/${jobId}/cancel`,
      )
      const clock = await pool.query(
        "SELECT date_trunc('minute',now()) AS bucket",
      )
      if (+rows[0].bucket_start !== +clock.rows[0].bucket) continue
      assert.equal(allowed.statusCode, 200)
      assert.equal(limited.statusCode, 429)
      assert.equal(limited.headers['retry-after'], '2')
      assert.equal(replay.statusCode, 429)
      assert.equal(cancelled.statusCode, 429)
      checkedLimit = true
    }
    assert.equal(checkedLimit, true, 'minute boundary changed repeatedly')
  } finally {
    await app.close()
    await boss.stop()
    await cleanup()
    await pool.end()
    await rm(root, { recursive: true, force: true })
  }
})
