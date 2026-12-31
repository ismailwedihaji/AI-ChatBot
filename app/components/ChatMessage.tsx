/* eslint-disable @next/next/no-img-element */
import React, { Suspense, lazy, memo, useState } from 'react'
import { copyText, type Message } from '@/app/lib/chat-client'

// Loaded with the first reply, so the math and highlighting libraries do not delay page load.
const Markdown = lazy(() => import('./Markdown'))

interface ChatMessageProps {
  message: Message
  streaming: boolean
  disabled: boolean
  isLastReply: boolean
  onRegenerate: () => void
  onEdit: (id: string, content: string) => void
}

const actionClass = 'tap-size py-1 pr-3 text-xs text-neutral-500 hover:text-black dark:hover:text-white disabled:opacity-40'

function ChatMessage({ message, streaming, disabled, isLastReply, onRegenerate, onEdit }: ChatMessageProps) {
  const isUser = message.role === 'user'
  const [copied, setCopied] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const copy = () => void copyText(message.content).then(() => {
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  })

  return (
    <article data-message-id={message.id} className={`group flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div className={`min-w-0 ${isUser && draft === null ? 'max-w-[85%] sm:max-w-[72%]' : 'w-full'}`}>
        {message.attachments && message.attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap justify-end gap-2">
            {message.attachments.map((attachment) => (
              <img key={attachment.id} src={attachment.dataUrl} alt={attachment.name} className="h-48 w-48 max-w-full rounded-2xl border border-neutral-200 object-cover dark:border-neutral-800" />
            ))}
          </div>
        )}
        {message.documents && message.documents.length > 0 && (
          <div className="mb-2 flex flex-wrap justify-end gap-2">
            {message.documents.map(document => <span key={document.id} className="max-w-full truncate rounded-xl border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700">{document.name}</span>)}
          </div>
        )}
        {draft !== null ? (
          <div className="rounded-3xl bg-neutral-100 p-3 dark:bg-neutral-900">
            <textarea
              aria-label="Edit message"
              autoFocus
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              rows={Math.min(10, draft.split('\n').length + 1)}
              className="max-h-[calc(var(--app-height,100dvh)*0.35)] w-full resize-none bg-transparent p-1 text-base outline-none"
            />
            <div className="flex justify-end gap-2 text-sm">
              <button type="button" onClick={() => setDraft(null)} className="tap-size rounded-full border border-neutral-300 px-4 py-2 dark:border-neutral-700">Cancel</button>
              <button
                type="button"
                disabled={disabled || (!draft.trim() && !message.attachments && !message.documents)}
                onClick={() => {
                  onEdit(message.id, draft.trim())
                  setDraft(null)
                }}
                className="tap-size rounded-full bg-black px-4 py-2 text-white disabled:opacity-40 dark:bg-white dark:text-black"
              >Send</button>
            </div>
          </div>
        ) : isUser ? (
          message.content && (
            <div className="whitespace-pre-wrap break-words rounded-3xl bg-neutral-100 px-5 py-3 text-base leading-7 text-neutral-900 dark:bg-neutral-900 dark:text-white">
              {message.content}
            </div>
          )
        ) : (
          <div className={`prose prose-neutral max-w-none break-words leading-7 dark:prose-invert ${message.isError ? 'text-neutral-600 dark:text-neutral-400' : ''}`}>
            <Suspense fallback={<p className="whitespace-pre-wrap">{message.content}</p>}>
              <Markdown content={message.content} />
            </Suspense>
          </div>
        )}
        {!streaming && draft === null && (
          <div className={`mt-1 flex ${isUser ? 'justify-end [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-within:opacity-100' : ''}`}>
            {message.content && !message.isError && <button type="button" onClick={copy} className={actionClass}>{copied ? 'Copied' : 'Copy'}</button>}
            {isUser && <button type="button" onClick={() => setDraft(message.content)} disabled={disabled} className={actionClass}>Edit</button>}
            {!isUser && isLastReply && <button type="button" onClick={onRegenerate} disabled={disabled} className={actionClass}>Regenerate</button>}
          </div>
        )}
      </div>
    </article>
  )
}

export default memo(ChatMessage)
