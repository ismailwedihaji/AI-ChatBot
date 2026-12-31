import React from 'react'
import ReactMarkdown from 'react-markdown'

type Message = {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: Date
  attachments?: Array<{ id: string; name: string; dataUrl: string }>
  documents?: Array<{ id: string; name: string }>
}

export default function ChatMessage({ message }: { message: Message }) {
  const isUser = message.role === 'user'
  return (
    <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div className={isUser ? 'max-w-[85%] rounded-3xl bg-neutral-100 px-4 py-3 dark:bg-neutral-900' : 'min-w-0 w-full'}>
        {isUser ? (
          <div className="space-y-2">
            {!!message.attachments?.length && (
              <div className={`grid gap-2 ${message.attachments.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                {message.attachments.map(attachment => (
                  <img key={attachment.id} src={attachment.dataUrl} alt={attachment.name} className="max-h-72 w-full rounded-xl object-contain" />
                ))}
              </div>
            )}
            {message.documents?.map(document => (
              <div key={document.id} className="rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700">
                {document.name}
              </div>
            ))}
            <p className="whitespace-pre-wrap break-words leading-relaxed">{message.content}</p>
          </div>
        ) : (
          <div className="prose prose-sm max-w-none break-words dark:prose-invert sm:prose-base">
            <ReactMarkdown>{message.content}</ReactMarkdown>
          </div>
        )}
      </div>
    </div>
  )
}
