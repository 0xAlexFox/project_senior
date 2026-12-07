// Call inside a transaction after locking the owning users row.
export async function revokeAccess(db, userId, { apiKeys = false } = {}) {
  await db.query(
    'UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
    [userId],
  )
  if (apiKeys)
    await db.query(
      'UPDATE api_keys SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
      [userId],
    )
}
