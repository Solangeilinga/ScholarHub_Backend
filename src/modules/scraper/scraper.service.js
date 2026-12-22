const prisma = require('../../config/db')
const logger = require('../../utils/logger')

const Scholars4DevScraper = require('./scrapers/scholars4dev')
const AfterSchoolAfricaScraper = require('./scrapers/afterschoolafrica')
const AfriCarrieresScraper = require('./scrapers/afri-carrieres')
const GreatyopScraper = require('./scrapers/greatyop')
const OpportunitiesForAfricansScraper = require('./scrapers/opportunitiesforafricans')

const { discoverCandidates } = require('./services/google-discovery')
const { fetchCleanText } = require('./services/page-fetcher')
const { extractScholarship } = require('./services/ai-extractor')
const { hasProvider: hasAiProvider } = require('../../utils/llm')
const { ALL_AFRICAN_COUNTRY_CODES } = require('./services/constants')

// OpportunityDesk (404 — page supprimée), ScholarshipDB et DAAD (teaser page,
// 403 — bloquent maintenant les bots) sont retirés de la liste active.
// Remplacés avantageusement par Afri-Carrières/Greatyop/OpportunitiesForAfricans
// qui à eux trois ramènent largement plus de volume. DAAD garde son fichier
// (à retravailler plus tard sur leur vraie base de données, cf. discussion).
const LISTING_SCRAPERS = [
  new AfterSchoolAfricaScraper(),
  new Scholars4DevScraper(),
  new AfriCarrieresScraper(),
  new GreatyopScraper(),
  new OpportunitiesForAfricansScraper(),
]

// Nombre de pages traitées en parallèle (fetch + appel IA) — volontairement
// bas car le tier gratuit Groq limite à 12000 tokens/minute ; à 2 en parallèle
// on reste sous la limite même avec le retry-backoff du module llm.js.
const CONCURRENCY = 2
// Sécurité anti-emballement : plafond de candidats traités par exécution.
const configuredMaxCandidates = Number.parseInt(process.env.SCRAPER_MAX_CANDIDATES || '150', 10)
const MAX_CANDIDATES_PER_RUN = Number.isFinite(configuredMaxCandidates)
  ? Math.min(500, Math.max(1, configuredMaxCandidates))
  : 150

function normalizeLink(link) {
  try {
    const u = new URL(link)
    u.hash = ''
    // Retirer uniquement les paramètres de tracking connus : les paramètres
    // fonctionnels et la casse du chemin peuvent distinguer deux candidatures.
    for (const key of [...u.searchParams.keys()]) {
      if (/^(utm_.+|fbclid|gclid|mc_cid|mc_eid|ref_src)$/i.test(key)) {
        u.searchParams.delete(key)
      }
    }
    u.searchParams.sort()
    if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/$/, '')
    return u.toString()
  } catch {
    return String(link || '').trim()
  }
}

async function collectCandidateLinks() {
  const all = []

  // Collecter chaque source indépendamment pour qu'une panne n'interrompe pas les autres.
  for (const scraper of LISTING_SCRAPERS) {
    try {
      const links = await scraper.scrapeLinks()
      all.push(...links)
    } catch (e) {
      logger.error(`[scraper.service] Erreur listing ${scraper.name}: ${e.message}`)
    }
  }

  try {
    const discovered = await discoverCandidates()
    all.push(...discovered)
  } catch (e) {
    logger.error(`[scraper.service] Erreur google-discovery: ${e.message}`)
  }

  const groups = new Map()
  const seen = new Set()
  for (const candidate of all) {
    if (!candidate.link) continue
    const key = normalizeLink(candidate.link)
    if (seen.has(key)) continue
    seen.add(key)
    const enriched = { ...candidate, normalizedLink: key }
    const source = candidate.source || 'unknown'
    if (!groups.has(source)) groups.set(source, [])
    groups.get(source).push(enriched)
  }

  // Round-robin entre les sources : aucune liste ne monopolise le plafond
  // de traitement avant que les autres sources aient leur tour.
  const sourceGroups = [...groups.entries()]
  const dayNumber = Math.floor(Date.now() / 86400000)
  if (sourceGroups.length > 1) {
    const offset = dayNumber % sourceGroups.length
    sourceGroups.push(...sourceGroups.splice(0, offset))
  }

  const ordered = []
  let remaining = true
  while (remaining) {
    remaining = false
    for (const [, items] of sourceGroups) {
      if (items.length) {
        ordered.push(items.shift())
        remaining = true
      }
    }
  }
  return ordered
}
async function filterAlreadyKnown(candidates, existingScholarships) {
  const knownSet = new Set(existingScholarships.map((s) => normalizeLink(s.link)))
  return candidates.filter((c) => !knownSet.has(c.normalizedLink))
}

