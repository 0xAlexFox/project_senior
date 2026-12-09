import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  statfs,
  unlink,
} from 'node:fs/promises'
import { constants } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'

export function createStorage(root) {
  if (!root || !isAbsolute(root))
    throw new Error('Absolute STORAGE_ROOT is required')
  const base = resolve(root)
  async function syncDirectory(path) {
    const directory = await open(path, constants.O_RDONLY)
    try {
      await directory.sync()
    } finally {
      await directory.close()
    }
  }
  function pathFor(key) {
    if (!/^[a-f0-9]{32,64}$/.test(key)) throw new Error('Invalid storage key')
    return join(base, key.slice(0, 2), key)
  }
  async function checkedPath(key) {
    const path = pathFor(key)
    const actualBase = await realpath(base)
    const actualParent = await realpath(dirname(path))
    if (!actualParent.startsWith(actualBase + sep))
      throw new Error('Storage path escaped root')
    return path
  }
  return {
    pathFor,
    async freeBytes() {
      await mkdir(base, { recursive: true, mode: 0o700 })
      await syncDirectory(dirname(base))
      const info = await statfs(base)
      return Number(info.bavail) * Number(info.bsize)
    },
    async oldKeys(cutoff) {
      const keys = []
      for (const prefix of await readdir(base).catch(() => [])) {
        if (!/^[a-f0-9]{2}$/.test(prefix)) continue
        const directory = join(base, prefix)
        if (!(await lstat(directory)).isDirectory()) continue
        for (const key of await readdir(directory)) {
          if (!/^[a-f0-9]{64}$/.test(key) || !key.startsWith(prefix)) continue
          const info = await lstat(join(directory, key))
          if (info.isFile() && info.mtime < cutoff) keys.push(key)
        }
      }
      return keys
    },
    async putStream(key, stream, maxBytes) {
      const path = pathFor(key)
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await syncDirectory(base)
      const file = await open(
        await checkedPath(key),
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          constants.O_NOFOLLOW,
        0o600,
      )
      let bytes = 0
      const hash = createHash('sha256')
      try {
        for await (const chunk of stream) {
          bytes += chunk.length
          if (bytes > maxBytes) throw new Error('FILE_TOO_LARGE')
          hash.update(chunk)
          await file.writeFile(chunk)
        }
        if (bytes === 0) throw new Error('EMPTY_FILE')
        await file.sync()
        await syncDirectory(dirname(path))
      } catch (error) {
        await file.close()
        await unlink(path).catch(() => {})
        throw error
      }
      await file.close()
      return { bytes, hash: hash.digest() }
    },
    async remove(key) {
      const path = await checkedPath(key)
      await unlink(path).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
      await syncDirectory(dirname(path))
    },
    async openRead(key) {
      const file = await open(
        await checkedPath(key),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      )
      return Readable.from(
        (async function* () {
          try {
            yield* file.createReadStream({ autoClose: false })
          } finally {
            await file.close()
          }
        })(),
      )
    },
    async put(key, bytes) {
      const path = pathFor(key)
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await syncDirectory(base)
      const file = await open(
        await checkedPath(key),
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          constants.O_NOFOLLOW,
        0o600,
      )
      try {
        await file.writeFile(bytes)
        await file.sync()
        await syncDirectory(dirname(path))
      } finally {
        await file.close()
      }
      return path
    },
    async read(key) {
      const file = await open(
        await checkedPath(key),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      )
      try {
        return await file.readFile()
      } finally {
        await file.close()
      }
    },
  }
}
