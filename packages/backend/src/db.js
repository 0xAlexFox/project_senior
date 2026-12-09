import pg from 'pg'

export const SCHEMA_VERSION = '1796800000000'

export function createPool(connectionString) {
  if (!connectionString) throw new Error('DATABASE_URL is required')
  const pool = new pg.Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 5_000,
  })
  pool.on('error', (error) => {
    const code =
      typeof error.code === 'string' && /^[A-Z0-9]{1,10}$/.test(error.code)
        ? error.code
        : 'UNKNOWN'
    process.stderr.write(`Database pool background error: ${code}\n`)
  })
  return pool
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
  let destroy = false
  let begun = false
  let commitAttempted = false
  let connectionError
  const onClientError = (error) => {
    connectionError = error
    destroy = true
    const code =
      typeof error.code === 'string' && /^[A-Z0-9]{1,10}$/.test(error.code)
        ? error.code
        : 'UNKNOWN'
    process.stderr.write(`Database transaction connection error: ${code}\n`)
  }
  client.on('error', onClientError)
  try {
    await client.query('BEGIN')
    begun = true
    const result = await action(client)
    if (connectionError) throw connectionError
    commitAttempted = true
    await client.query('COMMIT')
    return result
  } catch (error) {
    destroy ||= commitAttempted || !begun
    if (begun) {
      try {
        await client.query('ROLLBACK')
      } catch (rollbackError) {
        destroy = true
        throw new AggregateError(
          [error, rollbackError],
          'Transaction and rollback failed',
          { cause: rollbackError },
        )
      }
    }
    throw error
  } finally {
    try {
      client.release(destroy)
    } finally {
      client.off('error', onClientError)
    }
  }
}
