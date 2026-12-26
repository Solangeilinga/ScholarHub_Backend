const BaseScraper = require('../base-scraper')
const logger = require('../../../utils/logger')

class MauritiusAfricaScholarshipScraper extends BaseScraper {
  constructor() {
    super('Mauritius-Africa Scholarship Scheme 2027', 'https://www.hec.mu')
  }

  async scrapeLinks() {
    logger.info(`[${this.name}] Vérification de l'appel officiel 2027...`)

    return [{
      title: 'Mauritius-Africa Scholarship Scheme 2027',
      link: `${this.baseUrl}/pdf_downloads/callforapplicationmass/2027/CallforApplication2027.pdf`,
      source: this.name,
      contextUrls: [
        `${this.baseUrl}/pdf_downloads/callforapplicationmass/2027/GuidelinesforApplicants.pdf`,
        'https://tertiaryeducation.govmu.org/te/wp-content/uploads/2026/10/Guidelines-Nominating-Agencies-MASS-2027.pdf',
      ],
      contextNotes: 'IMPORTANT POUR LA DATE LIMITE : le 17 mars 2027 est la date limite de transmission des dossiers numériques par les agences de nomination au ministère mauricien, et le 31 mars 2027 celle de réception des dossiers papier. Ce ne sont PAS les dates limites individuelles des étudiants. Chaque agence nationale fixe sa propre date de dépôt, généralement plus tôt. Les candidatures doivent passer par l’agence de nomination du pays de citoyenneté ou une institution autorisée ; les candidatures envoyées directement par les étudiants au ministère ne sont pas acceptées.',
      forceReview: true,
      reviewNote: 'Date limite individuelle à confirmer auprès de l’agence de nomination nationale ; les dates du 17 et du 31 mars concernent la transmission des dossiers par les agences au ministère mauricien.',
    }]
  }
}

module.exports = MauritiusAfricaScholarshipScraper
