const { validationResult } = require('express-validator');
const authService = require('./auth.service');

const handleValidation = (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(400).json({ errors: errors.array() });
    return false;
  }
  return true;
};

const register = async (req, res, next) => {
  try {
    if (!handleValidation(req, res)) return;
    const { name, email, password, country, recoveryQuestion, recoveryAnswer } = req.body;
    const result = await authService.register({
      name, email, password, country, recoveryQuestion, recoveryAnswer,
    });
    res.status(201).json({
      message: 'Compte créé avec succès.',
      user: result.user,
      token: result.token,
    });
  } catch (error) { next(error); }
};

const login = async (req, res, next) => {
  try {
    if (!handleValidation(req, res)) return;
    const result = await authService.login(req.body);
    res.json({ message: 'Connexion réussie', user: result.user, token: result.token });
  } catch (error) { next(error); }
};

const logout = async (req, res, next) => {
  try {
    await authService.logout(req.user.id);
    res.json({ message: 'Déconnexion réussie' });
  } catch (error) { next(error); }
};

const getMe = async (req, res, next) => {
  try {
    const user = await authService.getMe(req.user.id);
    res.json({ user });
  } catch (error) { next(error); }
};

const getRecoveryQuestion = async (req, res, next) => {
  try {
    if (!handleValidation(req, res)) return;
    const result = await authService.getRecoveryQuestion(req.body.email);
    res.json(result);
  } catch (error) { next(error); }
};

const setRecoveryQuestion = async (req, res, next) => {
  try {
    if (!handleValidation(req, res)) return;
    const { recoveryQuestion, recoveryAnswer } = req.body;
    await authService.setRecoveryQuestion(req.user.id, recoveryQuestion, recoveryAnswer);
    res.json({ message: 'Question secrète mise à jour.' });
  } catch (error) { next(error); }
};

const resetPassword = async (req, res, next) => {
  try {
    if (!handleValidation(req, res)) return;
    const { email, recoveryAnswer, password } = req.body;
    await authService.resetPasswordWithAnswer({ email, recoveryAnswer, password });
    res.json({ message: 'Mot de passe réinitialisé avec succès. Connectez-vous avec votre nouveau mot de passe.' });
  } catch (error) { next(error); }
};

const verifyEmail = async (req, res, next) => {
  try {
    if (!handleValidation(req, res)) return;
    await authService.verifyEmail(req.params.token);
    res.json({ message: 'Email vérifié avec succès' });
  } catch (error) { next(error); }
};

const refreshToken = async (req, res, next) => {
  try {
    if (!handleValidation(req, res)) return;
    const result = await authService.refreshToken(req.body.token);
    res.json(result);
  } catch (error) { next(error); }
};

module.exports = {
  register, login, logout, getMe, getRecoveryQuestion, setRecoveryQuestion,
  resetPassword, verifyEmail, refreshToken,
};
