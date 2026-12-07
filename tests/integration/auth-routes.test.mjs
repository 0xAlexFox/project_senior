import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createPool, assertSchema } from '@converter/backend/db'
import { hashPassword, tokenHash } from '@converter/backend/auth-crypto'
import { createFakeTelegram } from '@converter/backend/telegram'
import { createApp } from '../../apps/api/src/app.js'

const origin = 'http://127.0.0.1:5173'

test('TASK-02 user, session, recovery and owner boundaries', async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
  process.env.NODE_ENV = 'test'
  const pool = createPool(process.env.DATABASE_URL)
  const telegram = createFakeTelegram()
  const testClientIp = `198.18.${randomInt(256)}.${randomInt(1, 255)}`
  const secret = 'test-secret-with-more-than-thirty-two-characters'
  const app = createApp({
    pool,
    telegram,
    config: {
      authSecret: secret,
      publicOrigin: origin,
      secureCookies: false,
      dummyPasswordHash: await hashPassword('not-a-real-user-password'),
      telegramEnabled: true,
      telegramBotUsername: 'TestBot',
      telegramWebhookSecret: 'test-webhook-secret-with-more-than-32-characters',
    },
  })
  const jar = new Map()
  let csrf
  function remember(response) {
    for (const raw of [].concat(response.headers['set-cookie'] ?? [])) {
      const [pair] = raw.split(';')
      const at = pair.indexOf('=')
      if (at < 0) continue
      const name = pair.slice(0, at)
      const value = pair.slice(at + 1)
      if (value) jar.set(name, value)
      else jar.delete(name)
    }
    return response
  }
  async function send(method, url, payload, headers = {}) {
    const response = await app.inject({
      method,
      url,
      payload,
      remoteAddress: testClientIp,
      headers: {
        cookie: [...jar].map(([key, value]) => `${key}=${value}`).join('; '),
        ...(method === 'GET' ? {} : { origin, 'x-csrf-token': csrf }),
        ...headers,
      },
    })
    return remember(response)
  }
  try {
    await assertSchema(pool)
    await app.ready()
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 })
    assert.equal(
      (await (await fetch(`${baseUrl}/health/live`)).json()).status,
      'ok',
    )
    const initial = await send('GET', '/api/auth/session')
    assert.equal(initial.statusCode, 200)
    csrf = initial.json().csrfToken
    assert.equal(initial.json().authenticated, false)
    assert.ok(jar.has('converter_csrf'))
    const invalidUuid = await send('POST', '/api/auth/recovery/verify', {
      challengeId: '------------------------------------',
      code: '12345678',
    })
    assert.equal(invalidUuid.statusCode, 400)
    const login = `student_${randomUUID().replaceAll('-', '').slice(0, 12)}`
    const password = 'valid password with 19 chars'
    const denied = await send(
      'POST',
      '/api/auth/register',
      { login, displayName: 'Student', password },
      { origin: 'https://other.example' },
    )
    assert.equal(denied.statusCode, 403)
    const extra = await send('POST', '/api/auth/register', {
      login,
      displayName: 'Student',
      password,
      admin: true,
    })
    assert.equal(extra.statusCode, 400)
    const registered = await send('POST', '/api/auth/register', {
      login,
      displayName: ' Student ',
      password,
    })
    assert.equal(registered.statusCode, 201, registered.body)
    assert.equal(registered.json().user.displayName, 'Student')
    assert.equal(registered.json().initialRecoveryCodes.length, 8)
    const backupCode = registered.json().initialRecoveryCodes[0]
    assert.ok(jar.has('converter_session'))
    const session = await send('GET', '/api/auth/session')
    assert.equal(session.json().authenticated, true)
    assert.equal(session.json().recoveryCodesConfirmed, false)
    assert.equal('initialRecoveryCodes' in session.json(), false)
    const primarySessionToken = jar.get('converter_session')
    assert.equal(
      (await send('POST', '/api/auth/login', { login, password })).statusCode,
      200,
    )
    assert.equal((await send('POST', '/api/auth/logout')).statusCode, 204)
    assert.equal(
      (await send('GET', '/api/auth/session')).json().authenticated,
      false,
    )
    jar.set('converter_session', primarySessionToken)
    assert.equal(
      (await send('POST', '/api/auth/login', { login, password })).statusCode,
      200,
    )
    await pool.query(
      "UPDATE sessions SET last_seen_at = now() - interval '25 hours' WHERE token_hash = $1",
      [tokenHash(jar.get('converter_session'))],
    )
    assert.equal(
      (await send('GET', '/api/auth/session')).json().authenticated,
      false,
    )
    jar.set('converter_session', primarySessionToken)
    assert.equal(
      (await send('POST', '/api/auth/login', { login, password })).statusCode,
      200,
    )
    await pool.query(
      "UPDATE sessions SET created_at = now() - interval '8 days', absolute_expiry = now() - interval '1 hour' WHERE token_hash = $1",
      [tokenHash(jar.get('converter_session'))],
    )
    assert.equal(
      (await send('GET', '/api/auth/session')).json().authenticated,
      false,
    )
    jar.set('converter_session', primarySessionToken)
    const profile = await send('GET', '/api/app/profile')
    assert.equal(profile.json().login, login)
    const firstSessionToken = jar.get('converter_session')
    const otherLogin = `other_${randomUUID().replaceAll('-', '').slice(0, 12)}`
    const otherUser = await send('POST', '/api/auth/register', {
      login: otherLogin,
      displayName: 'Другой пользователь',
      password,
    })
    assert.equal(otherUser.statusCode, 201)
    assert.equal(
      (await send('GET', '/api/app/profile')).json().login,
      otherLogin,
    )
    jar.set('converter_session', firstSessionToken)
    assert.equal((await send('GET', '/api/app/profile')).json().login, login)
    assert.equal(
      (
        await send(
          'GET',
          '/api/app/telegram/pending?challengeId=------------------------------------',
        )
      ).statusCode,
      400,
    )
    const stale = await send(
      'PATCH',
      '/api/app/profile',
      { displayName: 'Other' },
      {
        'if-match': '"9"',
      },
    )
    assert.equal(stale.statusCode, 409)
    const updated = await send(
      'PATCH',
      '/api/app/profile',
      {
        displayName: 'Updated',
        timeZone: 'UTC',
      },
      { 'if-match': '"1"' },
    )
    assert.equal(updated.statusCode, 200, updated.body)
    assert.equal(updated.json().version, 2)
    const settings = await send('GET', '/api/app/settings')
    assert.equal(settings.json().saveNewResults, false)
    const saved = await send(
      'PATCH',
      '/api/app/settings',
      {
        saveNewResults: true,
      },
      { 'if-match': '"1"' },
    )
    assert.equal(saved.statusCode, 200, saved.body)
    assert.equal(saved.json().version, 2)
    const confirmed = await send('POST', '/api/app/recovery-codes/confirm', {
      generation: registered.json().recoveryCodesGeneration,
    })
    assert.equal(confirmed.statusCode, 204, confirmed.body)
    const unlinked = await send('DELETE', '/api/app/telegram')
    assert.equal(unlinked.statusCode, 403)
    const reauth = await send('POST', '/api/auth/reauth', { password })
    assert.equal(reauth.statusCode, 200, reauth.body)
    const codes = await send('POST', '/api/app/recovery-codes')
    assert.equal(codes.statusCode, 200, codes.body)
    assert.equal(codes.json().recoveryCodes.length, 8)
    const staleConfirm = await send('POST', '/api/app/recovery-codes/confirm', {
      generation: registered.json().recoveryCodesGeneration,
    })
    assert.equal(staleConfirm.statusCode, 409)
    const newBackup = codes.json().recoveryCodes[0]
    const consumedOld = await send('POST', '/api/auth/recovery/verify', {
      login,
      recoveryCode: backupCode,
    })
    assert.equal(consumedOld.statusCode, 403)
    const verified = await send('POST', '/api/auth/recovery/verify', {
      login,
      recoveryCode: newBackup,
    })
    assert.equal(verified.statusCode, 200, verified.body)
    const firstResetToken = jar.get('converter_reset')
    const replay = await send('POST', '/api/auth/recovery/verify', {
      login,
      recoveryCode: newBackup,
    })
    assert.equal(replay.statusCode, 403)
    const secondVerified = await send('POST', '/api/auth/recovery/verify', {
      login,
      recoveryCode: codes.json().recoveryCodes[1],
    })
    assert.equal(secondVerified.statusCode, 200, secondVerified.body)
    const secondResetToken = jar.get('converter_reset')
    const nextPassword = 'another valid password 123'
    const resetWith = (token) =>
      send(
        'POST',
        '/api/auth/password/reset',
        {
          newPassword: nextPassword,
          confirmation: nextPassword,
        },
        {
          cookie: `converter_csrf=${jar.get('converter_csrf')}; converter_reset=${token}`,
        },
      )
    const resetResults = await Promise.all([
      resetWith(firstResetToken),
      resetWith(secondResetToken),
      resetWith(firstResetToken),
    ])
    assert.deepEqual(
      resetResults.map((item) => item.statusCode).sort(),
      [204, 403, 403],
    )
    const oldSession = await send('GET', '/api/auth/session')
    assert.equal(oldSession.json().authenticated, false)
    const oldLogin = await send('POST', '/api/auth/login', { login, password })
    assert.equal(oldLogin.statusCode, 401)
    const nextLogin = await send('POST', '/api/auth/login', {
      login: login.toUpperCase(),
      password: nextPassword,
    })
    assert.equal(nextLogin.statusCode, 200, nextLogin.body)
    assert.equal(
      (await send('GET', '/api/auth/session')).json().authenticated,
      true,
    )
    assert.equal(
      (await send('POST', '/api/auth/reauth', { password: nextPassword }))
        .statusCode,
      200,
    )
    const link = await send('POST', '/api/app/telegram/link')
    assert.equal(link.statusCode, 200, link.body)
    const { challengeId, deepLink } = link.json()
    const nonce = new URL(deepLink).searchParams
      .get('start')
      .slice('link_'.length)
    const updateId = Date.now() * 1000 + Math.floor(Math.random() * 1000)
    const telegramUserId = randomInt(1_000_000_000, 9_000_000_000)
    const from = { id: telegramUserId }
    const chat = { id: telegramUserId, type: 'private' }
    const invalidWebhook = await send(
      'POST',
      '/api/integrations/telegram/webhook',
      { update_id: updateId },
      { 'x-telegram-bot-api-secret-token': 'wrong' },
    )
    assert.equal(invalidWebhook.statusCode, 403)
    const start = await send(
      'POST',
      '/api/integrations/telegram/webhook',
      {
        update_id: updateId,
        message: { from, chat, text: `/start link_${nonce}` },
      },
      {
        'x-telegram-bot-api-secret-token':
          'test-webhook-secret-with-more-than-32-characters',
      },
    )
    assert.equal(start.statusCode, 200, start.body)
    assert.equal(telegram.messages.length, 1)
    const browserFirst = await send('POST', '/api/app/telegram/confirm', {
      challengeId,
      telegramUserId: String(telegramUserId),
    })
    assert.equal(browserFirst.json().linked, false)
    const bot = await send(
      'POST',
      '/api/integrations/telegram/webhook',
      {
        update_id: updateId + 1,
        callback_query: {
          id: 'synthetic-callback',
          from,
          message: { chat },
          data: `confirm_link:${challengeId}`,
        },
      },
      {
        'x-telegram-bot-api-secret-token':
          'test-webhook-secret-with-more-than-32-characters',
      },
    )
    assert.equal(bot.statusCode, 200, bot.body)
    assert.equal((await send('GET', '/api/app/telegram')).json().linked, false)
    const pending = await send(
      'GET',
      `/api/app/telegram/pending?challengeId=${challengeId}`,
    )
    assert.equal(pending.json().telegramUserId, String(telegramUserId))
    const browserAfterBot = await send('POST', '/api/app/telegram/confirm', {
      challengeId,
      telegramUserId: pending.json().telegramUserId,
    })
    assert.equal(browserAfterBot.statusCode, 200, browserAfterBot.body)
    assert.equal(browserAfterBot.json().linked, true)
    const telegramStatus = await send('GET', '/api/app/telegram')
    assert.equal(telegramStatus.json().linked, true)
    assert.equal(telegramStatus.json().telegramUserId, String(telegramUserId))
    const workingSend = telegram.sendMessage
    telegram.sendMessage = async () => {
      throw new Error('synthetic delivery failure')
    }
    const failedDelivery = await send('POST', '/api/auth/recovery/start', {
      login,
    })
    assert.equal(failedDelivery.statusCode, 202)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(telegram.messages.length, 1)
    telegram.sendMessage = workingSend
    const started = await send('POST', '/api/auth/recovery/start', { login })
    assert.equal(started.statusCode, 202, started.body)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(telegram.messages.length, 2)
    const telegramCode = telegram.messages[1].text.match(/\d{8}/)[0]
    const telegramVerified = await send('POST', '/api/auth/recovery/verify', {
      challengeId: started.json().challengeId,
      code: telegramCode,
    })
    assert.equal(telegramVerified.statusCode, 200, telegramVerified.body)
    const resetAgain = await send('POST', '/api/auth/password/reset', {
      newPassword: 'a third valid password 123',
      confirmation: 'a third valid password 123',
    })
    assert.equal(resetAgain.statusCode, 204, resetAgain.body)
    assert.equal(
      (await send('GET', '/api/auth/session')).json().authenticated,
      false,
    )
    const loginAgain = await send('POST', '/api/auth/login', {
      login,
      password: 'a third valid password 123',
    })
    assert.equal(loginAgain.statusCode, 200, loginAgain.body)
    assert.equal(
      (
        await send('POST', '/api/auth/reauth', {
          password: 'a third valid password 123',
        })
      ).statusCode,
      200,
    )
    assert.equal(
      (await send('DELETE', '/api/app/account', { confirmation: 'NO' }))
        .statusCode,
      400,
    )
    const remove = await send('DELETE', '/api/app/account', {
      confirmation: 'DELETE',
    })
    assert.equal(remove.statusCode, 202, remove.body)
    const deletion = await pool.query(
      'SELECT queued_at, processed_at FROM account_deletions WHERE user_id = $1',
      [registered.json().user.id],
    )
    assert.equal(deletion.rows.length, 1)
    assert.equal(deletion.rows[0].processed_at, null)
    assert.equal(
      (await send('GET', '/api/auth/session')).json().authenticated,
      false,
    )
    const unknownLogin = `missing_${randomUUID().replaceAll('-', '').slice(0, 10)}`
    for (let attempt = 0; attempt < 5; attempt++) {
      assert.equal(
        (
          await send('POST', '/api/auth/login', {
            login: unknownLogin,
            password,
          })
        ).statusCode,
        401,
      )
    }
    assert.equal(
      (await send('POST', '/api/auth/login', { login: unknownLogin, password }))
        .statusCode,
      429,
    )
  } finally {
    await app.close()
    await pool.end()
  }
})
