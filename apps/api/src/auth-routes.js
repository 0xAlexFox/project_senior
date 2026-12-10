import { randomUUID } from 'node:crypto'
import { registerConversionRoutes } from './conversion-routes.js'
import { registerAccountRoutes } from './account-routes.js'
import { authenticateApiKey } from '@converter/backend/api-keys'
import { consumeAccountRequest } from '@converter/backend/rate-limit'
import cookie from '@fastify/cookie'
import { withTransaction } from '@converter/backend/db'
import { revokeAccess } from '@converter/backend/access'
import {
  hashPassword,
  newRecoveryCodes,
  newTelegramCode,
  normalizeLogin,
  randomToken,
  recoveryCodeHash,
  safeEqual,
  secretMac,
  tokenHash,
  validDisplayName,
  validPassword,
  validTimeZone,
  verifyPassword,
} from '@converter/backend/auth-crypto'

const UUID_PATTERN =
  '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
const UUID_RE = new RegExp(UUID_PATTERN, 'i')
const DAY = 86_400_000
const SESSION_MAX_AGE = 7 * DAY
const RESET_MAX_AGE = 10 * 60_000
const REAUTH_MAX_AGE = 5 * 60_000

const objectBody = (properties, required = []) => ({
  bodyLimit: 4096,
  schema: {
    body: {
      type: 'object',
      additionalProperties: false,
      required,
      properties,
    },
  },
})
const string = { type: 'string' }
const loginField = { type: 'string', minLength: 3, maxLength: 32 }
const passwordField = { type: 'string', minLength: 15, maxLength: 512 }

function problem(reply, status, code, message) {
  return reply.code(status).send({ error: { code, message } })
}

function publicUser(row) {
  return {
    id: row.id,
    login: row.login,
    displayName: row.display_name,
    timeZone: row.time_zone,
    version: row.version,
  }
}

