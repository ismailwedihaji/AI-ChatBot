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

async function extractPdfText(file: File, signal: AbortSignal, progress: (status: string) => void) {
  const moduleUrl = '/pdfjs/pdf.min.mjs'
  const [pdfjs, data] = await Promise.all([
    import(/* webpackIgnore: true */ moduleUrl) as Promise<typeof import('pdfjs-dist')>,
    file.arrayBuffer(),
  ])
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
        const page = await pdf.getPage(first + offset)
        try {
          const content = await page.getTextContent()
          const text = content.items.map(item => 'str' in item ? item.str : '').join(' ').trim()
          if (text) return text

          progress(`Recognizing scanned page ${first + offset} of ${pdf.numPages}`)
          const viewport = page.getViewport({ scale: 1.5 })
          const canvas = document.createElement('canvas')
          canvas.width = Math.ceil(viewport.width)
          canvas.height = Math.ceil(viewport.height)
          const canvasContext = canvas.getContext('2d')
          if (!canvasContext) throw new Error('Could not render scanned page')
          await page.render({ canvas, canvasContext, viewport }).promise
          signal.throwIfAborted()
          const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
          if (!blob) throw new Error('Could not encode scanned page')
          const form = new FormData()
          form.append('file', blob, `page-${first + offset}.png`)
          form.append('allowEmpty', 'true')
          const response = await fetch('/api/extract', { method: 'POST', body: form, signal })
          const result = await response.json()
          if (!response.ok) throw new Error(`Page ${first + offset}: ${result.error || 'OCR failed'}`)
          if (typeof result.text !== 'string') throw new Error(`Page ${first + offset}: Invalid OCR response`)
          return result.text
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

export async function prepareAttachment(
  file: File,
  signal: AbortSignal,
  progress: (status: string) => void
): Promise<ImageAttachment | KnowledgeDocument> {
  const id = crypto.randomUUID?.() ?? `${Date.now()}-${file.name}`
  const name = file.name
  if (isImage(file)) {
    // The vision model reads the pixels directly. No second upload or OCR pass.
    return { id, name, dataUrl: await prepareImage(file, signal) }
  }

  let pages: string[]
  if (file.type === 'application/pdf' || /\.pdf$/i.test(name)) {
    pages = await extractPdfText(file, signal, progress)
  } else if (file.type.startsWith('text/') || /\.(txt|md|csv|json)$/i.test(name)) {
    pages = [await file.text()]
  } else {
    throw new Error('Choose a PDF, image or text file')
  }

  signal.throwIfAborted()
  const chunks: string[] = []
  const chunkPages: number[] = []
  pages.forEach((text, index) => {
    const pageChunks = chunkText(text)
    chunks.push(...pageChunks)
    chunkPages.push(...pageChunks.map(() => index + 1))
  })
  if (!chunks.length) throw new Error('No readable text found')
  return { id, name, mimeType: file.type, chunks, ...(file.type === 'application/pdf' || /\.pdf$/i.test(name) ? { chunkPages } : {}), createdAt: new Date().toISOString() }
}
