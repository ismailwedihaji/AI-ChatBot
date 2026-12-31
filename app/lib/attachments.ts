import { chunkText, type KnowledgeDocument } from './rag'

export type ImageAttachment = {
  id: string
  name: string
  dataUrl: string
}

export const MAX_VISION_IMAGES = 3
// Reserve a share of the API's base64 budget for each image, including its URL prefix.
const MAX_IMAGE_BYTES = Math.floor((3_800_000 / MAX_VISION_IMAGES - 32) * 3 / 4)
const MAX_DIMENSION = 1800

export function isImage(file: File) {
  return file.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(file.name)
}

function readDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Could not read the image'))
    reader.readAsDataURL(blob)
  })
}

async function prepareImage(file: File, signal: AbortSignal) {
  const bitmap = await createImageBitmap(file)
  try {
    signal.throwIfAborted()
    let scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height))
    if (scale === 1 && file.size <= MAX_IMAGE_BYTES && /^image\/(png|jpeg)$/.test(file.type)) {
      return readDataUrl(file)
    }

    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not resize the image')
    for (const quality of [0.88, 0.78, 0.7]) {
      signal.throwIfAborted()
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      // Preserve dark text on transparent screenshots when encoding as JPEG.
      context.fillStyle = 'white'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', quality)
      )
      if (!blob) throw new Error('Could not encode the image')
      if (blob.size <= MAX_IMAGE_BYTES) return readDataUrl(blob)
      // Image size scales roughly with pixel count. Avoid repeated full-size encodes.
      scale *= Math.sqrt(MAX_IMAGE_BYTES / blob.size) * 0.95
    }
    throw new Error('Try a smaller image')
  } finally {
    bitmap.close()
  }
}

type Operators = { fnArray: number[]; argsArray: any[] }

/** Share of the page covered by painted images, from pdf.js drawing commands. */
export function imageCoverage(operators: Operators, OPS: Record<string, number>, pageArea: number) {
  let matrix = [1, 0, 0, 1, 0, 0]
  const stack: number[][] = []
  const transform = (next: ArrayLike<number>) => {
    const [a, b, c, d, e, f] = matrix
    matrix = [
      a * next[0] + c * next[1], b * next[0] + d * next[1],
      a * next[2] + c * next[3], b * next[2] + d * next[3],
      a * next[4] + c * next[5] + e, b * next[4] + d * next[5] + f,
    ]
  }
  let area = 0
  operators.fnArray.forEach((operator, index) => {
    const args = operators.argsArray[index]
    if (operator === OPS.save) stack.push(matrix)
    else if (operator === OPS.restore) matrix = stack.pop() ?? matrix
    else if (operator === OPS.transform) transform(args)
    else if (operator === OPS.paintFormXObjectBegin) {
      stack.push(matrix)
      if (args?.[0]) transform(args[0])
    } else if (operator === OPS.paintFormXObjectEnd) matrix = stack.pop() ?? matrix
    else if (operator === OPS.paintImageXObject || operator === OPS.paintInlineImageXObject || operator === OPS.paintImageMaskXObject) {
      area += Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2])
    }
  })
  return Math.min(1, area / pageArea)
}

// A scan often carries a little selectable text, such as only a page number.
export function needsOcr(text: string, coverage: number) {
  return !text || (text.length < 200 && coverage >= 0.1) || (text.length < 1500 && coverage >= 0.4)
}

/** Adds what only OCR found, without repeating the selectable text. */
export function mergeOcr(text: string, ocr: string) {
  const words = (value: string) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const known = new Set(words(text))
  const extra = ocr.split('\n').filter(line => {
    const found = words(line)
    return found.length && found.filter(word => known.has(word)).length / found.length < 0.7
  }).join('\n')
  if (!text || !extra) return text || extra
  return text.length < 200 ? `${extra}\n${text}` : `${text}\n${extra}`
}

async function recognizePage(page: import('pdfjs-dist').PDFPageProxy, number: number, signal: AbortSignal) {
  const size = page.getViewport({ scale: 1 })
  const viewport = page.getViewport({ scale: Math.min(2, 2200 / Math.max(size.width, size.height)) })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(viewport.width)
  canvas.height = Math.ceil(viewport.height)
  const canvasContext = canvas.getContext('2d')
  if (!canvasContext) throw new Error('Could not render scanned page')
  await page.render({ canvas, canvasContext, viewport }).promise
  signal.throwIfAborted()
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92))
  if (!blob) throw new Error('Could not encode scanned page')
  const form = new FormData()
  form.append('file', blob, `page-${number}.jpg`)
  form.append('allowEmpty', 'true')
  const response = await fetch('/api/extract', { method: 'POST', body: form, signal })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(`Page ${number}: ${result.error || 'OCR failed'}`)
  if (typeof result.text !== 'string') throw new Error(`Page ${number}: Invalid OCR response`)
  return result.text as string
}

