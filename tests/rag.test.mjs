// Run with node --test tests/*.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../app/lib/rag.ts', import.meta.url), 'utf8')
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText
const { buildDocumentPrompt, buildRagContext, chunkText, needsEarlierImages, rankChunks, requestedPages, retrieve } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`)

const survey = {
  id: '1',
  name: 'survey.pdf',
  chunks: ['Introduction', 'The code '.repeat(100), 'Lakes', 'Pine trees', 'Zorbin code 42', 'Conclusion'],
}
const notes = { id: '2', name: 'notes.txt', chunks: ['Ångström measured 37'] }

const long = { ...survey, chunks: ['Introduction', ...Array(20).fill('x'.repeat(1000)), 'Conclusion'] }

// 40 pages, one chunk each, with facts on page 5 and the last page.
const report = {
  id: 'r',
  name: 'report.pdf',
  mimeType: 'application/pdf',
  pageCount: 40,
  chunkPages: Array.from({ length: 40 }, (_, index) => index + 1),
  chunks: Array.from({ length: 40 }, (_, index) => {
    const fact = index === 4 ? 'Projektkoden är NORD-7731.' : index === 39 ? 'The final budget is 912 kronor.' : ''
    return `Section ${index + 1}. ${fact} ${'filler words about weather '.repeat(30)}`
  }),
}

test('identification questions sample a long document within budget', () => {
  for (const prompt of ['What is this PDF about?', 'What is this?', 'explain']) {
    const context = buildRagContext(prompt, [long])
    assert.match(context, /Introduction/)
    assert.match(context, /Conclusion/)
    assert.ok(context.length < 10_000)
  }
})

test('vague follow-ups send the short CV from the previous answer in full', () => {
  const cv = { id: '3', name: 'CV.pdf', chunks: ['Alex Winter, explaining code', 'Developer at Nordlab', 'Studied in Uppsala'] }
  for (const prompt of ['explain', 'whole', 'tell me more', 'what about the experience?', 'och resten?']) {
    const context = buildRagContext(prompt, [cv], { previousIds: ['3'] })
    for (const chunk of cv.chunks) assert.ok(context.includes(chunk), prompt)
  }
})

test('summaries include the whole document, in parts when it is long', () => {
  for (const prompt of ['Summarize this PDF', 'Sammanfatta detta dokument']) {
    const context = buildRagContext(prompt, [survey])
    for (const chunk of survey.chunks) assert.ok(context.includes(chunk))
  }
  assert.doesNotMatch(buildRagContext('Summarize this document', [survey, notes]), /survey\.pdf/)

  const { sections, context, notice } = retrieve('Sammanfatta rapporten', [report])
  assert.equal(context, '')
  assert.equal(notice, undefined)
  const text = sections.map(section => section.text).join('\n')
  for (let page = 1; page <= 40; page++) assert.ok(text.includes(`Section ${page}.`), `page ${page}`)
  assert.match(sections.at(-1).label, /40$/)

  const huge = { ...report, chunks: Array(600).fill('y'.repeat(900)), chunkPages: undefined }
  const limited = retrieve('Summarize this PDF', [huge])
  assert.equal(limited.sections.length, 12)
  assert.match(limited.notice, /12 of \d+ sections/)
  assert.equal(limited.sections.at(-1).key.split('-')[1], '599')
})

test('page questions read that page in English and Swedish', () => {
  assert.deepEqual(requestedPages('What does page 5 say?'), [5])
  assert.deepEqual(requestedPages('Vad står det på sidan fem?'), [5])
  assert.deepEqual(requestedPages('compare pages 3-5'), [3, 4, 5])
  assert.deepEqual(requestedPages('the last page'), [-1])
  assert.deepEqual(requestedPages('I have 5 dogs'), [])

  for (const prompt of ['What is on page 5?', 'Vad står på sidan 5?']) {
    const context = buildRagContext(prompt, [report])
    assert.match(context, /NORD-7731/)
    assert.doesNotMatch(context, /Section 6\./)
  }
  assert.match(buildRagContext('What is on the last page?', [report]), /912 kronor/)
  const onePage = { ...report, id: 'o', name: 'receipt.pdf', pageCount: 1, chunkPages: [1], chunks: ['Receipt'] }
  assert.match(buildRagContext('What is on page 5?', [report, onePage], { attachedIds: ['r', 'o'] }), /NORD-7731/)
  assert.match(buildRagContext('Show page 99', [report]), /has 40 pages/)
})

test('Swedish word endings and compounds find the right passage', () => {
  for (const prompt of ['Vad är projektkoden?', 'Vilken projektkod gäller?', 'What is the project code?']) {
    assert.match(buildRagContext(prompt, [report]), /NORD-7731/, prompt)
  }
})

test('comparisons take passages from every document', () => {
  const other = { ...report, id: 's', name: 'second.pdf', chunks: report.chunks.map(chunk => chunk.replace('912', '455')) }
  const context = buildRagContext('Compare the budget in both documents', [report, other])
  assert.match(context, /912/)
  assert.match(context, /455/)
})

test('image follow-ups are recognized without resending images for other questions', () => {
  assert.equal(needsEarlierImages('What colour is it?', true), true)
  assert.equal(needsEarlierImages('Vad står det på bilden?', false), true)
  assert.equal(needsEarlierImages('Who invented the telephone?', true), false)
  assert.equal(needsEarlierImages('thanks', true), false)
  assert.equal(needsEarlierImages('Summarize the document', true), false)
})

test('Swedish identification selects the latest upload and preserves the question language', () => {
  const context = buildRagContext('Vad är detta?', [survey, notes])
  assert.match(context, /notes\.txt/)
  assert.doesNotMatch(context, /survey\.pdf/)
  assert.match(buildDocumentPrompt('Vad är detta?', context), /Vad är detta/)
})

test('PDF passages include page numbers when known', () => {
  const context = buildRagContext('Zorbin', [{ ...survey, chunkPages: [1, 1, 2, 2, 3, 3] }])
  assert.match(context, /page 3/)
})

test('specific facts outrank frequent words and survive chunk boundaries', () => {
  const [best] = rankChunks('What is the Zorbin code?', [survey])
  assert.equal(best.content, 'Zorbin code 42')
  const chunks = chunkText('x'.repeat(892) + ' Zorbin code 42 ' + 'x'.repeat(13_000))
  assert.match(buildRagContext('Zorbin code', [{ ...survey, chunks }]), /Zorbin code 42/)
})

test('retrieval handles non-ASCII words, short numbers and named documents', () => {
  assert.match(buildRagContext('ÅNGSTRÖM', [notes]), /measured 37/)
  assert.match(buildRagContext('42', [survey]), /Zorbin/)
  assert.doesNotMatch(buildRagContext('Summarize notes.txt', [notes, survey]), /survey\.pdf/)
})

test('unrelated chat and standalone images do not pick up old document context', () => {
  assert.equal(buildRagContext('Who are you?', [survey]), '')
  assert.equal(buildRagContext('Read this code', [survey], { hasImages: true }), '')
  assert.equal(buildRagContext('What is the capital of France?', [survey, report]), '')
  assert.equal(buildRagContext('Vad är huvudstaden i Norge?', [survey, report]), '')
  assert.match(buildRagContext('Compare this image to the Zorbin code in the PDF', [survey], { hasImages: true }), /42/)
})

test('the mobile "What is this" question identifies the latest CV instead of the chatbot', () => {
  const cv = { id: '3', name: 'CV.pdf', chunks: ['Alex Winter, software developer in Stockholm'] }
  for (const question of ['What is this', 'What’s this?', 'What  is this PDF about?']) {
    const context = buildRagContext(question, [survey, cv])
    const prompt = buildDocumentPrompt(question, context)
    assert.match(prompt, /CV.pdf/)
    assert.match(prompt, /Alex Winter/)
    assert.match(prompt, /Identify the uploaded document/)
    assert.doesNotMatch(prompt, /survey\.pdf/)
  }
  assert.match(buildRagContext('What is this PDF?', [cv, notes]), /Alex Winter/)
  assert.equal(buildRagContext('What is this', [cv], { hasImages: true }), '')
  assert.equal(buildRagContext('What is this', []), '')
  assert.match(buildDocumentPrompt('Where does Alex work?', 'CV.pdf'), /Where does Alex work\?/)
})

test('the reply language follows the question, not the excerpts', () => {
  assert.match(buildDocumentPrompt('What is the project code on page 6?', 'Projektkoden är X.'), /Reply in English\.\)$/)
  assert.match(buildDocumentPrompt('Vad står det på sidan 6?', 'The project code is X.'), /Reply in Swedish\.\)$/)
  assert.match(buildDocumentPrompt('Où travaille Alex ?', 'CV.pdf'), /language of the question/)
})
