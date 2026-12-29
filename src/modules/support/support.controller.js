const prisma = require('../../config/db');
const logger = require('../../utils/logger');

// Étudiant crée un ticket
const createTicket = async (req, res) => {
  try {
    const { subject, message } = req.body;
    const userId = req.user.id;

    if (typeof subject !== 'string' || subject.trim().length < 3 || subject.trim().length > 150 ||
        typeof message !== 'string' || message.trim().length < 10 || message.trim().length > 5000) {
      return res.status(400).json({ error: 'Le sujet doit contenir 3 à 150 caractères et le message 10 à 5 000 caractères' });
    }

    const ticket = await prisma.supportTicket.create({
      data: { userId, subject: subject.trim(), message: message.trim() },
      select: { id: true, subject: true, message: true, status: true, createdAt: true, updatedAt: true },
    });

    res.status(201).json({ ticket });
  } catch (error) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
};

// Étudiant voit ses tickets
const getMyTickets = async (req, res) => {
  try {
    const tickets = await prisma.supportTicket.findMany({
      where: { userId: req.user.id },
      select: { id: true, subject: true, message: true, reply: true, status: true, createdAt: true, updatedAt: true },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ tickets });
  } catch (error) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
};

// NOUVEAU : Étudiant supprime un ticket
// Étudiant supprime un ticket
const deleteTicket = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.id;

    // Vérifier que le ticket existe et appartient à l'utilisateur
    const result = await prisma.supportTicket.deleteMany({
      where: { id, userId },
    });

    if (result.count === 0) {
      return res.status(404).json({ error: 'Ticket non trouvé' });
    }

    res.json({ 
      success: true, 
      message: 'Ticket supprimé avec succès' 
    });
  } catch (error) {
    logger.error('Erreur suppression ticket', { message: error.message, stack: error.stack });
    res.status(500).json({ error: 'Erreur lors de la suppression du ticket' });
  }
};

// Admin voit tous les tickets
const getAllTickets = async (req, res) => {
  try {
    const { status, includeStats, page, limit } = req.query;
    if (status !== undefined && !['OPEN', 'ANSWERED', 'CLOSED'].includes(status)) {
      return res.status(400).json({ error: 'Filtre de statut invalide' });
    }
    const where = status ? { status } : {};
    const shouldIncludeStats =
      includeStats !== '0' && includeStats !== 'false';
    const parsedPage = Math.min(Math.max(parseInt(page, 10) || 1, 1), 10000);
    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
    const skip = (parsedPage - 1) * parsedLimit;

    const ticketsPromise = prisma.supportTicket.findMany({
      where,
      select: {
        id: true,
        subject: true,
        message: true,
        reply: true,
        status: true,
        createdAt: true,
        user: { select: { name: true, email: true, country: true } },
      },
      orderBy: { createdAt: 'desc' },
      skip,
      take: parsedLimit,
    });

    const statsPromise = shouldIncludeStats
      ? Promise.all([
          prisma.supportTicket.count(),
          prisma.supportTicket.count({ where: { status: 'OPEN' } }),
          prisma.supportTicket.count({ where: { status: 'ANSWERED' } }),
        ])
      : Promise.resolve(null);

    const [tickets, statsValues] = await Promise.all([ticketsPromise, statsPromise]);

    const response = { tickets };
    if (statsValues) {
      response.stats = {
        total: statsValues[0],
        open: statsValues[1],
        answered: statsValues[2],
      };
    }

    response.pagination = {
      page: parsedPage,
      limit: parsedLimit,
      hasMore: tickets.length === parsedLimit,
    };

    res.json(response);
  } catch (error) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
};

// Admin répond à un ticket
const replyTicket = async (req, res) => {
  try {
    const { id } = req.params;
    const { reply } = req.body;

    if (typeof reply !== 'string' || reply.trim().length < 1 || reply.trim().length > 5000) return res.status(400).json({ error: 'La réponse doit contenir entre 1 et 5 000 caractères' });

    const ticket = await prisma.$transaction(async (tx) => {
      const updatedTicket = await tx.supportTicket.update({
        where: { id },
        data: { reply: reply.trim(), status: 'ANSWERED' },
        select: { id: true, userId: true, subject: true, message: true, reply: true, status: true, createdAt: true, updatedAt: true },
      });
      // La réponse et sa notification interne sont enregistrées ensemble.
      await tx.notification.create({
        data: {
          userId: updatedTicket.userId,
          title: 'Réponse à votre demande',
          body: `Notre équipe a répondu à : "${updatedTicket.subject}"`,
          type: 'SUPPORT_REPLY',
          data: { ticketId: updatedTicket.id },
        },
      });
      return updatedTicket;
    });

    res.json({ ticket });
  } catch (error) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
};

// Admin ferme un ticket
const closeTicket = async (req, res) => {
  try {
    const ticket = await prisma.supportTicket.update({
      where: { id: req.params.id },
      data: { status: 'CLOSED' },
    });
    res.json({ ticket });
  } catch (error) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
};

module.exports = { 
  createTicket, 
  getMyTickets, 
  deleteTicket, // ← NOUVEAU
  getAllTickets, 
  replyTicket, 
  closeTicket 
};
