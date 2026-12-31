// Reveals received text gradually, so a fast reply can still be seen being written.

const TICK = 32
const MIN_CHARACTERS_PER_SECOND = 60
const MAX_CHARACTERS_PER_SECOND = 1200
/** A backlog is worked off in about this long, so long replies speed up. */
const CATCH_UP_SECONDS = 1.2

/** How much of `text` to show next, ending at a word boundary where possible. */
export function revealLength(text: string, shown: number, elapsed: number) {
  const rate = Math.min(MAX_CHARACTERS_PER_SECOND, Math.max(MIN_CHARACTERS_PER_SECOND, (text.length - shown) / CATCH_UP_SECONDS))
  let end = Math.min(text.length, shown + Math.max(1, Math.round(rate * elapsed / 1000)))
  const space = text.slice(end - 1, end + 12).search(/\s/)
  if (space >= 0) end += space
  // Never cut an emoji in half.
  const code = text.charCodeAt(end - 1)
  return code >= 0xd800 && code <= 0xdbff ? end + 1 : end
}

interface TypewriterOptions {
  onText: (text: string) => void
  /** Stops pending updates. Text that was not shown yet is dropped. */
  signal: AbortSignal
  /** Show text as it arrives, for readers who prefer reduced motion. */
  instant?: boolean
}

export function createTypewriter({ onText, signal, instant }: TypewriterOptions) {
  let text = ''
  let shown = 0
  let last = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let done: (() => void) | undefined

  const show = (length: number) => {
    shown = length
    onText(text.slice(0, shown))
  }
  const halt = () => {
    clearTimeout(timer)
    timer = undefined
    done?.()
  }
  const tick = () => {
    timer = undefined
    if (signal.aborted) return
    const now = Date.now()
    // Timers are slowed in background tabs; the elapsed time makes up for it.
    show(instant ? text.length : revealLength(text, shown, Math.min(1000, now - last)))
    last = now
    if (shown < text.length) timer = setTimeout(tick, TICK)
    else done?.()
  }
  signal.addEventListener('abort', halt, { once: true })

  return {
    push(delta: string) {
      text += delta
      if (timer !== undefined || signal.aborted) return
      last = Date.now() - TICK
      timer = setTimeout(tick, 0)
    },
    /** Resolves when everything has been shown, or typing was stopped. */
    finish() {
      return new Promise<void>(resolve => {
        if (signal.aborted || shown >= text.length) resolve()
        else done = resolve
      })
    },
    /** Shows the rest at once, e.g. before reporting an error. */
    flush() {
      if (!signal.aborted && shown < text.length) show(text.length)
      halt()
    },
  }
}
