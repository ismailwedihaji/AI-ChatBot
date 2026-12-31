import React from 'react'

export type Suggestion = 'ask' | 'document' | 'image' | 'code'

const SUGGESTIONS: [Suggestion, string][] = [
  ['ask', 'Ask anything'],
  ['document', 'Analyze a document'],
  ['image', 'Understand an image'],
  ['code', 'Help me write code'],
]

export default function Welcome({ disabled, onSelect }: { disabled: boolean; onSelect: (suggestion: Suggestion) => void }) {
  return (
    // min-h-full keeps everything reachable when the mobile keyboard is open.
    <div className="flex min-h-full flex-col items-center justify-center gap-2 text-center sm:gap-3">
      <span aria-hidden="true" className="welcome-extra float text-4xl sm:text-5xl">💬</span>
      <h2 className="text-2xl font-semibold sm:text-3xl">Hello! How can I help you today?</h2>
      <p className="welcome-extra text-sm text-neutral-500 sm:text-base">Ask me anything, upload a document, or share an image.</p>
      <div className="mt-1 grid sm:mt-2 w-full max-w-md grid-cols-2 gap-2">
        {SUGGESTIONS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            disabled={disabled}
            onClick={() => onSelect(id)}
            className="tap-size rounded-2xl border border-neutral-300 px-3 py-3 text-sm transition hover:-translate-y-0.5 hover:border-black hover:bg-neutral-100 active:translate-y-0 disabled:opacity-60 motion-reduce:transform-none motion-reduce:transition-none dark:border-neutral-700 dark:hover:border-white dark:hover:bg-neutral-900"
          >
            {label}
          </button>
        ))}
      </div>
      <p className="mt-1 text-xs text-neutral-500 sm:mt-3">Created by Ismail Mohammed</p>
    </div>
  )
}
