import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { withTransaction } from '@converter/backend/db'
import { RESULT_MAX, randomStorageKey } from '@converter/backend/conversions'

const OUTPUT = {
  'jpeg-to-png': {
    source: 'source.jpg',
    result: 'result.png',
    mime: 'image/png',
  },
  'png-to-jpeg': {
    source: 'source.png',
    result: 'result.jpg',
    mime: 'image/jpeg',
  },
  'docx-to-pdf': {
    source: 'source.docx',
    result: 'source.pdf',
    mime: 'application/pdf',
  },
}
const MAX_ATTEMPTS = 2

class AttemptError extends Error {
  constructor(code, retry = false) {
    super(code)
    this.code = code
    this.retry = retry
  }
}

function command(program, args, timeoutMs = 10_000) {
  return new Promise((resolveCommand, reject) => {
    const child = spawn(program, args, { stdio: 'ignore' })
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      resolveCommand(code)
    })
  })
}

export async function prewarmRunner(image) {
  const name = `converter-prewarm-${randomUUID().slice(0, 8)}`
  try {
    const code = await command(
      'podman',
      [
        'run',
        '--rm',
        '--pull=never',
        '--name',
        name,
        '--network=none',
        '--read-only',
        '--cap-drop=all',
        '--security-opt=no-new-privileges',
        '--userns=keep-id',
        '--user',
        `${process.getuid()}:${process.getgid()}`,
        '--entrypoint',
        'node',
        image,
        '-e',
        'process.exit(0)',
      ],
      180_000,
    )
    if (code !== 0) throw new Error('Runner prewarm failed')
  } finally {
    await command('podman', ['rm', '-f', name]).catch(() => {})
  }
}

async function acquire(pool, id) {
  return withTransaction(pool, async (db) => {
    const { rows } = await db.query(
      `SELECT j.*, u.deleted_at FROM conversion_jobs j
      JOIN users u ON u.id=j.user_id WHERE j.id=$1 FOR UPDATE OF j`,
      [id],
    )
    const job = rows[0]
    if (!job || job.deleted_at || !['queued', 'running'].includes(job.status))
      return null
    if (job.status === 'running' && job.lease_until > new Date()) return null
    if (
      job.created_at < new Date(Date.now() - 10 * 60_000) &&
      job.status === 'queued'
    ) {
      await db.query(
        `UPDATE conversion_jobs SET status='failed',stage='failed',error_code='QUEUE_TIMEOUT',
        finished_at=now(),version=version+1 WHERE id=$1`,
        [id],
      )
      await db.query('DELETE FROM quota_reservations WHERE job_id=$1', [id])
      return null
    }
    if (job.attempts >= MAX_ATTEMPTS) {
      await db.query(
        `UPDATE conversion_jobs SET status='failed',stage='failed',error_code='INFRASTRUCTURE_ERROR',
        finished_at=now(),lease_id=NULL,lease_until=NULL,version=version+1 WHERE id=$1`,
        [id],
      )
      await db.query('DELETE FROM quota_reservations WHERE job_id=$1', [id])
      return null
    }
    const leaseId = randomUUID()
    await db.query(
      `UPDATE conversion_jobs SET status='running',stage='converting',attempts=attempts+1,
      lease_id=$2,lease_until=now()+interval '4 minutes',started_at=coalesce(started_at,now()),
      version=version+1 WHERE id=$1`,
      [id, leaseId],
    )
    return { ...job, leaseId, attempt: job.attempts + 1 }
  })
}

