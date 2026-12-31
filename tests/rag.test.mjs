// Run with node --test tests/*.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../app/lib/rag.ts', import.meta.url), 'utf8')
const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText
const { buildDocumentPrompt, buildRagContext, chunkText, rankChunks } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`)

const survey = {
  id: '1',
  name: 'survey.pdf',
  chunks: ['Introduction', 'The code '.repeat(100), 'Lakes', 'Pine trees', 'Zorbin code 42', 'Conclusion'],
}
const notes = { id: '2', name: 'notes.txt', chunks: ['Ångström measured 37'] }

const long = { ...survey, chunks: ['Introduction', ...Array(20).fill('x'.repeat(1000)), 'Conclusion'] }

test('identification questions sample a long document within budget', () => {
  for (const prompt of ['What is this PDF about?', 'What is this?', 'explain', 'whole']) {
    const context = buildRagContext(prompt, [long], 3)
    assert.match(context, /Introduction/)
    assert.match(context, /Conclusion/)
    assert.equal(context.match(/survey\.pdf/g).length, 3)
  }
})

test('vague follow-ups still send a short CV in full', () => {
  const cv = { id: '3', name: 'CV.pdf', chunks: ['Alex Winter, explaining code', 'Developer at Nordlab', 'Studied in Uppsala'] }
  for (const prompt of ['explain', 'whole', 'tell me more', 'what about the experience?', 'och resten?']) {
    const context = buildRagContext(prompt, [cv])
    for (const chunk of cv.chunks) assert.ok(context.includes(chunk), prompt)
  }
})

test('summaries include the whole document when it fits, in English and Swedish', () => {
  for (const prompt of ['Summarize this PDF', 'Sammanfatta detta dokument']) {
    const context = buildRagContext(prompt, [survey], 3)
    for (const chunk of survey.chunks) assert.ok(context.includes(chunk))
  }
  const large = { ...survey, chunks: Array(70).fill('x'.repeat(1000)) }
  assert.match(buildRagContext('Summarize this PDF', [large]), /summary is incomplete/)
  assert.doesNotMatch(buildRagContext('Summarize this document', [survey, notes]), /survey\.pdf/)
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
  assert.match(buildRagContext('Zorbin code', [{ ...survey, chunks }], 1), /Zorbin code 42/)
})

test('retrieval handles non-ASCII words, short numbers and named documents', () => {
  assert.match(buildRagContext('ÅNGSTRÖM', [notes]), /measured 37/)
  assert.match(buildRagContext('42', [survey]), /Zorbin/)
  assert.doesNotMatch(buildRagContext('Summarize notes.txt', [notes, survey]), /survey\.pdf/)
})

test('unrelated chat and standalone images do not pick up old document context', () => {
  assert.equal(buildRagContext('Who are you?', [survey]), '')
  assert.equal(buildRagContext('Read this code', [survey], 4, true), '')
  assert.match(buildRagContext('Compare this image to the Zorbin code in the PDF', [survey], 4, true), /42/)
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
  assert.equal(buildRagContext('What is this', [cv], 4, true), '')
  assert.equal(buildRagContext('What is this', []), '')
  assert.match(buildDocumentPrompt('Where does Alex work?', 'CV.pdf'), /Where does Alex work\?/)
})
