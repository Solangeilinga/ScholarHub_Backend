const prisma = require('../config/db');
const { sendPushNotification, sendPushToMany } = require('./firebase');

const createAndSendNotification = async (userId, title, body, type, data = {}) => {
  // La persistance est prioritaire : le push ne doit jamais conditionner la création.
  const notification = await prisma.notification.create({
    data: { userId, title, body, type, data },
  });

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { fcmToken: true, notificationsEnabled: true },
  });

  if (user?.fcmToken && user?.notificationsEnabled) {
    await sendPushNotification(user.fcmToken, title, body, data);
  }
  return notification;
};

const notifyAllUsers = async (title, body, type, data = {}) => {
  const users = await prisma.user.findMany({
    where: { notificationsEnabled: true },
    select: { id: true, fcmToken: true },
  });

  if (users.length === 0) return;
  await prisma.notification.createMany({
    data: users.map((user) => ({ userId: user.id, title, body, type, data })),
  });

  const tokens = users.map((user) => user.fcmToken).filter(Boolean);
  if (tokens.length) await sendPushToMany(tokens, title, body, data);
};

module.exports = { createAndSendNotification, notifyAllUsers };
