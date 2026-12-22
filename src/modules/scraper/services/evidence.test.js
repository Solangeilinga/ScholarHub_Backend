const test = require('node:test')
const assert = require('node:assert/strict')
const { verifyEvidence, normalizeEvidenceText, hasVerifiedEvidence } = require('./evidence')

test('evidence verifier accepts exact source quotes despite whitespace and case differences', () => {
  const evidence = verifyEvidence({
    deadline: 'Applications close on 15 March 2027',
    amount: 'EUR 10,000 per academic year',
  }, 'Applications CLOSE on 15 March 2027. Award: EUR 10,000 per academic year.', 'https://university.example.edu/scholarship', 'Scholarship')
  assert.equal(evidence.deadline.verified, true)
  assert.equal(evidence.deadline.sourceUrl, 'https://university.example.edu/scholarship')
  assert.equal(evidence.amount.verified, true)
})

test('evidence verifier rejects fabricated or too-short quotes', () => {
  const evidence = verifyEvidence({
    deadline: 'Applications close on 30 June 2027',
    provider: 'University',
    amount: 'EUR 500',
  }, 'Applications close on 15 March 2027.', 'https://university.example.edu/scholarship', 'Scholarship')
  assert.equal(evidence.deadline, null)
  assert.equal(evidence.provider, null)
  assert.equal(evidence.amount, null)
})

test('evidence normalization handles unicode compatibility and whitespace', () => {
  assert.equal(normalizeEvidenceText('  SCHOLARSHIP\n  AWARD  '), 'scholarship award')
})

test('automatic publication evidence gate requires all critical extracted fields', () => {
  const fields = ['title', 'provider', 'description', 'countries', 'type', 'deadline']
  const extractionEvidence = Object.fromEntries(fields.map((field) => [field, { verified: true }]))
  assert.equal(hasVerifiedEvidence({ extractionEvidence, amount: null, currency: null }), true)
  assert.equal(hasVerifiedEvidence({ extractionEvidence: { ...extractionEvidence, deadline: null }, amount: null }), false)
})

test('automatic publication also requires evidence for optional values when they are populated', () => {
  const fields = ['title', 'provider', 'description', 'countries', 'type', 'deadline']
  const extractionEvidence = Object.fromEntries(fields.map((field) => [field, { verified: true }]))
  assert.equal(hasVerifiedEvidence({ extractionEvidence, amount: 5000, currency: 'EUR' }), false)
  assert.equal(hasVerifiedEvidence({
    extractionEvidence: { ...extractionEvidence, amount: { verified: true }, currency: { verified: true } },
    amount: 5000,
    currency: 'EUR',
  }), true)
})
