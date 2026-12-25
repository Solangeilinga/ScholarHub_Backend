const admin = require('firebase-admin');
const prisma = require('../config/db');
const logger = require('./logger');

let messaging = null;

// Firebase Cloud Messaging est facultatif : l'application doit rester utilisable
// et enregistrer ses notifications même si les identifiants Firebase sont absents.
try {
  const { FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY } = process.env;
  if (FIREBASE_PROJECT_ID && FIREBASE_CLIENT_EMAIL && FIREBASE_PRIVATE_KEY) {
    if (!admin.apps.length) {
      admin.initializeApp({
        credential: admin.credential.cert({
          projectId: FIREBASE_PROJECT_ID,
          clientEmail: FIREBASE_CLIENT_EMAIL,
          privateKey: FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
        }),
      });
    }
    messaging = admin.messaging();
  } else {
    logger.info('Firebase non configuré : notifications push désactivées, notifications internes actives.');
  }
} catch (error) {
  messaging = null;
  logger.error('Initialisation Firebase impossible ; les notifications internes restent actives.', { message: error.message });
}

const toFcmData = (data) => Object.fromEntries(
  Object.entries(data || {}).map(([key, value]) => [key, String(value)])
);

const clearInvalidTokens = async (tokens) => {
  if (!tokens.length) return;
  await prisma.user.updateMany({
    where: { fcmToken: { in: tokens } },
    data: { fcmToken: null },
  });
};

const sendPushNotification = async (fcmToken, title, body, data = {}) => {
  if (!messaging || !fcmToken) return false;
  try {
    await messaging.send({
      token: fcmToken,
      notification: { title, body },
      data: toFcmData(data),
      android: { priority: 'high', notification: { sound: 'default', channelId: 'scholarhub' } },
    });
    return true;
  } catch (error) {
    if (['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(error.code)) {
      await clearInvalidTokens([fcmToken]).catch((dbError) =>
        logger.error('Impossible de nettoyer un token FCM invalide.', { message: dbError.message })
      );
    }
    logger.warn('Envoi push ignoré ou échoué ; notification interne conservée.', { message: error.message });
    return false;
  }
};

const sendPushToMany = async (fcmTokens, title, body, data = {}) => {
  if (!messaging) return { successCount: 0, failureCount: 0 };
  const validTokens = [...new Set((fcmTokens || []).filter(Boolean))];
  if (!validTokens.length) return { successCount: 0, failureCount: 0 };

  let successCount = 0;
  let failureCount = 0;
  for (let index = 0; index < validTokens.length; index += 500) {
    const chunk = validTokens.slice(index, index + 500);
    try {
      const response = await messaging.sendEachForMulticast({
        tokens: chunk,
        notification: { title, body },
        data: toFcmData(data),
        android: { priority: 'high', notification: { sound: 'default', channelId: 'scholarhub' } },
      });
      successCount += response.successCount;
      failureCount += response.failureCount;
      const invalidTokens = [];
      response.responses.forEach((result, tokenIndex) => {
        if (!result.success && ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(result.error?.code)) {
          invalidTokens.push(chunk[tokenIndex]);
        }
      });
      await clearInvalidTokens(invalidTokens);
    } catch (error) {
      failureCount += chunk.length;
      logger.warn('Envoi push groupé échoué ; notifications internes conservées.', { message: error.message });
    }
  }
  return { successCount, failureCount };
};

module.exports = { sendPushNotification, sendPushToMany };
