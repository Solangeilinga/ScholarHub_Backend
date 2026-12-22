const test = require('node:test')
const assert = require('node:assert/strict')

const {
  isTrustedOfficialDomain,
  isPotentialInstitutionalDomain,
  getSourceTrust,
} = require('./domain-policy')
const { normalizeLink } = require('./url-normalizer')

test('official allowlist matches exact domains and subdomains only', () => {
  assert.equal(isTrustedOfficialDomain('https://campusfrance.org/bourses'), true)
  assert.equal(isTrustedOfficialDomain('https://www.u-paris.fr/smarts-up'), true)
  assert.equal(isTrustedOfficialDomain('https://fakecampusfrance.org/bourses'), false)
  assert.equal(isTrustedOfficialDomain('http://campusfrance.org/bourses'), false)
})

test('only academic and government domains qualify for human review', () => {
  assert.equal(isPotentialInstitutionalDomain('https://university.example.edu/apply'), true)
  assert.equal(isPotentialInstitutionalDomain('https://admissions.example.ac.uk/apply'), true)
  assert.equal(isPotentialInstitutionalDomain('https://ministry.gov.bf/scholarships'), true)
  assert.equal(isPotentialInstitutionalDomain('https://university-scholarship.com/apply'), false)
  assert.equal(isPotentialInstitutionalDomain('https://forms.example.com/apply'), false)
})

test('source trust distinguishes trusted, unverified and invalid URLs', () => {
  assert.equal(getSourceTrust('https://daad.de/scholarships'), 'TRUSTED')
  assert.equal(getSourceTrust('https://university.example.edu/apply'), 'UNVERIFIED')
  assert.equal(getSourceTrust('not-a-url'), 'INVALID')
})

test('URL normalization removes trackers but preserves meaningful URL parts', () => {
  assert.equal(
    normalizeLink('https://Example.com/Apply/Case?utm_source=news&id=42#section'),
    'https://example.com/Apply/Case?id=42'
  )
  assert.notEqual(
    normalizeLink('https://example.com/Apply'),
    normalizeLink('https://example.com/apply')
  )
  assert.notEqual(
    normalizeLink('https://example.com/apply?id=1'),
    normalizeLink('https://example.com/apply?id=2')
  )
})
