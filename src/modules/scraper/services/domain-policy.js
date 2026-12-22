const TRUSTED_SOURCE_DOMAINS = [
  'campusfrance.org', 'diplomatie.gouv.fr', 'erasmus-plus.ec.europa.eu',
  'daad.de', 'chevening.org', 'mastercardfdn.org', 'au.int', 'auf.org',
  'u-paris.fr',
]

function getHostname(url) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:'
      ? parsed.hostname.toLowerCase().replace(/^www\./, '')
      : null
  } catch {
    return null
  }
}

function isTrustedOfficialDomain(url) {
  const host = getHostname(url)
  return Boolean(host && TRUSTED_SOURCE_DOMAINS.some(
    (domain) => host === domain || host.endsWith('.' + domain)
  ))
}

function isPotentialInstitutionalDomain(url) {
  const host = getHostname(url)
  if (!host) return false
  if (isTrustedOfficialDomain(url)) return true

  // Uniquement les espaces académiques et gouvernementaux reconnus.
  // Un mot "university" dans un domaine commercial n'est pas une preuve.
  return /(^|\.)(edu|ac)(\.[a-z]{2,})?$/i.test(host)
    || /(^|\.)(gov|gouv)(\.[a-z]{2,})$/i.test(host)
}

function getSourceTrust(url) {
  if (!getHostname(url)) return 'INVALID'
  return isTrustedOfficialDomain(url) ? 'TRUSTED' : 'UNVERIFIED'
}

module.exports = {
  TRUSTED_SOURCE_DOMAINS,
  isTrustedOfficialDomain,
  isPotentialInstitutionalDomain,
  getSourceTrust,
}