// Normalise les titres et organismes pour comparer les annonces malgré
// les accents, la ponctuation, les mots génériques et de petites variantes.
function normalizeComparableText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

const GENERIC_TITLE_WORDS = new Set([
  'scholar', 'scholars', 'scholarship', 'scholarships', 'bourse', 'bourses', 'grant', 'grants',
  'funding', 'opportunity', 'opportunities', 'programme', 'program',
  '2025', '2026', '2027', '2028', '2029',
])

function meaningfulTokens(value, removeGeneric = false) {
  const tokens = normalizeComparableText(value).split(' ').filter((token) => token.length > 1)
  return [...new Set(removeGeneric ? tokens.filter((token) => !GENERIC_TITLE_WORDS.has(token)) : tokens)]
}

function tokenSimilarity(a, b, removeGeneric = false) {
  const left = meaningfulTokens(a, removeGeneric)
  const right = meaningfulTokens(b, removeGeneric)
  if (!left.length || !right.length) return 0
  const rightSet = new Set(right)
  const intersection = left.filter((token) => rightSet.has(token)).length
  return intersection / new Set([...left, ...right]).size
}

function bigramSimilarity(a, b) {
  const left = normalizeComparableText(a).replace(/ /g, '')
  const right = normalizeComparableText(b).replace(/ /g, '')
  if (left.length < 2 || right.length < 2) return left === right && left.length > 0 ? 1 : 0
  const makeBigrams = (value) => {
    const pairs = []
    for (let i = 0; i < value.length - 1; i++) pairs.push(value.slice(i, i + 2))
    return pairs
  }
  const leftPairs = makeBigrams(left)
  const rightPairs = makeBigrams(right)
  const counts = new Map()
  for (const pair of leftPairs) counts.set(pair, (counts.get(pair) || 0) + 1)
  let intersection = 0
  for (const pair of rightPairs) {
    const count = counts.get(pair) || 0
    if (count > 0) {
      intersection++
      counts.set(pair, count - 1)
    }
  }
  return (2 * intersection) / (leftPairs.length + rightPairs.length)
}

function isLikelySameScholarship(candidate, existing) {
  const candidateTitle = normalizeComparableText(candidate.title)
  const existingTitle = normalizeComparableText(existing.title)
  const candidateProvider = normalizeComparableText(candidate.provider)
  const existingProvider = normalizeComparableText(existing.provider)
  if (!candidateTitle || !existingTitle || !candidateProvider || !existingProvider) return false

  const sameProvider = candidateProvider === existingProvider
    || tokenSimilarity(candidateProvider, existingProvider) >= 0.85
    || bigramSimilarity(candidateProvider, existingProvider) >= 0.90
  if (!sameProvider) return false
  if (candidateTitle === existingTitle) return true

  const titleTokenScore = tokenSimilarity(candidateTitle, existingTitle, true)
  const titleBigramScore = bigramSimilarity(candidateTitle, existingTitle)
  return (titleTokenScore >= 0.88 && titleBigramScore >= 0.60)
    || titleBigramScore >= 0.94
}

function findLikelyDuplicate(extracted, existingScholarships) {
  return existingScholarships.find((existing) => isLikelySameScholarship({
    title: extracted.title,
    provider: extracted.provider,
  }, existing)) || null
}

// Petit pool de concurrence maison (évite d'ajouter une dépendance externe)
async function runWithConcurrency(items, worker, limit) {
  const results = []
  let index = 0
  async function next() {
    while (index < items.length) {
      const current = items[index++]
      results.push(await worker(current))
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, next))
  return results
}

function expandCountries(countries) {
  if (Array.isArray(countries) && countries.includes('ALL_AFRICA')) {
    return ALL_AFRICAN_COUNTRY_CODES
  }
  return countries || []
}

// Les domaines explicitement vérifiés peuvent alimenter la publication automatique.
// Les nouvelles sources plausiblement officielles restent visibles dans la file PENDING.
const TRUSTED_SOURCE_DOMAINS = [
  'campusfrance.org', 'diplomatie.gouv.fr', 'erasmus-plus.ec.europa.eu',
  'daad.de', 'chevening.org', 'mastercardfdn.org', 'au.int', 'auf.org',
  'u-paris.fr',
  // Les agrégateurs ci-dessous servent uniquement à découvrir des annonces.
  // Ils ne sont pas les organismes financeurs et ne suffisent donc pas à autoriser
  // une publication automatique. Une annonce doit provenir d'un domaine officiel.
]

