const cron = require('node-cron');
const prisma = require('../config/db');
const { sendEmail } = require('../utils/mailer');
const { createAndSendNotification } = require('../utils/notifications');
const { runDeliveryOnce } = require('../utils/delivery');
const { runScraping } = require('../modules/scraper/scraper.service');
const logger = require('../utils/logger');

const escapeHtml = (value) => String(value ?? '').replace(/[&<>\"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', "'": '&#39;',
}[char]));

const safeHttpUrl = (value) => {
  try {
    const url = new URL(String(value));
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
};

// ─── Rappels deadline ─────────────────────────────────────────────────────────
const sendDeadlineReminders = async () => {
  logger.info('⏰ Vérification des deadlines...');

  const reminderDays = [1, 7, 30];

  for (const days of reminderDays) {
    // Les deadlines sont stockées comme DateTime PostgreSQL. Utiliser des
    // bornes UTC à minuit évite de rater les dates enregistrées à 00:00:00.
    const now = new Date();
    const targetDate = new Date(Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + days
    ));
    const nextDay = new Date(targetDate);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);

    const scholarships = await prisma.scholarship.findMany({
      where: { isActive: true, deadline: { gte: targetDate, lt: nextDay } },
    });

    for (const scholarship of scholarships) {
      const saved = await prisma.savedScholarship.findMany({
        where: { scholarshipId: scholarship.id },
        include: {
          user: {
            select: { id: true, email: true, name: true, notificationsEnabled: true, fcmToken: true },
          },
        },
      });

      for (const { user } of saved) {
        if (!user.notificationsEnabled) continue;

        const deadlineKey = `deadline:${user.id}:${scholarship.id}:${days}:${new Date(scholarship.deadline).toISOString().slice(0, 10)}`;
        await runDeliveryOnce({
          idempotencyKey: `${deadlineKey}:email`,
          userId: user.id,
          channel: 'EMAIL',
          metadata: { scholarshipId: scholarship.id, days },
          send: () => sendEmail({
          throwOnError: true,
          to: user.email,
          subject: `⏰ ScholarHub - Deadline dans ${days} jour(s): ${scholarship.title}`,
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
              <div style="background: #1A1F8F; padding: 30px; text-align: center; border-radius: 12px 12px 0 0;">
                <h1 style="color: white; margin: 0;">ScholarHub</h1>
              </div>
              <div style="padding: 30px; background: white; border: 1px solid #eee;">
                <h2>Bonjour ${escapeHtml(user.name)} 👋</h2>
                <p>La deadline de la bourse <strong>${escapeHtml(scholarship.title)}</strong> expire dans <strong>${days} jour(s)</strong>.</p>
                <div style="background: #F5F6FF; padding: 20px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #1A1F8F;">
                  <h3 style="margin: 0 0 8px;">${escapeHtml(scholarship.title)}</h3>
                  <p style="margin: 4px 0;"><strong>Fournisseur:</strong> ${escapeHtml(scholarship.provider)}</p>
                  <p style="margin: 4px 0;"><strong>Deadline:</strong> ${new Date(scholarship.deadline).toLocaleDateString('fr-FR')}</p>
                </div>
                ${safeHttpUrl(scholarship.link) ? `<a href="${escapeHtml(safeHttpUrl(scholarship.link))}" style="background: #1A1F8F; color: white; padding: 12px 30px; text-decoration: none; border-radius: 8px; display: inline-block;">Postuler maintenant</a>` : '<p>Consultez la fiche de la bourse dans ScholarHub pour accéder au lien de candidature.</p>'}
              </div>
            </div>
          `,
        }),
        });

        await createAndSendNotification(
          user.id,
          `⏰ Deadline dans ${days} jour(s)`,
          `La bourse "${scholarship.title}" expire bientôt !`,
          'DEADLINE_REMINDER',
          { scholarshipId: scholarship.id },
          `${deadlineKey}:notification`
        );
      }
    }
  }

  logger.info('✅ Rappels de deadline envoyés');
};

// ─── Nouvelles bourses ────────────────────────────────────────────────────────
const notifyNewScholarships = async () => {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);

  const newScholarships = await prisma.scholarship.findMany({
    where: { createdAt: { gte: yesterday }, isActive: true },
  });

  if (newScholarships.length === 0) return;

  const users = await prisma.user.findMany({
    where: { notificationsEnabled: true },
    select: { id: true, email: true, name: true, country: true, level: true, fields: true, fcmToken: true },
  });

  for (const user of users) {
    const relevant = newScholarships.filter((s) =>
      (!user.country || s.countries.includes(user.country) || s.countries.length === 0) &&
      (!user.level || s.level.includes(user.level) || s.level.length === 0)
    );

    if (relevant.length === 0) continue;

    const scholarshipIds = relevant.map((scholarship) => scholarship.id).sort();
    const digestKey = `new-scholarships:${user.id}:${scholarshipIds.join('.')}`;
    await runDeliveryOnce({
      idempotencyKey: `${digestKey}:email`,
      userId: user.id,
      channel: 'EMAIL',
      metadata: { scholarshipIds },
      send: () => sendEmail({
      throwOnError: true,
      to: user.email,
      subject: `🎓 ScholarHub - ${relevant.length} nouvelle(s) bourse(s) pour vous !`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <div style="background: #1A1F8F; padding: 30px; text-align: center; border-radius: 12px 12px 0 0;">
            <h1 style="color: white; margin: 0;">ScholarHub</h1>
          </div>
          <div style="padding: 30px; background: white; border: 1px solid #eee;">
            <h2>Bonjour ${escapeHtml(user.name)} !</h2>
            <p>${relevant.length} nouvelle(s) bourse(s) correspondent à votre profil :</p>
            ${relevant.map(s => `
              <div style="border: 1px solid #E8EAF6; padding: 15px; margin: 10px 0; border-radius: 8px;">
                <h3 style="margin: 0 0 8px;">${escapeHtml(s.title)}</h3>
                <p style="margin: 0; color: #6B7280;">${escapeHtml(s.provider)} | Deadline: ${s.deadline ? new Date(s.deadline).toLocaleDateString('fr-FR') : 'Non communiquée'}</p>
              </div>
            `).join('')}
          </div>
        </div>
      `,
    }),
    });

    await createAndSendNotification(
      user.id,
      `🎓 ${relevant.length} nouvelle(s) bourse(s) pour vous !`,
      `${relevant[0].title}${relevant.length > 1 ? ` et ${relevant.length - 1} autre(s)` : ''}`,
      'NEW_SCHOLARSHIP',
      { count: relevant.length, scholarshipIds },
      `${digestKey}:notification`
    );
  }
};

// ─── Notification du soir 20h ─────────────────────────────────────────────────
const sendEveningReminder = async () => {
  logger.info('🌙 Envoi des notifications du soir...');

  const in30Days = new Date();
  in30Days.setDate(in30Days.getDate() + 30);

  const usersWithSaved = await prisma.user.findMany({
    where: {
      notificationsEnabled: true,
      fcmToken: { not: null },
      savedScholarships: {
        some: {
          scholarship: {
            isActive: true,
            deadline: { gte: new Date(), lte: in30Days },
          },
        },
      },
    },
    select: {
      id: true,
      savedScholarships: {
        where: {
          scholarship: {
            isActive: true,
            deadline: { gte: new Date(), lte: in30Days },
          },
        },
        include: {
          scholarship: { select: { title: true, deadline: true } },
        },
      },
    },
  });

  const notifiedIds = [];

  for (const user of usersWithSaved) {
    const count = user.savedScholarships.length;
    const nearest = user.savedScholarships.sort(
      (a, b) => new Date(a.scholarship.deadline) - new Date(b.scholarship.deadline)
    )[0];
    const daysLeft = Math.ceil(
      (new Date(nearest.scholarship.deadline) - new Date()) / (1000 * 60 * 60 * 24)
    );

    const todayKey = new Date().toISOString().slice(0, 10);
    await createAndSendNotification(
      user.id,
      '📚 Rappel ScholarHub',
      count === 1
        ? `La bourse "${nearest.scholarship.title}" expire dans ${daysLeft} jours !`
        : `Vous avez ${count} bourses sauvegardées. La plus proche expire dans ${daysLeft} jours !`,
      'EVENING_REMINDER',
      {},
      `evening:${todayKey}:${user.id}`
    );

    notifiedIds.push(user.id);
  }

  const usersWithoutSaved = await prisma.user.findMany({
    where: {
      notificationsEnabled: true,
      fcmToken: { not: null },
      id: { notIn: notifiedIds },
    },
    select: { id: true },
  });

  for (const user of usersWithoutSaved) {
    await createAndSendNotification(
      user.id,
      '🎓 Bonsoir !',
      'De nouvelles bourses vous attendent. Prenez 5 minutes pour explorer ScholarHub !',
      'EVENING_REMINDER',
      {},
      `evening:${todayKey}:${user.id}`
    );
  }

  logger.info(`🌙 Notifications du soir envoyées à ${notifiedIds.length + usersWithoutSaved.length} utilisateurs`);
};

// ─── Archivage automatique des bourses expirées ────────────────────────────────
const archiveExpiredScholarships = async () => {
  try {
    const todayUtc = new Date();
    todayUtc.setUTCHours(0, 0, 0, 0);

    const result = await prisma.scholarship.updateMany({
      where: {
        status: 'APPROVED',
        isActive: true,
        deadline: { not: null, lt: todayUtc },
      },
      data: { isActive: false },
    });

    logger.info(`📦 Archivage automatique terminé : ${result.count} bourse(s) expirée(s) désactivée(s)`);
    return result.count;
  } catch (error) {
    logger.error(`❌ Échec de l'archivage automatique des bourses expirées : ${error.message}`);
    throw error;
  }
};

// ─── 🆕 Scraping automatique ──────────────────────────────────────────────────
const runDailyScraping = async () => {
  logger.info('🔍 Scraping automatique quotidien...');
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const results = await runScraping();
      if (results.skipped) {
        logger.info('⏭️ Scraping quotidien ignoré : une autre exécution est déjà en cours');
        return;
      }
      logger.info(`✅ Scraping terminé — ${results.autoPublished} bourses publiées automatiquement, ${results.ignoredUnreliable} annonces ignorées (fiabilité insuffisante), ${results.errors} erreur(s)`);
      return;
    } catch (e) {
      logger.error(`❌ Échec du scraping quotidien (tentative ${attempt}/${maxAttempts}): ${e.message}`);
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 60 * 1000));
      }
    }
  }

  logger.error('❌ Scraping quotidien abandonné après plusieurs échecs. Une intervention est nécessaire.');
};

// ─── Démarrage ────────────────────────────────────────────────────────────────
const startCronJobs = () => {
  // Toutes les tâches quotidiennes sont désormais déclenchées par GitHub Actions.
  // Les fonctions restent exportées pour les routes protégées et les tests.
  logger.info('🔄 Aucun cron quotidien local : scraping, archivage et notifications via GitHub Actions.');
};

module.exports = { startCronJobs, archiveExpiredScholarships, sendDeadlineReminders, notifyNewScholarships, sendEveningReminder };