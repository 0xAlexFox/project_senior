import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { createPool, withTransaction } from '@converter/backend/db'

test('pool listens for idle errors without exposing connection details', async () => {
  const pool = createPool('postgres://unused:secret@127.0.0.1:1/unused')
  assert.ok(pool.listenerCount('error') > 0)
  await pool.end()
})

test('transaction preserves original failure and destroys client after failed rollback', async () => {
  const original = new Error('business failure')
  const rollbackFailure = new Error('rollback failure')
  const released = []
  const client = Object.assign(new EventEmitter(), {
    async query(sql) {
      if (sql === 'ROLLBACK') throw rollbackFailure
    },
    release(destroy) {
      released.push(destroy)
    },
  })
  await assert.rejects(
    withTransaction({ connect: async () => client }, async () => {
      throw original
    }),
    (error) => {
      assert.ok(error instanceof AggregateError)
      assert.equal(error.cause, rollbackFailure)
      assert.deepEqual(error.errors, [original, rollbackFailure])
      return true
    },
  )
  assert.deepEqual(released, [true])
})

test('transaction preserves action failure after successful rollback', async () => {
  const original = new Error('business failure')
  const released = []
  const client = Object.assign(new EventEmitter(), {
    async query() {},
    release(destroy) {
      released.push(destroy)
    },
  })
  await assert.rejects(
    withTransaction({ connect: async () => client }, async () => {
      throw original
    }),
    (error) => error === original,
  )
  assert.deepEqual(released, [false])
})

test('uncertain commit outcome destroys client', async () => {
  const original = new Error('commit failure')
  const released = []
  const client = Object.assign(new EventEmitter(), {
    async query(sql) {
      if (sql === 'COMMIT') throw original
    },
    release(destroy) {
      released.push(destroy)
    },
  })
  await assert.rejects(
    withTransaction({ connect: async () => client }, async () => 1),
    (error) => error === original,
  )
  assert.deepEqual(released, [true])
})

test('checked-out connection error is handled and destroys the client', async () => {
  const client = Object.assign(new EventEmitter(), {
    async query() {},
    release(destroy) {
      assert.equal(destroy, true)
    },
  })
  const connectionError = Object.assign(
    new Error('private connection details'),
    {
      code: 'ECONNRESET',
    },
  )
  await assert.rejects(
    withTransaction({ connect: async () => client }, async () => {
      client.emit('error', connectionError)
    }),
    (error) => error === connectionError,
  )
  assert.equal(client.listenerCount('error'), 0)
})
