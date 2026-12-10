import multipart from '@fastify/multipart'
import {
  FORMATS,
  ConversionError,
  acceptConversion,
  cancelConversion,
  cleanFileName,
  claimUpload,
  releaseUpload,
  conversionFor,
  inspectInput,
  jobFor,
  publicJob,
  randomStorageKey,
  validIdempotencyKey,
} from '@converter/backend/conversions'

const MAX_BODY = 21 * 1024 * 1024
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function error(reply, status, code) {
  const messages = {
    FILE_TOO_LARGE: 'Файл превышает допустимый размер.',
    EMPTY_FILE: 'Выберите непустой файл.',
    FILE_TYPE_MISMATCH: 'Тип файла не соответствует направлению.',
    STORAGE_QUOTA_EXCEEDED: 'Недостаточно места в профиле.',
    JOB_NOT_FOUND: 'Задача не найдена.',
  }
  if ([429, 503].includes(status) || code === 'REQUEST_IN_PROGRESS')
    reply.header('Retry-After', '2')
  return reply.code(status).send({
    error: {
      code,
      message: messages[code] ?? 'Не удалось выполнить запрос.',
    },
  })
}

export async function registerConversionRoutes(
  app,
  {
    pool,
    boss,
    storage,
    requireSession,
    mutationAllowed,
    basePath = '/api/app',
    source = 'web',
    external = false,
    multipartRegistered = false,
  },
) {
  if (!multipartRegistered)
    await app.register(multipart, {
      throwFileSizeLimit: true,
      limits: {
        fileSize: 20 * 1024 * 1024,
        files: 1,
        fields: 2,
        parts: 3,
        fieldSize: 64,
        fieldNameSize: 32,
        headerPairs: 8,
      },
    })

  app.get(`${basePath}/formats`, async (request, reply) => {
    if (external && !(await requireSession(request, reply))) return
    return external
      ? {
          formats: Object.entries(FORMATS).map(([id, value]) => ({
            id,
            inputExtensions:
              value.extension === '.jpg'
                ? ['.jpg', '.jpeg']
                : [value.extension],
            inputMimeType:
              value.direction === 'docx-to-pdf'
                ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                : value.direction === 'jpeg-to-png'
                  ? 'image/jpeg'
                  : 'image/png',
            outputMimeType: value.mime,
            maxInputBytes: value.maxBytes,
            maxOutputBytes: 50 * 1024 * 1024,
            maxOutputPages: value.direction === 'docx-to-pdf' ? 200 : null,
            timeoutSeconds: value.direction === 'docx-to-pdf' ? 120 : 30,
          })),
          limits: {
            maxRequestBytes: MAX_BODY,
            maxActiveJobsPerUser: 2,
            startsPerMinute: 10,
            startsPerDayUTC: 100,
            statusRequestsPerMinute: 120,
            maxQueuedJobs: 100,
            queueTimeoutSeconds: 600,
            temporaryResultSeconds: 3600,
            maxSavedFiles: 100,
            maxSavedBytes: 500 * 1024 * 1024,
          },
        }
      : {
          formats: Object.entries(FORMATS).map(([id, value]) => ({
            id,
            inputMimeType:
              value.direction === 'docx-to-pdf'
                ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                : value.direction === 'jpeg-to-png'
                  ? 'image/jpeg'
                  : 'image/png',
            outputMimeType: value.mime,
            maxBytes: value.maxBytes,
          })),
          maxResultBytes: 50 * 1024 * 1024,
        }
  })

  app.post(`${basePath}/conversions`, async (request, reply) => {
    if (mutationAllowed(request, reply)) return
    const actor = await requireSession(request, reply)
    if (!actor) return
    const key = request.headers['idempotency-key']
    if (!key) return error(reply, 400, 'IDEMPOTENCY_KEY_REQUIRED')
    if (!validIdempotencyKey(key))
      return error(reply, 400, 'INVALID_IDEMPOTENCY_KEY')
    const contentLength = Number(request.headers['content-length'])
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY)
      return error(reply, 413, 'REQUEST_TOO_LARGE')
    let claimToken
    try {
      claimToken = await claimUpload(pool, actor.user_id, key)
    } catch (cause) {
      if (cause instanceof ConversionError)
        return error(reply, cause.status, cause.code)
      throw cause
    }
    let uploadTimedOut = false
    const deadline = setTimeout(() => {
      uploadTimedOut = true
      request.raw.destroy()
    }, 120_000)
    let inputKey
    let acceptanceStarted = false
    let input
    let filename
    const fields = Object.create(null)
    try {
      if ((await storage.freeBytes()) < 400 * 1024 * 1024)
        throw new ConversionError(503, 'STORAGE_UNAVAILABLE')
      for await (const part of request.parts()) {
        if (part.type === 'file') {
          if (part.fieldname !== 'file' || input)
            throw new ConversionError(400, 'MULTIPLE_FILES_NOT_ALLOWED')
          inputKey = randomStorageKey()
          filename = part.filename
          input = await storage.putStream(inputKey, part.file, 20 * 1024 * 1024)
        } else {
          if (
            !['conversion', 'save_to_profile'].includes(part.fieldname) ||
            Object.hasOwn(fields, part.fieldname)
          )
            throw new ConversionError(400, 'INVALID_REQUEST')
          fields[part.fieldname] = part.value
        }
      }
      clearTimeout(deadline)
      if (uploadTimedOut) throw new ConversionError(408, 'UPLOAD_TIMEOUT')
      if (!input || typeof fields.conversion !== 'string')
        throw new ConversionError(400, 'INVALID_REQUEST')
      const format = conversionFor(fields.conversion)
      cleanFileName(filename, format.extension)
      if (input.bytes > format.maxBytes)
        throw new ConversionError(413, 'FILE_TOO_LARGE')
      await inspectInput(storage.pathFor(inputKey), format)
      const save =
        fields.save_to_profile === undefined
          ? null
          : fields.save_to_profile === 'true'
            ? true
            : fields.save_to_profile === 'false'
              ? false
              : undefined
      if (save === undefined) throw new ConversionError(400, 'INVALID_REQUEST')
      acceptanceStarted = true
      const outcome = await acceptConversion({
        pool,
        boss,
        userId: actor.user_id,
        sessionHash: actor.token_hash,
        apiKeyId: actor.api_key_id,
        source,
        claimToken,
        key,
        conversion: fields.conversion,
        explicitSave: save,
        inputKey,
        inputHash: input.hash,
        inputBytes: input.bytes,
      })
      if (outcome.replay) await storage.remove(inputKey)
      inputKey = null
      const job = await jobFor(pool, actor.user_id, outcome.id)
      reply
        .header('Location', `${basePath}/conversions/${outcome.id}`)
        .header('Retry-After', '2')
      return reply
        .code(outcome.replay ? 200 : 202)
        .send(publicJob(job, basePath))
    } catch (cause) {
      if (inputKey && (!acceptanceStarted || cause instanceof ConversionError))
        await storage.remove(inputKey).catch(() => {})
      if (cause instanceof ConversionError)
        return error(reply, cause.status, cause.code)
      if (uploadTimedOut) return error(reply, 408, 'UPLOAD_TIMEOUT')
      if (
        cause.code === 'FST_REQ_FILE_TOO_LARGE' ||
        cause.message === 'FILE_TOO_LARGE'
      )
        return error(reply, 413, 'FILE_TOO_LARGE')
      if (cause.code === 'FST_FILES_LIMIT')
        return error(reply, 400, 'MULTIPLE_FILES_NOT_ALLOWED')
      if (['FST_FIELDS_LIMIT', 'FST_PARTS_LIMIT'].includes(cause.code))
        return error(reply, 400, 'INVALID_REQUEST')
      if (cause.message === 'EMPTY_FILE') return error(reply, 400, 'EMPTY_FILE')
      if (cause.code === 'ENOSPC')
        return error(reply, 503, 'STORAGE_UNAVAILABLE')
      throw cause
    } finally {
      clearTimeout(deadline)
      await releaseUpload(pool, actor.user_id, key, claimToken).catch(() => {})
    }
  })

  if (!external)
    app.get(`${basePath}/conversions`, async (request, reply) => {
      const actor = await requireSession(request, reply)
      if (!actor) return
      const { rows } = await pool.query(
        `SELECT id FROM conversion_jobs WHERE user_id=$1 AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 2`,
        [actor.user_id],
      )
      return {
        jobs: await Promise.all(
          rows.map(async ({ id }) =>
            publicJob(await jobFor(pool, actor.user_id, id), basePath),
          ),
        ),
      }
    })

  app.get(`${basePath}/conversions/:id`, async (request, reply) => {
    const actor = await requireSession(request, reply)
    if (!actor) return
    if (!UUID.test(request.params.id)) return error(reply, 404, 'JOB_NOT_FOUND')
    const job = await jobFor(pool, actor.user_id, request.params.id)
    return job ? publicJob(job, basePath) : error(reply, 404, 'JOB_NOT_FOUND')
  })

  app.post(`${basePath}/conversions/:id/cancel`, async (request, reply) => {
    if (mutationAllowed(request, reply)) return
    const actor = await requireSession(request, reply)
    if (!actor) return
    if (!UUID.test(request.params.id)) return error(reply, 404, 'JOB_NOT_FOUND')
    try {
      await cancelConversion(pool, actor.user_id, request.params.id)
      return publicJob(
        await jobFor(pool, actor.user_id, request.params.id),
        basePath,
      )
    } catch (cause) {
      if (cause instanceof ConversionError)
        return error(reply, cause.status, cause.code)
      throw cause
    }
  })

  app.get(`${basePath}/conversions/:id/file`, async (request, reply) => {
    const actor = await requireSession(request, reply)
    if (!actor) return
    if (!UUID.test(request.params.id)) return error(reply, 404, 'JOB_NOT_FOUND')
    const job = await jobFor(pool, actor.user_id, request.params.id)
    if (!job) return error(reply, 404, 'JOB_NOT_FOUND')
    if (job.status !== 'succeeded')
      return error(
        reply,
        409,
        job.status === 'cancelled'
          ? 'JOB_CANCELLED'
          : job.status === 'failed'
            ? 'JOB_FAILED'
            : 'JOB_NOT_READY',
      )
    if (job.deleted_at) return error(reply, 410, 'RESULT_DELETED')
    if (
      !job.result_key ||
      (job.expires_at && new Date(job.expires_at) <= new Date())
    )
      return error(reply, 410, 'RESULT_EXPIRED')
    let stream
    try {
      stream = await storage.openRead(job.result_key)
    } catch {
      return error(reply, 503, 'STORAGE_UNAVAILABLE')
    }
    return reply
      .header('Content-Type', job.mime_type)
      .header('Content-Disposition', `attachment; filename="${job.safe_name}"`)
      .header('Content-Length', String(job.result_bytes))
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, no-store')
      .send(stream)
  })
}
