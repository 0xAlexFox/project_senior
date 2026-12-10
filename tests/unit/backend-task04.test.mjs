import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newApiKey } from '@converter/backend/api-keys'
import { normalizeCriteria } from '@converter/backend/library'
import { createApp } from '../../apps/api/src/app.js'

test('key format contains independent public id and 256-bit secret', () => {
  const first = newApiKey()
  const second = newApiKey()
  assert.match(first.value, /^cvk_[A-Za-z0-9_-]{12}\.[A-Za-z0-9_-]{43}$/)
  assert.equal(first.hash.length, 32)
  assert.equal(first.mask.endsWith(first.value.slice(-4)), true)
  assert.notEqual(first.value, second.value)
  assert.equal(first.mask.includes(first.value.split('.')[1]), false)
})

test('file criteria preserve pagination and reject malformed filters and long search', () => {
  assert.deepEqual(
    normalizeCriteria({ page: '2', format: 'pdf', sort: 'oldest' }),
    {
      page: 2,
      format: 'pdf',
      source: null,
      sort: 'ASC',
      query: '',
    },
  )
  for (const raw of [
    { page: '-1' },
    { page: '1.5' },
    { format: 'exe' },
    { format: '__proto__' },
    { source: 'other' },
    { user_id: 'other' },
  ])
    assert.equal(normalizeCriteria(raw), null)
  assert.equal(normalizeCriteria({}, '😀'.repeat(201)), null)
  assert.equal(normalizeCriteria({}, '😀'.repeat(200)).query.length, 400)
})

test('external formats reject cookie-only access and accept bearer key', async () => {
  const key = newApiKey()
  const pool = {
    async query(sql) {
      if (sql.includes('FROM api_keys k'))
        return {
          rows: [
            {
              id: key.id,
              secret_hash: key.hash,
              user_id: '123e4567-e89b-42d3-a456-426614174000',
            },
          ],
        }
      if (sql.includes('UPDATE api_keys SET last_used_at'))
        return { rows: [{ id: key.id }] }
      if (sql.includes('INSERT INTO usage_counters'))
        return { rows: [{ used: 1 }] }
      return { rows: [] }
    },
  }
  const app = createApp({
    pool,
    config: {
      authSecret: 'synthetic-task04-secret-with-more-than-32-characters',
      publicOrigin: 'http://localhost:5173',
      secureCookies: false,
      conversion: { storage: {}, boss: {} },
    },
    telegram: {},
  })
  try {
    await app.ready()
    const cookieOnly = await app.inject({
      method: 'GET',
      url: '/api/v1/formats',
      headers: { cookie: 'converter_session=placeholder' },
    })
    assert.equal(cookieOnly.statusCode, 401)
    const denied = await app.inject({
      method: 'GET',
      url: '/api/v1/formats',
      headers: { authorization: 'Bearer invalid' },
    })
    assert.equal(denied.statusCode, 401)
    const accepted = await app.inject({
      method: 'GET',
      url: '/api/v1/formats',
      headers: { authorization: `Bearer ${key.value}` },
    })
    assert.equal(accepted.statusCode, 200, accepted.body)
    assert.equal(accepted.json().formats.length, 3)
    assert.equal(accepted.json().limits.maxSavedBytes, 500 * 1024 * 1024)
  } finally {
    await app.close()
  }
})
