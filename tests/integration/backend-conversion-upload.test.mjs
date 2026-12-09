import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import Fastify from 'fastify'
import { createStorage } from '@converter/backend/storage'
import { registerConversionRoutes } from '../../apps/api/src/conversion-routes.js'

const userId = '123e4567-e89b-42d3-a456-426614174001'
const key = '123e4567-e89b-42d3-a456-426614174000'

function multipart(fields) {
  const boundary = 'conversion-test-boundary'
  const chunks = []
  for (const [name, value, filename] of fields) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"${filename ? `; filename="${filename}"\r\nContent-Type: image/jpeg` : ''}\r\n\r\n`,
      ),
    )
    chunks.push(Buffer.isBuffer(value) ? value : Buffer.from(value))
    chunks.push(Buffer.from('\r\n'))
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`))
  return {
    payload: Buffer.concat(chunks),
    headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'idempotency-key': key,
    },
  }
}

test('multipart rejects disguised input and cleans staging; auth runs first', async () => {
  const root = await mkdtemp(join(tmpdir(), 'conversion-http-'))
  let actor = { user_id: userId, token_hash: Buffer.alloc(32) }
  const client = new EventEmitter()
  client.query = async (sql) => {
    if (sql.includes('SELECT id FROM users')) return { rows: [{ id: userId }] }
    if (sql.includes('AS count')) return { rows: [{ count: '0' }] }
    if (sql.includes('FROM upload_claims WHERE')) return { rows: [] }
    if (sql.includes('FROM idempotency_records')) return { rows: [] }
    if (sql.includes('INSERT INTO upload_claims'))
      return { rows: [{ token: key }] }
    return { rows: [] }
  }
  client.release = () => {}
  const pool = {
    connect: async () => client,
    query: async () => ({ rows: [] }),
  }
  const app = Fastify()
  const storage = createStorage(root)
  try {
    await registerConversionRoutes(app, {
      pool,
      storage,
      boss: {},
      requireSession: async (_request, reply) => {
        if (!actor)
          reply.code(401).send({ error: { code: 'SESSION_REQUIRED' } })
        return actor
      },
      mutationAllowed: () => null,
    })
    await app.ready()
    const body = multipart([
      ['conversion', 'jpg_to_png'],
      ['file', Buffer.from('not a JPEG'), 'photo.jpg'],
    ])
    actor = null
    const denied = await app.inject({
      method: 'POST',
      url: '/api/app/conversions',
      ...body,
    })
    assert.equal(denied.statusCode, 401)
    actor = { user_id: userId, token_hash: Buffer.alloc(32) }
    const rejected = await app.inject({
      method: 'POST',
      url: '/api/app/conversions',
      ...body,
    })
    assert.equal(rejected.statusCode, 415, rejected.body)
    assert.equal(rejected.json().error.code, 'FILE_TYPE_MISMATCH')
    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/app/conversions',
      ...multipart([
        ['conversion', 'jpg_to_png'],
        ['file', Buffer.from('not a JPEG'), 'one.jpg'],
        ['file', Buffer.from('not a JPEG'), 'two.jpg'],
      ]),
    })
    assert.equal(duplicate.statusCode, 400, duplicate.body)
    assert.equal(duplicate.json().error.code, 'MULTIPLE_FILES_NOT_ALLOWED')
    const dirs = await readdir(root)
    for (const dir of dirs) assert.deepEqual(await readdir(join(root, dir)), [])
  } finally {
    await app.close()
    await rm(root, { recursive: true, force: true })
  }
})
