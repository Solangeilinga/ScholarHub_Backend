/**
 * Exécute une livraison une seule fois, même si GitHub Actions retente un job.
 * Une livraison SENDING abandonnée peut être reprise après 30 minutes.
 */
const createDeliveryRunner = (prismaClient) => async ({ idempotencyKey, userId, channel, metadata = {}, send }) => {
  if (!idempotencyKey || typeof send !== 'function') {
    throw new Error('idempotencyKey et fonction send obligatoires')
  }

  try {
    await prismaClient.notificationDelivery.create({
      data: { idempotencyKey, userId, channel, metadata, status: 'SENDING' },
    })
  } catch (error) {
    if (error.code !== 'P2002') throw error

    const staleBefore = new Date(Date.now() - 30 * 60 * 1000)
    const claimed = await prismaClient.notificationDelivery.updateMany({
      where: {
        idempotencyKey,
        OR: [
          { status: { in: ['PENDING', 'FAILED'] } },
          { status: 'SENDING', createdAt: { lt: staleBefore } },
        ],
      },
      data: { status: 'SENDING', createdAt: new Date(), lastError: null },
    })
    if (claimed.count === 0) return { sent: false, skipped: true }
  }

  try {
    await send()
    await prismaClient.notificationDelivery.update({
      where: { idempotencyKey },
      data: { status: 'SENT', sentAt: new Date(), lastError: null },
    })
    return { sent: true, skipped: false }
  } catch (error) {
    await prismaClient.notificationDelivery.update({
      where: { idempotencyKey },
      data: { status: 'FAILED', lastError: String(error.message || error).slice(0, 2000) },
    })
    throw error
  }
}

const runDeliveryOnce = (args) => {
  const prisma = require('../config/db')
  return createDeliveryRunner(prisma)(args)
}

module.exports = { runDeliveryOnce, createDeliveryRunner }
