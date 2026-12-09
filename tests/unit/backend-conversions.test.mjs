import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createStorage } from '@converter/backend/storage'
import {
  FORMATS,
  cleanFileName,
  conversionFor,
  inspectInput,
  publicJob,
  validIdempotencyKey,
} from '@converter/backend/conversions'

const fixtures = new URL('../fixtures/task-00/', import.meta.url)

test('input direction checks accept valid fixtures and reject disguised files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'conversion-check-'))
  try {
    const storage = createStorage(root)
    for (const [conversion, source] of [
      ['jpg_to_png', 'gradient.jpg'],
      ['png_to_jpg', 'gradient.png'],
      ['docx_to_pdf', 'cyrillic-table.docx'],
    ]) {
      const key = randomBytes(32).toString('hex')
      const format = conversionFor(conversion)
      const saved = await storage.putStream(
        key,
        createReadStream(new URL(source, fixtures)),
        format.maxBytes,
      )
      assert.ok(saved.bytes > 0)
      assert.equal(saved.hash.length, 32)
      await inspectInput(storage.pathFor(key), format)
      const readBack = []
      for await (const chunk of await storage.openRead(key))
        readBack.push(chunk)
      assert.equal(Buffer.concat(readBack).length, saved.bytes)
      await assert.rejects(
        inspectInput(
          storage.pathFor(key),
          FORMATS[conversion === 'png_to_jpg' ? 'jpg_to_png' : 'png_to_jpg'],
        ),
      )
      await storage.remove(key)
    }
    assert.equal(cleanFileName('PHOTO.JPEG', '.jpg'), 'PHOTO.JPEG')
    assert.throws(() => cleanFileName('photo.jpg.exe', '.jpg'))
    assert.throws(() => cleanFileName('../photo.jpg', '.jpg'))
    assert.equal(
      validIdempotencyKey('123e4567-e89b-42d3-a456-426614174000'),
      true,
    )
    assert.equal(validIdempotencyKey('not-a-uuid'), false)
    const disguised = randomBytes(32).toString('hex')
    await storage.putStream(
      disguised,
      [Buffer.from('504b030466616b65', 'hex')],
      100,
    )
    await assert.rejects(
      inspectInput(storage.pathFor(disguised), FORMATS.docx_to_pdf),
      { code: 'INVALID_FILE' },
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('stream storage removes partial oversized files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'conversion-storage-'))
  try {
    const storage = createStorage(root)
    const key = randomBytes(32).toString('hex')
    await assert.rejects(
      storage.putStream(key, [Buffer.alloc(10)], 9),
      /FILE_TOO_LARGE/,
    )
    await assert.rejects(stat(storage.pathFor(key)), { code: 'ENOENT' })
    assert.ok(await storage.freeBytes())
    assert.deepEqual(await readdir(join(root, key.slice(0, 2))), [])
    for (const [conversion, expected] of [
      ['jpg_to_png', 10],
      ['png_to_jpg', 10],
      ['docx_to_pdf', 20],
    ]) {
      const max = expected * 1024 * 1024
      assert.equal(FORMATS[conversion].maxBytes, max)
      const exact = randomBytes(32).toString('hex')
      const filled = await storage.putStream(exact, [Buffer.alloc(max)], max)
      assert.equal(filled.bytes, max)
      await storage.remove(exact)
      const over = randomBytes(32).toString('hex')
      await assert.rejects(
        storage.putStream(over, [Buffer.alloc(max + 1)], max),
        /FILE_TOO_LARGE/,
      )
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('expired result metadata no longer exposes a download path', () => {
  const job = publicJob({
    id: '123e4567-e89b-42d3-a456-426614174000',
    conversion: 'jpeg-to-png',
    source: 'web',
    status: 'succeeded',
    stage: 'completed',
    attempts: 1,
    save_snapshot: false,
    created_at: new Date(),
    finished_at: new Date(),
    result_key: 'a'.repeat(64),
    safe_name: 'conversion.png',
    mime_type: 'image/png',
    result_bytes: 10,
    expires_at: new Date(Date.now() - 1000),
    deleted_at: null,
  })
  assert.equal(job.result.available, false)
  assert.equal(job.result.downloadPath, null)
})
