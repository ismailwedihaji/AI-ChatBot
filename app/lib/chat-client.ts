import { needsEarlierImages, requestedPages, retrieve, type KnowledgeDocument, type Section } from './rag'
import { MAX_VISION_IMAGES, type ImageAttachment } from './attachments'
import { estimateTokens } from './models'

export type Message = {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: Date
  attachments?: ImageAttachment[]
  documents?: { id: string; name: string }[]
  isError?: boolean
  /** What was used to answer this user message, for follow-up questions. */
  usedDocumentIds?: string[]
  usedImageIds?: string[]
}

const IDLE_TIMEOUT = 60_000
const MAX_WAIT_SECONDS = 90
const MAX_RATE_LIMIT_RETRIES = 2

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfter?: number) {
    super(message)
  }
}

// crypto.randomUUID does not exist on plain http, e.g. a phone on the local network.
export function createId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export async function copyText(text: string) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text)
  const area = document.createElement('textarea')
  area.value = text
  document.body.appendChild(area)
  area.select()
  document.execCommand('copy')
  area.remove()
}

const HISTORY_MESSAGES = 10

/** Decides which documents and images this message needs. */
export function planReply(history: Message[], userMessage: Message, documents: KnowledgeDocument[]) {
  const query = userMessage.content
  const previous = [...history].reverse().find(message => message.role === 'user')
  const attachedIds = userMessage.documents?.map(document => document.id) ?? []
  const previousIds = previous?.usedDocumentIds ?? previous?.documents?.map(document => document.id) ?? []

  let images = userMessage.attachments ?? []
  // An earlier image is only sent again when the question is about it.
  if (!images.length && !attachedIds.length && !requestedPages(query).length &&
    needsEarlierImages(query, Boolean(previous?.usedImageIds?.length))) {
    const earlier = history.flatMap(message => message.attachments ?? [])
    const used = earlier.filter(image => previous?.usedImageIds?.includes(image.id))
    images = used.length ? used
      : [...history].reverse().find(message => message.attachments?.length)?.attachments ?? []
  }
  images = images.slice(0, MAX_VISION_IMAGES)

  const retrieval = retrieve(query, documents, { attachedIds, previousIds, hasImages: images.length > 0 && !attachedIds.length })
  const messages = [...history.filter(message => !message.isError), userMessage]
    .slice(-HISTORY_MESSAGES)
    .map(message => ({
      role: message.role,
      content: message.content,
      ...(message === userMessage && images.length ? { images: images.map(image => image.dataUrl) } : {}),
    }))

  return {
    retrieval,
    messages,
    files: documents.map(document => document.name),
    usedDocumentIds: retrieval.documentIds,
    usedImageIds: images.map(image => image.id),
  }
}

export async function postChat(body: object, signal: AbortSignal) {
  const response = await fetch('/api/chat', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new ApiError(data?.error || `Chat request failed (${response.status})`, response.status, data?.retryAfter)
  }
  return response
}

/** Reads a streamed or JSON reply, reporting text as it arrives. */
export async function readReply(response: Response, onDelta: (delta: string) => void) {
  if (response.headers.get('content-type')?.includes('application/json')) {
    onDelta((await response.json()).reply)
    return { truncated: false }
  }
  if (!response.body) throw new Error('Empty response stream')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let done = false
  let received = false
  let truncated = false
  while (true) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const part = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void reader.cancel()
          reject(new Error('The reply stopped arriving. Please retry.'))
        }, IDLE_TIMEOUT)
      }),
    ]).finally(() => clearTimeout(timer))
    buffer += decoder.decode(part.value, { stream: !part.done })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') { done = true; continue }
      if (!data) continue
      const event = JSON.parse(data)
      if (event.error) throw new Error(event.error.message || 'Stream failed')
      const delta: string = event.choices?.[0]?.delta?.content ?? ''
      if (delta) {
        received = true
        onDelta(delta)
      }
      if (event.choices?.[0]?.finish_reason === 'length') truncated = true
    }
    if (part.done) break
  }
  if (!done) throw new Error('Response stream ended unexpectedly')
  if (!received) throw new Error('The model returned an empty response')
  return { truncated }
}

async function wait(seconds: number, signal: AbortSignal, tick: (left: number) => void) {
  for (let left = Math.ceil(seconds); left > 0; left--) {
    signal.throwIfAborted()
    tick(left)
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  signal.throwIfAborted()
}

/** Waits for a short Retry-After, at most twice. Longer limits are reported. */
export async function withRateLimit<T>(request: () => Promise<T>, signal: AbortSignal, onWait: (seconds: number) => void) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request()
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 429 || !error.retryAfter ||
        error.retryAfter > MAX_WAIT_SECONDS || attempt >= MAX_RATE_LIMIT_RETRIES) throw error
      await wait(error.retryAfter, signal, onWait)
    }
  }
}

/**
 * Takes notes on each section in turn, one request at a time and paced to the
 * per-minute token limit. Finished notes are saved so they are never redone.
 */
export async function takeNotes(
  sections: Section[],
  cached: (section: Section) => string | undefined,
  save: (section: Section, note: string) => void,
  signal: AbortSignal,
  onStatus: (status: string) => void
) {
  const notes: string[] = []
  let remaining: number | undefined
  let limit: number | undefined
  let updated = Date.now()
  for (let index = 0; index < sections.length; index++) {
    signal.throwIfAborted()
    const section = sections[index]
    const label = `Reading section ${index + 1} of ${sections.length} (${section.label})`
    let note = cached(section)
    if (!note) {
      const content = `Take notes on ${section.documentName}, ${section.label}:\n\n${section.text}`
      const needed = estimateTokens(content) + 900
      if (remaining !== undefined && limit) {
        const available = Math.min(limit, remaining + (Date.now() - updated) / 60_000 * limit)
        if (available < needed) {
          await wait((needed - available) / limit * 60, signal, left => onStatus(`${label} · waiting ${left}s for the free rate limit`))
        }
      }
      onStatus(label)
      try {
        note = await withRateLimit(async () => {
          const response = await postChat({ task: 'notes', messages: [{ role: 'user', content }] }, signal)
          remaining = Number(response.headers.get('x-tokens-remaining') ?? NaN)
          if (Number.isNaN(remaining)) remaining = undefined
          limit = Number(response.headers.get('x-tokens-limit')) || undefined
          updated = Date.now()
          return (await response.json()).reply as string
        }, signal, left => onStatus(`${label} · rate limit, waiting ${left}s`))
      } catch (error) {
        if (signal.aborted) throw error
        const reason = error instanceof Error ? error.message : 'Request failed'
        throw new Error(`I read ${index} of ${sections.length} sections before stopping, so there is no summary yet. ${reason} Press Regenerate later to continue where it stopped.`)
      }
      save(section, note)
    }
    notes.push(`${section.documentName}, ${section.label}:\n${note}`)
  }
  return notes.join('\n\n---\n\n')
}
