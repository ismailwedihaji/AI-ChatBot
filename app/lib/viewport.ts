// Keeps the app inside the part of the screen that the keyboard leaves visible.

/** Below this visible height, a touch screen gets a more compact layout. */
const SHORT_HEIGHT = 500
/** More than browser toolbars take, less than any docked keyboard. */
const KEYBOARD_HEIGHT = 150

/**
 * Writes the visible area to CSS variables on the element, without rendering
 * React again. Returns a function that removes every listener.
 */
export function watchViewport(element: HTMLElement, onResize?: () => void) {
  const viewport = window.visualViewport
  let frame = 0
  let width = 0
  let tallest = 0

  const update = () => {
    frame = 0
    // While pinch-zoomed the visible area is small on purpose, so the layout is left alone.
    if (viewport && viewport.scale > 1.01) return
    const height = viewport?.height ?? window.innerHeight
    const top = viewport?.offsetTop ?? 0
    const nextWidth = window.innerWidth
    if (nextWidth !== width) {
      width = nextWidth
      tallest = 0
      onResize?.()
    }
    tallest = Math.max(tallest, height, window.innerHeight)
    const editing = document.activeElement?.tagName === 'TEXTAREA'
    const keyboard = editing && tallest - height > KEYBOARD_HEIGHT
    element.style.setProperty('--app-height', `${height}px`)
    element.style.setProperty('--app-top', `${top}px`)
    element.toggleAttribute('data-keyboard', keyboard)
    element.toggleAttribute('data-short', height < SHORT_HEIGHT)
    // iOS can stay scrolled after the keyboard closes, leaving a gap below the app.
    if (!editing && window.scrollY) window.scrollTo(0, 0)
  }
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update)
  }

  const listeners: [EventTarget | null | undefined, string][] = [
    [viewport, 'resize'],
    [viewport, 'scroll'],
    [window, 'resize'],
    [window, 'orientationchange'],
    [document, 'focusin'],
    [document, 'focusout'],
  ]
  for (const [target, type] of listeners) target?.addEventListener(type, schedule)
  update()

  return () => {
    cancelAnimationFrame(frame)
    for (const [target, type] of listeners) target?.removeEventListener(type, schedule)
  }
}
