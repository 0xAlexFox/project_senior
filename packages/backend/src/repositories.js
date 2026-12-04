// Every personal lookup requires the verified actor id, never a body-supplied owner.
export async function findUserById(db, actorId) {
  const { rows } = await db.query(
    'SELECT id, login, display_name, time_zone, version FROM users WHERE id = $1 AND deleted_at IS NULL',
    [actorId],
  )
  return rows[0] ?? null
}

export async function findSettings(db, actorId) {
  const { rows } = await db.query(
    'SELECT user_id, save_new_results, version FROM settings WHERE user_id = $1 AND EXISTS (SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL)',
    [actorId],
  )
  return rows[0] ?? null
}

export async function findJob(db, actorId, jobId) {
  const { rows } = await db.query(
    'SELECT id, conversion, status, stage, attempts, version, created_at, finished_at FROM conversion_jobs WHERE id = $1 AND user_id = $2 AND EXISTS (SELECT 1 FROM users WHERE id = $2 AND deleted_at IS NULL)',
    [jobId, actorId],
  )
  return rows[0] ?? null
}

export async function listFiles(db, actorId) {
  const { rows } = await db.query(
    'SELECT id, safe_name, mime_type, bytes, created_at FROM stored_files WHERE user_id = $1 AND deleted_at IS NULL AND (expires_at IS NULL OR expires_at > now()) AND EXISTS (SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL) ORDER BY created_at DESC LIMIT 100',
    [actorId],
  )
  return rows
}
