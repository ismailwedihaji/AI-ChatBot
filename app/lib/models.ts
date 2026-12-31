// Model choice and token budgeting for Groq's free limits. No extra API calls.

export type ChatTask = 'notes' | 'summary'

export type ChatMessageInput = {
  role: 'user' | 'assistant'
  content: string
  images?: string[]
}

export const IMAGE_TOKENS = 2048
export const DEFAULT_TPM = 8000
const HISTORY_TOKENS = 2500
const HISTORY_MESSAGES = 8
const OLD_MESSAGE_CHARACTERS = 2000

// Deliberately pessimistic: Swedish text uses more tokens per character.
export function estimateTokens(text: string) {
  return Math.ceil(text.length / 3.3) + 4
}

const COMPLEX = /(?<!\p{L})(analy[sz]e|analysis|compare|comparison|evaluate|in detail|step by step|why|design|architecture|debug|refactor|implement|algorithm|prove|calculate|solve|pros and cons|strategy|review|improve|python|javascript|typescript|sql|write (?:a |the |some )?(?:code|function|script)|analysera|analys|jämför|jämförelse|utvärdera|i detalj|steg för steg|varför|felsök|beräkna|bevisa|för- och nackdelar|strategi|granska|förbättra|skriv (?:en )?(?:kod|funktion))(?!\p{L})/iu

export function isComplex(question: string) {
  return question.length > 400 || question.includes('```') || COMPLEX.test(question)
}

export function chooseModel({ hasImages, question, task }: { hasImages: boolean; question: string; task?: ChatTask }) {
  const text = process.env.GROQ_TEXT_MODEL || 'openai/gpt-oss-20b'
  const advanced = process.env.GROQ_COMPLEX_MODEL || 'openai/gpt-oss-120b'
  if (hasImages) {
    // The free tier allows 1,000 output tokens per minute for the vision model.
    return { model: process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b', maxTokens: 1000, effort: 'none' }
  }
  if (task === 'notes') return { model: text, maxTokens: 700, effort: 'low' }
  if (task === 'summary' || isComplex(question)) return { model: advanced, maxTokens: 2500, effort: 'medium' }
  return { model: text, maxTokens: 1500, effort: 'low' }
}

export function reasoningOptions(model: string, effort: string) {
  if (model.includes('gpt-oss')) return { reasoning_effort: effort === 'none' ? 'low' : effort, include_reasoning: false }
  if (model.includes('qwen')) return { reasoning_effort: 'none' }
  return {}
}

/** Drops whole passages from the end until the context fits. */
function trimContext(context: string, tokens: number) {
  if (estimateTokens(context) <= tokens) return { context, trimmed: false }
  const note = 'Only part of the retrieved text fits in this request. Say so if the answer may be incomplete.\n\n'
  let kept = ''
  for (const passage of context.split('\n\n---\n\n')) {
    const next = kept ? `${kept}\n\n---\n\n${passage}` : passage
    if (estimateTokens(note + next) > tokens) break
    kept = next
  }
  if (!kept) kept = context.slice(0, Math.max(0, Math.floor((tokens - 40) * 3.3)))
  return { context: note + kept, trimmed: true }
}

/**
 * Fits the system prompt, question, retrieved text and as much recent history as
 * possible into the input budget. Returns null when the question alone is too big.
 */
export function fitRequest(system: string[], messages: ChatMessageInput[], context: string, inputTokens: number) {
  const last = messages[messages.length - 1]
  const imageTokens = messages.reduce((total, message) => total + (message.images?.length ?? 0) * IMAGE_TOKENS, 0)
  let remaining = inputTokens - imageTokens - estimateTokens(last.content) - system.reduce((total, text) => total + estimateTokens(text), 0)
  if (remaining < 0) return null

  const fitted = context ? trimContext(context, remaining) : { context: '', trimmed: false }
  if (fitted.context) remaining -= estimateTokens(fitted.context)

  const history: ChatMessageInput[] = []
  let budget = Math.min(HISTORY_TOKENS, remaining)
  for (let index = messages.length - 2; index >= 0 && history.length < HISTORY_MESSAGES; index--) {
    const message = messages[index]
    // Keep the start and the end, so "continue" knows where a reply stopped.
    const content = message.content.length > OLD_MESSAGE_CHARACTERS
      ? `${message.content.slice(0, OLD_MESSAGE_CHARACTERS / 2)}\n…\n${message.content.slice(-OLD_MESSAGE_CHARACTERS / 2)}`
      : message.content
    const cost = estimateTokens(content)
    // A message with images is needed to understand them.
    if (cost > budget && !message.images?.length) break
    budget -= cost
    history.unshift({ ...message, content })
  }

  return { messages: [...history, last], context: fitted.context, trimmed: fitted.trimmed }
}
