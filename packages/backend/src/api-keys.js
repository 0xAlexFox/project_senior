import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { tokenHash } from './auth-crypto.js'

const KEY = /^Bearer cvk_([A-Za-z0-9_-]{12})\.([A-Za-z0-9_-]{43})$/

export function newApiKey() {
  const publicId = randomBytes(9).toString('base64url')
  const secret = randomBytes(32).toString('base64url')
  return {
    id: randomUUID(),
    publicId,
    hash: tokenHash(secret),
    mask: `cvk_${publicId.slice(0, 4)}…${secret.slice(-4)}`,
    value: `cvk_${publicId}.${secret}`,
  }
}

export async function keyMetadata(pool, userId) {
  const { rows } = await pool.query(
    `SELECT mask,created_at,last_used_at,revoked_at FROM api_keys
     WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1`,
    [userId],
  )
  const row = rows[0]
  return row
    ? {
        status: row.revoked_at ? 'revoked' : 'active',
        mask: row.mask,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
      }
    : { status: 'none', mask: null, createdAt: null, lastUsedAt: null }
}

export async function issueKey(db, userId) {
  const key = newApiKey()
  await db.query(
    'UPDATE api_keys SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',
    [userId],
  )
  const { rows } = await db.query(
    `INSERT INTO api_keys(id,user_id,public_key_id,secret_hash,mask)
     VALUES($1,$2,$3,$4,$5) RETURNING mask,created_at,last_used_at`,
    [key.id, userId, key.publicId, key.hash, key.mask],
  )
  return {
    key: {
      status: 'active',
      mask: rows[0].mask,
      createdAt: rows[0].created_at,
      lastUsedAt: rows[0].last_used_at,
    },
    secret: key.value,
  }
}

export async function revokeKey(db, userId) {
  await db.query(
    'UPDATE api_keys SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',
    [userId],
  )
}

export async function authenticateApiKey(pool, authorization) {
  const match = typeof authorization === 'string' && KEY.exec(authorization)
  if (!match) return null
  const { rows } = await pool.query(
    `SELECT k.id,k.secret_hash,k.user_id FROM api_keys k
     JOIN users u ON u.id=k.user_id AND u.deleted_at IS NULL
     WHERE k.public_key_id=$1 AND k.revoked_at IS NULL`,
    [match[1]],
  )
  const key = rows[0]
  const actual = tokenHash(match[2])
  if (!key || !timingSafeEqual(key.secret_hash, actual)) return null
  const updated = await pool.query(
    'UPDATE api_keys SET last_used_at=now() WHERE id=$1 AND revoked_at IS NULL RETURNING id',
    [key.id],
  )
  if (!updated.rows.length) return null
  return { user_id: key.user_id, api_key_id: key.id }
}
