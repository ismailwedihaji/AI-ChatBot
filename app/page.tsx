'use client'

import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react'
import ChatMessage from '@/app/components/ChatMessage'
import LoadingDots from '@/app/components/LoadingDots'
import Welcome, { type Suggestion } from '@/app/components/Welcome'
import { isImage, MAX_VISION_IMAGES, prepareAttachment, type ImageAttachment } from '@/app/lib/attachments'
import { createId, planReply, postChat, readReply, takeNotes, withRateLimit, type Message } from '@/app/lib/chat-client'
import type { KnowledgeDocument } from '@/app/lib/rag'
import { removeStoredConversations } from '@/app/lib/chat-storage'
import { createTypewriter } from '@/app/lib/typewriter'
import { watchViewport } from '@/app/lib/viewport'

type Theme = 'light' | 'dark'

const CHAT_THEME_STORAGE_KEY = 'chatTheme'
const MODEL_PROVIDER = process.env.NEXT_PUBLIC_MODEL_PROVIDER || 'Groq AI'
const DOCUMENT_FILES = '.pdf,.txt,.md,.csv,.json,application/pdf,text/*'
const IMAGE_FILES = '.png,.jpg,.jpeg,.webp,image/*'
const ACCEPTED_FILES = `${DOCUMENT_FILES},${IMAGE_FILES}`

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

const isAtBottom = (element: HTMLElement) => element.scrollHeight - element.scrollTop - element.clientHeight < 40

