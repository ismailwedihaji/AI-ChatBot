// Run with Node 22.6+ using node --experimental-strip-types --test tests/rag.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildDocumentPrompt, buildRagContext, chunkText, rankChunks } from '../app/lib/rag.ts'

const survey = {
  id: '1',
  name: 'survey.pdf',
  chunks: ['Introduction', 'The code '.repeat(100), 'Lakes', 'Pine trees', 'Zorbin code 42', 'Conclusion'],
}
const notes = { id: '2', name: 'notes.txt', chunks: ['Ångström measured 37'] }

test('a summary without keyword matches samples the document within budget', () => {
  for (const prompt of ['Summarize this document', 'What is this PDF about?', 'What is this?']) {
    const context = buildRagContext(prompt, [survey], 3)
    assert.match(context, /Introduction/)
    assert.match(context, /Conclusion/)
    assert.equal(context.match(/survey\.pdf/g).length, 3)
  }
})

test('specific facts outrank frequent words and survive chunk boundaries', () => {
  const [best] = rankChunks('What is the Zorbin code?', [survey])
  assert.equal(best.content, 'Zorbin code 42')
  const chunks = chunkText('x'.repeat(892) + ' Zorbin code 42 ' + 'x'.repeat(950))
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
