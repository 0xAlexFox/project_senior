import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import pg from 'pg'
import { assertSchema, withTransaction } from '@converter/backend/db'
import {
  findJob,
  findSettings,
  findUserById,
} from '@converter/backend/repositories'

test('migration and owner boundary', async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
  const owner = randomUUID()
  const other = randomUUID()
  const job = randomUUID()
  try {
    await assertSchema(pool)
    await assert.rejects(
      withTransaction(pool, async (db) => {
        for (const id of [owner, other]) {
          await db.query(
            'INSERT INTO users(id, login, display_name, password_hash) VALUES ($1,$2,$3,$4)',
            [id, id, 'Test', 'synthetic-hash'],
          )
          await db.query('INSERT INTO settings(user_id) VALUES ($1)', [id])
        }
        await db.query(
          "INSERT INTO conversion_jobs(id,user_id,source,conversion,input_key,input_hash) VALUES ($1,$2,'web','jpeg-to-png',$3,$4)",
          [job, owner, 'synthetic', Buffer.from('fake')],
        )
        assert.equal((await findSettings(db, owner)).save_new_results, false)
        assert.equal((await findUserById(db, owner)).id, owner)
        assert.equal(await findJob(db, other, job), null)
        assert.equal((await findJob(db, owner, job)).id, job)
        await db.query('SAVEPOINT owner_mismatch')
        await assert.rejects(
          db.query(
            'INSERT INTO stored_files(id,user_id,job_id,storage_key,safe_name,mime_type,bytes,checksum) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
            [
              randomUUID(),
              other,
              job,
              'a'.repeat(32),
              'synthetic.png',
              'image/png',
              1,
              Buffer.from('fake'),
            ],
          ),
          { code: '23503' },
        )
        await db.query('ROLLBACK TO SAVEPOINT owner_mismatch')
        await assert.rejects(
          db.query(
            "INSERT INTO idempotency_records(user_id,route,key,request_fingerprint,job_id,expires_at) VALUES ($1,$2,$3,$4,$5,now() + interval '1 hour')",
            [other, '/conversions', 'synthetic', Buffer.from('fake'), job],
          ),
          { code: '23503' },
        )
        await db.query('ROLLBACK TO SAVEPOINT owner_mismatch')
        await db.query(
          'INSERT INTO api_keys(id,user_id,public_key_id,secret_hash,mask) VALUES ($1,$2,$3,$4,$5)',
          [randomUUID(), owner, 'one', Buffer.from('fake'), '****'],
        )
        await assert.rejects(
          db.query(
            'INSERT INTO api_keys(id,user_id,public_key_id,secret_hash,mask) VALUES ($1,$2,$3,$4,$5)',
            [randomUUID(), owner, 'two', Buffer.from('fake'), '****'],
          ),
          { code: '23505' },
        )
        throw new Error('rollback probe')
      }),
      /rollback probe/,
    )
  } finally {
    const { rows } = await pool.query(
      'SELECT count(*)::int AS count FROM users WHERE id = $1',
      [owner],
    )
    assert.equal(rows[0].count, 0)
    await pool.end()
  }
})
