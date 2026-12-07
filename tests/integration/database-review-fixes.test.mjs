import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import pg from 'pg'
import { assertSchema } from '@converter/backend/db'
import { listFiles } from '@converter/backend/repositories'

test('owner constraints and library visibility', async () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
  const db = await pool.connect()
  const [
    owner,
    other,
    first,
    temporaryJob,
    savedJob,
    foreignJob,
    temporaryFile,
    savedFile,
    foreignFile,
    foreignChallenge,
  ] = Array.from({ length: 10 }, () => randomUUID())
  try {
    await assertSchema(pool)
    await db.query('BEGIN')
    for (const id of [owner, other]) {
      await db.query(
        'INSERT INTO users(id,login,display_name,password_hash) VALUES ($1,$2,$3,$4)',
        [id, id, 'Synthetic', 'synthetic-hash'],
      )
    }
    for (const [id, user] of [
      [first, owner],
      [temporaryJob, owner],
      [savedJob, owner],
      [foreignJob, other],
    ]) {
      await db.query(
        "INSERT INTO conversion_jobs(id,user_id,source,conversion,status,stage,input_key,input_hash,finished_at) VALUES ($1,$2,'web','jpeg-to-png','succeeded','completed','synthetic',$3,now())",
        [id, user, Buffer.from('fake')],
      )
    }
    for (const [id, user, job, expiry] of [
      [temporaryFile, owner, temporaryJob, true],
      [savedFile, owner, savedJob, false],
      [foreignFile, other, foreignJob, false],
    ]) {
      await db.query(
        'INSERT INTO stored_files(id,user_id,job_id,storage_key,safe_name,mime_type,bytes,checksum,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [
          id,
          user,
          job,
          randomUUID().replaceAll('-', ''),
          'synthetic.png',
          'image/png',
          1,
          Buffer.from('fake'),
          expiry ? new Date(Date.now() + 3_600_000) : null,
        ],
      )
      await db.query(
        'UPDATE conversion_jobs SET result_id = $1 WHERE id = $2',
        [id, job],
      )
    }
    const listed = await listFiles(db, owner)
    assert.deepEqual(
      listed.map((row) => row.id),
      [savedFile],
    )
    for (const file of [temporaryFile, foreignFile]) {
      await db.query('SAVEPOINT wrong_result')
      await db.query(
        'UPDATE conversion_jobs SET result_id = $1 WHERE id = $2',
        [file, first],
      )
      await assert.rejects(
        db.query('SET CONSTRAINTS conversion_jobs_result_owner_fk IMMEDIATE'),
        { code: '23503' },
      )
      await db.query('ROLLBACK TO SAVEPOINT wrong_result')
    }
    await db.query(
      "INSERT INTO recovery_challenges(id,user_id,nonce_hash,expires_at) VALUES ($1,$2,$3,now() + interval '1 hour')",
      [foreignChallenge, other, Buffer.from('fake')],
    )
    await db.query('SAVEPOINT wrong_challenge')
    await assert.rejects(
      db.query(
        'INSERT INTO recovery_codes(id,user_id,challenge_id,code_hash) VALUES ($1,$2,$3,$4)',
        [randomUUID(), owner, foreignChallenge, Buffer.from('fake')],
      ),
      { code: '23503' },
    )
    await db.query('ROLLBACK TO SAVEPOINT wrong_challenge')
    await db.query(
      'INSERT INTO recovery_codes(id,user_id,challenge_id,code_hash) VALUES ($1,$2,NULL,$3)',
      [randomUUID(), owner, Buffer.from('fake')],
    )
  } finally {
    await db.query('ROLLBACK')
    db.release()
    await pool.end()
  }
})
