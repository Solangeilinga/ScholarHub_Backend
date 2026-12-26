const BaseScraper = require('../base-scraper')
const logger = require('../../../utils/logger')

class AucMastercardScraper extends BaseScraper {
  constructor() {
    super('AUC-Mastercard-Foundation', 'https://www.aucegypt.edu')
  }

  async scrapeLinks() {
    logger.info(`[${this.name}] Vérification de la source officielle AUC...`)

    return [{
      title: 'Mastercard Foundation Scholars Program — American University in Cairo (Fall 2027)',
      link: `${this.baseUrl}/admissions/scholarships/donor-funded/mastercard-foundation-scholars-program`,
      source: this.name,
      // AUC publie les conditions du programme et le calendrier de candidature
      // sur deux pages officielles distinctes. Le service les combine avant extraction.
      contextUrls: [
        `${this.baseUrl}/admissions/scholarships/how-to-apply`,
      ],
    }]
  }
}

module.exports = AucMastercardScraper
