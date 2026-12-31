export type KnowledgeDocument = {
  id: string
  name: string
  mimeType: string
  chunks: string[]
  chunkPages?: number[]
  pageCount?: number
  hash?: string
  /** Cached section notes, so a long document is only read once. */
  notes?: Record<string, string>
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

export type Section = {
  key: string
  documentId: string
  documentName: string
  label: string
  text: string
}

export type Retrieval = {
  context: string
  documentIds: string[]
  /** Set when a summary is too long for one request and must be read in parts. */
  sections?: Section[]
  notice?: string
}

export type RetrievalOptions = {
  /** Documents uploaded with this message. */
  attachedIds?: string[]
  /** Documents used to answer the previous message. */
  previousIds?: string[]
  /** This message carries images and no new documents. */
  hasImages?: boolean
}

// Character budgets, sized for Groq's free limit of 8,000 tokens per minute.
export const FULL_DOCUMENT_CHARACTERS = 12_000
export const DIRECT_SUMMARY_CHARACTERS = 14_000
const RANKED_CHARACTERS = 9_000
const SECTION_CHARACTERS = 12_000
const MAX_SECTIONS = 12

const TOKEN_PATTERN = new RegExp('[\\p{L}\\p{N}]+', 'gu')
const COMMON_WORDS = new Set(
  [
    'it is in an of or on to me my do at by as be so if we us he she his her him they them their its',
    'the and for are was how who what where when why which this that these those about from with',
    'does did can could would you your please tell give have has had say says said show shows uploaded attached',
    'file files document documents pdf pdfs summarize summarise summary overview page pages',
    'more also any some list explain describe whole all compare both there here much many',
    'och är det den de dem en ett i på av till för som vad vem hur var när varför vilka vilken vilket detta denna dessa det här',
    'kan du jag mig min mitt mina med från om finns fil filer filen dokument dokumentet rapport rapporten pdf',
    'sammanfatta sammanfattning sida sidan sidor sidorna står säger berätta förklara beskriv han hon hans hennes',
    'jämför båda mer också alla hela inte ska skulle har hade',
  ].join(' ').split(' ')
)

// Words that mean the same thing for retrieval, across English and Swedish.
const SYNONYMS = [
  'experience experiences erfarenhet arbetslivserfarenhet employment anställning work worked job jobb arbete arbetat',
  'education utbildning studies studied studier studerat degree examen university universitet',
  'skills skill kompetens kompetenser färdigheter kunskaper',
  'salary lön wage wages pay',
  'price pris cost costs kostnad kostar fee avgift',
  'code kod',
  'project projekt',
  'date datum deadline',
  'conclusion conclusions slutsats slutsatser',
  'result results resultat findings',
  'language languages språk',
  'contact kontakt email mail telephone phone telefon',
  'address adress location plats',
  'name namn',
  'company företag employer arbetsgivare organisation organization',
  'number nummer antal amount',
  'budget funding finansiering',
  'goal goals mål objective objectives syfte purpose',
  'risk risks risker',
  'requirement requirements krav',
]

function tokenize(text: string): string[] {
  return text.toLowerCase().match(TOKEN_PATTERN) ?? []
}

// A light stemmer for Swedish and English endings. It is applied to both the
// question and the document, so it only has to be consistent.
const SUFFIXES = ['heterna', 'heten', 'heter', 'arna', 'erna', 'orna', 'ande', 'ings', 'het', 'ing', 'ade', 'ar', 'or', 'er', 'en', 'et', 'na', 'es', 'ed', 's', 'n', 't', 'a', 'e']

export function stem(token: string) {
  let word = token
  for (let changed = true; changed;) {
    changed = false
    for (const suffix of SUFFIXES) {
      if (word.length - suffix.length >= (suffix.length === 1 ? 3 : 4) && word.endsWith(suffix)) {
        word = word.slice(0, -suffix.length)
        changed = true
        break
      }
    }
  }
  return word
}

const SYNONYM_STEMS = SYNONYMS.map(group => new Set(tokenize(group).map(stem)))

function queryTerms(query: string) {
  return Array.from(new Set(tokenize(query)
    .filter(token => (token.length > 1 || /^\d+$/.test(token)) && !COMMON_WORDS.has(token))
    .map(stem)))
}

function termWeight(term: string, words: Set<string>) {
  if (words.has(term)) return 1
  const synonyms = Array.from(SYNONYM_STEMS.find(group => group.has(term)) ?? [])
  if (synonyms.some(word => words.has(word))) return 0.7
  // Compounds: "kod" is inside "projektkod", and the other way around.
  // A translated word counts too: "project" finds "projektkod".
  const forms = [term, ...synonyms].filter(form => form.length >= 4 && !/^\d+$/.test(form))
  for (const word of forms.length ? Array.from(words) : []) {
    if (word.length >= 4 && forms.some(form => word.startsWith(form) || word.endsWith(form) || form.startsWith(word) || form.endsWith(word))) return 0.6
  }
  return 0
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

function allChunks(documents: KnowledgeDocument[]): RankedChunk[] {
  return documents.flatMap(document => document.chunks.map((content, chunkIndex) => ({
    documentId: document.id,
    documentName: document.name,
    chunkIndex,
    content,
    score: 0,
    page: document.chunkPages?.[chunkIndex],
  })))
}

export function rankChunks(query: string, documents: KnowledgeDocument[], limit = 4) {
  const terms = queryTerms(query)
  if (!terms.length) return []

  const chunks = allChunks(documents)
  const words = chunks.map(chunk => new Set(tokenize(chunk.content).map(stem)))
  const weights = terms.map(term => words.map(set => termWeight(term, set)))
  // Rare terms identify a passage better than words that appear everywhere.
  const rarity = weights.map(row => Math.log(1 + chunks.length / (1 + row.filter(Boolean).length)))
  const phrase = query.trim().toLowerCase()

  chunks.forEach((chunk, index) => {
    chunk.score = weights.reduce((total, row, term) => total + row[index] * rarity[term] * 3, 0)
    if (chunk.score > 0 && chunk.content.toLowerCase().includes(phrase)) chunk.score += 5
  })

  return chunks.filter(chunk => chunk.score > 0).sort((left, right) => right.score - left.score).slice(0, limit)
}

/** Share of the question's specific words that appear in the documents. */
function coverage(query: string, documents: KnowledgeDocument[]) {
  const terms = queryTerms(query)
  if (!terms.length) return 0
  const words = new Set(documents.flatMap(document => document.chunks.flatMap(chunk => tokenize(chunk).map(stem))))
  return terms.filter(term => termWeight(term, words) > 0).length / terms.length
}

const DOCUMENT_WORDS = /(?<!\p{L})(pdfs?|documents?|docs?|files?|reports?|attachments?|cv|resume|dokument\p{L}*|fil(?:en|er|erna)?|rapport\p{L}*|bilag\p{L}+)(?!\p{L})/iu
const SUMMARY_WORDS = /(?<!\p{L})(summari[sz]e|summary|summaries|overview|tl;dr|main points|key takeaways|sammanfatta|sammanfattning|överblick)(?!\p{L})/iu
const COMPARE_WORDS = /(?<!\p{L})(compare|comparison|differences?|versus|vs|both|jämför|jämförelse|skillnad(?:en|er|erna)?|båda)(?!\p{L})/iu
const VISUAL_WORDS = /(?<!\p{L})(images?|pictures?|photos?|screenshots?|pics?|diagram|figure|bild(?:en|er|erna)?|foto\p{L}*|skärm(?:bild|dump)\p{L}*|figuren|diagrammet)(?!\p{L})/iu
const REFERENTIAL = /(?<!\p{L})(it|this|that|these|those|they|them|he|she|him|his|her|there|more|else|also|rest|whole|continue|explain|elaborate|det|den|detta|denna|dessa|de|dem|han|hon|hans|hennes|där|mer|mera|annat|också|resten|hela|fortsätt|förklara)(?!\p{L})/iu
const CONTINUATION = /^(and|what about|how about|why|och|hur är det med|varför)(?!\p{L})/iu

function normalize(query: string) {
  return query.trim().replace(/\s+/g, ' ')
}

/** A short message that only makes sense together with the previous one. */
export function isFollowUp(query: string) {
  const text = normalize(query)
  return text.split(' ').length <= 14 && (REFERENTIAL.test(text) || CONTINUATION.test(text))
}

// Greetings and questions about the chatbot itself must not be answered from a file.
export function isSmallTalk(query: string) {
  return /^(?:hi|hello|hey|hej|thanks|thank you|tack|ok|okay|bye|who (?:are|made|created|built|developed) you|what are you|who is your creator|tell me about yourself|vem är du|vem (?:skapade|byggde|gjorde) dig)[?.! ]*$/i.test(normalize(query))
}

// Short questions often have no searchable terms. Resolve "this" to the latest
// upload both when selecting excerpts and when asking the model to identify it.
function refersToUpload(query: string) {
  return /^(?:what(?: is|['’]s) this(?: (?:pdf|document|file))?(?: about)?|explain(?: this| it)?|describe this|what does this say|vad är (?:detta|det här|det)|(?:beskriv|förklara)(?: detta| det här)?)[?.!]*$/i.test(normalize(query))
}

/** Whether an earlier image is needed to answer this message. */
export function needsEarlierImages(query: string, previousTurnUsedImages: boolean) {
  const text = normalize(query)
  if (VISUAL_WORDS.test(text)) return true
  if (!previousTurnUsedImages || isSmallTalk(text) || DOCUMENT_WORDS.test(text)) return false
  return isFollowUp(text) || (text.split(' ').length <= 12 &&
    /(?<!\p{L})(colou?rs?|text|written|read|count|left|right|top|bottom|background|wearing|färg\p{L}*|skrivet|läs|räkna|vänster|höger|bakgrund\p{L}*)(?!\p{L})/iu.test(text))
}

const CARDINALS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ett: 1, två: 2, tre: 3, fyra: 4, fem: 5, sex: 6, sju: 7, åtta: 8, nio: 9, tio: 10,
}
const ORDINALS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  första: 1, andra: 2, tredje: 3, fjärde: 4, femte: 5, sjätte: 6, sjunde: 7, åttonde: 8, nionde: 9, tionde: 10,
}

/** Page numbers asked for in English or Swedish. -1 means the last page. */
export function requestedPages(query: string): number[] {
  const text = normalize(query).toLowerCase()
  const pages = new Set<number>()
  const label = '(?:pages?|sidan|sidorna|sidor|sida|sid\\.|s\\.|p\\.)'
  const number = `(\\d{1,4}|${Object.keys(CARDINALS).join('|')})(?![\\p{L}\\p{N}])`
  const value = (word: string) => CARDINALS[word] ?? Number(word)

  const after = new RegExp(`(?<!\\p{L})${label}\\s*(?:number |nummer |nr\\.? )?${number}(?:\\s*(-|–|to|till|and|och|,|&)\\s*${number})?`, 'gu')
  for (const match of Array.from(text.matchAll(after))) {
    const first = value(match[1])
    pages.add(first)
    if (!match[3]) continue
    const last = value(match[3])
    if (/^(-|–|to|till)$/.test(match[2])) {
      for (let page = first; page <= Math.min(last, first + 30); page++) pages.add(page)
    }
    pages.add(last)
  }
  const before = new RegExp(`(?<![\\p{L}\\p{N}])(\\d{1,4}(?:st|nd|rd|th|:[ae])|${Object.keys(ORDINALS).join('|')}) (?:page|sidan)(?!\\p{L})`, 'gu')
  for (const match of Array.from(text.matchAll(before))) pages.add(ORDINALS[match[1]] ?? parseInt(match[1], 10))
  if (/(?<!\p{L})(last page|final page|sista sidan)(?!\p{L})/u.test(text)) pages.add(-1)
  return Array.from(pages).filter(page => page !== 0).sort((left, right) => left - right)
}

function namedDocuments(query: string, documents: KnowledgeDocument[]) {
  const lower = query.toLowerCase()
  const words = new Set(tokenize(query))
  const exact = documents.filter(document => lower.includes(document.name.toLowerCase()))
  if (exact.length) return exact
  return documents.filter(document => {
    const parts = tokenize(document.name.replace(/\.[^.]+$/, '')).filter(part => !/^\d+$/.test(part))
    return parts.join('').length >= 2 && parts.every(part => words.has(part))
  })
}

function overview(documents: KnowledgeDocument[], limit: number) {
  // Sample the beginning, middle and end instead of selecting adjacent chunks.
  const selected = documents.filter(doc => doc.chunks.length).slice(-limit)
  const passages: RankedChunk[] = []
  for (let index = 0; index < selected.length; index++) {
    const chunks = allChunks([selected[index]])
    const count = Math.min(chunks.length, Math.ceil((limit - passages.length) / (selected.length - index)))
    for (let i = 0; i < count; i++) {
      passages.push(chunks[count === 1 ? 0 : Math.round(i * (chunks.length - 1) / (count - 1))])
    }
  }
  return passages
}

// Neighbouring chunks overlap. Do not pay for the same text twice.
function withoutOverlap(passages: RankedChunk[]) {
  return passages.map((passage, index) => {
    const previous = passages[index - 1]
    if (!previous || previous.documentId !== passage.documentId || previous.chunkIndex !== passage.chunkIndex - 1) return passage
    for (let length = Math.min(200, previous.content.length, passage.content.length - 1); length >= 20; length--) {
      if (previous.content.endsWith(passage.content.slice(0, length))) {
        return { ...passage, content: passage.content.slice(length).trim() }
      }
    }
    return passage
  })
}

function formatPassages(passages: RankedChunk[]) {
  return passages
    .map((chunk, index) => `Document ${index + 1}: ${chunk.documentName} (${chunk.page ? `page ${chunk.page}, ` : ''}chunk ${chunk.chunkIndex + 1})\n${chunk.content}`)
    .join('\n\n---\n\n')
}

/** Keeps passages, in the given order, while they fit. */
function fit(passages: RankedChunk[], characters: number) {
  let remaining = characters
  return passages.filter(passage => {
    if (passage.content.length > remaining) return false
    remaining -= passage.content.length
    return true
  })
}

const totalLength = (passages: RankedChunk[]) => passages.reduce((total, passage) => total + passage.content.length, 0)

function buildSections(documents: KnowledgeDocument[]) {
  const sections: Section[] = []
  for (const document of documents) {
    let group: RankedChunk[] = []
    let part = 0
    const flush = () => {
      if (!group.length) return
      part++
      const first = group[0].page
      const last = group[group.length - 1].page
      sections.push({
        key: `${group[0].chunkIndex}-${group[group.length - 1].chunkIndex}`,
        documentId: document.id,
        documentName: document.name,
        label: !first ? `part ${part}` : first === last ? `page ${first}` : `pages ${first}–${last}`,
        text: group.map((chunk, index) => chunk.page && chunk.page !== group[index - 1]?.page ? `[page ${chunk.page}]\n${chunk.content}` : chunk.content).join('\n'),
      })
      group = []
    }
    for (const chunk of withoutOverlap(allChunks([document]))) {
      if (group.length && totalLength(group) + chunk.content.length > SECTION_CHARACTERS) flush()
      group.push(chunk)
    }
    flush()
  }
  return sections
}

export function retrieve(query: string, documents: KnowledgeDocument[], options: RetrievalOptions = {}): Retrieval {
  const none: Retrieval = { context: '', documentIds: [] }
  if (!documents.length) return none

  const attached = documents.filter(document => options.attachedIds?.includes(document.id))
  const previous = documents.filter(document => options.previousIds?.includes(document.id))
  const named = namedDocuments(query, documents)
  const pages = requestedPages(query)
  const mentionsDocument = named.length > 0 || pages.length > 0 || DOCUMENT_WORDS.test(query)
  const summary = SUMMARY_WORDS.test(query) && !/(?<!\p{L})(conversation|chat|samtalet|konversationen|chatten)(?!\p{L})/iu.test(query)
  const compare = COMPARE_WORDS.test(query)

  if (!mentionsDocument && !attached.length && (options.hasImages || isSmallTalk(query))) return none

  const followUp = previous.length > 0 && isFollowUp(query)
  const keywordMatches = documents.filter(document => coverage(query, [document]) >= 0.5)
  // An old upload is only used when the question points at it.
  if (!(attached.length || mentionsDocument || summary || refersToUpload(query) || followUp || keywordMatches.length)) return none

  const pdfs = /\bpdfs?\b/i.test(query)
    ? documents.filter(doc => doc.mimeType === 'application/pdf' || /\.pdf$/i.test(doc.name))
    : []
  let sources = named.length ? named
    : attached.length ? attached
    : followUp ? previous
    : keywordMatches.length ? keywordMatches
    : pdfs.length ? pdfs
    : documents
  if (compare && named.length < 2 && attached.length < 2) sources = documents
  else if (!named.length && (refersToUpload(query) || (summary && /(?<!\p{L})(this|that|detta|denna|det här)(?!\p{L})/iu.test(query)))) {
    sources = sources.slice(-1)
  }
  if (pages.length && !named.length) {
    const paged = sources.filter(document => document.chunkPages?.length)
    // Prefer a file that actually has the page that was asked for.
    const longEnough = paged.filter(document => (document.pageCount ?? Math.max(...document.chunkPages!)) >= Math.max(...pages))
    sources = (longEnough.length ? longEnough : paged.length ? paged : sources).slice(-1)
  }

  const result = (context: string, extra: Partial<Retrieval> = {}): Retrieval => ({
    context, documentIds: sources.map(document => document.id), ...extra,
  })
  const everything = allChunks(sources)

  if (pages.length && sources[0].chunkPages?.length) {
    const document = sources[0]
    const pageCount = document.pageCount ?? Math.max(...document.chunkPages!)
    const wanted = pages.map(page => page === -1 ? pageCount : page)
    const found = fit(withoutOverlap(everything.filter(chunk => wanted.includes(chunk.page!))), DIRECT_SUMMARY_CHARACTERS)
    const missing = wanted.filter(page => !found.some(chunk => chunk.page === page))
    const note = missing.length
      ? `Note: ${document.name} has ${pageCount} pages. No readable text is available here for page ${missing.join(', ')}.\n\n`
      : ''
    return result(note + formatPassages(found))
  }

  if (summary) {
    if (totalLength(everything) <= DIRECT_SUMMARY_CHARACTERS) return result(formatPassages(withoutOverlap(everything)))
    let sections = buildSections(sources)
    let notice: string | undefined
    if (sections.length > MAX_SECTIONS) {
      const total = sections.length
      // Spread the sections over the whole file, always including the end.
      sections = Array.from({ length: MAX_SECTIONS }, (_, index) => sections[Math.round(index * (total - 1) / (MAX_SECTIONS - 1))])
      notice = `This is too long to read completely on the free plan: ${MAX_SECTIONS} of ${total} sections are summarized, spread from start to end.`
    }
    return result('', { sections, notice })
  }

  // Follow-ups such as "the whole thing" share no words with the file, and
  // earlier requests are not remembered. Send short files in full.
  if (totalLength(everything) <= FULL_DOCUMENT_CHARACTERS) return result(formatPassages(withoutOverlap(everything)))

  if (refersToUpload(query)) return result(formatPassages(overview(sources, 8)))

  if (compare && sources.length > 1) {
    const share = Math.floor(RANKED_CHARACTERS / sources.length)
    return result(formatPassages(sources.flatMap(document => {
      const ranked = rankChunks(query, [document], document.chunks.length)
      return fit(ranked.length ? ranked : overview([document], 6), share)
    })))
  }

  const ranked = fit(rankChunks(query, sources, 40), RANKED_CHARACTERS)
  if (ranked.length) return result(formatPassages(ranked))
  // A vague follow-up has nothing to search for, so reuse the cached notes.
  const notes = sources.flatMap(document => Object.values(document.notes ?? {}).map(note => `${document.name}: ${note}`))
  if (notes.length) return result(`Notes taken from the whole document:\n${notes.join('\n\n').slice(0, DIRECT_SUMMARY_CHARACTERS)}`)
  return result(formatPassages(fit(overview(sources, 10), RANKED_CHARACTERS)))
}

export function buildRagContext(query: string, documents: KnowledgeDocument[], options: RetrievalOptions = {}) {
  return retrieve(query, documents, options).context
}

// "The language of the question" alone is not reliable when the model reads
// material in another language, so name it when it is clearly English or Swedish.
function replyLanguage(query: string) {
  const words = query.toLowerCase().match(TOKEN_PATTERN) ?? []
  const count = (vocabulary: string) => {
    const set = new Set(vocabulary.split(' '))
    return words.filter(word => set.has(word)).length
  }
  const english = count('what which how who when where why is are does the this that page of summarize summarise compare explain tell me and in')
  const swedish = count('vad vilken vilket vilka hur vem när var varför är det den detta denna sida sidan och sammanfatta jämför förklara berätta på som')
  if (swedish > english) return 'Reply in Swedish.'
  if (english > swedish) return 'Reply in English.'
  return 'Reply in the language of the question, even if the excerpts are in another language.'
}

export function buildDocumentPrompt(query: string, context: string) {
  const question = refersToUpload(query)
    ? `Identify the uploaded document by filename and type, then briefly summarize its contents using specific details from the excerpts. Answer in the language of the original question: ${query}`
    : query

  return `Uploaded document excerpts:\n${context}\n\nUser's question:\n${question}\n\n(${replyLanguage(query)})`
}
