import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { open, readFile } from 'node:fs/promises'
import { withTransaction } from './db.js'

export const FORMATS = Object.freeze({
  jpg_to_png: {
    direction: 'jpeg-to-png',
    extension: '.jpg',
    output: '.png',
    mime: 'image/png',
    maxBytes: 10 * 1024 * 1024,
  },
  png_to_jpg: {
    direction: 'png-to-jpeg',
    extension: '.png',
    output: '.jpg',
    mime: 'image/jpeg',
    maxBytes: 10 * 1024 * 1024,
  },
  docx_to_pdf: {
    direction: 'docx-to-pdf',
    extension: '.docx',
    output: '.pdf',
    mime: 'application/pdf',
    maxBytes: 20 * 1024 * 1024,
  },
})
export const RESULT_MAX = 50 * 1024 * 1024
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export class ConversionError extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
    this.code = code
  }
}

export function validIdempotencyKey(value) {
  return typeof value === 'string' && UUID_V4.test(value)
}

export async function claimUpload(pool, userId, key) {
  const token = randomUUID()
  return withTransaction(pool, async (db) => {
    const owner = await db.query(
      'SELECT id FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',
      [userId],
    )
    if (!owner.rows.length) throw new ConversionError(401, 'SESSION_EXPIRED')
    const claimed = await db.query(
      'SELECT 1 FROM upload_claims WHERE user_id=$1 AND key=$2 AND expires_at>now()',
      [userId, key],
    )
    if (claimed.rows.length)
      throw new ConversionError(409, 'REQUEST_IN_PROGRESS')
    const prior = await db.query(
      `SELECT 1 FROM idempotency_records
      WHERE user_id=$1 AND route='conversions' AND key=$2 AND expires_at>now()`,
      [userId, key],
    )
    if (!prior.rows.length) {
      const { rows: active } = await db.query(
        `SELECT
        (SELECT count(*) FROM conversion_jobs WHERE user_id=$1 AND status IN ('queued','running'))+
        (SELECT count(*) FROM upload_claims WHERE user_id=$1 AND expires_at>now()) AS count`,
        [userId],
      )
      if (Number(active[0].count) >= 2)
        throw new ConversionError(429, 'ACTIVE_JOB_LIMIT')
    }
    const { rows } = await db.query(
      `INSERT INTO upload_claims(user_id,key,token,expires_at)
    VALUES ($1,$2,$3,now()+interval '3 minutes')
    ON CONFLICT (user_id,key) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at
    WHERE upload_claims.expires_at <= now() RETURNING token`,
      [userId, key, token],
    )
    if (!rows.length) throw new ConversionError(409, 'REQUEST_IN_PROGRESS')
    return token
  })
}

export async function releaseUpload(pool, userId, key, token) {
  await pool.query(
    'DELETE FROM upload_claims WHERE user_id=$1 AND key=$2 AND token=$3',
    [userId, key, token],
  )
}

export function conversionFor(value) {
  const format = FORMATS[value]
  if (!format) throw new ConversionError(415, 'UNSUPPORTED_CONVERSION')
  return format
}

export function cleanFileName(name, extension) {
  const allowed = extension === '.jpg' ? ['.jpg', '.jpeg'] : [extension]
  if (
    typeof name !== 'string' ||
    name.length < 1 ||
    name.length > 255 ||
    !allowed.some((suffix) => name.toLowerCase().endsWith(suffix)) ||
    /[\\/]/.test(name) ||
    [...name].some(
      (char) => char.codePointAt(0) < 32 || char.codePointAt(0) === 127,
    )
  )
    throw new ConversionError(415, 'FILE_TYPE_MISMATCH')
  return name
}

export async function inspectInput(path, format) {
  const file = await open(path, 'r')
  const header = Buffer.alloc(32)
  let bytes
  try {
    ;({ bytesRead: bytes } = await file.read(header, 0, header.length, 0))
  } finally {
    await file.close()
  }
  const h = header.subarray(0, bytes)
  const jpeg = h.length >= 4 && h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff
  const png =
    h.length >= 24 &&
    h.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
    h.toString('ascii', 12, 16) === 'IHDR'
  const zip =
    h.length >= 4 && h.subarray(0, 4).equals(Buffer.from('504b0304', 'hex'))
  if (
    (format.direction === 'jpeg-to-png' && !jpeg) ||
    (format.direction === 'png-to-jpeg' && !png) ||
    (format.direction === 'docx-to-pdf' && !zip)
  )
    throw new ConversionError(415, 'FILE_TYPE_MISMATCH')
  if (format.direction === 'docx-to-pdf') {
    const bytes = await readFile(path)
    const end = bytes.subarray(Math.max(0, bytes.length - 65557))
    if (
      !end.includes(Buffer.from('504b0506', 'hex')) ||
      !bytes.includes(Buffer.from('[Content_Types].xml')) ||
      !bytes.includes(Buffer.from('word/document.xml'))
    )
      throw new ConversionError(422, 'INVALID_FILE')
  }
}