function isTrustedOfficialDomain(url) {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
    return TRUSTED_SOURCE_DOMAINS.some((domain) => host === domain || host.endsWith('.' + domain))
  } catch {
    return false
  }
}

function isPotentialInstitutionalDomain(url) {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
    if (isTrustedOfficialDomain(url)) return true

    // Seuls les domaines académiques ou gouvernementaux peuvent entrer
    // dans la file de revue. Un mot "university" dans un domaine commercial
    // ne constitue pas une preuve institutionnelle.
    return /(^|\.)(edu|ac)(\.[a-z]{2,})?$/i.test(host)
      || /(^|\.)(gov|gouv)(\.[a-z]{2,})$/i.test(host)
  } catch {
    return false
  }
}

// On examine les liens externes pertinents, même si le bouton ne contient pas
// exactement "Apply". Les domaines nouveaux mais plausiblement institutionnels
// seront mis en attente de vérification humaine.
function findOfficialApplicationUrl(candidateUrl, html$) {
  if (isTrustedOfficialDomain(candidateUrl) || isPotentialInstitutionalDomain(candidateUrl)) {
    return { url: candidateUrl, trusted: isTrustedOfficialDomain(candidateUrl), reviewable: true }
  }
  if (!html$) return null

  const applicationTerms = /apply|application|apply now|how to apply|admissions|candidater|candidature|postuler|inscription|bewerbung|official website|programme|program|scholarship|bourse/i
  const rejectedHosts = [
    'afterschoolafrica.com', 'scholars4dev.com', 'afri-carrieres.com',
    'greatyop.com', 'opportunitiesforafricans.com',
    'facebook.com', 'linkedin.com', 'instagram.com', 'youtube.com',
    'x.com', 'twitter.com', 'tiktok.com', 'pinterest.com',
  ]

  const links = []
  html$('a[href]').each((_, element) => {
    const anchor = html$(element)
    const label = [anchor.text(), anchor.attr('title'), anchor.attr('aria-label'), anchor.attr('href')]
      .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()
    if (!applicationTerms.test(label)) return

    try {
      const target = new URL(anchor.attr('href'), candidateUrl)
      const host = target.hostname.toLowerCase().replace(/^www\\./, '')
      if (target.protocol !== 'https:' || rejectedHosts.some((domain) => host === domain || host.endsWith('.' + domain))) return
      const trusted = isTrustedOfficialDomain(target.toString())
      const institutional = isPotentialInstitutionalDomain(target.toString())

      // Refuser les liens externes arbitraires : ils ne doivent jamais entrer
      // dans la file PENDING comme s'ils étaient institutionnels.
      if (!trusted && !institutional) return

      links.push({
        url: target.toString(),
        trusted,
        reviewable: trusted || institutional,
        score: (trusted ? 100 : 0) + (institutional ? 10 : 0)
          + (/apply|application|candidature|postuler|admissions/i.test(label) ? 20 : 0),
      })
    } catch {
      // Lien invalide : on l'ignore.
    }
  })

  links.sort((a, b) => b.score - a.score)
  return links[0] ? { url: links[0].url, trusted: links[0].trusted, reviewable: links[0].reviewable } : null
}

function getSourceTrust(url) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '')
    if (TRUSTED_SOURCE_DOMAINS.some((domain) => host === domain || host.endsWith('.' + domain))) {
      return 'TRUSTED'
    }
    return 'UNVERIFIED'
  } catch {
    return 'INVALID'
  }
}

function hasReliableExtraction(extracted) {
  const validCountries = new Set(ALL_AFRICAN_COUNTRY_CODES)
  const countriesAreValid = Array.isArray(extracted.countries)
    && extracted.countries.length > 0
    && extracted.countries.every((country) => country === 'ALL_AFRICA' || validCountries.has(country))
  const descriptionIsUseful = typeof extracted.description === 'string'
    && extracted.description.trim().length >= 80
  const titleIsSpecific = typeof extracted.title === 'string'
    && extracted.title.trim().length >= 8
    && !/^(scholarship|bourse|opportunity|opportunité|home|accueil|latest news)$/i.test(extracted.title.trim())

  return countriesAreValid && descriptionIsUseful && titleIsSpecific
}

