// TASK-00 prototype: fixed synthetic attempt paths, not production input validation.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { access, open } from 'node:fs/promises'
import sharp from 'sharp'

const direction = process.argv[2]
if (direction === 'jpeg-to-png') {
  await sharp('/input/source.jpg').png().toFile('/output/result.png')
} else if (direction === 'png-to-jpeg') {
  await sharp('/input/source.png').jpeg().toFile('/output/result.jpg')
} else if (direction === 'docx-to-pdf') {
  const file = await open('/input/source.docx', 'r')
  const signature = Buffer.alloc(4)
  try {
    await file.read(signature, 0, signature.length, 0)
  } finally {
    await file.close()
  }
  assert.deepEqual(signature, Buffer.from([0x50, 0x4b, 0x03, 0x04]))
  const result = spawnSync(
    '/usr/bin/libreoffice',
    [
      '-env:UserInstallation=file:///tmp/lo-profile',
      '--headless',
      '--convert-to',
      'pdf:writer_pdf_Export',
      '--outdir',
      '/output',
      '/input/source.docx',
    ],
    { encoding: 'utf8', timeout: 30_000 },
  )
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr)
  await access('/output/source.pdf')
} else {
  throw new Error('Unsupported prototype direction')
}
process.stdout.write(`${direction} PASS\n`)
