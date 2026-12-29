const cron = require('node-cron');
const prisma = require('../config/db');
const { createAndSendNotification } = require('../utils/notifications');
const { runScraping } = require('../modules/scraper/scraper.service');
const logger = require('../utils/logger');

// Notifications internes des deadlines des bourses sauvegardées.
const sendDeadlineReminders = async () => {
  logger.info('Vérification des deadlines...');
  const reminderDays = [1, 7, 30];

  for (const days of reminderDays) {
    const targetDate = new Date();
    targetDate.setDate(targetDate.getDate() + days);
    targetDate.setHours(0, 0, 0, 0);
    const nextDay = new Date(targetDate);
    nextDay.setDate(nextDay.getDate() + 1);

    const scholarships = await prisma.scholarship.findMany({
      where: {
        status: 'APPROVED',
        isActive: true,
        deadline: { gte: targetDate, lt: nextDay },
      },
      select: { id: true, title: true },
    });

    for (const scholarship of scholarships) {
      const saved = await prisma.savedScholarship.findMany({
        where: { scholarshipId: scholarship.id },
        select: { userId: true, user: { select: { notificationsEnabled: true } } },
      });

      for (const entry of saved) {
        if (!entry.user.notificationsEnabled) continue;
        await createAndSendNotification(
          entry.userId,
          `⏰ Deadline dans ${days} jour(s)`,
          `La bourse "${scholarship.title}" expire bientôt !`,
          'DEADLINE_REMINDER',
          { scholarshipId: scholarship.id, days },
        );
      }
    }
  }
  logger.info('Rappels internes de deadline terminés');
};

// Notifier les utilisateurs dont le profil correspond aux nouvelles bourses.
const notifyNewScholarships = async () => {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);

  const newScholarships = await prisma.scholarship.findMany({
    where: { createdAt: { gte: yesterday }, isActive: true, status: 'APPROVED' },
    select: { id: true, title: true, countries: true, level: true },
  });
  if (newScholarships.length === 0) return;

  const users = await prisma.user.findMany({
    where: { notificationsEnabled: true },
    select: { id: true, country: true, level: true },
  });

  for (const user of users) {
    const relevant = newScholarships.filter((scholarship) =>
      (!user.country || scholarship.countries.includes(user.country) || scholarship.countries.length === 0) &&
      (!user.level || scholarship.level.includes(user.level) || scholarship.level.length === 0)
    );
    if (relevant.length === 0) continue;

    await createAndSendNotification(
      user.id,
      `🎓 ${relevant.length} nouvelle(s) bourse(s) pour vous !`,
      `${relevant[0].title}${relevant.length > 1 ? ` et ${relevant.length - 1} autre(s)` : ''}`,
      'NEW_SCHOLARSHIP',
      { count: relevant.length, scholarshipIds: relevant.slice(0, 20).map((s) => s.id) },
    );
  }
};

// Rappel quotidien dans l'application, y compris pour les utilisateurs sans FCM.
const sendEveningReminder = async () => {
  logger.info('Préparation des notifications du soir...');
  const now = new Date();
  const in30Days = new Date(now);
  in30Days.setDate(in30Days.getDate() + 30);

  const usersWithSaved = await prisma.user.findMany({
    where: {
      notificationsEnabled: true,
      savedScholarships: {
        some: {
          scholarship: {
            status: 'APPROVED',
            isActive: true,
            deadline: { gte: now, lte: in30Days },
          },
        },
      },
    },
    select: {
      id: true,
      savedScholarships: {
        where: {
          scholarship: {
            status: 'APPROVED',
            isActive: true,
            deadline: { gte: now, lte: in30Days },
          },
        },
        include: { scholarship: { select: { id: true, title: true, deadline: true } } },
      },
    },
  });

  const notifiedIds = [];
  for (const user of usersWithSaved) {
    const saved = [...user.savedScholarships].sort(
      (a, b) => new Date(a.scholarship.deadline) - new Date(b.scholarship.deadline)
    );
    const nearest = saved[0];
    const daysLeft = Math.max(0, Math.ceil(
      (new Date(nearest.scholarship.deadline) - now) / (1000 * 60 * 60 * 24)
    ));
    await createAndSendNotification(
      user.id,
      '📚 Rappel ScholarHub',
      saved.length === 1
        ? `La bourse "${nearest.scholarship.title}" expire dans ${daysLeft} jour(s) !`
        : `Vous avez ${saved.length} bourses sauvegardées. La plus proche expire dans ${daysLeft} jour(s) !`,
      'EVENING_REMINDER',
      { scholarshipId: nearest.scholarship.id },
    );
    notifiedIds.push(user.id);
  }

  const usersWithoutSaved = await prisma.user.findMany({
    where: { notificationsEnabled: true, id: { notIn: notifiedIds } },
    select: { id: true },
  });
  for (const user of usersWithoutSaved) {
    await createAndSendNotification(
      user.id,
      '🎓 Bonsoir !',
      'De nouvelles bourses vous attendent. Prenez quelques minutes pour explorer ScholarHub !',
      'EVENING_REMINDER',
    );
  }
  logger.info(`Notifications internes du soir créées pour ${notifiedIds.length + usersWithoutSaved.length} utilisateurs`);
};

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
    logger.info(`Archivage automatique terminé : ${result.count} bourse(s) expirée(s) désactivée(s)`);
    return result.count;
  } catch (error) {
    logger.error(`Échec de l'archivage automatique des bourses expirées : ${error.message}`);
    return 0;
  }
};

const runDailyScraping = async () => {
  logger.info('Scraping automatique quotidien...');
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const results = await runScraping();
      if (results.skipped) {
        logger.info('Scraping quotidien ignoré : une autre exécution est déjà en cours');
        return;
      }
      logger.info(`Scraping terminé — ${results.autoPublished} bourses publiées, ${results.ignoredUnreliable} annonces ignorées, ${results.errors} erreur(s)`);
      return;
    } catch (error) {
      logger.error(`Échec du scraping quotidien (tentative ${attempt}/2) : ${error.message}`);
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 60 * 1000));
    }
  }
  logger.error('Scraping quotidien abandonné après plusieurs échecs.');
};

const startCronJobs = () => {
  cron.schedule('0 8 * * *', sendDeadlineReminders, { timezone: 'Africa/Abidjan' });
  cron.schedule('0 9 * * *', notifyNewScholarships, { timezone: 'Africa/Abidjan' });
  cron.schedule('0 20 * * *', sendEveningReminder, { timezone: 'Africa/Abidjan' });
  cron.schedule('0 4 * * *', archiveExpiredScholarships, { timezone: 'Africa/Abidjan' });
  logger.info('Cron jobs démarrés (4h archivage, 8h deadlines, 9h nouvelles bourses, 20h rappel du soir)');
};

module.exports = {
  startCronJobs,
  sendDeadlineReminders,
  notifyNewScholarships,
  sendEveningReminder,
  archiveExpiredScholarships,
  runDailyScraping,
};
