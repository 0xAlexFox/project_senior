import Fastify from 'fastify'
import { authRoutes } from './auth-routes.js'

export function createApp(options = {}) {
  const app = Fastify({
    logger: false,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  })
  app.setErrorHandler((error, request, reply) => {
    if (
      error.validation ||
      (error.statusCode >= 400 &&
        error.statusCode < 500 &&
        error.statusCode !== 413)
    ) {
      reply.code(error.validation ? 400 : error.statusCode).send({
        error: { code: 'INPUT_INVALID', message: 'Проверьте данные.' },
      })
      return
    }
    if (error.statusCode === 413) {
      reply.code(413).send({
        error: { code: 'BODY_TOO_LARGE', message: 'Запрос слишком велик.' },
      })
      return
    }
    reply
      .code(500)
      .send({ error: { code: 'INTERNAL_ERROR', message: 'Ошибка сервера.' } })
  })
  app.get('/health/live', async () => ({ status: 'ok' }))
  if (options.pool) app.register(authRoutes, options)
  return app
}
