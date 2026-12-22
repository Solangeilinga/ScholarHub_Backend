const express = require('express');
const { body, param, validationResult } = require('express-validator');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const prisma = require('../../config/db');
const { runScraping, getScrapingStats, getScrapingRunStatus } = require('./scraper.service');
const { authenticate, requireAdmin } = require('../../middlewares/auth.middleware');
const logger = require('../../utils/logger');
const { archiveExpiredScholarships, sendDeadlineReminders, notifyNewScholarships, sendEveningReminder } = require('../../jobs/cron');

const scraperRunLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user.id,
  message: { error: 'Une exécution du scraper a déjà été demandée récemment. Réessayez dans 15 minutes.' },
});

const asyncHandler = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

// Déclenchement quotidien depuis GitHub Actions (Render Free peut s'endormir).
// Le secret doit être identique dans Render et dans les secrets GitHub Actions.
const validateCronSecret = (req) => {
  const crypto = require('crypto');
  const expected = process.env.SCRAPER_CRON_SECRET || '';
  const received = req.get('x-scraper-cron-secret') || '';
  return expected.length >= 32 && received.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(received), Buffer.from(expected));
};

// Déclenchement asynchrone : GitHub Actions interroge ensuite le statut.
// Cela évite de garder une requête HTTP ouverte pendant tout le scraping.
router.post('/cron', asyncHandler(async (req, res) => {
  if (!validateCronSecret(req)) {
    return res.status(401).json({ error: 'Déclenchement automatique non autorisé' });
  }

  const current = await getScrapingRunStatus();
  if (current.state === 'RUNNING') {
    return res.status(409).json({ message: 'Un scraping est déjà en cours', status: current });
  }

  runScraping().catch((error) => {
    logger.error('Échec du scraping automatique', { message: error.message, stack: error.stack });
  });

  return res.status(202).json({ message: 'Scraping accepté', status: 'RUNNING' });
}));

router.get('/cron/status', asyncHandler(async (req, res) => {
  if (!validateCronSecret(req)) {
    return res.status(401).json({ error: 'Consultation automatique non autorisée' });
  }
  return res.json({ status: await getScrapingRunStatus() });
}));

// Archivage quotidien déclenché séparément par GitHub Actions.
router.post('/cron/archive', asyncHandler(async (req, res) => {
  if (!validateCronSecret(req)) {
    return res.status(401).json({ error: 'Déclenchement automatique non autorisé' });
  }
  const archivedCount = await archiveExpiredScholarships();
  return res.json({ status: 'SUCCEEDED', archivedCount });
}));

// Notifications quotidiennes déclenchées par GitHub Actions.
// Les livraisons sont idempotentes en base : les retries ne renvoient pas les mêmes messages.
router.post('/cron/notifications/deadlines', asyncHandler(async (req, res) => {
  if (!validateCronSecret(req)) return res.status(401).json({ error: 'Déclenchement automatique non autorisé' });
  await sendDeadlineReminders();
  return res.json({ status: 'SUCCEEDED', job: 'deadlines' });
}));

router.post('/cron/notifications/new-scholarships', asyncHandler(async (req, res) => {
  if (!validateCronSecret(req)) return res.status(401).json({ error: 'Déclenchement automatique non autorisé' });
  await notifyNewScholarships();
  return res.json({ status: 'SUCCEEDED', job: 'new-scholarships' });
}));

router.post('/cron/notifications/evening', asyncHandler(async (req, res) => {
  if (!validateCronSecret(req)) return res.status(401).json({ error: 'Déclenchement automatique non autorisé' });
  await sendEveningReminder();
  return res.json({ status: 'SUCCEEDED', job: 'evening' });
}));

const validateRequest = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }
  return next();
};

const scholarshipIdValidation = [
  param('id').isString().trim().isLength({ min: 1, max: 100 }).withMessage('Identifiant de bourse invalide'),
];

// Lancer le scraping manuellement : la tâche s'exécute en arrière-plan.
router.post('/run', authenticate, requireAdmin, scraperRunLimiter, (req, res) => {
  res.status(202).json({ message: 'Scraping lancé en arrière-plan' });
  runScraping().catch((error) => {
    logger.error('Échec du scraping manuel', { message: error.message, stack: error.stack });
  });
});

router.get('/stats', authenticate, requireAdmin, asyncHandler(async (req, res) => {
  const stats = await getScrapingStats();
  res.json({ stats });
}));

router.get('/pending', authenticate, requireAdmin, asyncHandler(async (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
  const where = { status: 'PENDING' };
  const [scholarships, total] = await Promise.all([
    prisma.scholarship.findMany({
      where,
      orderBy: [{ confidenceScore: 'desc' }, { scrapedAt: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.scholarship.count({ where }),
  ]);
  res.json({ scholarships, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
}));

router.patch('/:id/approve', authenticate, requireAdmin, scholarshipIdValidation, validateRequest, asyncHandler(async (req, res) => {
  const scholarship = await prisma.scholarship.update({
    where: { id: req.params.id },
    data: {
      status: 'APPROVED',
      isActive: true,
      verifiedBy: req.user.id,
      verifiedAt: new Date(),
    },
  });
  res.json({ scholarship });
}));

router.patch('/:id/reject', authenticate, requireAdmin, scholarshipIdValidation, validateRequest, asyncHandler(async (req, res) => {
  const scholarship = await prisma.scholarship.update({
    where: { id: req.params.id },
    data: {
      status: 'REJECTED',
      isActive: false,
      verifiedBy: req.user.id,
      verifiedAt: new Date(),
    },
  });
  res.json({ scholarship });
}));

router.post('/approve-all', authenticate, requireAdmin, [
  body('ids').isArray({ min: 1, max: 100 }).withMessage('Sélection de bourses invalide'),
  body('ids.*').isString().trim().isLength({ min: 1, max: 100 }).withMessage('Identifiant de bourse invalide'),
], validateRequest, asyncHandler(async (req, res) => {
  const { ids } = req.body;
  const result = await prisma.scholarship.updateMany({
    where: { id: { in: ids }, status: 'PENDING' },
    data: {
      status: 'APPROVED',
      isActive: true,
      verifiedBy: req.user.id,
      verifiedAt: new Date(),
    },
  });
  res.json({ message: `${result.count} bourses approuvées`, updatedCount: result.count });
}));

module.exports = router;
