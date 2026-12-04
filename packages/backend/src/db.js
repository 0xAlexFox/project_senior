import pg from 'pg'

export const SCHEMA_VERSION = '1764800000000'

export function createPool(connectionString) {
  if (!connectionString) throw new Error('DATABASE_URL is required')
  return new pg.Pool({ connectionString, max: 5 })
}

export async function assertSchema(pool) {
  const { rows } = await pool.query(
    'SELECT name FROM app_migrations ORDER BY id DESC LIMIT 1',
  )
  if (!rows[0]?.name?.startsWith(SCHEMA_VERSION))
    throw new Error('Application schema is not current')
}

export async function withTransaction(pool, action) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await action(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
