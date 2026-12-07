import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../../apps/api/src/app.js'

test('malformed JSON receives a client error without leaking internals', async () => {
  const app = createApp({
    pool: {},
    config: {
      authSecret: 'test-secret-with-more-than-thirty-two-characters',
      publicOrigin: 'http://127.0.0.1:5173',
      secureCookies: false,
      telegramEnabled: false,
    },
  })
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: '{',
    })
    assert.equal(response.statusCode, 400)
    assert.deepEqual(response.json(), {
      error: { code: 'INPUT_INVALID', message: 'Проверьте данные.' },
    })
  } finally {
    await app.close()
  }
})
