import React, { memo, useRef, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import Chart, { parseChart } from './Chart'
import { copyText } from '@/app/lib/chat-client'

function textOf(node: React.ReactNode): string {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOf).join('')
  return React.isValidElement<{ children?: React.ReactNode }>(node) ? textOf(node.props.children) : ''
}

function CodeBlock({ children }: { children?: React.ReactNode }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const code = React.Children.toArray(children)[0]
  const className = React.isValidElement<{ className?: string }>(code) ? code.props.className ?? '' : ''
  const language = className.match(/language-([\w+-]+)/)?.[1]
  const source = textOf(children).replace(/\n$/, '')
  const chart = language === 'chart' ? parseChart(source) : null
  if (chart) return <Chart data={chart} />

  return (
    <div className="not-prose my-3 overflow-hidden rounded-xl border border-neutral-300 dark:border-neutral-700">
      <div className="flex items-center justify-between border-b border-neutral-300 px-3 py-1 text-xs text-neutral-500 dark:border-neutral-700">
        <span>{language ?? 'code'}</span>
        <button
          type="button"
          className="tap-size py-1"
          onClick={() => void copyText(source).then(() => {
            setCopied(true)
            clearTimeout(timer.current)
            timer.current = setTimeout(() => setCopied(false), 1500)
          })}
        >
          {copied ? 'Copied' : 'Copy code'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 text-sm leading-6">{children}</pre>
    </div>
  )
}

const components: Components = {
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  a: ({ children, href }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
  // Loading a remote image could leak document text through its address.
  img: ({ alt }) => <span>{alt}</span>,
  table: ({ children }) => <div className="overflow-x-auto"><table>{children}</table></div>,
}

// Models often write LaTeX as \( \) and \[ \]. Code is left untouched.
function normalizeMath(text: string) {
  return text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).map((part, index) => index % 2
    ? part
    : part
      .replace(/\\\[([\s\S]*?)\\\]/g, (_, math) => `\n$$\n${math.trim()}\n$$\n`)
      .replace(/\\\(([\s\S]*?)\\\)/g, (_, math) => `$$${math.trim()}$$`)
  ).join('')
}

function Markdown({ content }: { content: string }) {
  return (
    <ReactMarkdown
      // A single $ is left alone so that prices are not read as formulas.
      remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: false }]]}
      rehypePlugins={[rehypeKatex, [rehypeHighlight, { plainText: ['chart'] }]]}
      components={components}
    >
      {normalizeMath(content)}
    </ReactMarkdown>
  )
}

export default memo(Markdown)