const executeScraping = async () => {
  logger.info('🔍 Démarrage du scraping automatique (pipeline IA)...')
  if (!hasAiProvider) {
    throw new Error('Configuration IA manquante : définir GROQ_API_KEY ou GEMINI_API_KEY avant le scraping.')
  }
  if (!process.env.BRAVE_SEARCH_API_KEY && !(process.env.GOOGLE_CSE_API_KEY && process.env.GOOGLE_CSE_CX)) {
    logger.warn('[scraper.service] Découverte Web élargie désactivée : configurer BRAVE_SEARCH_API_KEY (ou temporairement Google CSE). Les sources intégrées restent actives.')
  }
  const results = {
    candidatesFound: 0,
    alreadyKnown: 0,
    processed: 0,
    inserted: 0,
    autoPublished: 0,
    queuedForReview: 0,
    ignoredUnreliable: 0,
    notAScholarship: 0,
    duplicates: 0,
    errors: 0,
  }

  // Les annonces PENDING issues du scraper sont conservées pour la revue humaine.
  // Ne jamais les rejeter automatiquement au lancement suivant.

  const candidates = await collectCandidateLinks()
  results.candidatesFound = candidates.length

  const existingScholarships = await prisma.scholarship.findMany({
    select: { id: true, link: true, title: true, provider: true },
  })
  const newCandidates = await filterAlreadyKnown(candidates, existingScholarships)
  results.alreadyKnown = candidates.length - newCandidates.length

  const toProcess = newCandidates.slice(0, MAX_CANDIDATES_PER_RUN)
  logger.info(`[scraper.service] ${toProcess.length} nouvelles pages à analyser (sur ${newCandidates.length} candidates, plafond ${MAX_CANDIDATES_PER_RUN})`)

  // Annonces déjà en base et réservations de ce run, pour éviter les doublons
  // entre plusieurs URLs même lorsque les titres ne sont pas strictement identiques.
  const knownScholarships = [...existingScholarships]

  await runWithConcurrency(toProcess, async (candidate) => {
    let reservedScholarship = null
    try {
      const page = await fetchCleanText(candidate.link)
      if (!page) {
        results.errors++
        return
      }

      // La page d'un agrégateur sert à découvrir l'annonce, pas à faire autorité.
      // L'extraction est réalisée depuis le lien de candidature hébergé sur un domaine officiel.
      const officialSource = findOfficialApplicationUrl(candidate.link, page.html$)
      if (!officialSource) {
        results.ignoredUnreliable++
        logger.info(`[scraper.service] Aucun lien institutionnel exploitable reconnu : ${candidate.link}`)
        return
      }
      const officialApplicationUrl = officialSource.url

      const officialPage = officialApplicationUrl === candidate.link
        ? page
        : await fetchCleanText(officialApplicationUrl)

      if (!officialPage || !officialPage.text || officialPage.text.length < 200) {
        results.errors++
        logger.warn(`[scraper.service] Page officielle inaccessible ou insuffisante : ${officialApplicationUrl}`)
        return
      }

      const extracted = await extractScholarship({
        url: officialApplicationUrl,
        pageTitle: officialPage.title || candidate.title,
        text: officialPage.text,
      })

      results.processed++

      if (!extracted) {
        results.notAScholarship++
        return
      }

      // Détection tolérante : titres proches + organisme identique ou très proche.
      // Réservation synchrone avant le prochain await pour gérer la concurrence.
      const duplicate = findLikelyDuplicate(extracted, knownScholarships)
      if (duplicate) {
        results.duplicates++
        logger.info(`[scraper.service] Doublon probable ignoré : "${extracted.title}" (annonce existante ${duplicate.id || 'dans ce run'})`)
        return
      }
      reservedScholarship = { title: extracted.title, provider: extracted.provider }
      knownScholarships.push(reservedScholarship)

      // Une deadline absente reste null : aucune date artificielle n'est créée.
      const deadline = extracted.deadline
      const extractionNotes = extracted.extractionNotes
      const confidenceScore = extracted.confidenceScore

      const sourceTrust = getSourceTrust(officialApplicationUrl)
      const extractionIsReliable = hasReliableExtraction(extracted)
      const deadlineIsSafe = Boolean(deadline) && !extracted.deadlineWasPast

      // Publication automatique uniquement pour les domaines déjà vérifiés
      // et les annonces dont toutes les informations essentielles sont explicites.
      const canAutoPublish = officialSource.trusted
        && confidenceScore >= 0.85
        && sourceTrust === 'TRUSTED'
        && extractionIsReliable
        && extracted.providerWasExtracted
        && extracted.descriptionWasExtracted
        && extracted.typeIsExplicit
        && deadlineIsSafe

      // Une source institutionnelle nouvelle ou une fiche incomplète mais crédible
      // est conservée en PENDING pour contrôle humain au lieu d'être jetée.
      const canQueueForReview = !canAutoPublish
        && confidenceScore >= 0.55
        && extracted.providerWasExtracted
        && extracted.descriptionWasExtracted
        && !extracted.deadlineWasPast
        && officialSource.reviewable

      if (!canAutoPublish && !canQueueForReview) {
        results.ignoredUnreliable++
        const reasons = []
        if (confidenceScore < 0.55) reasons.push(`confiance trop faible (${Math.round(confidenceScore * 100)}%)`)
        if (!officialSource.trusted) reasons.push('domaine institutionnel à confirmer')
        if (!extracted.providerWasExtracted) reasons.push('organisme non identifié')
        if (!extracted.descriptionWasExtracted) reasons.push('description insuffisante')
        if (!deadline) reasons.push('date limite absente ou non vérifiable')
        else if (extracted.deadlineWasPast) reasons.push('date limite déjà passée')
        logger.info(`[scraper.service] Annonce écartée (${reasons.join(', ')}): ${candidate.link}`)
        const reservationIndex = knownScholarships.indexOf(reservedScholarship)
        if (reservationIndex !== -1) knownScholarships.splice(reservationIndex, 1)
        return
      }

      const reviewReasons = []
      if (!officialSource.trusted) reviewReasons.push('nouveau domaine institutionnel à valider')
      if (confidenceScore < 0.85) reviewReasons.push(`confiance IA ${Math.round(confidenceScore * 100)}%`)
      if (!extractionIsReliable) reviewReasons.push('éligibilité ou informations à vérifier')
      if (!extracted.typeIsExplicit) reviewReasons.push('type de financement à confirmer')
      if (!deadline) reviewReasons.push('date limite absente ou non vérifiable')

      await prisma.scholarship.create({
        data: {
          title: extracted.title,
          description: extracted.description,
          provider: extracted.provider,
          link: officialApplicationUrl,
          countries: expandCountries(extracted.countries),
          level: extracted.level.length ? extracted.level : [],
          fields: extracted.fields,
          type: extracted.type,
          typeDetails: extracted.typeDetails,
          languages: extracted.languages.length ? extracted.languages : [],
          amount: extracted.amount,
          currency: extracted.currency || 'USD',
          deadline,
          benefits: extracted.benefits,
          requirements: extracted.requirements,
          source: candidate.source,
          scrapedAt: new Date(),
          status: canAutoPublish ? 'APPROVED' : 'PENDING',
          isActive: canAutoPublish,
          confidenceScore,
          rawExcerpt: extracted.rawExcerpt,
          extractionNotes: [extractionNotes, ...reviewReasons].filter(Boolean).join('; ').slice(0, 500) || null,
        },
      })

      results.inserted++
      if (canAutoPublish) results.autoPublished++
      else results.queuedForReview++
    } catch (e) {
      if (reservedScholarship) {
        const reservationIndex = knownScholarships.indexOf(reservedScholarship)
        if (reservationIndex !== -1) knownScholarships.splice(reservationIndex, 1)
      }
      results.errors++
      logger.warn(`[scraper.service] Erreur traitement "${candidate.link}": ${e.message}`)
    }
  }, CONCURRENCY)

  logger.info(
    `✅ Scraping IA terminé — Candidats: ${results.candidatesFound}, Déjà connus: ${results.alreadyKnown}, ` +
    `Analysés: ${results.processed}, Insérés: ${results.inserted}, Publiés automatiquement: ${results.autoPublished}, ` +
    `Ignorées (fiabilité insuffisante): ${results.ignoredUnreliable}, ` +
    `Non-bourses: ${results.notAScholarship}, Doublons: ${results.duplicates}, Erreurs: ${results.errors}`
  )
  return results
}

