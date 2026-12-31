'use client'

import { useState, useRef, useEffect, useCallback } from 'react'
import ChatMessage from '@/app/components/ChatMessage'
import LoadingDots from '@/app/components/LoadingDots'
import { isImage, MAX_VISION_IMAGES, prepareAttachment, type ImageAttachment } from '@/app/lib/attachments'
import { createId, planReply, postChat, readReply, takeNotes, withRateLimit, type Message } from '@/app/lib/chat-client'
import type { KnowledgeDocument } from '@/app/lib/rag'
import { loadConversation, saveConversation } from '@/app/lib/chat-storage'

type Theme = 'light' | 'dark'

const CHAT_HISTORY_STORAGE_KEY = 'chatHistory'
const CHAT_THEME_STORAGE_KEY = 'chatTheme'
const CHAT_KNOWLEDGE_STORAGE_KEY = 'chatKnowledgeBase'
const MODEL_PROVIDER = process.env.NEXT_PUBLIC_MODEL_PROVIDER || 'Groq AI'
const MODEL_NAME = process.env.NEXT_PUBLIC_MODEL_NAME || 'openai/gpt-oss-20b'

export default function Home() {
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [theme, setTheme] = useState<Theme>('light')
  const [knowledgeDocuments, setKnowledgeDocuments] = useState<KnowledgeDocument[]>([])
  const [pendingImages, setPendingImages] = useState<ImageAttachment[]>([])
  const [pendingDocumentIds, setPendingDocumentIds] = useState<string[]>([])
  const [hydrated, setHydrated] = useState(false)
  const [restoring, setRestoring] = useState(true)
  const [viewportHeight, setViewportHeight] = useState<number>()
  const [isIndexingDocuments, setIsIndexingDocuments] = useState(false)
  const [isDraggingFiles, setIsDraggingFiles] = useState(false)
  const [ragNotice, setRagNotice] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [atBottom, setAtBottom] = useState(true)
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const uploadRef = useRef<AbortController | null>(null)
  const requestRef = useRef<AbortController | null>(null)
  const dragDepthRef = useRef(0)

  useEffect(() => () => { uploadRef.current?.abort(); requestRef.current?.abort() }, [])

  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const update = () => setViewportHeight(viewport.height)
    update()
    viewport.addEventListener('resize', update)
    return () => viewport.removeEventListener('resize', update)
  }, [])

  useEffect(() => {
    const load = async () => {
      try {
        const saved = await loadConversation<{
          messages: Message[]
          documents: KnowledgeDocument[]
          pendingImages?: ImageAttachment[]
          pendingDocumentIds?: string[]
        }>()
        const legacyMessages = localStorage.getItem(CHAT_HISTORY_STORAGE_KEY)
        const legacyDocuments = localStorage.getItem(CHAT_KNOWLEDGE_STORAGE_KEY)
        const restoredMessages: Message[] = saved?.messages ?? (legacyMessages ? JSON.parse(legacyMessages) : [])
        const restoredDocuments: KnowledgeDocument[] = saved?.documents ?? (legacyDocuments ? JSON.parse(legacyDocuments) : [])
        setMessages(restoredMessages.map(message => ({ ...message, timestamp: new Date(message.timestamp) })))
        setKnowledgeDocuments(restoredDocuments.filter(document => !document.mimeType?.startsWith('image/')))
        setPendingImages(saved?.pendingImages ?? [])
        setPendingDocumentIds(saved?.pendingDocumentIds ?? [])
        setHydrated(true)
      } catch (error) {
        console.error('Error loading conversation:', error)
        setRagNotice('Could not load or save chat history in this browser session.')
      } finally {
        setRestoring(false)
      }
    }
    void load()
    const savedTheme = localStorage.getItem(CHAT_THEME_STORAGE_KEY)
    if (savedTheme === 'light' || savedTheme === 'dark') setTheme(savedTheme)
  }, [])

  useEffect(() => {
    // Streaming updates are not written, but a sent message is saved at once.
    if (!hydrated || (isLoading && messages[messages.length - 1]?.role !== 'user')) return
    void saveConversation({ messages, documents: knowledgeDocuments, pendingImages, pendingDocumentIds }).then(() => {
      localStorage.removeItem(CHAT_HISTORY_STORAGE_KEY)
      localStorage.removeItem(CHAT_KNOWLEDGE_STORAGE_KEY)
    }).catch(error => {
      console.error('Error saving conversation:', error)
      setRagNotice('Could not save chat history. Changes may be lost on refresh.')
    })
  }, [messages, knowledgeDocuments, pendingImages, pendingDocumentIds, hydrated, isLoading])

  // Auto-resize textarea based on content
  const adjustTextareaHeight = () => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 200)}px`
    }
  }

  // Auto-resize when input changes
  useEffect(() => {
    adjustTextareaHeight()
  }, [input])

  const scrollToBottom = useCallback(() => {
    stickRef.current = true
    setAtBottom(true)
    const element = scrollRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [])

  // Follow new content only while the reader is already at the bottom.
  useEffect(() => {
    const element = scrollRef.current
    const content = contentRef.current
    if (!element || !content) return
    const observer = new ResizeObserver(() => {
      if (stickRef.current) element.scrollTop = element.scrollHeight
    })
    observer.observe(element)
    observer.observe(content)
    return () => observer.disconnect()
  }, [])

  const handleScroll = () => {
    const element = scrollRef.current
    if (!element) return
    stickRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40
    setAtBottom(stickRef.current)
  }

  const respond = async (history: Message[], userMessage: Message) => {
    const controller = new AbortController()
    const { signal } = controller
    requestRef.current = controller
    const assistantId = createId()
    let text = ''
    let frame = 0
    const showReply = () => {
      cancelAnimationFrame(frame)
      frame = 0
      // A cleared chat must stay empty.
      if (!text || requestRef.current !== controller) return
      const reply: Message = { id: assistantId, role: 'assistant', content: text, timestamp: new Date() }
      setMessages(previous => previous.some(message => message.id === assistantId)
        ? previous.map(message => message.id === assistantId ? { ...message, content: text } : message)
        : [...previous, reply])
    }
    const append = (delta: string) => {
      text += delta
      setStatus(null)
      // At most one render per frame, however fast the text arrives.
      if (!frame) frame = requestAnimationFrame(showReply)
    }

    setMessages([...history, userMessage])
    setIsLoading(true)
    setStatus('Thinking…')
    setRagNotice(null)
    scrollToBottom()

    try {
      // Let the message appear before searching large documents.
      await new Promise(resolve => setTimeout(resolve, 0))
      const { retrieval, messages: requestMessages, files, usedDocumentIds, usedImageIds } = planReply(history, userMessage, knowledgeDocuments)
      setMessages(previous => previous.map(message => message.id === userMessage.id ? { ...message, usedDocumentIds, usedImageIds } : message))
      if (usedImageIds.length) setStatus(usedImageIds.length > 1 ? 'Analyzing images…' : 'Analyzing image…')
      else if (retrieval.context || retrieval.sections) setStatus('Reading document…')

      let context = retrieval.context
      if (retrieval.sections) {
        context = await takeNotes(
          retrieval.sections,
          section => knowledgeDocuments.find(document => document.id === section.documentId)?.notes?.[section.key],
          (section, note) => setKnowledgeDocuments(current => current.map(document => document.id === section.documentId
            ? { ...document, notes: { ...document.notes, [section.key]: note } }
            : document)),
          signal,
          setStatus
        )
        setStatus('Writing the summary…')
      }

      const request = () => postChat({
        messages: requestMessages,
        context,
        files,
        stream: true,
        ...(retrieval.sections ? { task: 'summary' } : {}),
      }, signal)
      const response = retrieval.sections
        ? await withRateLimit(request, signal, left => setStatus(`Waiting ${left}s for the free rate limit…`))
        : await request()

      const notes = [retrieval.notice, response.headers.get('x-context-trimmed') ? 'Only part of the text fit in this request.' : undefined]
      const { truncated } = await readReply(response, append)
      if (truncated) notes.push('The answer reached the length limit. Write "continue" for the rest.')
      showReply()
      setRagNotice(notes.filter(Boolean).join(' ') || null)
    } catch (error) {
      // Stopping keeps whatever has arrived.
      showReply()
      if (signal.aborted || requestRef.current !== controller) return
      console.error('Error sending message:', error)
      setMessages(previous => [...previous, {
        id: createId(),
        role: 'assistant',
        content: `Sorry, ${error instanceof Error ? error.message : 'an unknown error occurred.'}`,
        timestamp: new Date(),
        isError: true,
      }])
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null
        setIsLoading(false)
        setStatus(null)
      }
    }
  }

  const sendMessage = () => {
    if ((!input.trim() && pendingImages.length === 0 && pendingDocumentIds.length === 0) || isLoading || uploadRef.current || restoring) return

    const userMessage: Message = {
      id: createId(),
      role: 'user',
      content: input.trim() || (pendingImages.length ? 'What is in this image?' : 'Summarize this document'),
      timestamp: new Date(),
      attachments: [...pendingImages],
      documents: knowledgeDocuments.filter(document => pendingDocumentIds.includes(document.id)).map(({ id, name }) => ({ id, name })),
    }

    setInput('')
    setPendingImages([])
    setPendingDocumentIds([])
    // Reset textarea height after sending
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto'
    }
    void respond(messages, userMessage)
  }

  /** Answers a user message again, replacing everything after it. */
  const resend = (index: number, content?: string) => {
    const original = messages[index]
    if (!original || isLoading || restoring) return
    void respond(messages.slice(0, index), content === undefined ? original : { ...original, content })
  }

  const actionsRef = useRef({ regenerate: () => {}, edit: (_id: string, _content: string) => {} })
  actionsRef.current = {
    regenerate: () => resend(messages.map(message => message.role).lastIndexOf('user')),
    edit: (id, content) => resend(messages.findIndex(message => message.id === id), content),
  }
  // Stable callbacks, so that old messages are not rendered again while streaming.
  const regenerate = useCallback(() => actionsRef.current.regenerate(), [])
  const editMessage = useCallback((id: string, content: string) => actionsRef.current.edit(id, content), [])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      sendMessage()
    }
  }

  const clearChat = () => {
    requestRef.current?.abort()
    requestRef.current = null
    uploadRef.current?.abort()
    setIsLoading(false)
    setStatus(null)
    setMessages([])
    setKnowledgeDocuments([])
    setPendingImages([])
    setPendingDocumentIds([])
    setRagNotice(null)
  }

  const toggleTheme = () => {
    const nextTheme = theme === 'light' ? 'dark' : 'light'
    setTheme(nextTheme)
    localStorage.setItem(CHAT_THEME_STORAGE_KEY, nextTheme)
  }

  const openFilePicker = () => {
    fileInputRef.current?.click()
  }

  const removeKnowledgeDocument = (documentId: string) => {
    setKnowledgeDocuments((currentDocuments) =>
      currentDocuments.filter((document) => document.id !== documentId)
    )
    setRagNotice(null)
    setPendingImages((currentImages) =>
      currentImages.filter((image) => image.id !== documentId)
    )
    setPendingDocumentIds(ids => ids.filter(id => id !== documentId))
  }

  const clearKnowledgeBase = () => {
    uploadRef.current?.abort()
    setKnowledgeDocuments([])
    setPendingImages([])
    setPendingDocumentIds([])
    setRagNotice('Knowledge base cleared')
  }

  const indexFiles = async (selectedFiles: File[]) => {
    if (!selectedFiles.length || uploadRef.current || isLoading) return

    const controller = new AbortController()
    uploadRef.current = controller
    const { signal } = controller
    setIsIndexingDocuments(true)
    const cancelled = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    let imageCount = pendingImages.length
    const errors: string[] = []
    try {
      for (const file of selectedFiles) {
        if (isImage(file) && imageCount >= MAX_VISION_IMAGES) {
          errors.push(`You can send up to ${MAX_VISION_IMAGES} images in one message`)
          continue
        }

        const progress = (status: string) => {
          clearTimeout(timer)
          timer = setTimeout(() => controller.abort(new Error(`${file.name} timed out. Please try again.`)), 120_000)
          setRagNotice(`${status} · ${file.name}`)
        }
        progress('Preparing')
        try {
          const attachment = await Promise.race([prepareAttachment(file, signal, progress, knowledgeDocuments), cancelled])
          signal.throwIfAborted()
          if ('dataUrl' in attachment) {
            imageCount++
            setPendingImages(current => [...current, attachment])
          } else {
            // The same file again is already indexed; only attach it.
            setKnowledgeDocuments(current => current.some(document => document.id === attachment.id) ? current : [...current, attachment])
            setPendingDocumentIds(ids => ids.includes(attachment.id) ? ids : [...ids, attachment.id])
          }
        } catch (error) {
          if (signal.aborted) {
            if (signal.reason instanceof Error && signal.reason.name !== 'AbortError') {
              setRagNotice(signal.reason.message)
            }
            return
          }
          errors.push(`${file.name}: ${error instanceof Error ? error.message : 'Could not read file'}`)
        }
      }
      setRagNotice(errors.length ? errors.join(' · ') : null)
    } finally {
      clearTimeout(timer)
      uploadRef.current = null
      setIsIndexingDocuments(false)
    }
  }

  const handleFileSelection = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = Array.from(event.target.files ?? [])
    event.target.value = ''
    await indexFiles(selectedFiles)
  }

  const hasDraggedFiles = (event: React.DragEvent<HTMLElement>) =>
    Array.from(event.dataTransfer.types).includes('Files')

  const handleDragEnter = (event: React.DragEvent<HTMLElement>) => {
    if (!hasDraggedFiles(event)) return

    event.preventDefault()
    dragDepthRef.current += 1
    setIsDraggingFiles(true)
  }

  const handleDragOver = (event: React.DragEvent<HTMLElement>) => {
    if (!hasDraggedFiles(event)) return

    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  const handleDragLeave = (event: React.DragEvent<HTMLElement>) => {
    if (!hasDraggedFiles(event)) return

    event.preventDefault()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)

    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false)
    }
  }

  const handleDrop = (event: React.DragEvent<HTMLElement>) => {
    if (!hasDraggedFiles(event)) return

    event.preventDefault()
    dragDepthRef.current = 0
    setIsDraggingFiles(false)

    if (!isIndexingDocuments && !isLoading) {
      void indexFiles(Array.from(event.dataTransfer.files))
    }
  }

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const clipboardFiles = Array.from(event.clipboardData.files ?? [])
    const pastedImageFiles = clipboardFiles.filter((file) => file.type.startsWith('image/'))

    if (pastedImageFiles.length > 0) {
      event.preventDefault()
      void indexFiles(pastedImageFiles)
      return
    }

    const clipboardText = event.clipboardData.getData('text/plain')
    if (clipboardText.startsWith('data:image/')) {
      event.preventDefault()
      const imageName = `pasted-image-${Date.now()}.png`
      fetch(clipboardText)
        .then((response) => response.blob())
        .then((blob) => indexFiles([new File([blob], imageName, { type: blob.type || 'image/png' })]))
        .catch((error) => {
          console.error('Failed to paste image from clipboard text:', error)
          setRagNotice('Could not read the pasted screenshot')
        })
    }
  }

  const getThemeStyles = () => {
    switch (theme) {
      case 'light':
        return {
          main: 'bg-white',
          container: 'bg-white',
          message: 'bg-white',
          input: 'bg-white'
        }
      default:
        return {
          main: 'bg-black',
          container: 'bg-black',
          message: 'bg-black',
          input: 'bg-black'
        }
    }
  }

  const themeStyles = getThemeStyles()

  return (
    <main
      className={`${theme} relative flex h-[100dvh] flex-col items-center ${themeStyles.main} ${theme === 'dark' ? 'text-white' : 'text-black'}`}
      style={viewportHeight ? { height: viewportHeight } : undefined}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDraggingFiles && (
        <div className="pointer-events-none absolute inset-2 z-50 flex items-center justify-center rounded-3xl border-2 border-dashed border-neutral-500 bg-white dark:bg-black">
          <p>Drop files to add them</p>
        </div>
      )}
      <div className={`w-full max-w-5xl h-full min-h-0 flex flex-col ${themeStyles.container}`}>
        {/* Header */}
        <div className="p-4 flex justify-between items-center flex-shrink-0">
          <div className="flex items-center gap-2 sm:gap-3">
            <div>
              <h1 className="text-lg font-semibold">Ismail_AI</h1>
            </div>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2">
            {/* Theme Toggle Button */}
            <button
              onClick={toggleTheme}
              className="px-3 py-2 rounded-full border border-neutral-400 text-sm"
              title="Change theme"
              aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            >
              {theme === 'light' ? 'Dark' : 'Light'}
            </button>
            
            {(messages.length > 0 || knowledgeDocuments.length > 0 || pendingImages.length > 0) && (
              <button
                onClick={clearChat}
                className="px-3 py-2 rounded-full border border-neutral-400 text-sm"
              >
                <span className="hidden sm:inline">Clear Chat</span>
                <span className="sm:hidden">Clear</span>
              </button>
            )}
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.csv,.json,image/*,application/pdf,text/*"
          multiple
          className="hidden"
          onChange={handleFileSelection}
        />

        {/* Messages Container */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div ref={scrollRef} onScroll={handleScroll} className={`flex-1 min-h-0 overflow-y-auto p-4 sm:px-8 ${themeStyles.message}`}>
            <div ref={contentRef} className={messages.length === 0 ? 'h-full' : 'space-y-6'}>
              {messages.length === 0 ? (
                <div className="h-full flex items-center justify-center px-4">
                  <h2 className="text-xl sm:text-3xl font-semibold text-center">How can I help you?</h2>
                </div>
              ) : (
                <>
                  {messages.map((message, index) => (
                    <ChatMessage
                      key={message.id}
                      message={message}
                      streaming={isLoading && index === messages.length - 1 && message.role === 'assistant'}
                      disabled={isLoading || restoring}
                      isLastReply={message.role === 'assistant' && index === messages.length - 1}
                      onRegenerate={regenerate}
                      onEdit={editMessage}
                    />
                  ))}
                  {isLoading && status && <LoadingDots label={status} />}
                </>
              )}
            </div>
          </div>
          {!atBottom && messages.length > 0 && (
            <button
              type="button"
              onClick={scrollToBottom}
              className="absolute bottom-2 left-1/2 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-neutral-300 bg-white text-black dark:border-neutral-700 dark:bg-black dark:text-white"
              aria-label="Scroll to bottom"
            >
              ↓
            </button>
          )}
        </div>

        {/* Input Area */}
        <div className={`p-3 sm:px-8 flex-shrink-0 pb-[max(0.75rem,env(safe-area-inset-bottom))] ${themeStyles.input}`}>
          <div className="overflow-hidden rounded-[26px] border border-neutral-300 bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-900">
            {(pendingDocumentIds.length > 0 || pendingImages.length > 0) && (
              <div className="flex items-center gap-2 overflow-x-auto border-b border-gray-200 px-3 py-2 dark:border-gray-600">
                <div className="flex min-w-0 flex-1 gap-2">
                  {[...knowledgeDocuments.filter(document => pendingDocumentIds.includes(document.id)), ...pendingImages].map((document) => (
                    <div
                      key={document.id}
                      className="flex max-w-[220px] flex-none items-center gap-2 rounded-xl border border-neutral-300 bg-white p-2 text-xs text-black dark:border-neutral-600 dark:bg-neutral-800 dark:text-white"
                    >
                      {'dataUrl' in document ? (
                        <img
                          src={document.dataUrl}
                          alt=""
                          className="h-20 w-20 flex-none rounded-md object-cover"
                        />
                      ) : (
                        <svg className="h-6 w-6 flex-none" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828L18 9.828a4 4 0 10-5.657-5.657L5.757 10.757a6 6 0 108.486 8.486L20.5 13" />
                        </svg>
                      )}
                      <span className="truncate">{document.name}</span>
                      <button
                        type="button"
                        onClick={() => removeKnowledgeDocument(document.id)}
                        className="flex h-6 w-6 flex-none items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-200 dark:hover:bg-neutral-700"
                        aria-label={`Remove ${document.name}`}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={clearKnowledgeBase}
                  className="flex-none text-xs text-neutral-500 underline"
                >
                  Clear all
                </button>
              </div>
            )}

            <div className="flex items-end gap-1.5 p-2 sm:gap-2 sm:p-2.5">
              <button
                type="button"
                onClick={openFilePicker}
                disabled={isIndexingDocuments || isLoading}
                className="flex h-10 w-10 flex-none items-center justify-center rounded-full text-black disabled:opacity-60 dark:text-white"
                title="Add photos and files"
                aria-label="Add photos and files"
              >
                {isIndexingDocuments ? (
                  <span aria-hidden="true">...</span>
                ) : (
                  <svg className="h-5 w-5 sm:h-6 sm:w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 5v14M5 12h14" />
                  </svg>
                )}
              </button>

              <textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value)
                  adjustTextareaHeight()
                }}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                placeholder="Message Ismail_AI"
                className="min-h-[40px] max-h-[200px] flex-1 resize-none overflow-y-auto bg-transparent px-1 py-2 text-base leading-6 text-black placeholder-neutral-500 focus:outline-none dark:text-white"
                rows={1}
              />

              <span className="hidden sm:block self-center text-xs text-neutral-500" title={`${MODEL_PROVIDER} · ${MODEL_NAME}`}>{MODEL_PROVIDER}</span>
              <button
                type="button"
                onClick={isLoading ? () => requestRef.current?.abort() : sendMessage}
                disabled={!isLoading && ((!input.trim() && pendingImages.length === 0 && pendingDocumentIds.length === 0) || isIndexingDocuments || restoring)}
                className="flex h-10 w-10 flex-none items-center justify-center rounded-full bg-black text-white disabled:opacity-30 dark:bg-white dark:text-black"
                aria-label={isLoading ? 'Stop generating' : 'Send message'}
              >
                {isLoading ? (
                  <span className="h-3 w-3 rounded-sm bg-current" />
                ) : (
                  <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.25} d="M12 19V5m0 0-5 5m5-5 5 5" />
                  </svg>
                )}
              </button>
            </div>
          </div>
          <div className="mt-1.5 flex min-h-[16px] items-center justify-center px-2 text-center text-[10px] sm:text-xs">
            {ragNotice ? (
              <p role="status" className="max-h-14 overflow-y-auto break-words text-neutral-600 dark:text-neutral-300" title={ragNotice}>{ragNotice}</p>
            ) : (
              <p className="text-neutral-500">AI can make mistakes.</p>
            )}
            {isIndexingDocuments && (
              <button
                type="button"
                className="ml-2 underline"
                onClick={() => {
                  uploadRef.current?.abort()
                  setRagNotice('Upload cancelled')
                }}
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      </div>
    </main>
  )
}
