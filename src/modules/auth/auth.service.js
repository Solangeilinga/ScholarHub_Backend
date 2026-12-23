const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const prisma = require('../../config/db');
const { AppError } = require('../../middlewares/error.middleware');

const hashOneTimeToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const normalizeAnswer = (answer) => crypto.createHash('sha256')
  .update(String(answer).normalize('NFKC').trim().toLocaleLowerCase('fr'))
  .digest('hex');

const generateToken = (userId, tokenVersion = 0) => jwt.sign(
  { userId, ver: tokenVersion },
  process.env.JWT_SECRET,
  { expiresIn: process.env.JWT_EXPIRES_IN || '7d' },
);

const register = async ({ name, email, password, country, recoveryQuestion, recoveryAnswer }) => {
  const normalizedEmail = String(email).trim().toLowerCase();
  const existingUser = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (existingUser) throw new AppError('Un compte avec cet email existe déjà', 409);

  const passwordHash = await bcrypt.hash(password, 12);
  const recoveryAnswerHash = await bcrypt.hash(normalizeAnswer(recoveryAnswer), 12);
  const user = await prisma.user.create({
    data: {
      name: String(name).trim(),
      email: normalizedEmail,
      passwordHash,
      country,
      recoveryQuestion,
      recoveryAnswerHash,
      // L'inscription ne dépend plus d'un service d'envoi d'emails.
      isVerified: true,
    },
    select: {
      id: true, name: true, email: true, country: true, role: true,
      tokenVersion: true, createdAt: true, recoveryQuestion: true,
    },
  });

  const token = generateToken(user.id, user.tokenVersion);
  const { tokenVersion, ...userSafe } = user;
  return { user: userSafe, token };
};

const login = async ({ email, password }) => {
  const normalizedEmail = String(email).trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    throw new AppError('Email ou mot de passe incorrect', 401);
  }

  const {
    passwordHash, verificationToken, resetPasswordToken,
    resetPasswordTokenExpiresAt, recoveryAnswerHash, recoveryFailedAttempts,
    recoveryLockedUntil, tokenVersion, fcmToken, ...userSafe
  } = user;
  const token = generateToken(user.id, user.tokenVersion);
  return { user: userSafe, token };
};

const getMe = async (userId) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true, name: true, email: true, country: true, nationality: true,
      level: true, fields: true, languages: true, bio: true, avatarUrl: true,
      role: true, isVerified: true, notificationsEnabled: true, createdAt: true,
      recoveryQuestion: true,
      _count: { select: { savedScholarships: true, applications: true } },
    },
  });
  if (!user) throw new AppError('Utilisateur non trouvé', 404);
  return user;
};

const getRecoveryQuestion = async (email) => {
  const normalizedEmail = String(email).trim().toLowerCase();
  const user = await prisma.user.findUnique({
    where: { email: normalizedEmail },
    select: { recoveryQuestion: true },
  });
  if (!user) throw new AppError('Aucun compte trouvé avec cette adresse email', 404);
  if (!user.recoveryQuestion) {
    throw new AppError('Aucune question secrète n’est configurée pour ce compte. Contactez le support.', 409);
  }
  return { question: user.recoveryQuestion };
};

const setRecoveryQuestion = async (userId, recoveryQuestion, recoveryAnswer) => {
  const recoveryAnswerHash = await bcrypt.hash(normalizeAnswer(recoveryAnswer), 12);
  await prisma.user.update({
    where: { id: userId },
    data: { recoveryQuestion, recoveryAnswerHash, recoveryFailedAttempts: 0, recoveryLockedUntil: null },
  });
};

const resetPasswordWithAnswer = async ({ email, recoveryAnswer, password }) => {
  const normalizedEmail = String(email).trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (!user || !user.recoveryQuestion || !user.recoveryAnswerHash) {
    throw new AppError('Email ou réponse secrète incorrecte', 400);
  }

  if (user.recoveryLockedUntil && user.recoveryLockedUntil > new Date()) {
    throw new AppError('Trop de réponses incorrectes. Réessayez dans 30 minutes.', 429);
  }

  const validAnswer = await bcrypt.compare(normalizeAnswer(recoveryAnswer), user.recoveryAnswerHash);
  if (!validAnswer) {
    const updatedUser = await prisma.user.update({
      where: { id: user.id },
      data: { recoveryFailedAttempts: { increment: 1 } },
      select: { recoveryFailedAttempts: true },
    });
    if (updatedUser.recoveryFailedAttempts >= 5) {
      await prisma.user.update({
        where: { id: user.id },
        data: {
          recoveryFailedAttempts: 0,
          recoveryLockedUntil: new Date(Date.now() + 30 * 60 * 1000),
        },
      });
      throw new AppError('Trop de réponses incorrectes. Réessayez dans 30 minutes.', 429);
    }
    throw new AppError('Email ou réponse secrète incorrecte', 400);
  }

  const passwordHash = await bcrypt.hash(password, 12);
  await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash,
      recoveryFailedAttempts: 0,
      recoveryLockedUntil: null,
      resetPasswordToken: null,
      resetPasswordTokenExpiresAt: null,
      tokenVersion: { increment: 1 },
    },
  });
};

const verifyEmail = async (token) => {
  const tokenHash = hashOneTimeToken(token);
  const user = await prisma.user.findFirst({
    where: { OR: [{ verificationToken: tokenHash }, { verificationToken: token }] },
  });
  if (!user) throw new AppError('Token de vérification invalide', 400);
  await prisma.user.update({
    where: { id: user.id },
    data: { isVerified: true, verificationToken: null },
  });
};

const refreshToken = async (token) => {
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: { id: true, tokenVersion: true },
    });
    if (!user || (decoded.ver ?? 0) !== user.tokenVersion) {
      throw new AppError('Session expirée, veuillez vous reconnecter', 401);
    }
    return { token: generateToken(user.id, user.tokenVersion) };
  } catch {
    throw new AppError('Token invalide', 401);
  }
};

const logout = async (userId) => {
  await prisma.user.update({
    where: { id: userId },
    data: { fcmToken: null, tokenVersion: { increment: 1 } },
  });
};

module.exports = {
  register, login, getMe, getRecoveryQuestion, setRecoveryQuestion,
  resetPasswordWithAnswer, verifyEmail, refreshToken, logout,
};
