// TASK-00: synthetic fixtures and a local Sharp experiment, not a production runner.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const fixtures = new URL('../tests/fixtures/task-00/', import.meta.url)
const results = new URL('../.local/task-00/images/', import.meta.url)
await mkdir(fixtures, { recursive: true })
await mkdir(results, { recursive: true })

const width = 32
const height = 24
const pixels = Buffer.alloc(width * height * 3)
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const offset = (y * width + x) * 3
    pixels[offset] = Math.round((255 * x) / (width - 1))
    pixels[offset + 1] = Math.round((255 * y) / (height - 1))
    pixels[offset + 2] = 90
  }
}

const source = sharp(pixels, { raw: { width, height, channels: 3 } })
await source
  .clone()
  .jpeg({ quality: 90 })
  .toFile(fileURLToPath(new URL('gradient.jpg', fixtures)))
await source
  .clone()
  .png()
  .toFile(fileURLToPath(new URL('gradient.png', fixtures)))

for (const [input, output, format] of [
  ['gradient.jpg', 'from-jpeg.png', 'png'],
  ['gradient.png', 'from-png.jpg', 'jpeg'],
]) {
  const inputPath = fileURLToPath(new URL(input, fixtures))
  const outputPath = fileURLToPath(new URL(output, results))
  const actualInput = await sharp(inputPath).metadata()
  assert.equal(actualInput.width, width)
  assert.equal(actualInput.height, height)
  await sharp(inputPath).toFormat(format).toFile(outputPath)
  const actualOutput = await sharp(outputPath).metadata()
  assert.equal(actualOutput.format, format)
  assert.equal(actualOutput.width, width)
  assert.equal(actualOutput.height, height)
  const bytes = await readFile(outputPath)
  assert.ok(bytes.length > 0)
  process.stdout.write(
    `${input} → ${output}: ${actualOutput.format}, ${bytes.length} bytes\n`,
  )
}

process.stdout.write(
  `Sharp ${sharp.versions.sharp}; libvips ${sharp.versions.vips}\n`,
)
