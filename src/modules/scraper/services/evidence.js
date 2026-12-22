const EVIDENCE_FIELDS = [
  'title', 'provider', 'description', 'countries', 'level', 'type',
  'amount', 'currency', 'deadline', 'benefits', 'requirements',
]

function normalizeEvidenceText(value) {
  return String(value || '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase()
}

function verifyEvidence(evidence, text, sourceUrl, sourceTitle) {
  const sourceText = normalizeEvidenceText(text)
  const verified = {}
  for (const field of EVIDENCE_FIELDS) {
    const quote = typeof evidence?.[field] === 'string'
      ? evidence[field].trim().slice(0, 700)
      : ''
    verified[field] = quote.length >= 8 && sourceText.includes(normalizeEvidenceText(quote))
      ? {
          quote,
          sourceUrl,
          sourceTitle: String(sourceTitle || '').slice(0, 200),
          verified: true,
        }
      : null
  }
  return verified
}

module.exports = { EVIDENCE_FIELDS, normalizeEvidenceText, verifyEvidence }