function fingerprint(conversion, inputHash) {
  return createHash('sha256')
    .update(conversion)
    .update(':')
    .update(inputHash)
    .digest()
}

export async function acceptConversion({
  pool,
  boss,
  userId,
  sessionHash,
  apiKeyId,
  source = 'web',
  claimToken,
  key,
  conversion,
  explicitSave,
  inputKey,
  inputHash,
  inputBytes,
}) {
  const format = conversionFor(conversion)
  if (inputBytes > format.maxBytes)
    throw new ConversionError(413, 'FILE_TOO_LARGE')
  const digest = fingerprint(conversion, inputHash)
  return withTransaction(pool, async (db) => {
    await db.query("SET LOCAL transaction_timeout = '2min'")
    const lock = await db.query(
      'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS held',
      [`${userId}:conversions:${key}`],
    )
    if (!lock.rows[0].held)
      throw new ConversionError(409, 'REQUEST_IN_PROGRESS')
    const owner = await db.query(
      'SELECT id FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
      [userId],
    )
    if (!owner.rows.length) throw new ConversionError(401, 'SESSION_EXPIRED')
    const active = apiKeyId
      ? await db.query(
          `SELECT 1 FROM api_keys WHERE user_id=$1 AND id=$2
           AND revoked_at IS NULL FOR UPDATE`,
          [userId, apiKeyId],
        )
      : await db.query(
          `SELECT 1 FROM sessions WHERE user_id=$1 AND token_hash=$2
           AND revoked_at IS NULL AND absolute_expiry>clock_timestamp()
           AND last_seen_at>clock_timestamp()-interval '24 hours' FOR UPDATE`,
          [userId, sessionHash],
        )
    if (!active.rows.length)
      throw new ConversionError(
        401,
        apiKeyId ? 'INVALID_API_KEY' : 'SESSION_EXPIRED',
      )
    const claim = await db.query(
      `SELECT 1 FROM upload_claims
      WHERE user_id=$1 AND key=$2 AND token=$3 AND expires_at>clock_timestamp() FOR UPDATE`,
      [userId, key, claimToken],
    )
    if (!claim.rows.length)
      throw new ConversionError(409, 'REQUEST_IN_PROGRESS')
    const existing = await db.query(
      `SELECT i.job_id,i.request_fingerprint,j.save_snapshot
      FROM idempotency_records i JOIN conversion_jobs j ON j.id=i.job_id
      WHERE i.user_id=$1 AND i.route=$2 AND i.key=$3 AND i.expires_at>now()`,
      [userId, 'conversions', key],
    )
    if (existing.rows.length) {
      if (
        !existing.rows[0].request_fingerprint.equals(digest) ||
        (explicitSave !== null &&
          explicitSave !== existing.rows[0].save_snapshot)
      )
        throw new ConversionError(409, 'IDEMPOTENCY_CONFLICT')
      return { id: existing.rows[0].job_id, replay: true }
    }
    await db.query(
      'DELETE FROM idempotency_records WHERE user_id=$1 AND route=$2 AND key=$3 AND expires_at <= now()',
      [userId, 'conversions', key],
    )
    const setting = await db.query(
      'SELECT save_new_results FROM settings WHERE user_id = $1',
      [userId],
    )
    const save = explicitSave ?? setting.rows[0]?.save_new_results ?? false
    const counts = await db.query(
      `SELECT
      count(*) FILTER (WHERE status IN ('queued','running'))::int AS active,
      count(*) FILTER (WHERE created_at >= date_trunc('minute', now()))::int AS minute,
      count(*) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::int AS day,
      count(*) FILTER (WHERE status = 'queued')::int AS queued
      FROM conversion_jobs WHERE user_id = $1`,
      [userId],
    )
    if (counts.rows[0].active >= 2)
      throw new ConversionError(429, 'ACTIVE_JOB_LIMIT')
    if (counts.rows[0].minute >= 10 || counts.rows[0].day >= 100)
      throw new ConversionError(429, 'RATE_LIMITED')
    await db.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('conversion-queue-capacity', 0))",
    )
    const queueCount = await db.query(
      "SELECT count(*)::int AS count FROM conversion_jobs WHERE status = 'queued'",
    )
    if (queueCount.rows[0].count >= 100)
      throw new ConversionError(503, 'QUEUE_FULL')
    if (save) {
      const usage = await db.query(
        `SELECT count(*)::int AS files, coalesce(sum(bytes),0)::bigint AS bytes
        FROM stored_files WHERE user_id = $1 AND deleted_at IS NULL AND expires_at IS NULL`,
        [userId],
      )
      const reserved = await db.query(
        `SELECT coalesce(sum(q.bytes),0)::bigint AS bytes, coalesce(sum(q.slots),0)::int AS slots
        FROM quota_reservations q JOIN conversion_jobs j ON j.id=q.job_id
        WHERE j.user_id=$1 AND j.status IN ('queued','running')`,
        [userId],
      )
      if (
        usage.rows[0].files + reserved.rows[0].slots + 1 > 100 ||
        Number(usage.rows[0].bytes) +
          Number(reserved.rows[0].bytes) +
          RESULT_MAX >
          500 * 1024 * 1024
      )
        throw new ConversionError(409, 'STORAGE_QUOTA_EXCEEDED')
    }
    const id = randomUUID()
    await db.query(
      `INSERT INTO conversion_jobs(id,user_id,source,conversion,save_snapshot,input_key,input_hash)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, userId, source, format.direction, save, inputKey, inputHash],
    )
    if (save)
      await db.query(
        `INSERT INTO quota_reservations(job_id,bytes,slots,expires_at)
      VALUES ($1,$2,1,now()+interval '15 minutes')`,
        [id, RESULT_MAX],
      )
    await db.query(
      `INSERT INTO idempotency_records(user_id,route,key,request_fingerprint,job_id,expires_at)
      VALUES ($1,'conversions',$2,$3,$4,now()+interval '24 hours')`,
      [userId, key, digest, id],
    )
    const queued = await boss.send(
      'conversion',
      { jobId: id },
      {
        retryLimit: 0,
        expireInSeconds: 180,
        db: { executeSql: (sql, values) => db.query(sql, values) },
      },
    )
    if (!queued) throw new Error('Queue refused job')
    await db.query(
      'DELETE FROM upload_claims WHERE user_id=$1 AND key=$2 AND token=$3',
      [userId, key, claimToken],
    )
    return { id, replay: false }
  })
}

export function randomStorageKey() {
  return randomBytes(32).toString('hex')
}

export async function jobFor(pool, userId, id) {
  const { rows } = await pool.query(
    `SELECT j.*, f.storage_key AS result_key, f.safe_name, f.mime_type, f.bytes AS result_bytes,
    f.expires_at, f.deleted_at FROM conversion_jobs j
    LEFT JOIN stored_files f ON f.id=j.result_id
    JOIN users u ON u.id=j.user_id AND u.deleted_at IS NULL
    WHERE j.id=$1 AND j.user_id=$2`,
    [id, userId],
  )
  return rows[0] ?? null
}

export function publicJob(row, basePath = '/api/app') {
  const available =
    !!row.result_key &&
    !row.deleted_at &&
    (!row.expires_at || new Date(row.expires_at) > new Date())
  const map = {
    'jpeg-to-png': 'jpg_to_png',
    'png-to-jpeg': 'png_to_jpg',
    'docx-to-pdf': 'docx_to_pdf',
  }
  return {
    id: row.id,
    conversion: map[row.conversion],
    source: row.source,
    status: row.status,
    stage: row.stage,
    attempts: row.attempts,
    saveToProfile: row.save_snapshot,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
    warnings: [],
    result: row.result_key
      ? {
          fileName: row.safe_name,
          mimeType: row.mime_type,
          sizeBytes: Number(row.result_bytes),
          downloadPath: available
            ? `${basePath}/conversions/${row.id}/file`
            : null,
          available,
          expiresAt: row.expires_at,
        }
      : null,
    error: row.error_code
      ? {
          code: row.error_code,
          message: 'Не удалось обработать файл.',
          retryable: false,
        }
      : null,
  }
}

export async function cancelConversion(pool, userId, id) {
  return withTransaction(pool, async (db) => {
    const { rows } = await db.query(
      `SELECT j.status FROM conversion_jobs j JOIN users u ON u.id=j.user_id
      WHERE j.id=$1 AND j.user_id=$2 AND u.deleted_at IS NULL FOR UPDATE OF j`,
      [id, userId],
    )
    if (!rows.length) throw new ConversionError(404, 'JOB_NOT_FOUND')
    if (rows[0].status === 'cancelled') return
    if (rows[0].status === 'succeeded' || rows[0].status === 'failed')
      throw new ConversionError(409, 'JOB_ALREADY_FINISHED')
    await db.query(
      `UPDATE conversion_jobs SET status='cancelled',stage='cancelled',finished_at=now(),
      lease_id=NULL,lease_until=NULL,version=version+1 WHERE id=$1`,
      [id],
    )
    await db.query('DELETE FROM quota_reservations WHERE job_id=$1', [id])
  })
}
