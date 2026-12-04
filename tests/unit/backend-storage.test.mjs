import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createStorage } from '@converter/backend/storage'

test('storage keeps keys inside private root', async () => {
  assert.throws(
    () => createStorage('relative/private'),
    /Absolute STORAGE_ROOT/,
  )
  const root = await mkdtemp(join(tmpdir(), 'converter-storage-'))
  const key = 'a'.repeat(32)
  try {
    const storage = createStorage(root)
    await storage.put(key, Buffer.from('synthetic'))
    assert.equal((await storage.read(key)).toString(), 'synthetic')
    await assert.rejects(storage.put(key, Buffer.from('overwrite')))
    await assert.rejects(storage.read('../secret'))
    await mkdir(join(root, 'bb'))
    await symlink(
      join(root, key.slice(0, 2), key),
      join(root, 'bb', 'b'.repeat(32)),
    )
    await assert.rejects(storage.read('b'.repeat(32)))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
