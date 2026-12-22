const prisma = require('../config/db')
const logger = require('./logger')

const startAutomationJob = async ({ type, lockKey, execute, staleAfterMs = 2 * 60 * 60 * 1000 }) => {
  const staleBefore = new Date(Date.now() - staleAfterMs)
  await prisma.automationRun.updateMany({
    where: { lockKey, status: 'RUNNING', startedAt: { lt: staleBefore } },
    data: {
      status: 'FAILED',
      error: 'Exécution interrompue : verrou expiré après redémarrage ou délai dépassé.',
      finishedAt: new Date(),
      lockKey: null,
    },
  })

  let run
  try {
    run = await prisma.automationRun.create({
      data: { type, status: 'RUNNING', lockKey },
    })
  } catch (error) {
    if (error.code === 'P2002') {
      const active = await prisma.automationRun.findFirst({
        where: { lockKey, status: 'RUNNING' },
        orderBy: { startedAt: 'desc' },
        select: { id: true },
      })
      return { started: false, runId: active?.id || null, reason: 'JOB_ALREADY_RUNNING' }
    }
    throw error
  }

  Promise.resolve()
    .then(execute)
    .then(async (result) => {
      await prisma.automationRun.update({
        where: { id: run.id },
        data: { status: 'SUCCEEDED', result: result ?? {}, finishedAt: new Date(), durationMs: Date.now() - run.startedAt.getTime(), lockKey: null },
      })
    })
    .catch(async (error) => {
      logger.error(`[automation] Échec du job ${type}: ${error.message}`, { runId: run.id })
      await prisma.automationRun.update({
        where: { id: run.id },
        data: { status: 'FAILED', error: String(error.message || error).slice(0, 4000), finishedAt: new Date(), durationMs: Date.now() - run.startedAt.getTime(), lockKey: null },
      }).catch((persistError) => logger.error(`[automation] Impossible de sauvegarder le run ${run.id}: ${persistError.message}`))
    })

  return { started: true, runId: run.id }
}

const getAutomationJobStatus = async (runId) => {
  const run = await prisma.automationRun.findUnique({ where: { id: runId } })
  if (!run) return null
  return {
    id: run.id,
    type: run.type,
    state: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    durationMs: run.durationMs,
    result: run.result,
    error: run.error,
  }
}

module.exports = { startAutomationJob, getAutomationJobStatus }
