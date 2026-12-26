const { extractText, getDocumentProxy } = require('unpdf')

function buildPdf() {
  const content = 'BT /F1 18 Tf 20 100 Td (ScholarHub PDF parser test) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content, 'binary')} >>\\nstream\\n${content}\\nendstream`,
  ]

  let document = '%PDF-1.4\\n'
  const offsets = [0]

  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(document, 'binary'))
    document += `${index + 1} 0 obj\\n${object}\\nendobj\\n`
  })

  const xrefOffset = Buffer.byteLength(document, 'binary')
  document += `xref\\n0 ${objects.length + 1}\\n0000000000 65535 f \\n`
  for (let index = 1; index <= objects.length; index++) {
    document += `${String(offsets[index]).padStart(10, '0')} 00000 n \\n`
  }
  document += `trailer\\n<< /Size ${objects.length + 1} /Root 1 0 R >>\\nstartxref\\n${xrefOffset}\\n%%EOF`

  return Buffer.from(document, 'binary')
}

async function main() {
  const pdf = await getDocumentProxy(new Uint8Array(buildPdf()))
  try {
    const result = await extractText(pdf, { mergePages: true })
    if (!result.text.includes('ScholarHub PDF parser test')) {
      throw new Error('Le texte du PDF de test n’a pas été extrait')
    }
    process.stdout.write('PDF text extraction smoke test: OK\\n')
  } finally {
    if (typeof pdf.destroy === 'function') await pdf.destroy()
  }
}

main().catch((error) => {
  process.stderr.write(`PDF text extraction smoke test failed: ${error.message}\\n`)
  process.exitCode = 1
})
