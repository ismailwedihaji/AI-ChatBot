export type KnowledgeDocument = {
  id: string
  name: string
  mimeType: string
  chunks: string[]
  chunkPages?: number[]
  createdAt: string
}

export type RankedChunk = {
  documentId: string
  documentName: string
  chunkIndex: number
  content: string
  score: number
  page?: number
}

const TOKEN_PATTERN = new RegExp('[\\p{L}\\p{N}]+', 'gu')
const COMMON_WORDS = new Set(
  [
    'it is in an of or on to me my do at by as be so if we us',
    'the and for are was how who what where when why this that these those about from with',
    'does did can you your please tell give have has say says show uploaded attached',
    'file files document documents pdf pdfs summarize summarise summary overview',
    'och är det den de en ett i på av till för som vad vem hur var när varför detta denna det här',
    'kan du jag mig min mitt med från om finns fil filer dokument rapport pdf sammanfatta sammanfattning',
  ].join(' ').split(' ')
)

function tokenize(text: string) {
  return text.toLowerCase().match(TOKEN_PATTERN) ?? []
}

export function chunkText(text: string, chunkSize = 900, overlap = 150) {
  const normalizedText = text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim()

  if (!normalizedText) {
    return []
  }

  const chunks: string[] = []
  let startIndex = 0

  while (startIndex < normalizedText.length) {
    let endIndex = Math.min(startIndex + chunkSize, normalizedText.length)

    if (endIndex < normalizedText.length) {
      // Search only this window. Scanning the entire prefix for missing
      // punctuation makes large PDFs quadratic to index.
      const windowText = normalizedText.slice(startIndex, endIndex)
      const paragraphBreak = windowText.lastIndexOf('\n\n')
      const sentenceBreak = Math.max(
        windowText.lastIndexOf('. '),
        windowText.lastIndexOf('! '),
        windowText.lastIndexOf('? '),
        windowText.lastIndexOf('\n')
      )

      if (paragraphBreak > chunkSize * 0.6) {
        endIndex = startIndex + paragraphBreak
      } else if (sentenceBreak > chunkSize * 0.5) {
        endIndex = startIndex + sentenceBreak + 1
      }
    }

    const chunk = normalizedText.slice(startIndex, endIndex).trim()

    if (chunk) {
      chunks.push(chunk)
    }

    if (endIndex >= normalizedText.length) {
      break
    }

    startIndex = Math.max(endIndex - overlap, startIndex + 1)
  }

  return chunks
}

export function rankChunks(query: string, documents: KnowledgeDocument[], limit = 4) {
  const terms = new Set(tokenize(query).filter(token =>
    (token.length > 1 || /^\d+$/.test(token)) && !COMMON_WORDS.has(token)
  ))
  if (!terms.size) return []

  const phrase = query.trim().toLowerCase()
  const rankedChunks: RankedChunk[] = []
  for (const document of documents) {
    document.chunks.forEach((content, chunkIndex) => {
      const matches = new Set<string>()
      for (const token of tokenize(content)) {
        if (terms.has(token)) matches.add(token)
      }
      // Reward coverage, so a repeated common word cannot drown out a specific fact.
      const score = matches.size * 3 + (content.toLowerCase().includes(phrase) ? 5 : 0)
      if (score > 0) {
        rankedChunks.push({
          documentId: document.id,
          documentName: document.name,
          chunkIndex,
          content,
          score,
          page: document.chunkPages?.[chunkIndex],
        })
      }
    })
  }

  const sortedChunks = rankedChunks.sort((left, right) => right.score - left.score)
  return sortedChunks.slice(0, limit)
}

function overview(documents: KnowledgeDocument[], limit: number) {
  // For a summary, sample the beginning, middle and end instead of selecting
  // four adjacent chunks by accident. Share the budget across recent files.
  const selected = documents.filter(doc => doc.chunks.length).slice(-limit)
  const passages = []
  for (let index = 0; index < selected.length; index++) {
    const document = selected[index]
    const remaining = selected.length - index
    const count = Math.min(document.chunks.length, Math.ceil((limit - passages.length) / remaining))
    for (let i = 0; i < count; i++) {
      const chunkIndex = count === 1 ? 0 : Math.round(i * (document.chunks.length - 1) / (count - 1))
      passages.push({ documentName: document.name, chunkIndex, content: document.chunks[chunkIndex], page: document.chunkPages?.[chunkIndex] })
    }
  }
  return passages
}