export async function authRoutes(app, { pool, config, telegram }) {
  await app.register(cookie)
  const cookieOptions = {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: 'lax',
    path: '/',
  }
  const csrfCookie = 'converter_csrf'
  const sessionCookie = 'converter_session'
  const resetCookie = 'converter_reset'

  function setCookie(reply, name, value, maxAge, path = '/') {
    reply.setCookie(name, value, { ...cookieOptions, path, maxAge })
  }

  function clearCookie(reply, name, path = '/') {
    reply.clearCookie(name, { ...cookieOptions, path })
  }

  function csrfNonce(request, reply) {
    const value = request.cookies[csrfCookie]
    if (typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value))
      return value
    const nonce = randomToken()
    setCookie(reply, csrfCookie, nonce, 7 * 24 * 3600)
    return nonce
  }

  function csrfToken(request, reply) {
    return secretMac(config.authSecret, 'csrf', csrfNonce(request, reply))
  }

  function mutationAllowed(request, reply) {
    if (request.headers.origin !== config.publicOrigin)
      return problem(reply, 403, 'ORIGIN_INVALID', 'Запрос отклонён.')
    const nonce = request.cookies[csrfCookie]
    if (
      typeof nonce !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(nonce) ||
      !safeEqual(
        request.headers['x-csrf-token'],
        secretMac(config.authSecret, 'csrf', nonce),
      )
    )
      return problem(reply, 403, 'CSRF_INVALID', 'Запрос отклонён.')
    return null
  }

  async function sessionFor(request) {
    const token = request.cookies[sessionCookie]
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token))
      return null
    const hash = tokenHash(token)
    const { rows } = await pool.query(
      `UPDATE sessions s SET last_seen_at = now()
       FROM users u WHERE s.token_hash = $1 AND s.user_id = u.id
       AND u.deleted_at IS NULL AND s.revoked_at IS NULL
       AND s.absolute_expiry > now() AND s.last_seen_at > now() - interval '24 hours'
       RETURNING s.user_id, s.token_hash, s.reauth_until, u.login, u.display_name,
       u.time_zone, u.version, u.password_hash, u.recovery_codes_confirmed_at,
       (SELECT count(*)::integer FROM recovery_codes c WHERE c.user_id = u.id AND c.used_at IS NULL) AS recovery_code_count`,
      [hash],
    )
    return rows[0] ?? null
  }

  async function requireSession(request, reply) {
    const actor = await sessionFor(request)
    if (!actor) {
      clearCookie(reply, sessionCookie)
      problem(reply, 401, 'SESSION_REQUIRED', 'Войдите в аккаунт.')
      return null
    }
    if (!(await consumeAccountRequest(pool, actor.user_id))) {
      reply.header('Retry-After', '2')
      problem(reply, 429, 'RATE_LIMITED', 'Слишком много запросов.')
      return null
    }
    return actor
  }

  function requireFresh(actor, reply) {
    if (
      !actor.reauth_until ||
      new Date(actor.reauth_until).getTime() <= Date.now()
    ) {
      problem(reply, 403, 'REAUTH_REQUIRED', 'Повторно введите пароль.')
      return false
    }
    return true
  }

  async function withActiveActor(actor, action, fresh = false) {
    return withTransaction(pool, async (db) => {
      const { rows: users } = await db.query(
        'SELECT id, password_hash, recovery_codes_confirmed_at FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
        [actor.user_id],
      )
      if (!users[0]) return { valid: false }
      const { rows: sessions } = await db.query(
        `SELECT 1 FROM sessions WHERE token_hash = $1 AND user_id = $2
         AND revoked_at IS NULL AND absolute_expiry > now()
         AND last_seen_at > now() - interval '24 hours'
         ${fresh ? 'AND reauth_until > now()' : ''} FOR UPDATE`,
        [actor.token_hash, actor.user_id],
      )
      if (!sessions[0]) return { valid: false }
      return { valid: true, result: await action(db, users[0]) }
    })
  }

  function withFreshActor(actor, action) {
    return withActiveActor(actor, action, true)
  }

  async function createSession(db, userId) {
    const token = randomToken()
    await db.query(
      `INSERT INTO sessions(token_hash,user_id,absolute_expiry)
       VALUES ($1,$2,now() + interval '7 days')`,
      [tokenHash(token), userId],
    )
    return token
  }

  async function addCodes(db, userId) {
    const codes = newRecoveryCodes()
    const generation = randomUUID()
    await db.query(
      'UPDATE users SET recovery_codes_generation = $2, recovery_codes_confirmed_at = NULL WHERE id = $1',
      [userId, generation],
    )
    for (const code of codes)
      await db.query(
        'INSERT INTO recovery_codes(id,user_id,code_hash) VALUES ($1,$2,$3)',
        [randomUUID(), userId, recoveryCodeHash(config.authSecret, code)],
      )
    return { codes, generation }
  }

  function rateKey(purpose, value) {
    return tokenHash(secretMac(config.authSecret, purpose, value))
  }

  async function recentAttempts(db, key) {
    const { rows } = await db.query(
      "SELECT count(*)::integer AS n FROM auth_attempts WHERE key_hash = $1 AND occurred_at > now() - interval '15 minutes'",
      [key],
    )
    return rows[0].n
  }

  async function recordAttempt(db, key) {
    await db.query('INSERT INTO auth_attempts(key_hash) VALUES ($1)', [key])
  }

  async function rateGuard(db, purpose, value, max) {
    const key = rateKey(purpose, value)
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      key.toString('hex'),
    ])
    if ((await recentAttempts(db, key)) >= max) return null
    return key
  }

  app.get('/api/auth/session', async (request, reply) => {
    const token = csrfToken(request, reply)
    const actor = await sessionFor(request)
    if (!actor) {
      clearCookie(reply, sessionCookie)
      return { authenticated: false, csrfToken: token }
    }
    return {
      authenticated: true,
      csrfToken: token,
      user: publicUser({ id: actor.user_id, ...actor }),
      recoveryCodesConfirmed: Boolean(actor.recovery_codes_confirmed_at),
      recoveryCodeCount: actor.recovery_code_count,
    }
  })

  app.post(
    '/api/auth/register',
    objectBody(
      { login: loginField, displayName: string, password: passwordField },
      ['login', 'displayName', 'password'],
    ),
    async (request, reply) => {
      if (mutationAllowed(request, reply)) return
      const login = normalizeLogin(request.body.login)
      const displayName = validDisplayName(request.body.displayName)
      if (!login || !displayName || !validPassword(request.body.password))
        return problem(reply, 400, 'INPUT_INVALID', 'Проверьте данные.')
      const registrationAllowed = await withTransaction(pool, async (db) => {
        const key = await rateGuard(db, 'register-ip', request.ip, 10)
        if (!key) return false
        await recordAttempt(db, key)
        return true
      })
      if (!registrationAllowed)
        return problem(reply, 429, 'RATE_LIMITED', 'Повторите позже.')
      const passwordHash = await hashPassword(request.body.password)
      try {
        const result = await withTransaction(pool, async (db) => {
          const userId = randomUUID()
          await db.query(
            'INSERT INTO users(id,login,display_name,password_hash) VALUES ($1,$2,$3,$4)',
            [userId, login, displayName, passwordHash],
          )
          await db.query('INSERT INTO settings(user_id) VALUES ($1)', [userId])
          const codes = await addCodes(db, userId)
          const token = await createSession(db, userId)
          return { userId, codes, token }
        })
        setCookie(reply, sessionCookie, result.token, SESSION_MAX_AGE / 1000)
        return reply.code(201).send({
          user: {
            id: result.userId,
            login,
            displayName,
            timeZone: 'Europe/Moscow',
            version: 1,
          },
          initialRecoveryCodes: result.codes.codes,
          recoveryCodesGeneration: result.codes.generation,
        })
      } catch (error) {
        if (error.code === '23505')
          return problem(reply, 409, 'LOGIN_TAKEN', 'Логин уже занят.')
        throw error
      }
    },
  )

  app.post(
    '/api/auth/login',
    objectBody({ login: loginField, password: string }, ['login', 'password']),
    async (request, reply) => {
      if (mutationAllowed(request, reply)) return
      const login = normalizeLogin(request.body.login)
      if (!login || request.body.password.length > 512)
        return problem(
          reply,
          401,
          'LOGIN_INVALID',
          'Неверный логин или пароль.',
        )
      const ip = request.ip
      const outcome = await withTransaction(pool, async (db) => {
        const pairKey = await rateGuard(db, 'login-pair', `${login}:${ip}`, 5)
        const ipKey = await rateGuard(db, 'login-ip', ip, 30)
        if (!pairKey || !ipKey) return { limited: true }
        const { rows } = await db.query(
          'SELECT id, login, display_name, time_zone, version, password_hash FROM users WHERE login = $1 AND deleted_at IS NULL FOR UPDATE',
          [login],
        )
        const user = rows[0]
        const hash = user?.password_hash ?? config.dummyPasswordHash
        const valid = await verifyPassword(hash, request.body.password)
        if (!valid || !user) {
          await recordAttempt(db, pairKey)
          await recordAttempt(db, ipKey)
          return { invalid: true }
        }
        const token = await createSession(db, user.id)
        return { user, token }
      })
      if (outcome.limited)
        return problem(reply, 429, 'TOO_MANY_ATTEMPTS', 'Повторите позже.')
      if (outcome.invalid)
        return problem(
          reply,
          401,
          'LOGIN_INVALID',
          'Неверный логин или пароль.',
        )
      setCookie(reply, sessionCookie, outcome.token, SESSION_MAX_AGE / 1000)
      return { user: publicUser(outcome.user) }
    },
  )

  app.post('/api/auth/logout', async (request, reply) => {
    if (mutationAllowed(request, reply)) return
    const actor = await requireSession(request, reply)
    if (!actor) return
    await pool.query(
      'UPDATE sessions SET revoked_at = now() WHERE token_hash = $1',
      [actor.token_hash],
    )
    clearCookie(reply, sessionCookie)
    return reply.code(204).send()
  })

  app.post(
    '/api/auth/reauth',
    objectBody({ password: string }, ['password']),
    async (request, reply) => {
      if (mutationAllowed(request, reply)) return
      const actor = await requireSession(request, reply)
      if (!actor) return
      if (!request.body.password || request.body.password.length > 512)
        return problem(reply, 400, 'INPUT_INVALID', 'Проверьте данные.')
      const outcome = await withTransaction(pool, async (db) => {
        const { rows: users } = await db.query(
          'SELECT password_hash FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
          [actor.user_id],
        )
        if (!users[0]) return { invalid: true }
        const { rows: sessions } = await db.query(
          `SELECT 1 FROM sessions WHERE token_hash = $1 AND user_id = $2
           AND revoked_at IS NULL AND absolute_expiry > now()
           AND last_seen_at > now() - interval '24 hours' FOR UPDATE`,
          [actor.token_hash, actor.user_id],
        )
        if (!sessions[0]) return { expired: true }
        const accountKey = await rateGuard(
          db,
          'reauth-account',
          actor.user_id,
          5,
        )
        const ipKey = await rateGuard(db, 'reauth-ip', request.ip, 30)
        if (!accountKey || !ipKey) return { limited: true }
        if (
          !(await verifyPassword(users[0].password_hash, request.body.password))
        ) {
          await recordAttempt(db, accountKey)
          await recordAttempt(db, ipKey)
          return { invalid: true }
        }
        await db.query(
          "UPDATE sessions SET reauth_until = now() + interval '5 minutes' WHERE token_hash = $1",
          [actor.token_hash],
        )
        return { valid: true }
      })
      if (outcome.expired)
        return problem(reply, 401, 'SESSION_REQUIRED', 'Войдите в аккаунт.')
      if (outcome.limited)
        return problem(reply, 429, 'TOO_MANY_ATTEMPTS', 'Повторите позже.')
      if (outcome.invalid)
        return problem(reply, 403, 'PASSWORD_INVALID', 'Неверный пароль.')
      return { validForSeconds: REAUTH_MAX_AGE / 1000 }
    },
  )

  app.get('/api/app/profile', async (request, reply) => {
    const actor = await requireSession(request, reply)
    if (!actor) return
    reply.header('ETag', `"${actor.version}"`)
    return publicUser({ id: actor.user_id, ...actor })
  })

  app.patch(
    '/api/app/profile',
    objectBody({ displayName: string, timeZone: string }),
    async (request, reply) => {
      if (mutationAllowed(request, reply)) return
      const actor = await requireSession(request, reply)
      if (!actor) return
      const version = Number(
        /^"([1-9][0-9]*)"$/.exec(request.headers['if-match'])?.[1],
      )
      if (!Number.isSafeInteger(version))
        return problem(reply, 428, 'VERSION_REQUIRED', 'Укажите версию данных.')
      const { displayName, timeZone } = request.body
      if (
        (displayName === undefined && timeZone === undefined) ||
        (displayName !== undefined && !validDisplayName(displayName)) ||
        (timeZone !== undefined && !validTimeZone(timeZone))
      )
        return problem(reply, 400, 'INPUT_INVALID', 'Проверьте данные.')
      const outcome = await withActiveActor(actor, async (db) => {
        const { rows } = await db.query(
          `UPDATE users SET display_name = COALESCE($3, display_name),
         time_zone = COALESCE($4, time_zone), version = version + 1
         WHERE id = $1 AND version = $2 AND deleted_at IS NULL
         RETURNING id, login, display_name, time_zone, version`,
          [
            actor.user_id,
            version,
            displayName?.trim() ?? null,
            timeZone ?? null,
          ],
        )
        return rows[0] ?? null
      })
      if (!outcome.valid)
        return problem(reply, 401, 'SESSION_REQUIRED', 'Войдите в аккаунт.')
      if (!outcome.result)
        return problem(
          reply,
          409,
          'PROFILE_CONFLICT',
          'Данные изменились. Обновите страницу.',
        )
      reply.header('ETag', `"${outcome.result.version}"`)
      return publicUser(outcome.result)
    },
  )

  app.get('/api/app/settings', async (request, reply) => {
    const actor = await requireSession(request, reply)
    if (!actor) return
    const { rows } = await pool.query(
      'SELECT save_new_results, version FROM settings WHERE user_id = $1',
      [actor.user_id],
    )
    if (!rows[0]) return problem(reply, 404, 'NOT_FOUND', 'Не найдено.')
    reply.header('ETag', `"${rows[0].version}"`)
    return {
      saveNewResults: rows[0].save_new_results,
      version: rows[0].version,
    }
  })

  app.patch(
    '/api/app/settings',
    objectBody({ saveNewResults: { type: 'boolean' } }, ['saveNewResults']),
    async (request, reply) => {
      if (mutationAllowed(request, reply)) return
      const actor = await requireSession(request, reply)
      if (!actor) return
      const version = Number(
        /^"([1-9][0-9]*)"$/.exec(request.headers['if-match'])?.[1],
      )
      if (!Number.isSafeInteger(version))
        return problem(reply, 428, 'VERSION_REQUIRED', 'Укажите версию данных.')
      const outcome = await withActiveActor(actor, async (db) => {
        const { rows } = await db.query(
          `UPDATE settings SET save_new_results = $3, version = version + 1
         WHERE user_id = $1 AND version = $2 AND EXISTS
         (SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL)
         RETURNING save_new_results, version`,
          [actor.user_id, version, request.body.saveNewResults],
        )
        return rows[0] ?? null
      })
      if (!outcome.valid)
        return problem(reply, 401, 'SESSION_REQUIRED', 'Войдите в аккаунт.')
      if (!outcome.result)
        return problem(
          reply,
          409,
          'SETTINGS_CONFLICT',
          'Данные изменились. Обновите страницу.',
        )
      reply.header('ETag', `"${outcome.result.version}"`)
      return {
        saveNewResults: outcome.result.save_new_results,
        version: outcome.result.version,
      }
    },
  )

  app.post('/api/app/recovery-codes', async (request, reply) => {
    if (mutationAllowed(request, reply)) return
    const actor = await requireSession(request, reply)
    if (!actor || !requireFresh(actor, reply)) return
    const outcome = await withFreshActor(actor, async (db) => {
      await db.query('DELETE FROM recovery_codes WHERE user_id = $1', [
        actor.user_id,
      ])
      return addCodes(db, actor.user_id)
    })
    if (!outcome.valid)
      return problem(reply, 403, 'REAUTH_REQUIRED', 'Повторно введите пароль.')
    return {
      recoveryCodes: outcome.result.codes,
      recoveryCodesGeneration: outcome.result.generation,
    }
  })

  app.post(
    '/api/app/recovery-codes/confirm',
    objectBody({ generation: { type: 'string', pattern: UUID_PATTERN } }, [
      'generation',
    ]),
    async (request, reply) => {
      if (mutationAllowed(request, reply)) return
      const actor = await requireSession(request, reply)
      if (!actor) return
      const outcome = await withActiveActor(actor, async (db) => {
        const { rowCount } = await db.query(
          `UPDATE users SET recovery_codes_confirmed_at = now()
         WHERE id = $1 AND deleted_at IS NULL AND recovery_codes_generation = $2 AND
         (SELECT count(*) FROM recovery_codes WHERE user_id = $1 AND used_at IS NULL) = 8`,
          [actor.user_id, request.body.generation],
        )
        return rowCount > 0
      })
      if (!outcome.valid)
        return problem(reply, 401, 'SESSION_REQUIRED', 'Войдите в аккаунт.')
      if (!outcome.result)
        return problem(
          reply,
          409,
          'RECOVERY_CODES_REQUIRED',
          'Выпустите новый набор кодов.',
        )
      return reply.code(204).send()
    },
  )

  app.post(
    '/api/app/password',
    objectBody({ currentPassword: string, newPassword: passwordField }, [
      'currentPassword',
      'newPassword',
    ]),
    async (request, reply) => {
      if (mutationAllowed(request, reply)) return
      const actor = await requireSession(request, reply)
      if (!actor || !requireFresh(actor, reply)) return
      if (!validPassword(request.body.newPassword))
        return problem(reply, 400, 'PASSWORD_INVALID', 'Проверьте пароль.')
      const newHash = await hashPassword(request.body.newPassword)
      const outcome = await withFreshActor(actor, async (db, user) => {
        if (
          !(await verifyPassword(
            user.password_hash,
            request.body.currentPassword,
          ))
        )
          return null
        await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [
          actor.user_id,
          newHash,
        ])
        await revokeAccess(db, actor.user_id)
        await db.query(
          'UPDATE password_reset_sessions SET used_at = now() WHERE user_id = $1 AND used_at IS NULL',
          [actor.user_id],
        )
        await db.query(
          'UPDATE recovery_challenges SET used_at = now() WHERE user_id = $1 AND used_at IS NULL',
          [actor.user_id],
        )
        await db.query(
          'UPDATE telegram_link_challenges SET used_at = now() WHERE user_id = $1 AND used_at IS NULL',
          [actor.user_id],
        )
        return createSession(db, actor.user_id)
      })
      if (!outcome.valid)
        return problem(
          reply,
          403,
          'REAUTH_REQUIRED',
          'Повторно введите пароль.',
        )
      if (!outcome.result)
        return problem(reply, 400, 'PASSWORD_INVALID', 'Проверьте пароль.')
      setCookie(reply, sessionCookie, outcome.result, SESSION_MAX_AGE / 1000)
      return reply.code(204).send()
    },
  )

  app.post(
    '/api/auth/recovery/start',
    objectBody({ login: loginField }, ['login']),
    async (request, reply) => {
      if (mutationAllowed(request, reply)) return
      const login = normalizeLogin(request.body.login)
      const challengeId = randomUUID()
      const response = {
        challengeId,
        message:
          'Если для этого аккаунта подключён Telegram, код придёт в чат.',
      }
      if (!login) return reply.code(202).send(response)
      const code = newTelegramCode()
      const outcome = await withTransaction(pool, async (db) => {
        const accountKey = await rateGuard(db, 'recovery-account', login, 5)
        const ipKey = await rateGuard(db, 'recovery-ip', request.ip, 30)
        if (!accountKey || !ipKey) return null
        await recordAttempt(db, accountKey)
        await recordAttempt(db, ipKey)
        const { rows: owners } = await db.query(
          'SELECT id FROM users WHERE login = $1 AND deleted_at IS NULL FOR UPDATE',
          [login],
        )
        if (!owners[0]) return null
        const { rows } = await db.query(
          'SELECT chat_id FROM telegram_links WHERE user_id = $1',
          [owners[0].id],
        )
        if (!rows[0]) return null
        await db.query(
          'UPDATE recovery_challenges SET used_at = now() WHERE user_id = $1 AND used_at IS NULL',
          [owners[0].id],
        )
        await db.query(
          `INSERT INTO recovery_challenges(id,user_id,nonce_hash,expires_at)
           VALUES ($1,$2,$3,now() + interval '10 minutes')`,
          [
            challengeId,
            owners[0].id,
            recoveryCodeHash(config.authSecret, code),
          ],
        )
        return { chatId: rows[0].chat_id }
      })
      if (outcome)
        setImmediate(() => {
          void telegram
            .sendMessage(outcome.chatId, `Код восстановления: ${code}`)
            .catch(() => {
              // Delivery is retryable through a fresh neutral recovery request.
            })
        })
      return reply.code(202).send(response)
    },
  )

  app.post(
    '/api/auth/recovery/verify',
    objectBody({
      challengeId: { type: 'string', pattern: UUID_PATTERN },
      code: { type: 'string', maxLength: 8 },
      login: loginField,
      recoveryCode: { type: 'string', maxLength: 128 },
    }),
    async (request, reply) => {
      if (mutationAllowed(request, reply)) return
      const {
        challengeId,
        code,
        login: loginInput,
        recoveryCode,
      } = request.body
      const telegramMode = Boolean(
        challengeId && code && !loginInput && !recoveryCode,
      )
      const backupMode = Boolean(
        loginInput && recoveryCode && !challengeId && !code,
      )
      if (!telegramMode && !backupMode)
        return problem(reply, 400, 'INPUT_INVALID', 'Проверьте данные.')
      const login = backupMode ? normalizeLogin(loginInput) : null
      if (
        (telegramMode &&
          (!UUID_RE.test(challengeId) || !/^\d{8}$/.test(code))) ||
        (backupMode && (!login || !/^[0-9a-f]{32}$/i.test(recoveryCode)))
      )
        return problem(reply, 403, 'RECOVERY_INVALID', 'Код недействителен.')
      const keyValue = telegramMode ? challengeId : login
      const result = await withTransaction(pool, async (db) => {
        const accountKey = await rateGuard(db, 'recovery-verify', keyValue, 5)
        const ipKey = await rateGuard(db, 'recovery-verify-ip', request.ip, 30)
        if (!accountKey || !ipKey) return { limited: true }
        let userId
        let usedChallenge = null
        if (telegramMode) {
          const { rows: candidates } = await db.query(
            'SELECT user_id FROM recovery_challenges WHERE id = $1',
            [challengeId],
          )
          let ownerId = null
          if (candidates[0]) {
            const { rows: owners } = await db.query(
              'SELECT id FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
              [candidates[0].user_id],
            )
            ownerId = owners[0]?.id ?? null
          }
          const { rows } = await db.query(
            `SELECT id, user_id, nonce_hash, attempts FROM recovery_challenges
             WHERE id = $1 AND user_id = $2 AND used_at IS NULL AND expires_at > now() FOR UPDATE`,
            [challengeId, ownerId],
          )
          if (rows[0]) {
            await db.query(
              'UPDATE recovery_challenges SET attempts = attempts + 1 WHERE id = $1',
              [challengeId],
            )
            if (
              rows[0].attempts < 5 &&
              rows[0].nonce_hash.equals(
                recoveryCodeHash(config.authSecret, code),
              )
            ) {
              userId = rows[0].user_id
              usedChallenge = challengeId
              await db.query(
                'UPDATE recovery_challenges SET used_at = now() WHERE id = $1',
                [challengeId],
              )
            }
          }
        } else {
          const { rows: users } = await db.query(
            'SELECT id FROM users WHERE login = $1 AND deleted_at IS NULL FOR UPDATE',
            [login],
          )
          if (users[0]) {
            const { rows: consumed } = await db.query(
              `UPDATE recovery_codes SET used_at = now()
               WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
               RETURNING id`,
              [users[0].id, recoveryCodeHash(config.authSecret, recoveryCode)],
            )
            if (consumed[0]) userId = users[0].id
          }
        }
        if (!userId) {
          await recordAttempt(db, accountKey)
          await recordAttempt(db, ipKey)
          return { invalid: true }
        }
        const token = randomToken()
        await db.query(
          `INSERT INTO password_reset_sessions(token_hash,user_id,challenge_id,expires_at)
           VALUES ($1,$2,$3,now() + interval '10 minutes')`,
          [tokenHash(token), userId, usedChallenge],
        )
        return { token }
      })
      if (result.limited)
        return problem(reply, 429, 'TOO_MANY_ATTEMPTS', 'Повторите позже.')
      if (result.invalid)
        return problem(reply, 403, 'RECOVERY_INVALID', 'Код недействителен.')
      setCookie(
        reply,
        resetCookie,
        result.token,
        RESET_MAX_AGE / 1000,
        '/api/auth',
      )
      return { resetExpiresInSeconds: RESET_MAX_AGE / 1000 }
    },
  )

  app.get('/api/auth/password/reset', async (request) => {
    const token = request.cookies[resetCookie]
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token))
      return { valid: false }
    const { rows } = await pool.query(
      `SELECT 1 FROM password_reset_sessions r JOIN users u ON u.id = r.user_id
       WHERE r.token_hash = $1 AND r.used_at IS NULL AND r.expires_at > now()
       AND u.deleted_at IS NULL`,
      [tokenHash(token)],
    )
    return { valid: Boolean(rows[0]) }
  })

  app.post(
    '/api/auth/password/reset',
    objectBody({ newPassword: passwordField, confirmation: passwordField }, [
      'newPassword',
      'confirmation',
    ]),
    async (request, reply) => {
      if (mutationAllowed(request, reply)) return
      if (
        request.body.newPassword !== request.body.confirmation ||
        !validPassword(request.body.newPassword)
      )
        return problem(reply, 400, 'INPUT_INVALID', 'Проверьте пароль.')
      const token = request.cookies[resetCookie]
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token))
        return problem(
          reply,
          403,
          'RESET_INVALID',
          'Подтвердите восстановление заново.',
        )
      const { rows: resetRows } = await pool.query(
        `SELECT r.user_id FROM password_reset_sessions r JOIN users u ON u.id = r.user_id
         WHERE r.token_hash = $1 AND r.used_at IS NULL AND r.expires_at > now()
         AND u.deleted_at IS NULL`,
        [tokenHash(token)],
      )
      if (!resetRows[0])
        return problem(
          reply,
          403,
          'RESET_INVALID',
          'Подтвердите восстановление заново.',
        )
      const newHash = await hashPassword(request.body.newPassword)
      const outcome = await withTransaction(pool, async (db) => {
        const { rows: owners } = await db.query(
          'SELECT id FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
          [resetRows[0].user_id],
        )
        if (!owners[0]) return null
        const { rows } = await db.query(
          `SELECT user_id, challenge_id FROM password_reset_sessions
           WHERE token_hash = $1 AND user_id = $2 AND used_at IS NULL
           AND expires_at > now() FOR UPDATE`,
          [tokenHash(token), resetRows[0].user_id],
        )
        if (!rows[0]) return null
        const userId = rows[0].user_id
        await db.query(
          'UPDATE users SET password_hash = $2, recovery_codes_confirmed_at = NULL WHERE id = $1',
          [userId, newHash],
        )
        await revokeAccess(db, userId, { apiKeys: true })
        await db.query('DELETE FROM recovery_codes WHERE user_id = $1', [
          userId,
        ])
        await db.query(
          'UPDATE recovery_challenges SET used_at = now() WHERE user_id = $1 AND used_at IS NULL',
          [userId],
        )
        await db.query(
          'UPDATE password_reset_sessions SET used_at = now() WHERE user_id = $1 AND used_at IS NULL',
          [userId],
        )
        await db.query(
          'UPDATE telegram_link_challenges SET used_at = now() WHERE user_id = $1 AND used_at IS NULL',
          [userId],
        )
        const { rows: links } = await db.query(
          'SELECT chat_id FROM telegram_links WHERE user_id = $1',
          [userId],
        )
        return links[0]?.chat_id ?? false
      })
      if (outcome === null)
        return problem(
          reply,
          403,
          'RESET_INVALID',
          'Подтвердите восстановление заново.',
        )
      clearCookie(reply, resetCookie, '/api/auth')
      clearCookie(reply, sessionCookie)
      if (outcome) {
        try {
          await telegram.sendMessage(outcome, 'Пароль аккаунта изменён.')
        } catch {
          // The password change remains committed even if notification fails.
        }
      }
      return reply.code(204).send()
    },
  )

  async function finalizeTelegramLink(db, challenge) {
    if (!challenge.bot_confirmed_at || !challenge.browser_confirmed_at)
      return false
    const { rows: owners } = await db.query(
      `SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.user_id = $2 AND s.revoked_at IS NULL
       AND s.absolute_expiry > now() AND s.last_seen_at > now() - interval '24 hours'
       AND u.deleted_at IS NULL`,
      [challenge.session_hash, challenge.user_id],
    )
    if (!owners[0]) return false
    await db.query(
      `INSERT INTO telegram_links(user_id,telegram_user_id,chat_id,confirmed_at)
       VALUES ($1,$2,$3,now()) ON CONFLICT (user_id) DO UPDATE
       SET telegram_user_id = EXCLUDED.telegram_user_id,
           chat_id = EXCLUDED.chat_id, confirmed_at = now()`,
      [challenge.user_id, challenge.telegram_user_id, challenge.chat_id],
    )
    await db.query(
      'UPDATE telegram_link_challenges SET used_at = now() WHERE id = $1',
      [challenge.id],
    )
    return true
  }

  app.get('/api/app/telegram', async (request, reply) => {
    const actor = await requireSession(request, reply)
    if (!actor) return
    const { rows } = await pool.query(
      'SELECT telegram_user_id FROM telegram_links WHERE user_id = $1',
      [actor.user_id],
    )
    return {
      linked: Boolean(rows[0]),
      telegramUserId: rows[0] ? String(rows[0].telegram_user_id) : null,
    }
  })

  app.post('/api/app/telegram/link', async (request, reply) => {
    if (mutationAllowed(request, reply)) return
    const actor = await requireSession(request, reply)
    if (!actor || !requireFresh(actor, reply)) return
    if (!config.telegramEnabled)
      return problem(reply, 503, 'TELEGRAM_UNAVAILABLE', 'Telegram недоступен.')
    const nonce = randomToken()
    const challengeId = randomUUID()
    const outcome = await withFreshActor(actor, async (db) => {
      await db.query(
        'UPDATE telegram_link_challenges SET used_at = now() WHERE user_id = $1 AND used_at IS NULL',
        [actor.user_id],
      )
      await db.query(
        `INSERT INTO telegram_link_challenges
         (id,user_id,session_hash,nonce_hash,expires_at)
         VALUES ($1,$2,$3,$4,now() + interval '5 minutes')`,
        [challengeId, actor.user_id, actor.token_hash, tokenHash(nonce)],
      )
    })
    if (!outcome.valid)
      return problem(reply, 403, 'REAUTH_REQUIRED', 'Повторно введите пароль.')
    return {
      challengeId,
      deepLink: `https://t.me/${config.telegramBotUsername}?start=link_${nonce}`,
      expiresInSeconds: 300,
    }
  })

  app.post(
    '/api/app/telegram/confirm',
    objectBody(
      {
        challengeId: { type: 'string', pattern: UUID_PATTERN },
        telegramUserId: { type: 'string', pattern: '^[0-9]{1,20}$' },
      },
      ['challengeId', 'telegramUserId'],
    ),
    async (request, reply) => {
      if (mutationAllowed(request, reply)) return
      const actor = await requireSession(request, reply)
      if (!actor) return
      let linked
      try {
        linked = await withTransaction(pool, async (db) => {
          const { rows: users } = await db.query(
            'SELECT id FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
            [actor.user_id],
          )
          if (!users[0]) return null
          const { rows } = await db.query(
            `SELECT * FROM telegram_link_challenges WHERE id = $1 AND user_id = $2
           AND session_hash = $3 AND expires_at > now() AND used_at IS NULL
           FOR UPDATE`,
            [request.body.challengeId, actor.user_id, actor.token_hash],
          )
          if (!rows[0]) return null
          if (
            !rows[0].bot_confirmed_at ||
            String(rows[0].telegram_user_id) !== request.body.telegramUserId
          )
            return false
          await db.query(
            'UPDATE telegram_link_challenges SET browser_confirmed_at = now() WHERE id = $1',
            [rows[0].id],
          )
          rows[0].browser_confirmed_at = new Date()
          return finalizeTelegramLink(db, rows[0])
        })
      } catch (error) {
        if (error.code === '23505')
          return problem(
            reply,
            409,
            'TELEGRAM_ALREADY_LINKED',
            'Этот Telegram уже подключён.',
          )
        throw error
      }
      if (linked === null)
        return problem(
          reply,
          404,
          'CHALLENGE_NOT_FOUND',
          'Подключение не найдено.',
        )
      return { linked }
    },
  )

  app.get('/api/app/telegram/pending', async (request, reply) => {
    const actor = await requireSession(request, reply)
    if (!actor) return
    const challengeId = request.query?.challengeId
    if (typeof challengeId !== 'string' || !UUID_RE.test(challengeId))
      return problem(reply, 400, 'INPUT_INVALID', 'Проверьте данные.')
    const { rows } = await pool.query(
      `SELECT telegram_user_id, bot_confirmed_at, expires_at
       FROM telegram_link_challenges WHERE id = $1 AND user_id = $2
       AND session_hash = $3 AND expires_at > now() AND used_at IS NULL`,
      [challengeId, actor.user_id, actor.token_hash],
    )
    if (!rows[0])
      return problem(
        reply,
        404,
        'CHALLENGE_NOT_FOUND',
        'Подключение не найдено.',
      )
    return {
      telegramUserId: rows[0].bot_confirmed_at
        ? String(rows[0].telegram_user_id)
        : null,
      botConfirmed: Boolean(rows[0].bot_confirmed_at),
      expiresAt: rows[0].expires_at.toISOString(),
    }
  })

  app.delete('/api/app/telegram/link', async (request, reply) => {
    if (mutationAllowed(request, reply)) return
    const actor = await requireSession(request, reply)
    if (!actor) return
    await pool.query(
      `UPDATE telegram_link_challenges SET used_at = now()
       WHERE user_id = $1 AND session_hash = $2 AND used_at IS NULL`,
      [actor.user_id, actor.token_hash],
    )
    return reply.code(204).send()
  })

  app.delete('/api/app/telegram', async (request, reply) => {
    if (mutationAllowed(request, reply)) return
    const actor = await requireSession(request, reply)
    if (!actor || !requireFresh(actor, reply)) return
    const outcome = await withFreshActor(actor, async (db, user) => {
      if (!user.recovery_codes_confirmed_at) return false
      await db.query(
        'UPDATE telegram_link_challenges SET used_at = now() WHERE user_id = $1 AND used_at IS NULL',
        [actor.user_id],
      )
      await db.query('DELETE FROM telegram_links WHERE user_id = $1', [
        actor.user_id,
      ])
      return true
    })
    if (!outcome.valid)
      return problem(reply, 403, 'REAUTH_REQUIRED', 'Повторно введите пароль.')
    if (!outcome.result)
      return problem(
        reply,
        409,
        'RECOVERY_CODES_REQUIRED',
        'Сохраните резервные коды.',
      )
    return reply.code(204).send()
  })

  app.post(
    '/api/integrations/telegram/webhook',
    { bodyLimit: 8192 },
    async (request, reply) => {
      const supplied = request.headers['x-telegram-bot-api-secret-token']
      if (
        !config.telegramEnabled ||
        !safeEqual(supplied, config.telegramWebhookSecret)
      )
        return problem(reply, 403, 'WEBHOOK_INVALID', 'Запрос отклонён.')
      const update = request.body
      if (!Number.isSafeInteger(update?.update_id) || update.update_id < 0)
        return problem(reply, 400, 'INPUT_INVALID', 'Проверьте данные.')
      const actions = await withTransaction(pool, async (db) => {
        const { rowCount } = await db.query(
          'INSERT INTO telegram_updates(update_id) VALUES ($1) ON CONFLICT DO NOTHING',
          [update.update_id],
        )
        if (!rowCount) return null
        const message = update.message
        const callback = update.callback_query
        if (
          message?.chat?.type === 'private' &&
          Number.isSafeInteger(message.from?.id) &&
          Number.isSafeInteger(message.chat?.id) &&
          /^\/start link_[A-Za-z0-9_-]{43}$/.test(message.text ?? '')
        ) {
          const nonce = message.text.slice('/start link_'.length)
          const { rows } = await db.query(
            `UPDATE telegram_link_challenges SET telegram_user_id = $2, chat_id = $3
             WHERE nonce_hash = $1 AND expires_at > now() AND used_at IS NULL
             AND telegram_user_id IS NULL RETURNING id`,
            [tokenHash(nonce), message.from.id, message.chat.id],
          )
          if (rows[0])
            return { chatId: message.chat.id, challengeId: rows[0].id }
        }
        if (
          callback?.message?.chat?.type === 'private' &&
          Number.isSafeInteger(callback.from?.id) &&
          Number.isSafeInteger(callback.message.chat.id) &&
          UUID_RE.test(
            (callback.data ?? '').startsWith('confirm_link:')
              ? callback.data.slice('confirm_link:'.length)
              : '',
          )
        ) {
          const challengeId = callback.data.slice('confirm_link:'.length)
          const { rows } = await db.query(
            `SELECT * FROM telegram_link_challenges WHERE id = $1
             AND telegram_user_id = $2 AND chat_id = $3
             AND expires_at > now() AND used_at IS NULL FOR UPDATE`,
            [challengeId, callback.from.id, callback.message.chat.id],
          )
          if (rows[0]) {
            await db.query(
              'UPDATE telegram_link_challenges SET bot_confirmed_at = now() WHERE id = $1',
              [challengeId],
            )
            rows[0].bot_confirmed_at = new Date()
            return { callbackId: callback.id }
          }
        }
        return null
      })
      if (actions?.chatId) {
        try {
          await telegram.sendMessage(actions.chatId, 'Подтвердите привязку:', {
            reply_markup: {
              inline_keyboard: [
                [
                  {
                    text: 'Подтвердить',
                    callback_data: `confirm_link:${actions.challengeId}`,
                  },
                ],
              ],
            },
          })
        } catch {
          // A new challenge can be requested without exposing bot errors.
        }
      }
      if (actions?.callbackId) {
        try {
          await telegram.answerCallbackQuery(actions.callbackId)
        } catch {
          // The database confirmation remains valid.
        }
      }
      return { ok: true }
    },
  )

  app.delete(
    '/api/app/account',
    objectBody({ confirmation: { type: 'string', const: 'DELETE' } }, [
      'confirmation',
    ]),
    async (request, reply) => {
      if (mutationAllowed(request, reply)) return
      const actor = await requireSession(request, reply)
      if (!actor || !requireFresh(actor, reply)) return
      if (request.body?.confirmation !== 'DELETE')
        return problem(reply, 400, 'INPUT_INVALID', 'Подтвердите удаление.')
      const outcome = await withFreshActor(actor, async (db) => {
        await db.query('UPDATE users SET deleted_at = now() WHERE id = $1', [
          actor.user_id,
        ])
        await db.query(
          'INSERT INTO account_deletions(user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING',
          [actor.user_id],
        )
        await revokeAccess(db, actor.user_id, { apiKeys: true })
        await db.query(
          `UPDATE conversion_jobs SET status = 'cancelled', stage = 'cancelled',
           finished_at = now(), lease_id = NULL, lease_until = NULL, version = version + 1
           WHERE user_id = $1 AND status IN ('queued','running')`,
          [actor.user_id],
        )
        await db.query(
          'UPDATE stored_files SET deleted_at = now() WHERE user_id = $1 AND deleted_at IS NULL',
          [actor.user_id],
        )
      })
      if (!outcome.valid)
        return problem(
          reply,
          403,
          'REAUTH_REQUIRED',
          'Повторно введите пароль.',
        )
      clearCookie(reply, sessionCookie)
      return reply.code(202).send({ status: 'deletion_scheduled' })
    },
  )
  if (config.conversion)
    await registerConversionRoutes(app, {
      pool,
      ...config.conversion,
      requireSession,
      mutationAllowed,
    })
  if (config.conversion)
    await registerAccountRoutes(app, {
      pool,
      storage: config.conversion.storage,
      requireSession,
      mutationAllowed,
      requireFresh,
      withFreshActor,
    })
  if (config.conversion) {
    const requireApiKey = async (request, reply) => {
      const actor = await authenticateApiKey(
        pool,
        request.headers.authorization,
      )
      if (!actor) problem(reply, 401, 'INVALID_API_KEY', 'Ключ недействителен.')
      if (!actor) return null
      if (!(await consumeAccountRequest(pool, actor.user_id))) {
        reply.header('Retry-After', '2')
        problem(reply, 429, 'RATE_LIMITED', 'Слишком много запросов.')
        return null
      }
      return actor
    }
    await registerConversionRoutes(app, {
      pool,
      ...config.conversion,
      requireSession: requireApiKey,
      mutationAllowed: () => null,
      basePath: '/api/v1',
      source: 'api',
      external: true,
      multipartRegistered: true,
    })
  }
}