async function runContainer({ image, workRoot, storage, job, pool }) {
  const spec = OUTPUT[job.conversion]
  if (!spec) throw new AttemptError('UNSUPPORTED_CONVERSION')
  const attempt = await mkdtemp(join(workRoot, 'attempt-'))
  const inputDir = join(attempt, 'input')
  const outputDir = join(attempt, 'output')
  const name = `converter-${job.id.slice(0, 8)}-${job.leaseId.slice(0, 8)}`
  try {
    await mkdir(inputDir, { mode: 0o700 })
    await mkdir(outputDir, { mode: 0o700 })
    await copyFile(storage.pathFor(job.input_key), join(inputDir, spec.source))
    const args = [
      'run',
      '--rm',
      '--pull=never',
      '--name',
      name,
      '--network=none',
      '--read-only',
      '--cap-drop=all',
      '--security-opt=no-new-privileges',
      '--userns=keep-id',
      '--user',
      `${process.getuid()}:${process.getgid()}`,
      '--memory=1g',
      '--pids-limit=128',
      '--cpus=1',
      '--tmpfs',
      '/tmp:rw,size=1g,mode=1777',
      '-v',
      `${inputDir}:/input:ro`,
      '-v',
      `${outputDir}:/output:rw`,
      image,
      job.conversion,
    ]
    const child = spawn('podman', args, {
      stdio: 'ignore',
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
      },
    })
    const timeoutMs = job.conversion === 'docx-to-pdf' ? 120_000 : 30_000
    let timedOut = false
    let cancelled = false
    const kill = async () => {
      await command('podman', ['rm', '-f', name]).catch(() => {})
      child.kill('SIGKILL')
    }
    const timer = setTimeout(() => {
      timedOut = true
      void kill()
    }, timeoutMs)
    const watcher = setInterval(async () => {
      try {
        const { rows } = await pool.query(
          'SELECT status,lease_id FROM conversion_jobs WHERE id=$1',
          [job.id],
        )
        if (
          rows[0]?.status !== 'running' ||
          rows[0]?.lease_id !== job.leaseId
        ) {
          cancelled = true
          await kill()
        }
      } catch {
        /* lease check retried until the attempt deadline */
      }
    }, 1000)
    let exitCode
    try {
      exitCode = await new Promise((done, reject) => {
        child.once('error', reject)
        child.once('exit', done)
      })
    } finally {
      clearTimeout(timer)
      clearInterval(watcher)
    }
    if (cancelled) throw new AttemptError('JOB_CANCELLED')
    if (timedOut) throw new AttemptError('CONVERSION_TIMEOUT')
    if (exitCode !== 0) {
      const codes = {
        20: 'INVALID_FILE',
        21: 'FILE_COMPLEXITY_EXCEEDED',
        22: 'RESULT_TOO_LARGE',
        23: 'UNSUPPORTED_DOCUMENT_FEATURE',
        24: 'CONVERSION_FAILED',
      }
      throw new AttemptError(
        codes[exitCode] ?? 'INFRASTRUCTURE_ERROR',
        !Object.hasOwn(codes, exitCode),
      )
    }
    const path = join(outputDir, spec.result)
    const info = await lstat(path).catch(() => null)
    if (
      !info?.isFile() ||
      info.isSymbolicLink() ||
      info.nlink !== 1 ||
      info.size === 0
    )
      throw new AttemptError('CONVERSION_FAILED')
    if (info.size > RESULT_MAX) throw new AttemptError('RESULT_TOO_LARGE')
    return {
      path,
      spec,
      cleanup: () => rm(attempt, { recursive: true, force: true }),
    }
  } catch (error) {
    await rm(attempt, { recursive: true, force: true })
    throw error
  }
}

