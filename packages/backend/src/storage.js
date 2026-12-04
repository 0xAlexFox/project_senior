import { mkdir, open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

export function createStorage(root) {
  if (!root || !resolve(root).startsWith(sep))
    throw new Error('Absolute STORAGE_ROOT is required')
  const base = resolve(root)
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
    async put(key, bytes) {
      const path = pathFor(key)
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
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