/*
 * Verrou local au processus : empêche un lancement manuel et le cron
 * de traiter les mêmes candidats simultanément sur cette instance Node.js.
 * Pour plusieurs instances serveur, un verrou partagé en base/Redis sera nécessaire.
 */
let scrapingInProgress = false
const scrapingRunStatus = {
  state: 'IDLE',
  startedAt: null,
  finishedAt: null,
  durationMs: null,
  lastResult: null,
  lastError: null,
}

const runScraping = async () => {
  if (scrapingInProgress) {
    logger.warn('[scraper.service] Exécution ignorée : un scraping est déjà en cours sur cette instance')
    return { skipped: true, reason: 'SCRAPING_ALREADY_RUNNING' }
  }

  scrapingInProgress = true
  scrapingRunStatus.state = 'RUNNING'
  scrapingRunStatus.startedAt = new Date().toISOString()
  scrapingRunStatus.finishedAt = null
  scrapingRunStatus.durationMs = null
  scrapingRunStatus.lastError = null
  const startedAtMs = Date.now()

  try {
    const result = await executeScraping()
    scrapingRunStatus.state = 'SUCCEEDED'
    scrapingRunStatus.lastResult = result
    return result
  } catch (error) {
    scrapingRunStatus.state = 'FAILED'
    scrapingRunStatus.lastError = error.message || 'Erreur inconnue'
    throw error
  } finally {
    scrapingRunStatus.finishedAt = new Date().toISOString()
    scrapingRunStatus.durationMs = Date.now() - startedAtMs
    scrapingInProgress = false
    logger.info('[scraper.service] Verrou de scraping libéré')
  }
}

