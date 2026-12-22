const test = require('node:test')
const assert = require('node:assert/strict')
const { createDeliveryRunner } = require('./delivery')

function createFakePrisma() {
  const rows = new Map()
  return {
    rows,
    notificationDelivery: {
      async create({ data }) {
        if (rows.has(data.idempotencyKey)) {
          const error = new Error('Unique constraint')
          error.code = 'P2002'
          throw error
        }
        rows.set(data.idempotencyKey, { ...data, createdAt: new Date(), updatedAt: new Date() })
      },
      async updateMany({ where, data }) {
        const row = rows.get(where.idempotencyKey)
        if (!row) return { count: 0 }
        const allowedStatus = where.OR.some((condition) => {
          if (condition.status?.in) return condition.status.in.includes(row.status)
          if (condition.status === 'SENDING') return row.status === 'SENDING' && row.updatedAt < condition.updatedAt.lt
          return false
        })
        if (!allowedStatus) return { count: 0 }
        Object.assign(row, data, { updatedAt: new Date() })
        return { count: 1 }
      },
      async update({ where, data }) {
        const row = rows.get(where.idempotencyKey)
        if (!row) throw new Error('Not found')
        Object.assign(row, data)
        return row
      },
    },
  }
}

test('delivery key prevents a successful notification from being sent twice', async () => {
  const prisma = createFakePrisma()
  const runDeliveryOnce = createDeliveryRunner(prisma)
  let sends = 0
  const args = {
    idempotencyKey: 'deadline:user:scholarship:7',
    userId: 'user',
    channel: 'EMAIL',
    send: async () => { sends++ },
  }

  assert.deepEqual(await runDeliveryOnce(args), { sent: true, skipped: false })
  assert.deepEqual(await runDeliveryOnce(args), { sent: false, skipped: true })
  assert.equal(sends, 1)
  assert.equal(prisma.rows.get(args.idempotencyKey).status, 'SENT')
})

test('failed delivery can be retried without creating another delivery record', async () => {
  const prisma = createFakePrisma()
  const runDeliveryOnce = createDeliveryRunner(prisma)
  const args = {
    idempotencyKey: 'new-scholarships:user:batch',
    userId: 'user',
    channel: 'EMAIL',
    send: async () => { throw new Error('temporary provider error') },
  }

  await assert.rejects(runDeliveryOnce(args), /temporary provider error/)
  assert.equal(prisma.rows.get(args.idempotencyKey).status, 'FAILED')

  let sends = 0
  await runDeliveryOnce({ ...args, send: async () => { sends++ } })
  assert.equal(sends, 1)
  assert.equal(prisma.rows.get(args.idempotencyKey).status, 'SENT')
})
