export type KnowledgeDocument = {
  id: string
  name: string
  mimeType: string
  chunks: string[]
  createdAt: string
}

export type RankedChunk = {
  documentId: string
  documentName: string
  chunkIndex: number
  content: string
  score: number
}

const TOKEN_PATTERN = new RegExp('[\\p{L}\\p{N}]+', 'gu')
const COMMON_WORDS = new Set(
  [
    'it is in an of or on to me my do at by as be so if we us',
    'the and for are was how who what where when why this that these those about from with',
    'does did can you your please tell give have has say says show uploaded attached',
    'file files document documents pdf pdfs summarize summarise summary overview',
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
      passages.push({ documentName: document.name, chunkIndex, content: document.chunks[chunkIndex] })
    }
  }
  return passages
}

// Short questions often have no searchable terms. Resolve "this" to the latest
// upload both when selecting excerpts and when asking the model to identify it.
function refersToUpload(query: string) {
  const normalized = query.trim().replace(/\s+/g, ' ')
  return /^(?:what(?: is|['’]s) this(?: (?:pdf|document|file))?(?: about)?|explain this|describe this|what does this say)[?.!]*$/i.test(normalized)
}

export function buildDocumentPrompt(query: string, context: string) {
  const question = refersToUpload(query)
    ? 'Identify the uploaded document by filename and type, then briefly summarize its contents using specific details from the excerpts.'
    : query

  return `Uploaded document excerpts:\n${context}\n\nQuestion about the uploaded material:\n${question}`
}

export function buildRagContext(query: string, documents: KnowledgeDocument[], limit = 4, hasImages = false) {
  if (!documents.length || limit <= 0) return ''
  const lowerQuery = query.toLowerCase()
  const named = documents.filter(doc => lowerQuery.includes(doc.name.toLowerCase()))
  const asksAboutDocument = named.length > 0 || /\b(pdfs?|documents?|files?|reports?)\b/i.test(query)
  if (hasImages && !asksAboutDocument) return ''

  const pdfs = /\bpdfs?\b/i.test(query)
    ? documents.filter(doc => doc.mimeType === 'application/pdf' || /\.pdf$/i.test(doc.name))
    : []
  const sources = named.length ? named : pdfs.length ? pdfs : documents
  if (refersToUpload(query)) {
    return formatPassages(overview(sources.slice(-1), limit))
  }

  const ranked = rankChunks(query, sources, limit)
  const needsOverview = /\b(summari[sz]e|summary|overview|summaries|tl;dr|main points|key takeaways)\b/i.test(query)
  const passages = !ranked.length && (asksAboutDocument || needsOverview)
    ? overview(sources, limit)
    : ranked

  return formatPassages(passages)
}

function formatPassages(passages: Pick<RankedChunk, 'documentName' | 'chunkIndex' | 'content'>[]) {
  return passages
    .map((chunk, index) => {
      return [
        `Document ${index + 1}: ${chunk.documentName} (chunk ${chunk.chunkIndex + 1})`,
        chunk.content,
      ].join('\n')
    })
    .join('\n\n---\n\n')
}