const getScrapingRunStatus = () => ({
  state: scrapingRunStatus.state,
  startedAt: scrapingRunStatus.startedAt,
  finishedAt: scrapingRunStatus.finishedAt,
  durationMs: scrapingRunStatus.durationMs,
  lastResult: scrapingRunStatus.lastResult,
  lastError: scrapingRunStatus.lastError,
})

const getScrapingStats = async () => {
  const scrapedWhere = { scrapedAt: { not: null } }
  const [pending, approved, rejected, total, scrapedApproved, scrapedRejected, scrapedPending, avgConfidence] = await Promise.all([
    prisma.scholarship.count({ where: { status: 'PENDING' } }),
    prisma.scholarship.count({ where: { status: 'APPROVED' } }),
    prisma.scholarship.count({ where: { status: 'REJECTED' } }),
    prisma.scholarship.count({ where: scrapedWhere }),
    prisma.scholarship.count({ where: { ...scrapedWhere, status: 'APPROVED' } }),
    prisma.scholarship.count({ where: { ...scrapedWhere, status: 'REJECTED' } }),
    prisma.scholarship.count({ where: { ...scrapedWhere, status: 'PENDING' } }),
    prisma.scholarship.aggregate({
      where: { ...scrapedWhere, confidenceScore: { not: null } },
      _avg: { confidenceScore: true },
    }),
  ])
  return {
    pending,
    approved,
    rejected,
    total,
    scrapedApproved,
    scrapedRejected,
    scrapedPending,
    approvedManual: Math.max(0, approved - scrapedApproved),
    avgConfidence: avgConfidence._avg.confidenceScore,
    automation: {
      run: {
        state: scrapingRunStatus.state,
        startedAt: scrapingRunStatus.startedAt,
        finishedAt: scrapingRunStatus.finishedAt,
        durationMs: scrapingRunStatus.durationMs,
        lastResult: scrapingRunStatus.lastResult,
        lastError: scrapingRunStatus.lastError,
      },
      aiExtractionReady: hasAiProvider,
      webDiscoveryReady: Boolean(process.env.BRAVE_SEARCH_API_KEY || (process.env.GOOGLE_CSE_API_KEY && process.env.GOOGLE_CSE_CX)),
      discoveryProvider: process.env.BRAVE_SEARCH_API_KEY ? 'BRAVE' :
        (process.env.GOOGLE_CSE_API_KEY && process.env.GOOGLE_CSE_CX ? 'GOOGLE_CSE' : 'NONE'),
      activeSources: LISTING_SCRAPERS.map((scraper) => scraper.name),
      sourcePolicy: 'Découverte large via agrégateurs et recherche Web ; domaines vérifiés publiés automatiquement si les données sont complètes, nouveaux domaines institutionnels placés en attente de revue humaine.',
      maxCandidatesPerRun: MAX_CANDIDATES_PER_RUN,
      schedule: 'Tous les jours à 03:00 (Africa/Abidjan)',
    },
  }
}

module.exports = { runScraping, getScrapingStats, getScrapingRunStatus }
