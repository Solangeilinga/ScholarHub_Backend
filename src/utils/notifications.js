const prisma = require('../config/db');
const { sendPushNotification, sendPushToMany } = require('./firebase');
const { runDeliveryOnce } = require('./delivery');

const createAndSendNotification = async (userId, title, body, type, data = {}, idempotencyKey = null) => {
  const notificationData = { userId, title, body, type, data };

  if (idempotencyKey) {
    await prisma.notification.upsert({
      where: { idempotencyKey },
      create: { ...notificationData, idempotencyKey },
      update: {},
    });
  } else {
    await prisma.notification.create({ data: notificationData });
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { fcmToken: true, notificationsEnabled: true },
  });

  if (user?.fcmToken && user?.notificationsEnabled) {
    if (idempotencyKey) {
      await runDeliveryOnce({
        idempotencyKey: `${idempotencyKey}:push`,
        userId,
        channel: 'PUSH',
        metadata: { type, data },
        send: () => sendPushNotification(user.fcmToken, title, body, data),
      });
    } else {
      await sendPushNotification(user.fcmToken, title, body, data);
    }
  }
};

const notifyAllUsers = async (title, body, type, data = {}) => {
  const users = await prisma.user.findMany({
    where: { notificationsEnabled: true, fcmToken: { not: null } },
    select: { id: true, fcmToken: true },
  });

  await prisma.notification.createMany({
    data: users.map((u) => ({ userId: u.id, title, body, type, data })),
  });

  const tokens = users.map((u) => u.fcmToken).filter(Boolean);
  await sendPushToMany(tokens, title, body, data);
};

module.exports = { createAndSendNotification, notifyAllUsers };
