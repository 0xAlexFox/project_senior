import { issueKey, keyMetadata, revokeKey } from '@converter/backend/api-keys'
import {
  deleteSavedFile,
  listFiles,
  normalizeCriteria,
  savedFile,
} from '@converter/backend/library'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function problem(reply, status, code) {
  return reply.code(status).send({
    error: { code, message: 'Не удалось выполнить запрос.' },
  })
}

export async function registerAccountRoutes(
  app,
  {
    pool,
    storage,
    requireSession,
    mutationAllowed,
    requireFresh,
    withFreshActor,
  },
) {
  app.get('/api/app/api-key', async (request, reply) => {
    const actor = await requireSession(request, reply)
    if (!actor) return
    return keyMetadata(pool, actor.user_id)
  })

  app.post('/api/app/api-key', async (request, reply) => {
    if (mutationAllowed(request, reply)) return
    const actor = await requireSession(request, reply)
    if (!actor || !requireFresh(actor, reply)) return
    const outcome = await withFreshActor(actor, (db) =>
      issueKey(db, actor.user_id),
    )
    if (!outcome.valid) return problem(reply, 403, 'REAUTH_REQUIRED')
    return reply
      .code(201)
      .header('Cache-Control', 'no-store')
      .send(outcome.result)
  })

  app.delete('/api/app/api-key', async (request, reply) => {
    if (mutationAllowed(request, reply)) return
    const actor = await requireSession(request, reply)
    if (!actor || !requireFresh(actor, reply)) return
    const outcome = await withFreshActor(actor, (db) =>
      revokeKey(db, actor.user_id),
    )
    if (!outcome.valid) return problem(reply, 403, 'REAUTH_REQUIRED')
    return keyMetadata(pool, actor.user_id)
  })

  async function files(request, reply, query) {
    const actor = await requireSession(request, reply)
    if (!actor) return
    const criteria = normalizeCriteria(request.query, query)
    if (!criteria) return problem(reply, 400, 'INVALID_REQUEST')
    return listFiles(pool, actor.user_id, criteria)
  }

  app.get('/api/app/files', async (request, reply) => files(request, reply, ''))
  app.post(
    '/api/app/files/search',
    {
      bodyLimit: 1024,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['query'],
          properties: { query: { type: 'string' } },
        },
      },
    },
    async (request, reply) => {
      if (mutationAllowed(request, reply)) return
      return files(request, reply, request.body.query)
    },
  )

  app.get('/api/app/files/:id/file', async (request, reply) => {
    const actor = await requireSession(request, reply)
    if (!actor) return
    if (!UUID.test(request.params.id))
      return problem(reply, 404, 'FILE_NOT_FOUND')
    const file = await savedFile(pool, actor.user_id, request.params.id)
    if (!file) return problem(reply, 404, 'FILE_NOT_FOUND')
    let stream
    try {
      stream = await storage.openRead(file.storage_key)
    } catch {
      return problem(reply, 503, 'STORAGE_UNAVAILABLE')
    }
    return reply
      .header('Content-Type', file.mime_type)
      .header('Content-Disposition', `attachment; filename="${file.safe_name}"`)
      .header('Content-Length', String(file.bytes))
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, no-store')
      .send(stream)
  })

  app.delete('/api/app/files/:id', async (request, reply) => {
    if (mutationAllowed(request, reply)) return
    const actor = await requireSession(request, reply)
    if (!actor) return
    if (!UUID.test(request.params.id))
      return problem(reply, 404, 'FILE_NOT_FOUND')
    const deleted = await deleteSavedFile(
      pool,
      actor.user_id,
      actor.token_hash,
      request.params.id,
    )
    return deleted
      ? reply.code(204).send()
      : problem(reply, 404, 'FILE_NOT_FOUND')
  })
}
