// TASK-00: isolated PostgreSQL/pg-boss transaction experiment, not app migrations.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { PgBoss } from 'pg-boss'

const database = 'task00_probe'
const connection = { host: '/var/run/postgresql', database, user: 'codex_ai' }
const pool = new pg.Pool({ ...connection, max: 2 })
const boss = new PgBoss({ ...connection, schema: 'task00_boss' })
boss.on('error', (error) => {
  process.stderr.write(`pg-boss error: ${error.message}\n`)
})

async function count(sql, value) {
  const { rows } = await pool.query(sql, [value])
  return Number(rows[0].count)
}

async function probe(shouldCommit) {
  const id = randomUUID()
  const client = await pool.connect()
  let queueId
  try {
    await client.query('BEGIN')
    await client.query('INSERT INTO task00_jobs (id) VALUES ($1)', [id])
    const reserve = await client.query(
      'UPDATE task00_quota SET reserved = reserved + 50 WHERE id = 1 AND reserved + 50 <= total RETURNING reserved',
    )
    assert.equal(reserve.rows[0]?.reserved, 50)
    queueId = await boss.send(
      'task00_queue',
      { probeId: id },
      { db: { executeSql: (sql, values) => client.query(sql, values) } },
    )
    assert.ok(queueId)
    await client.query(shouldCommit ? 'COMMIT' : 'ROLLBACK')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }

  const expected = shouldCommit ? 1 : 0
  assert.equal(
    await count(
      'SELECT count(*)::int AS count FROM task00_jobs WHERE id = $1',
      id,
    ),
    expected,
  )
  assert.equal(
    await count(
      'SELECT count(*)::int AS count FROM task00_boss.job WHERE id = $1',
      queueId,
    ),
    expected,
  )
  const { rows } = await pool.query(
    'SELECT reserved FROM task00_quota WHERE id = 1',
  )
  assert.equal(rows[0].reserved, shouldCommit ? 50 : 0)
  process.stdout.write(
    `${shouldCommit ? 'COMMIT' : 'ROLLBACK'} PASS: job, quota and queue agree\n`,
  )
}

try {
  const { rows } = await pool.query('SELECT current_database() AS name')
  assert.equal(rows[0].name, database)
  await pool.query(
    'CREATE TABLE IF NOT EXISTS task00_jobs (id uuid PRIMARY KEY)',
  )
  await pool.query(
    'CREATE TABLE IF NOT EXISTS task00_quota (id integer PRIMARY KEY, total integer NOT NULL, reserved integer NOT NULL)',
  )
  await pool.query(
    'INSERT INTO task00_quota (id, total, reserved) VALUES (1, 100, 0) ON CONFLICT (id) DO NOTHING',
  )
  await pool.query('TRUNCATE task00_jobs')
  await pool.query('UPDATE task00_quota SET reserved = 0 WHERE id = 1')
  await boss.start()
  await boss.createQueue('task00_queue')
  await probe(false)
  await probe(true)
} finally {
  await boss.stop()
  await pool.end()
}
