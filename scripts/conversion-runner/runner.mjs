import { spawn, spawnSync } from 'node:child_process'
import { open, readFile, stat } from 'node:fs/promises'
import sharp from 'sharp'

const direction = process.argv[2]
const image = {
  'jpeg-to-png': {
    input: '/input/source.jpg',
    output: '/output/result.png',
    format: 'jpeg',
    signature: Buffer.from('89504e470d0a1a0a', 'hex'),
  },
  'png-to-jpeg': {
    input: '/input/source.png',
    output: '/output/result.jpg',
    format: 'png',
    signature: Buffer.from('ffd8ff', 'hex'),
  },
}
const MAX_OUTPUT = 50 * 1024 * 1024

function reject(code = 20) {
  process.exit(code)
}

async function assertOutput(path, signature) {
  const info = await stat(path)
  if (!info.isFile() || info.size === 0) reject(24)
  if (info.size > MAX_OUTPUT) reject(22)
  const file = await open(path, 'r')
  try {
    const bytes = Buffer.alloc(signature.length)
    const read = await file.read(bytes, 0, bytes.length, 0)
    if (read.bytesRead !== bytes.length || !bytes.equals(signature)) reject(24)
  } finally {
    await file.close()
  }
}

function run(program, args, timeout = 30_000) {
  const result = spawnSync(program, args, {
    stdio: 'ignore',
    timeout,
    env: {
      HOME: '/tmp',
      TMPDIR: '/tmp',
      XDG_CACHE_HOME: '/tmp/cache',
      PATH: '/usr/bin:/bin',
    },
  })
  if (result.error || result.status !== 0) reject(20)
}

async function outputOf(program, args, timeout = 20_000) {
  const child = spawn(program, args, {
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      HOME: '/tmp',
      TMPDIR: '/tmp',
      PATH: '/usr/bin:/bin',
    },
  })
  const done = new Promise((resolve, rejectOutput) => {
    child.once('error', rejectOutput)
    child.once('close', resolve)
  })
  const timer = setTimeout(() => child.kill('SIGKILL'), timeout)
  let value = ''
  try {
    for await (const chunk of child.stdout) {
      value += chunk.toString('utf8')
    }
    const status = await done
    if (status !== 0) reject(20)
    return value
  } finally {
    clearTimeout(timer)
  }
}

async function validateDocx() {
  const input = '/input/source.docx'
  const file = await open(input, 'r')
  try {
    const bytes = Buffer.alloc(4)
    const read = await file.read(bytes, 0, 4, 0)
    if (read.bytesRead !== 4 || !bytes.equals(Buffer.from('504b0304', 'hex')))
      reject(20)
  } finally {
    await file.close()
  }
  run('unzip', ['-tqq', input], 30_000)
  const names = await outputOf('unzip', ['-Z1', input])
  const entries = names.split('\n')
  if (
    !entries.includes('[Content_Types].xml') ||
    !entries.includes('word/document.xml')
  )
    reject(20)
  if (
    entries.some((name) =>
      /(?:vbaProject\.bin|^word\/(?:embeddings|activeX|externalLinks)\/|\.docm$)/i.test(
        name,
      ),
    )
  )
    reject(23)
  const relationships = await outputOf('unzip', ['-p', input, '*.rels'])
  if (/TargetMode\s*=\s*["']External["']/i.test(relationships)) reject(23)
  const xml = await outputOf('unzip', ['-p', input, '*.xml'])
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) reject(23)
}

async function assertStillPng(path) {
  const bytes = await readFile(path)
  let at = 8
  while (at + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(at)
    const type = bytes.toString('ascii', at + 4, at + 8)
    if (at + 12 + length > bytes.length) reject(20)
    if (type === 'acTL') reject(20)
    if (type === 'IEND') return
    at += 12 + length
  }
  reject(20)
}

try {
  if (Object.hasOwn(image, direction)) {
    const spec = image[direction]
    const metadata = await sharp(spec.input, {
      limitInputPixels: false,
    }).metadata()
    if (metadata.format !== spec.format || (metadata.pages ?? 1) !== 1)
      reject(20)
    if (direction === 'jpeg-to-png')
      await sharp(spec.input, { limitInputPixels: false })
        .autoOrient()
        .toColourspace('srgb')
        .png()
        .toFile(spec.output)
    else {
      await assertStillPng(spec.input)
      await sharp(spec.input, { limitInputPixels: false })
        .flatten({ background: '#ffffff' })
        .toColourspace('srgb')
        .jpeg({ quality: 90 })
        .toFile(spec.output)
    }
    await assertOutput(spec.output, spec.signature)
  } else if (direction === 'docx-to-pdf') {
    await validateDocx()
    run(
      'libreoffice',
      [
        '-env:UserInstallation=file:///tmp/lo-profile',
        '--headless',
        '--convert-to',
        'pdf:writer_pdf_Export',
        '--outdir',
        '/output',
        '/input/source.docx',
      ],
      100_000,
    )
    const output = '/output/source.pdf'
    await assertOutput(output, Buffer.from('%PDF-'))
    const info = await outputOf('pdfinfo', [output])
    const pages = Number(/^Pages:\s*(\d+)$/m.exec(info)?.[1])
    if (!Number.isInteger(pages) || pages < 1) reject(20)
    if (pages > 200) reject(21)
    if ((await outputOf('pdfinfo', ['-js', output])).trim()) reject(23)
    if (
      !/^0 embedded files/m.test(await outputOf('pdfdetach', ['-list', output]))
    )
      reject(23)
  } else reject(20)
} catch {
  reject(20)
}