async function publish(pool, storage, job, result) {
  const key = randomStorageKey()
  const saved = await storage.putStream(
    key,
    createReadStream(result.path),
    RESULT_MAX,
  )
  // An unacknowledged COMMIT may already have published this key.
  // On error the reconciler decides whether it is still referenced.
  const accepted = await withTransaction(pool, async (db) => {
    await db.query("SET LOCAL transaction_timeout = '2min'")
    const owner = await db.query(
      'SELECT id FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',
      [job.user_id],
    )
    if (!owner.rows.length) return false
    const { rows } = await db.query(
      `SELECT status,lease_id,save_snapshot
        FROM conversion_jobs WHERE id=$1 AND user_id=$2 FOR UPDATE`,
      [job.id, job.user_id],
    )
    if (rows[0]?.status !== 'running' || rows[0]?.lease_id !== job.leaseId)
      return false
    const id = randomUUID()
    const expires = rows[0].save_snapshot
      ? null
      : new Date(Date.now() + 60 * 60_000)
    const name = `conversion-${job.id}${result.spec.result.slice(result.spec.result.lastIndexOf('.'))}`
    await db.query(
      `INSERT INTO stored_files(id,user_id,job_id,storage_key,safe_name,mime_type,bytes,checksum,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        id,
        job.user_id,
        job.id,
        key,
        name,
        result.spec.mime,
        saved.bytes,
        saved.hash,
        expires,
      ],
    )
    await db.query(
      `UPDATE conversion_jobs SET status='succeeded',stage='completed',result_id=$2,
        finished_at=now(),lease_id=NULL,lease_until=NULL,version=version+1 WHERE id=$1`,
      [job.id, id],
    )
    await db.query('DELETE FROM quota_reservations WHERE job_id=$1', [job.id])
    return true
  })
  if (!accepted) await storage.remove(key)
  return accepted
}

async function handleFailure(pool, job, error) {
  await withTransaction(pool, async (db) => {
    const { rows } = await db.query(
      'SELECT status,lease_id,attempts FROM conversion_jobs WHERE id=$1 FOR UPDATE',
      [job.id],
    )
    if (rows[0]?.status !== 'running' || rows[0]?.lease_id !== job.leaseId)
      return
    if (error.retry && rows[0].attempts < MAX_ATTEMPTS) {
      await db.query(
        `UPDATE conversion_jobs SET stage='retrying',lease_until=now()-interval '1 second',
        version=version+1 WHERE id=$1`,
        [job.id],
      )
    } else {
      await db.query(
        `UPDATE conversion_jobs SET status='failed',stage='failed',error_code=$2,
        finished_at=now(),lease_id=NULL,lease_until=NULL,version=version+1 WHERE id=$1`,
        [job.id, error.code ?? 'INFRASTRUCTURE_ERROR'],
      )
      await db.query('DELETE FROM quota_reservations WHERE job_id=$1', [job.id])
    }
  })
}

export async function processConversion(pool, storage, image, workRoot, id) {
  for (let n = 0; n < MAX_ATTEMPTS; n++) {
    const job = await acquire(pool, id)
    if (!job) return
    let result
    try {
      result = await runContainer({ image, workRoot, storage, job, pool })
      await publish(pool, storage, job, result)
      return
    } catch (cause) {
      const error =
        cause instanceof AttemptError
          ? cause
          : new AttemptError('INFRASTRUCTURE_ERROR', true)
      await handleFailure(pool, job, error)
      if (!error.retry) return
    } finally {
      await result?.cleanup()
    }
  }
}

export async function maintenance(
  pool,
  boss,
  storage,
  { startup = false } = {},
) {
  const stale = await pool.query(
    `SELECT id FROM conversion_jobs WHERE
    (status='queued' AND ($1 OR created_at < now()-interval '10 minutes')) OR
    (status='running' AND lease_until < now()) LIMIT 100`,
    [startup],
  )
  for (const { id } of stale.rows)
    await boss.send(
      'conversion',
      { jobId: id },
      { retryLimit: 0, singletonKey: id, singletonSeconds: 30 },
    )
  await pool.query(`UPDATE stored_files SET deleted_at=now()
    WHERE deleted_at IS NULL AND expires_at <= now()`)
  const expired = await pool.query(`SELECT id,storage_key FROM stored_files
    WHERE deleted_at IS NOT NULL AND physically_deleted_at IS NULL ORDER BY deleted_at LIMIT 100`)
  for (const { id, storage_key: key } of expired.rows) {
    try {
      await storage.remove(key)
      await pool.query(
        'UPDATE stored_files SET physically_deleted_at=now() WHERE id=$1 AND deleted_at IS NOT NULL',
        [id],
      )
    } catch {
      process.stderr.write(`Storage cleanup failed for file ${id}\n`)
    }
  }
  const terminal = await pool.query(`SELECT id,input_key FROM conversion_jobs
    WHERE status IN ('succeeded','failed','cancelled') AND input_deleted_at IS NULL
    ORDER BY finished_at LIMIT 100`)
  for (const { id, input_key: key } of terminal.rows) {
    try {
      await storage.remove(key)
      await pool.query(
        "UPDATE conversion_jobs SET input_deleted_at=now() WHERE id=$1 AND status IN ('succeeded','failed','cancelled')",
        [id],
      )
    } catch {
      process.stderr.write(`Input cleanup failed for job ${id}\n`)
    }
  }
  await pool.query(`DELETE FROM quota_reservations q USING conversion_jobs j
    WHERE q.job_id=j.id AND j.status IN ('succeeded','failed','cancelled')`)
  await pool.query('DELETE FROM upload_claims WHERE expires_at <= now()')
  await pool.query('DELETE FROM idempotency_records WHERE expires_at <= now()')
  await pool.query(
    "DELETE FROM usage_counters WHERE category='http-minute' AND bucket_start<now()-interval '2 days'",
  )
  const old = await pool.query(`SELECT j.id FROM conversion_jobs j
    LEFT JOIN stored_files f ON f.job_id=j.id
    WHERE j.status IN ('succeeded','failed','cancelled')
      AND j.input_deleted_at IS NOT NULL
      AND coalesce(f.deleted_at,j.finished_at) < now()-interval '30 days'
      AND (f.id IS NULL OR f.physically_deleted_at IS NOT NULL)
    ORDER BY j.finished_at LIMIT 100`)
  for (const { id } of old.rows)
    await withTransaction(pool, async (db) => {
      await db.query('DELETE FROM idempotency_records WHERE job_id=$1', [id])
      await db.query('DELETE FROM stored_files WHERE job_id=$1', [id])
      await db.query('DELETE FROM conversion_jobs WHERE id=$1', [id])
    })
  for (const key of await storage.oldKeys(new Date(Date.now() - 15 * 60_000))) {
    const referenced = await pool.query(
      `SELECT 1 FROM conversion_jobs WHERE input_key=$1
      UNION ALL SELECT 1 FROM stored_files WHERE storage_key=$1 LIMIT 1`,
      [key],
    )
    if (!referenced.rows.length) await storage.remove(key)
  }
}
