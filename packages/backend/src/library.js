import { withTransaction } from './db.js'

export const MAX_SAVED_FILES = 100
export const MAX_SAVED_BYTES = 500 * 1024 * 1024
const MIME = { png: 'image/png', jpg: 'image/jpeg', pdf: 'application/pdf' }

export function normalizeCriteria(raw = {}, query = '') {
  const page = raw.page === undefined ? 1 : Number(raw.page)
  if (
    Object.keys(raw).some(
      (key) => !['page', 'format', 'source', 'sort'].includes(key),
    ) ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 1_000_000 ||
    (raw.format && !Object.hasOwn(MIME, raw.format)) ||
    (raw.source && !['web', 'api'].includes(raw.source)) ||
    (raw.sort && !['newest', 'oldest'].includes(raw.sort)) ||
    typeof query !== 'string' ||
    [...query].length > 200
  )
    return null
  return {
    page,
    format: raw.format || null,
    source: raw.source || null,
    sort: raw.sort === 'oldest' ? 'ASC' : 'DESC',
    query,
  }
}

export async function quotaFor(pool, userId) {
  const { rows } = await pool.query(
    `SELECT
       (SELECT count(*)::int FROM stored_files WHERE user_id=$1 AND deleted_at IS NULL AND expires_at IS NULL) AS saved_files,
       (SELECT coalesce(sum(bytes),0)::bigint FROM stored_files WHERE user_id=$1 AND deleted_at IS NULL AND expires_at IS NULL) AS saved_bytes,
       (SELECT coalesce(sum(q.slots),0)::int FROM quota_reservations q JOIN conversion_jobs j ON j.id=q.job_id WHERE j.user_id=$1 AND j.status IN ('queued','running')) AS reserved_files,
       (SELECT coalesce(sum(q.bytes),0)::bigint FROM quota_reservations q JOIN conversion_jobs j ON j.id=q.job_id WHERE j.user_id=$1 AND j.status IN ('queued','running')) AS reserved_bytes`,
    [userId],
  )
  return {
    usedFiles: rows[0].saved_files,
    usedBytes: Number(rows[0].saved_bytes),
    reservedFiles: rows[0].reserved_files,
    reservedBytes: Number(rows[0].reserved_bytes),
    maxFiles: MAX_SAVED_FILES,
    maxBytes: MAX_SAVED_BYTES,
  }
}

export async function listFiles(pool, userId, criteria) {
  const conditions = `f.user_id=$1 AND f.deleted_at IS NULL AND f.expires_at IS NULL
    AND j.status='succeeded' AND j.result_id=f.id
    AND ($2::text IS NULL OR f.mime_type=$2)
    AND ($3::text IS NULL OR j.source=$3)
    AND (coalesce($4::text,'')='' OR position(lower($4) in lower(f.safe_name))>0)`
  const values = [
    userId,
    criteria.format && MIME[criteria.format],
    criteria.source,
    criteria.query,
  ]
  const { rows: counts } = await pool.query(
    `SELECT count(*)::int AS count FROM stored_files f
     JOIN conversion_jobs j ON j.id=f.job_id WHERE ${conditions}`,
    values,
  )
  const total = counts[0].count
  const page = Math.min(criteria.page, Math.max(1, Math.ceil(total / 20)))
  const { rows } = await pool.query(
    `SELECT f.id,f.safe_name,f.mime_type,f.bytes,f.created_at,j.source
     FROM stored_files f JOIN conversion_jobs j ON j.id=f.job_id
     WHERE ${conditions} ORDER BY f.created_at ${criteria.sort},f.id ${criteria.sort}
     LIMIT 20 OFFSET $5`,
    [...values, (page - 1) * 20],
  )
  return {
    items: rows.map((row) => ({
      id: row.id,
      fileName: row.safe_name,
      format:
        row.mime_type === 'image/png'
          ? 'png'
          : row.mime_type === 'image/jpeg'
            ? 'jpg'
            : 'pdf',
      sizeBytes: Number(row.bytes),
      createdAt: row.created_at,
      source: row.source,
    })),
    total,
    page,
    pageSize: 20,
    quota: await quotaFor(pool, userId),
  }
}

export async function savedFile(pool, userId, id) {
  const { rows } = await pool.query(
    `SELECT f.* FROM stored_files f JOIN conversion_jobs j ON j.id=f.job_id
     JOIN users u ON u.id=f.user_id AND u.deleted_at IS NULL
     WHERE f.id=$1 AND f.user_id=$2 AND f.deleted_at IS NULL
     AND f.expires_at IS NULL AND j.status='succeeded' AND j.result_id=f.id`,
    [id, userId],
  )
  return rows[0] ?? null
}

export async function deleteSavedFile(pool, userId, tokenHash, id) {
  return withTransaction(pool, async (db) => {
    const owner = await db.query(
      'SELECT id FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',
      [userId],
    )
    if (!owner.rows.length) return false
    const session = await db.query(
      `SELECT 1 FROM sessions WHERE token_hash=$1 AND user_id=$2
       AND revoked_at IS NULL AND absolute_expiry>now()
       AND last_seen_at>now()-interval '24 hours' FOR UPDATE`,
      [tokenHash, userId],
    )
    if (!session.rows.length) return false
    const { rows } = await db.query(
      `UPDATE stored_files SET deleted_at=now() WHERE id=$1 AND user_id=$2
       AND deleted_at IS NULL AND expires_at IS NULL RETURNING id`,
      [id, userId],
    )
    return rows.length > 0
  })
}
