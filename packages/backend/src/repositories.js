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
    "SELECT f.id, f.safe_name, f.mime_type, f.bytes, f.created_at FROM stored_files f JOIN conversion_jobs j ON j.id = f.job_id AND j.user_id = f.user_id AND j.result_id = f.id WHERE f.user_id = $1 AND f.deleted_at IS NULL AND f.expires_at IS NULL AND j.status = 'succeeded' AND EXISTS (SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL) ORDER BY f.created_at DESC LIMIT 100",
    [actorId],
  )
  return rows
}
