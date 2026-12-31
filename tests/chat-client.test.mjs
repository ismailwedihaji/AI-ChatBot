import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)

async function loadModule(path, modules = {}) {
  const source = await readFile(new URL(path, import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017, jsx: ts.JsxEmit.ReactJSX } }).outputText
  const exports = {}
  new Function('require', 'exports', code)(name => modules[name] ?? require(name), exports)
  return exports
}

const rag = await loadModule('../app/lib/rag.ts')
const attachments = await loadModule('../app/lib/attachments.ts', { './rag': rag })
const models = await loadModule('../app/lib/models.ts')
const client = await loadModule('../app/lib/chat-client.ts', { './rag': rag, './attachments': attachments, './models': models })
const { parseChart } = await loadModule('../app/components/Chart.tsx')
const { createTypewriter } = await loadModule('../app/lib/typewriter.ts')
const storage = await loadModule('../app/lib/chat-storage.ts')

test('a reply that arrives at once is revealed in steps, and long replies finish quickly', async context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  for (const [text, minimumSteps, maximumMs] of [['A short answer of a few words. '.repeat(4), 10, 3000], ['word '.repeat(1600), 50, 10_000]]) {
    const shown = []
    const typewriter = createTypewriter({ signal: new AbortController().signal, onText: value => shown.push(value) })
    typewriter.push(text)
    let done = false
    const finished = typewriter.finish().then(() => { done = true })
    let elapsed = 0
    for (; shown.at(-1) !== text && elapsed < 60_000; elapsed += 32) context.mock.timers.tick(32)
    await finished
    assert.ok(done && shown.at(-1) === text)
    assert.ok(shown.length >= minimumSteps, `${shown.length} steps`)
    assert.ok(elapsed <= maximumMs, `${elapsed} ms`)
  }
})

test('stopping the typewriter drops pending text and resolves; reduced motion shows text at once', async context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const controller = new AbortController()
  const shown = []
  const typewriter = createTypewriter({ signal: controller.signal, onText: value => shown.push(value) })
  typewriter.push('one two three four five six seven eight nine ten '.repeat(20))
  context.mock.timers.tick(100)
  const finished = typewriter.finish()
  controller.abort()
  await finished
  const count = shown.length
  context.mock.timers.tick(10_000)
  typewriter.push('late')
  typewriter.flush()
  context.mock.timers.tick(10_000)
  assert.equal(shown.length, count)

  const instant = []
  createTypewriter({ signal: new AbortController().signal, instant: true, onText: value => instant.push(value) }).push('x'.repeat(5000))
  context.mock.timers.tick(1)
  assert.equal(instant.at(-1).length, 5000)
})

test('conversations saved by older versions are removed, but not the theme or other data', () => {
  const items = new Map(Object.entries({ chatHistory: '[]', chatKnowledgeBase: '[]', chatTheme: 'dark', other: '1' }))
  const deleted = []
  globalThis.localStorage = { removeItem: key => items.delete(key) }
  globalThis.indexedDB = { deleteDatabase: name => deleted.push(name) }
  try {
    storage.removeStoredConversations()
    assert.deepEqual([...items.keys()], ['chatTheme', 'other'])
    assert.deepEqual(deleted, ['ismail-ai-chat'])
  } finally {
    delete globalThis.localStorage
    delete globalThis.indexedDB
  }
})

const image = { id: 'i1', name: 'cat.png', dataUrl: 'data:image/png;base64,abc' }
const cv = { id: 'd1', name: 'CV.pdf', mimeType: 'application/pdf', chunks: ['Alex Winter, developer'] }
const user = (content, extra = {}) => ({ id: content, role: 'user', content, timestamp: new Date(), ...extra })
const reply = content => ({ id: content, role: 'assistant', content, timestamp: new Date() })

test('an earlier image is sent only when the new question is about it', () => {
  const history = [user('What is this?', { attachments: [image], usedImageIds: ['i1'] }), reply('A cat')]
  const followUp = client.planReply(history, user('What colour is it?'), [])
  assert.deepEqual(followUp.messages.at(-1).images, [image.dataUrl])
  assert.equal(followUp.messages[0].images, undefined)

  const unrelated = client.planReply(history, user('Write a poem about the sea'), [])
  assert.deepEqual(unrelated.usedImageIds, [])
  assert.ok(unrelated.messages.every(message => !message.images))
})

test('document follow-ups keep the document and unrelated questions drop it', () => {
  const history = [user('Summarize this', { documents: [cv] }), reply('…')]
  assert.deepEqual(client.planReply(history, user('Tell me more'), [cv]).usedDocumentIds, ['d1'])
  const unrelated = client.planReply(history, user('What is the capital of France?'), [cv])
  assert.equal(unrelated.retrieval.context, '')
  assert.deepEqual(unrelated.files, ['CV.pdf'])
})

test('the stream reader reports text, truncation and broken replies', async () => {
  const stream = body => new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  let text = ''
  const result = await client.readReply(
    stream('data: {"choices":[{"delta":{"content":"Hej "}}]}\n\ndata: {"choices":[{"delta":{"content":"då"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n'),
    delta => { text += delta })
  assert.equal(text, 'Hej då')
  assert.equal(result.truncated, true)
  await assert.rejects(client.readReply(stream('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'), () => {}), /unexpectedly/)
  await assert.rejects(client.readReply(stream('data: [DONE]\n\n'), () => {}), /empty/)
})