export default function Home() {
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [theme, setTheme] = useState<Theme>('light')
  const [knowledgeDocuments, setKnowledgeDocuments] = useState<KnowledgeDocument[]>([])
  const [pendingImages, setPendingImages] = useState<ImageAttachment[]>([])
  const [pendingDocumentIds, setPendingDocumentIds] = useState<string[]>([])
  const [isIndexingDocuments, setIsIndexingDocuments] = useState(false)
  const [isDraggingFiles, setIsDraggingFiles] = useState(false)
  const [ragNotice, setRagNotice] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [atBottom, setAtBottom] = useState(true)
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const spacerRef = useRef<HTMLDivElement>(null)
  // The reply is only followed after the reader goes to the bottom themselves.
  const followRef = useRef(false)
  const userScrollRef = useRef(false)
  const lastTopRef = useRef(0)
  const touchRef = useRef(0)
  const anchorRef = useRef<string>()
  const pendingScrollRef = useRef(false)
  // Last size of the conversation area, to notice when the keyboard resizes it.
  const sizeRef = useRef({ client: 0, scroll: 0 })
  const mainRef = useRef<HTMLElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const uploadRef = useRef<AbortController | null>(null)
  const requestRef = useRef<AbortController | null>(null)
  const dragDepthRef = useRef(0)

  useEffect(() => () => { uploadRef.current?.abort(); requestRef.current?.abort() }, [])

  // Auto-resize textarea based on content
  const adjustTextareaHeight = useCallback(() => {
    const textarea = textareaRef.current
    const row = textarea?.parentElement
    if (!textarea || !row) return
    const caretAtEnd = textarea.selectionEnd === textarea.value.length
    const scrolled = textarea.scrollTop
    // Holding the row's height stops the conversation from jumping while measuring.
    row.style.minHeight = `${row.offsetHeight}px`
    textarea.style.height = 'auto'
    textarea.style.height = `${textarea.scrollHeight}px`
    row.style.minHeight = ''
    textarea.scrollTop = caretAtEnd ? textarea.scrollHeight : scrolled
  }, [])

  // A new width, such as after rotating, wraps the draft differently.
  useEffect(() => watchViewport(mainRef.current!, adjustTextareaHeight), [adjustTextareaHeight])

  // Matches the page behind the app, so the keyboard animation shows no white flash.
  useEffect(() => {
    document.body.style.backgroundColor = theme === 'dark' ? '#000' : '#fff'
  }, [theme])

  // A refresh starts a new chat. Delete anything older versions saved.
  useEffect(() => {
    removeStoredConversations()
    const savedTheme = localStorage.getItem(CHAT_THEME_STORAGE_KEY)
    if (savedTheme === 'light' || savedTheme === 'dark') setTheme(savedTheme)
  }, [])

  useLayoutEffect(adjustTextareaHeight, [input, adjustTextareaHeight])

  /**
   * Reserves room below the latest question so it can sit at the top of the
   * view, and returns the scroll position that puts it there.
   */
  const layoutTurn = useCallback(() => {
    const element = scrollRef.current
    const spacer = spacerRef.current
    if (!element || !spacer) return
    const question = anchorRef.current && element.querySelector(`[data-message-id="${anchorRef.current}"]`)
    if (!question) {
      spacer.style.height = '0px'
      return
    }
    const origin = element.getBoundingClientRect().top - element.scrollTop
    const box = question.getBoundingClientRect()
    // A very long question is scrolled far enough to show the start of the reply.
    const target = Math.max(0, box.top - origin - 16, box.bottom - origin - element.clientHeight * 0.4)
    const used = spacer.getBoundingClientRect().top - origin
    spacer.style.height = `${Math.max(0, target + element.clientHeight - used - 16)}px`
    return target
  }, [])

  const scrollToBottom = useCallback(() => {
    followRef.current = true
    setAtBottom(true)
    const element = scrollRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [])

  useEffect(() => {
    const element = scrollRef.current
    const content = contentRef.current
    if (!element || !content) return
    const observer = new ResizeObserver(() => {
      const last = sizeRef.current
      const resized = last.client > 0 && element.clientHeight !== last.client
      // Someone reading the end of a chat keeps seeing it when the keyboard opens.
      const keepEnd = resized && last.scroll - element.scrollTop - last.client < 40 && element.querySelector('article')
      layoutTurn()
      if (followRef.current || keepEnd) element.scrollTop = element.scrollHeight
      const editor = document.activeElement
      if (resized && editor instanceof HTMLTextAreaElement && element.contains(editor)) editor.scrollIntoView({ block: 'nearest' })
      sizeRef.current = { client: element.clientHeight, scroll: element.scrollHeight }
      setAtBottom(isAtBottom(element))
    })
    observer.observe(element)
    observer.observe(content)
    return () => observer.disconnect()
  }, [layoutTurn])

  // After sending, bring the question to the top once it has been rendered.
  useLayoutEffect(() => {
    const top = layoutTurn()
    if (!pendingScrollRef.current || top === undefined) return
    pendingScrollRef.current = false
    scrollRef.current?.scrollTo({ top, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  }, [messages, layoutTurn])

  const handleScroll = () => {
    const element = scrollRef.current
    if (!element) return
    const bottom = isAtBottom(element)
    const top = element.scrollTop
    // New text can land between the reader's scroll and this event, so resuming allows more slack.
    const nearBottom = element.scrollHeight - top - element.clientHeight < 160
    if (!bottom && top < lastTopRef.current) followRef.current = false
    else if (nearBottom && userScrollRef.current && top > lastTopRef.current) followRef.current = true
    lastTopRef.current = top
    setAtBottom(bottom || followRef.current)
  }

  // Scrolling up stops following at once, before the next piece of text arrives.
  const scrollHandlers = {
    onScroll: handleScroll,
    onWheel: (event: React.WheelEvent) => {
      userScrollRef.current = true
      if (event.deltaY < 0) followRef.current = false
    },
    onTouchStart: (event: React.TouchEvent) => {
      userScrollRef.current = true
      touchRef.current = event.touches[0].clientY
    },
    onTouchMove: (event: React.TouchEvent) => {
      if (event.touches[0].clientY > touchRef.current + 2) followRef.current = false
    },
    onPointerDown: () => { userScrollRef.current = true },
    onKeyDown: () => { userScrollRef.current = true },
  }

  const respond = async (history: Message[], userMessage: Message) => {
    const controller = new AbortController()
    const { signal } = controller
    requestRef.current = controller
    const assistantId = createId()
    const typewriter = createTypewriter({
      signal,
      instant: prefersReducedMotion(),
      onText: content => {
        // A cleared chat must stay empty.
        if (requestRef.current !== controller) return
        setStatus(null)
        const reply: Message = { id: assistantId, role: 'assistant', content, timestamp: new Date() }
        setMessages(previous => previous.some(message => message.id === assistantId)
          ? previous.map(message => message.id === assistantId ? { ...message, content } : message)
          : [...previous, reply])
      },
    })

    followRef.current = false
    userScrollRef.current = false
    anchorRef.current = userMessage.id
    pendingScrollRef.current = true
    // The composer shrinks on send; that must not override the scroll to the question.
    sizeRef.current.client = 0
    setMessages([...history, userMessage])
    setIsLoading(true)
    setStatus('Thinking…')
    setRagNotice(null)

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
      const { truncated } = await readReply(response, typewriter.push)
      await typewriter.finish()
      if (requestRef.current !== controller || signal.aborted) return
      if (truncated) notes.push('The answer reached the length limit. Write "continue" for the rest.')
      setRagNotice(notes.filter(Boolean).join(' ') || null)
    } catch (error) {
      // Stopping keeps what has been shown.
      if (signal.aborted || requestRef.current !== controller) return
      typewriter.flush()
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
    if ((!input.trim() && pendingImages.length === 0 && pendingDocumentIds.length === 0) || isLoading || uploadRef.current) return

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
    void respond(messages, userMessage)
  }

  /** Answers a user message again, replacing everything after it. */
  const resend = (index: number, content?: string) => {
    const original = messages[index]
    if (!original || isLoading) return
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
    // Touch keyboards have no Shift+Enter, so Return adds a line and the arrow sends.
    if (window.matchMedia('(hover: none) and (pointer: coarse)').matches) return
    // Safari reports the Enter that ends IME composition only through keyCode 229.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault()
      sendMessage()
    }
  }

  const clearChat = () => {
    requestRef.current?.abort()
    requestRef.current = null
    uploadRef.current?.abort()
    anchorRef.current = undefined
    followRef.current = false
    setAtBottom(true)
    setInput('')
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

  const openFilePicker = (accept = ACCEPTED_FILES) => {
    const picker = fileInputRef.current
    if (!picker) return
    picker.accept = accept
    picker.click()
  }

  const selectSuggestion = (suggestion: Suggestion) => {
    if (suggestion === 'document') return openFilePicker(DOCUMENT_FILES)
    if (suggestion === 'image') return openFilePicker(IMAGE_FILES)
    if (suggestion === 'code') setInput(current => current || 'Help me write code: ')
    textareaRef.current?.focus()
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
          // A cancelled or cleared upload must not report anything afterwards.
          if (signal.aborted) return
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
      ref={mainRef}
      className={`${theme} fixed inset-x-0 top-[var(--app-top,0px)] flex h-[var(--app-height,100dvh)] flex-col items-center pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] ${themeStyles.main} ${theme === 'dark' ? 'text-white' : 'text-black'}`}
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
        <div className="app-header px-4 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:pb-4 md:pt-[max(1rem,env(safe-area-inset-top))] flex justify-between items-center flex-shrink-0">
          <div className="flex items-center gap-2 sm:gap-3">
            <div>
              <h1 className="text-lg font-semibold">Ismail_AI</h1>
            </div>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2">
            {/* Theme Toggle Button */}
            <button
              onClick={toggleTheme}
              className="tap-size px-3 py-2 rounded-full border border-neutral-400 text-sm"
              title="Change theme"
              aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            >
              {theme === 'light' ? 'Dark' : 'Light'}
            </button>
            
            {(messages.length > 0 || knowledgeDocuments.length > 0 || pendingImages.length > 0) && (
              <button
                onClick={clearChat}
                aria-label="Clear Chat"
                className="tap-size px-3 py-2 rounded-full border border-neutral-400 text-sm"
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
          accept={ACCEPTED_FILES}
          multiple
          className="hidden"
          onChange={handleFileSelection}
        />

        {/* Messages Container */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={scrollRef}
            {...scrollHandlers}
            className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain p-4 sm:px-8 [overflow-anchor:none] ${themeStyles.message}`}
          >
            <div ref={contentRef} className={messages.length === 0 ? 'h-full' : 'space-y-4 sm:space-y-6'}>
              {messages.length === 0 ? (
                <Welcome disabled={isIndexingDocuments} onSelect={selectSuggestion} />
              ) : (
                <>
                  {messages.map((message, index) => (
                    <ChatMessage
                      key={message.id}
                      message={message}
                      streaming={isLoading && index === messages.length - 1 && message.role === 'assistant'}
                      disabled={isLoading}
                      isLastReply={message.role === 'assistant' && index === messages.length - 1}
                      onRegenerate={regenerate}
                      onEdit={editMessage}
                    />
                  ))}
                  {isLoading && status && <LoadingDots label={status} />}
                </>
              )}
            </div>
            <div ref={spacerRef} aria-hidden="true" />
          </div>
          {!atBottom && messages.length > 0 && (
            <button
              type="button"
              onClick={scrollToBottom}
              className="hit-target absolute bottom-2 left-1/2 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-neutral-300 bg-white text-black dark:border-neutral-700 dark:bg-black dark:text-white"
              aria-label="Scroll to bottom"
            >
              ↓
            </button>
          )}
        </div>

        {/* Input Area */}
        <div className={`composer p-3 sm:px-8 flex-shrink-0 pb-[max(0.75rem,env(safe-area-inset-bottom))] ${themeStyles.input}`}>
          <div className="overflow-hidden rounded-[26px] border border-neutral-300 bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-900">
            {(pendingDocumentIds.length > 0 || pendingImages.length > 0) && (
              <div className="flex items-center gap-2 border-b border-gray-200 px-3 py-2 dark:border-gray-600">
                <div className="flex min-w-0 flex-1 gap-2 overflow-x-auto">
                  {[...knowledgeDocuments.filter(document => pendingDocumentIds.includes(document.id)), ...pendingImages].map((document) => (
                    <div
                      key={document.id}
                      className="flex max-w-[220px] flex-none items-center gap-2 rounded-xl border border-neutral-300 bg-white p-2 text-xs text-black dark:border-neutral-600 dark:bg-neutral-800 dark:text-white"
                    >
                      {'dataUrl' in document ? (
                        <img
                          src={document.dataUrl}
                          alt=""
                          className="preview-image h-16 w-16 flex-none rounded-md object-cover sm:h-20 sm:w-20"
                        />
                      ) : (
                        <svg className="h-6 w-6 flex-none" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828L18 9.828a4 4 0 10-5.657-5.657L5.757 10.757a6 6 0 108.486 8.486L20.5 13" />
                        </svg>
                      )}
                      <span className="min-w-0 truncate">{document.name}</span>
                      <button
                        type="button"
                        // Keeps the keyboard open while removing a file.
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => removeKnowledgeDocument(document.id)}
                        className="hit-target relative flex h-6 w-6 flex-none items-center justify-center rounded-full text-neutral-500 hover:bg-neutral-200 dark:hover:bg-neutral-700"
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
                  className="tap-size flex-none text-xs text-neutral-500 underline"
                >
                  Clear all
                </button>
              </div>
            )}

            <div className="flex items-end gap-1.5 p-2 sm:gap-2 sm:p-2.5">
              <button
                type="button"
                onClick={() => openFilePicker()}
                disabled={isIndexingDocuments || isLoading}
                className="hit-target relative flex h-10 w-10 flex-none items-center justify-center rounded-full text-black disabled:opacity-60 dark:text-white"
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
                onChange={(e) => setInput(e.target.value)}
                aria-label="Message Ismail_AI"
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                placeholder="Message Ismail_AI"
                className="composer-input min-h-[40px] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-1 py-2 text-base leading-6 text-black placeholder-neutral-500 focus:outline-none dark:text-white"
                rows={1}
              />

              <span className="hidden sm:block self-center text-xs text-neutral-500">{MODEL_PROVIDER}</span>
              <button
                type="button"
                onClick={isLoading ? () => requestRef.current?.abort() : sendMessage}
                disabled={!isLoading && ((!input.trim() && pendingImages.length === 0 && pendingDocumentIds.length === 0) || isIndexingDocuments)}
                className="hit-target relative flex h-10 w-10 flex-none items-center justify-center rounded-full bg-black text-white disabled:opacity-30 dark:bg-white dark:text-black"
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
              <p className="disclaimer text-neutral-500">AI can make mistakes.</p>
            )}
            {isIndexingDocuments && (
              <button
                type="button"
                className="tap-size ml-2 underline"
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
