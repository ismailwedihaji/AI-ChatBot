import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)

async function loadModule(path, resolve = require) {
  const source = await readFile(new URL(path, import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const exports = {}
  new Function('require', 'exports', code)(resolve, exports)
  return exports
}

const rag = await loadModule('../app/lib/rag.ts')
const models = await loadModule('../app/lib/models.ts')
const identity = await loadModule('../app/lib/identity.ts')
const { POST } = await loadModule('../app/api/chat/route.ts', name =>
  name === '@/app/lib/rag' ? rag : name === '@/app/lib/models' ? models : name === '@/app/lib/identity' ? identity : require(name))

const IDENTITY_VARIABLES = /^(CREATOR_|CHATBOT_)/
for (const name of Object.keys(process.env)) if (IDENTITY_VARIABLES.test(name)) delete process.env[name]

test('only real identity questions get a predefined reply, in the question language', () => {
  for (const question of [
    'What is this error in React?', 'What is this?', 'What is this document?', 'What are you able to do with PDFs?',
    'Tell me about your favorite animal.', 'Who are you going to vote for?', 'Hi, what is this error?',
    'Tell me about Ismail\'s thesis method in detail', 'Vad är det här felet?', 'Who created React?',
  ]) assert.equal(identity.creatorReply(question), null, question)

  assert.equal(identity.creatorReply('Who are you?'), 'Hi! 👋 I\'m Ismail_AI, an AI assistant created by Ismail Mohammed. I can help you answer questions, explain complex topics, write code, and analyze images and documents. How can I help you today?')
  assert.match(identity.creatorReply('Who created you?'), /created by Ismail Mohammed/)
  assert.match(identity.creatorReply('Vem är du?'), /Jag är Ismail_AI/)
  assert.match(identity.creatorReply('Vem skapade dig?'), /skapad av Ismail Mohammed/)
  assert.match(identity.creatorReply('Vem är Ismail?'), /Utbildning/)
  assert.equal(identity.creatorReply('Hello'), 'Hello! 👋 How can I help you today?')
  assert.equal(identity.creatorReply('hej!'), 'Hej! 👋 Hur kan jag hjälpa dig idag?')

  const about = identity.creatorReply('Who is Ismail?')
  for (const fact of [/AI & Software Engineer \| M\.Sc\. in Computer Science/, /2024–2026/, /2021–2024/, /Länsförsäkringar through Nexer/, /CodeBERT/]) assert.match(about, fact)
  assert.doesNotMatch(about, /pursuing|currently|student|Llama|Meta AI|[{}]/i)
})

test('a configured reply keeps a title containing "|" on one line', () => {
  process.env.CHATBOT_ABOUT_CREATOR_RESPONSE = '{NAME} — {TITLE}|{EDUCATION}'
  process.env.CREATOR_EDUCATION = 'M.Sc.|B.Sc.'
  try {
    assert.equal(identity.creatorReply('Who is Ismail?'), 'Ismail Mohammed — AI & Software Engineer | M.Sc. in Computer Science\n\nM.Sc.\nB.Sc.')
  } finally {
    delete process.env.CHATBOT_ABOUT_CREATOR_RESPONSE
    delete process.env.CREATOR_EDUCATION
  }
})

test('streams provider events and forwards cancellation and image history', async () => {
  const originalFetch = globalThis.fetch
  const originalKey = process.env.GROQ_API_KEY
  process.env.GROQ_API_KEY = 'test-key'
  let upstream
  globalThis.fetch = async (url, options) => {
    upstream = { url, options, body: JSON.parse(options.body) }
    if (upstream.body.messages.some(message => Array.isArray(message.content)) && upstream.body.max_completion_tokens > 1000) {
      return new Response('Request too large: output tokens per minute (OTPM)', { status: 429 })
    }
    return new Response('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\ndata: [DONE]\n\n')
  }
  try {
    const controller = new AbortController()
    const request = new Request('http://localhost/api/chat', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stream: true,
        messages: [
          { role: 'user', content: 'Look', images: ['data:image/png;base64,abc'] },
          { role: 'assistant', content: 'A picture' },
          { role: 'user', content: 'What is this?' },
        ],
      }),
    })

    const response = await POST(request)
    assert.match(response.headers.get('content-type'), /text\/event-stream/)
    assert.match(await response.text(), /Hello/)
    assert.equal(upstream.body.stream, true)
    assert.equal(upstream.body.max_completion_tokens, 1000)
    assert.equal(upstream.body.messages.find(message => Array.isArray(message.content)).content[1].image_url.url, 'data:image/png;base64,abc')
    controller.abort()
    assert.equal(upstream.options.signal.aborted, true)
    const textRequest = new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'What is this error in React?' }] }),
    })
    assert.equal((await POST(textRequest)).status, 200)
    assert.equal(upstream.body.max_completion_tokens, 1500)
  } finally {
    globalThis.fetch = originalFetch
    if (originalKey === undefined) delete process.env.GROQ_API_KEY
    else process.env.GROQ_API_KEY = originalKey
  }
})

test('preserves rate-limit status and gives actionable retry or request-size guidance', async () => {
  const originalFetch = globalThis.fetch
  const originalKey = process.env.GROQ_API_KEY
  process.env.GROQ_API_KEY = 'test-key'
  try {
    for (const scenario of [
      { body: 'Rate limit reached', retryAfter: '3.2', expected: /Try again in 4 seconds/, header: '4' },
      { body: 'Rate limit reached', retryAfter: null, expected: /wait before trying again/, header: null },
      { body: 'Request too large', retryAfter: '30', expected: /exceeds Groq’s token limit/, header: '30' },
      { body: 'Request too large on output tokens per minute (OTPM)', retryAfter: null, expected: /maximum reply length exceeds Groq’s output-token limit/, header: null },
    ]) {
      let calls = 0
      globalThis.fetch = async () => {
        calls++
        return new Response(scenario.body, {
          status: 429,
          headers: scenario.retryAfter ? { 'Retry-After': scenario.retryAfter } : {},
        })
      }
      const request = new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'Describe this picture' }] }),
      })
      const response = await POST(request)
      const data = await response.json()
      assert.equal(response.status, 429)
      assert.equal(response.headers.get('retry-after'), scenario.header)
      assert.match(data.error, scenario.expected)
      assert.equal(calls, 1)
    }
  } finally {
    globalThis.fetch = originalFetch
    if (originalKey === undefined) delete process.env.GROQ_API_KEY
    else process.env.GROQ_API_KEY = originalKey
  }
})