test('section notes are cached, retried after a short rate limit and resumable', async () => {
  const originalFetch = globalThis.fetch
  const sections = [1, 2, 3].map(number => ({ key: `${number}`, documentId: 'd1', documentName: 'long.pdf', label: `page ${number}`, text: `text ${number}` }))
  const saved = new Map([['1', 'cached note']])
  const calls = []
  const statuses = []
  globalThis.fetch = async (_url, options) => {
    calls.push(JSON.parse(options.body).messages[0].content)
    if (calls.length === 1) return new Response(JSON.stringify({ error: 'Slow down', retryAfter: 1 }), { status: 429 })
    if (calls.length === 2) return new Response(JSON.stringify({ reply: 'note two' }))
    return new Response(JSON.stringify({ error: 'Daily limit reached.', retryAfter: 9000 }), { status: 429 })
  }
  try {
    await assert.rejects(
      client.takeNotes(sections, section => saved.get(section.key), (section, note) => saved.set(section.key, note), new AbortController().signal, status => statuses.push(status)),
      /read 2 of 3 sections.*Daily limit/)
    assert.equal(calls.length, 3)
    assert.ok(calls.every(call => !call.includes('text 1')))
    assert.equal(saved.get('2'), 'note two')
    assert.ok(statuses.some(status => /waiting 1s/.test(status)))

    const controller = new AbortController()
    controller.abort()
    await assert.rejects(client.takeNotes(sections, () => undefined, () => {}, controller.signal, () => {}), { name: 'AbortError' })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('a scan with only a page number is still recognized', () => {
  const OPS = { save: 1, restore: 2, transform: 3, paintImageXObject: 4 }
  const operators = { fnArray: [1, 3, 4, 2], argsArray: [null, [600, 0, 0, 800, 0, 0], [], null] }
  const coverage = attachments.imageCoverage(operators, OPS, 600 * 800)
  assert.equal(coverage, 1)
  assert.equal(attachments.needsOcr('Page 3', coverage), true)
  assert.equal(attachments.needsOcr('A normal page of text. '.repeat(20), 0.05), false)
  assert.equal(attachments.mergeOcr('Page 3', 'Invoice total 450 kronor\nPage 3'), 'Invoice total 450 kronor\nPage 3')
})

test('the model follows the request and old context is trimmed to the token budget', () => {
  assert.match(models.chooseModel({ question: 'Hi', hasImages: false }).model, /gpt-oss-20b/)
  assert.match(models.chooseModel({ question: 'Debug this function and explain why it fails', hasImages: false }).model, /gpt-oss-120b/)
  assert.match(models.chooseModel({ question: 'What is this?', hasImages: true }).model, /qwen/)

  const passages = Array.from({ length: 30 }, (_, index) => `passage ${index} ${'word '.repeat(300)}`).join('\n\n---\n\n')
  const fitted = models.fitRequest(['system'], [{ role: 'user', content: 'question' }], passages, 3000)
  assert.equal(fitted.trimmed, true)
  assert.ok(models.estimateTokens(fitted.context) < 3000)
  assert.match(fitted.context, /passage 0 /)
})

test('charts are drawn only from plain numeric data', () => {
  assert.equal(parseChart('{"type":"bar","labels":["a","b"],"values":[1,2]}').values.length, 2)
  for (const source of ['alert(1)', '{"type":"pie","labels":["a"],"values":[1]}', '{"type":"bar","labels":["a"],"values":["<svg>"]}']) {
    assert.equal(parseChart(source), null)
  }
})

test('the app follows the visible area when the keyboard opens, but not when zoomed', async context => {
  const { watchViewport } = await loadModule('../app/lib/viewport.ts')
  const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, scale: 1 })
  const window = Object.assign(new EventTarget(), { visualViewport: viewport, innerWidth: 390, innerHeight: 800, scrollY: 0 })
  const document = Object.assign(new EventTarget(), { activeElement: null })
  Object.assign(globalThis, { window, document, requestAnimationFrame: run => { run(); return 0 }, cancelAnimationFrame: () => {} })
  context.after(() => { for (const name of ['window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame']) delete globalThis[name] })

  const style = {}
  const attributes = {}
  const stop = watchViewport({ style: { setProperty: (name, value) => { style[name] = value } }, toggleAttribute: (name, on) => { attributes[name] = on } })
  assert.equal(attributes['data-keyboard'], false)

  document.activeElement = { tagName: 'TEXTAREA' }
  Object.assign(viewport, { height: 460, offsetTop: 120 })
  viewport.dispatchEvent(new Event('scroll'))
  assert.deepEqual(style, { '--app-height': '460px', '--app-top': '120px' })
  assert.deepEqual(attributes, { 'data-keyboard': true, 'data-short': true })

  Object.assign(viewport, { height: 300, scale: 2 })
  viewport.dispatchEvent(new Event('resize'))
  assert.equal(style['--app-height'], '460px')

  stop()
  Object.assign(viewport, { height: 800, scale: 1 })
  viewport.dispatchEvent(new Event('resize'))
  assert.equal(style['--app-height'], '460px')
})