async function extractPdfText(data: ArrayBuffer, signal: AbortSignal, progress: (status: string) => void) {
  const moduleUrl = '/pdfjs/pdf.min.mjs'
  const pdfjs: typeof import('pdfjs-dist') = await import(/* webpackIgnore: true */ moduleUrl)
  signal.throwIfAborted()
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs'

  const task = pdfjs.getDocument({ data })
  const destroy = () => {
    void task.destroy().catch(error => console.warn('PDF cleanup failed', error))
  }
  signal.addEventListener('abort', destroy, { once: true })
  try {
    const pdf = await task.promise
    const pages: string[] = []
    // Bound the number of live pages and keep text in reading order.
    const batchSize = 2
    for (let first = 1; first <= pdf.numPages; first += batchSize) {
      signal.throwIfAborted()
      const count = Math.min(batchSize, pdf.numPages - first + 1)
      progress(`Reading pages ${first}–${first + count - 1} of ${pdf.numPages}`)
      const batch = await Promise.all(Array.from({ length: count }, async (_, offset) => {
        const number = first + offset
        const page = await pdf.getPage(number)
        try {
          const content = await page.getTextContent()
          const text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join(' ')
            .replace(/[^\S\n]+/g, ' ').replace(/ ?\n\s*/g, '\n').trim()
          const [left, bottom, right, top] = page.view
          const coverage = text.length < 1500
            ? imageCoverage(await page.getOperatorList(), pdfjs.OPS, Math.abs((right - left) * (top - bottom)))
            : 0
          if (!needsOcr(text, coverage)) return text

          progress(`Recognizing scanned page ${number} of ${pdf.numPages}`)
          try {
            return mergeOcr(text, await recognizePage(page, number, signal))
          } catch (error) {
            // Keep the selectable text rather than rejecting the whole file.
            if (signal.aborted || !text) throw error
            console.warn(error)
            return text
          }
        } finally {
          page.cleanup()
        }
      }))
      pages.push(...batch)
    }
    if (!pages.some(Boolean)) throw new Error('No readable text found in PDF')
    return pages
  } catch (error) {
    if (error instanceof Error && error.name === 'PasswordException') {
      throw new Error('Please use an unlocked PDF')
    }
    throw error
  } finally {
    signal.removeEventListener('abort', destroy)
    if (!signal.aborted) destroy()
  }
}

// Web Crypto is missing on plain http; the file is then simply processed again.
async function hashBytes(data: ArrayBuffer) {
  const digest = await globalThis.crypto?.subtle?.digest('SHA-256', data)
  return digest && Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function prepareAttachment(
  file: File,
  signal: AbortSignal,
  progress: (status: string) => void,
  known: KnowledgeDocument[] = []
): Promise<ImageAttachment | KnowledgeDocument> {
  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${file.name}`
  const name = file.name
  if (isImage(file)) {
    // The vision model reads the pixels directly. No second upload or OCR pass.
    return { id, name, dataUrl: await prepareImage(file, signal) }
  }

  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(name)
  if (!isPdf && !file.type.startsWith('text/') && !/\.(txt|md|csv|json)$/i.test(name)) {
    throw new Error('Choose a PDF, image or text file')
  }
  const data = await file.arrayBuffer()
  const hash = await hashBytes(data)
  const existing = known.find(document => hash && document.hash === hash && document.name === name)
  if (existing) return existing
  signal.throwIfAborted()
  // pdf.js takes ownership of the buffer, so it is read after hashing.
  const pages = isPdf ? await extractPdfText(data, signal, progress) : [await file.text()]

  signal.throwIfAborted()
  const chunks: string[] = []
  const chunkPages: number[] = []
  pages.forEach((text, index) => {
    const pageChunks = chunkText(text)
    chunks.push(...pageChunks)
    chunkPages.push(...pageChunks.map(() => index + 1))
  })
  if (!chunks.length) throw new Error('No readable text found')
  return { id, name, mimeType: file.type, chunks, ...(isPdf ? { chunkPages, pageCount: pages.length } : {}), hash, createdAt: new Date().toISOString() }
}
