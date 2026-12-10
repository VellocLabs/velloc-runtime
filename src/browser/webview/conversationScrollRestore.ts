import { beginReveal } from './revealThreadMessage'
import { requestRowPin } from './rowPinRequests'
import { keepScroll, type ScrollKeepEnd, type ScrollKeeper } from './scrollKeeper'
import { findConversationViewport } from './conversationScrollLock'
import { scrollDeltaToAnchor } from './scrollMemory'

/**
 * Contract: in the thread under `root` (its conversation viewport found afresh each time, as the
 * thread can remount), keeps row `index`'s top `offsetFor(row)` below the viewport's top (negative:
 * above; asked again on each correction, as the row's height can change as it loads) while the conversation loads, with `keepScroll`'s lifetime. The row is pinned so the
 * virtualizer mounts it, and the stick-to-bottom lock is turned off at the start, so a load that
 * grows the conversation never pulls it to the bottom. Keeping yields (`yielded`) once the page pins
 * the lock again on purpose (a message sent, a question answered, the follow button), and ends when
 * a newer search or chapter reveal starts. (P-6)
 */
export function keepConversationRowAt(options: {
  root: HTMLElement
  index: number
  offsetFor: (row: HTMLElement) => number
  lockToBottomRef: { current: boolean }
  onLanded: (landed: boolean) => void
  onEnd: (reason: ScrollKeepEnd) => void
  isPersonInput?: (event: Event) => boolean
}): ScrollKeeper {
  const { root, index, offsetFor, lockToBottomRef } = options
  const superseded = beginReveal()
  requestRowPin(index, root)
  lockToBottomRef.current = false
  let keeper: ScrollKeeper | null = null
  const driftOf = (row: HTMLElement, viewport: HTMLElement) =>
    scrollDeltaToAnchor(row.getBoundingClientRect().top, viewport.getBoundingClientRect().top, offsetFor(row))
  keeper = keepScroll({
    scope: root,
    watched: () => {
      const viewport = findConversationViewport(root)
      return viewport ? [viewport, ...Array.from(viewport.children)] : []
    },
    shown: () => (findConversationViewport(root)?.clientHeight ?? 0) > 0,
    isPersonInput: options.isPersonInput,
    onLanded: options.onLanded,
    onEnd: options.onEnd,
    correct: () => {
      if (superseded()) {
        queueMicrotask(() => keeper?.stop())
        return null
      }
      if (lockToBottomRef.current) {
        queueMicrotask(() => keeper?.stop('yielded'))
        return null
      }
      const viewport = findConversationViewport(root)
      const row = viewport?.querySelector<HTMLElement>(`[data-message-index="${index}"]`)
      if (!viewport || !row) {
        requestRowPin(index, root)
        return null
      }
      const drift = driftOf(row, viewport)
      if (Math.abs(drift) >= 1) viewport.scrollTop += drift
      return driftOf(row, viewport)
    },
  })
  return keeper
}