// Short questions often have no searchable terms. Resolve "this" to the latest
// upload both when selecting excerpts and when asking the model to identify it.
function refersToUpload(query: string) {
  const normalized = query.trim().replace(/\s+/g, ' ')
  return /^(?:what(?: is|['’]s) this(?: (?:pdf|document|file))?(?: about)?|explain(?: this| it)?|describe this|what does this say|vad är (?:detta|det här|det)|(?:beskriv|förklara)(?: detta| det här)?)[?.!]*$/i.test(normalized)
}

// Greetings and questions about the chatbot itself must not be answered from a file.
function isSmallTalk(query: string) {
  const normalized = query.trim().replace(/\s+/g, ' ')
  return /^(?:hi|hello|hey|hej|thanks|thank you|tack|ok|okay|bye|who (?:are|made|created|built|developed) you|what are you|who is your creator|tell me about yourself|vem är du|vem (?:skapade|byggde|gjorde) dig)[?.! ]*$/i.test(normalized)
}

// Sized for Groq's per-minute token limits, not for the models' context windows.
const FULL_DOCUMENT_CHARACTERS = 12_000
const SUMMARY_CHARACTERS = 20_000

export function buildDocumentPrompt(query: string, context: string) {
  const question = refersToUpload(query)
    ? `Identify the uploaded document by filename and type, then briefly summarize its contents using specific details from the excerpts. Answer in the language of the original question: ${query}`
    : query

  return `Uploaded document excerpts:\n${context}\n\nUser's question:\n${question}`
}

export function buildRagContext(query: string, documents: KnowledgeDocument[], limit = 4, hasImages = false) {
  if (!documents.length || limit <= 0) return ''
  const lowerQuery = query.toLowerCase()
  const named = documents.filter(doc => lowerQuery.includes(doc.name.toLowerCase()))
  const asksAboutDocument = named.length > 0 || /\b(pdfs?|documents?|files?|reports?|dokument(?:et)?|fil(?:en)?|rapport(?:en)?)\b/i.test(query)
  if (!asksAboutDocument && (hasImages || isSmallTalk(query))) return ''

  const pdfs = /\bpdfs?\b/i.test(query)
    ? documents.filter(doc => doc.mimeType === 'application/pdf' || /\.pdf$/i.test(doc.name))
    : []
  let sources = named.length ? named : pdfs.length ? pdfs : documents
  const needsOverview = /\b(summari[sz]e|summary|overview|summaries|tl;dr|main points|key takeaways|sammanfatta|sammanfattning)\b|överblick/i.test(query)
  if (!named.length && needsOverview && /\b(this|that|detta|denna|det här)\b/i.test(query)) {
    sources = sources.slice(-1)
  }
  if (refersToUpload(query)) sources = sources.slice(-1)

  // Follow-ups such as "the whole thing" or "tell me more" share no words with
  // the file, and earlier requests are not remembered. Send short files in full
  // so the model never has to guess what they contain.
  const passages = sources.flatMap(document => document.chunks.map((content, chunkIndex) => ({
    documentName: document.name, chunkIndex, content, page: document.chunkPages?.[chunkIndex],
  })))
  const totalCharacters = passages.reduce((total, passage) => total + passage.content.length, 0)
  if (totalCharacters <= FULL_DOCUMENT_CHARACTERS) return formatPassages(passages)

  if (needsOverview) {
    let remaining = SUMMARY_CHARACTERS
    const selected = passages.filter(passage => {
      if (passage.content.length > remaining) return false
      remaining -= passage.content.length
      return true
    })
    const warning = selected.length < passages.length
      ? 'Only part of the document fits in the context. State clearly that the summary is incomplete.\n\n'
      : ''
    return warning + formatPassages(selected)
  }
  if (refersToUpload(query)) return formatPassages(overview(sources, limit))

  const ranked = rankChunks(query, sources, limit)
  return formatPassages(ranked.length ? ranked : overview(sources, limit))
}

function formatPassages(passages: Pick<RankedChunk, 'documentName' | 'chunkIndex' | 'content' | 'page'>[]) {
  return passages
    .map((chunk, index) => {
      return [
        `Document ${index + 1}: ${chunk.documentName} (${chunk.page ? `page ${chunk.page}, ` : ''}chunk ${chunk.chunkIndex + 1})`,
        chunk.content,
      ].join('\n')
    })
    .join('\n\n---\n\n')
}
