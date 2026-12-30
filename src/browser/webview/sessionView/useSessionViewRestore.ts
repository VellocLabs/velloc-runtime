import { useEffect, type RefObject } from 'react'
import type { ThreadMessageLike } from '@assistant-ui/react'

import { useConversationScrollMemory } from '../useConversationScrollMemory'
import { applyFocusMemory, COMPOSER_FOCUS_TARGET, readFocusMemory } from './focusMemory'
import type { FocusMemory } from './sessionViewRecord'
import { getSessionView, updateSessionView } from './sessionViewStore'

/** A focus change is saved once the caret has been still this long. */
export const FOCUS_SAVE_DELAY_MS = 150
/** How long a restore waits for its element to be shown (a lazy editor, a pane still opening). */
export const FOCUS_RESTORE_WAIT_MS = 1000

function savedFocus(sessionId: string): FocusMemory {
  return getSessionView(sessionId)?.focus ?? { target: COMPOSER_FOCUS_TARGET }
}

const OPEN_PANEL = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'

/** Whether a panel, menu or dialog the person opened is on screen: focus that leaves it closes it. */
function hasOpenPanel(doc: Document): boolean {
  return [...doc.querySelectorAll('[data-state="open"]')]
    .some(element => element.matches(OPEN_PANEL) && element.getClientRects().length > 0)
}

/**
 * Put `sessionId`'s focus and caret back in `doc`, trying each frame until its element is shown
 * and holds text up to the caret, or `FOCUS_RESTORE_WAIT_MS` passes: then the caret is clamped, and
 * an element never shown gives way to the composer. An open panel keeps the focus: it is waited
 * for, and still open at the end, nothing is put back. `cancelled` stops it (the person acted).
 * Returns a stop function.
 */
export function restoreSessionFocus(
  sessionId: string,
  doc: Document,
  cancelled: () => boolean,
  waitMs = FOCUS_RESTORE_WAIT_MS,
): () => void {
  const memory = savedFocus(sessionId)
  const until = performance.now() + waitMs
  let frame = 0
  let stopped = false
  const attempt = (): void => {
    frame = 0
    if (stopped || cancelled()) return
    const waiting = performance.now() < until
    const covered = hasOpenPanel(doc)
    if (!covered && applyFocusMemory(doc, memory, { waitForText: waiting })) return
    if (waiting) {
      frame = requestAnimationFrame(attempt)
      return
    }
    if (!covered && memory.target !== COMPOSER_FOCUS_TARGET) applyFocusMemory(doc, { target: COMPOSER_FOCUS_TARGET })
  }
  attempt()
  return () => {
    stopped = true
    if (frame) cancelAnimationFrame(frame)
  }
}

/** A touch screen raises its keyboard on focus, so focus is not put back there. */
function isTouchScreen(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
}

/**
 * Contract: the one place a session's view is put back (F-43, P-6). Each time the thread comes to
 * the foreground — a switch back, a remount after it was unmounted or its session restarted, a
 * reopened window — the conversation's position is put back (`useConversationScrollMemory`) and,
 * at once, what had focus with its caret (focus never scrolls); a session with nothing remembered
 * focuses the composer. When the page is shown again (tray, unminimize) with nothing focused, the
 * focus comes back alone. Nothing is put back over the person: a press or key after the session
 * came to the front stops a restore still waiting for its element, and a panel they opened before
 * it came (a client whose session arrives late) keeps the focus. A touch screen gets no focus put
 * back. While in the foreground, the focused element and caret are saved as they change, and
 * at once when the page is hidden or the session leaves. The pane layout and terminal tabs are
 * read from the same view by their owners as they render.
 */
export function useSessionViewRestore(options: {
  sessionId: string
  messages: readonly ThreadMessageLike[]
  isForegroundSession: boolean
  threadRootRef: RefObject<HTMLDivElement | null>
  lockToBottomRef: { current: boolean }
}): void {
  const { sessionId, isForegroundSession } = options
  useConversationScrollMemory(options)

  useEffect(() => {
    if (!isForegroundSession) return
    const doc = document
    let acted = false
    let timer: ReturnType<typeof setTimeout> | undefined
    // The focus as it was when last read: saved later, even once it has moved away.
    let latest: FocusMemory | null = null
    let stopRestore: (() => void) | null = null
    const restore = (): void => {
      stopRestore?.()
      acted = false
      stopRestore = isTouchScreen() ? null : restoreSessionFocus(sessionId, doc, () => acted)
    }
    const save = (): void => {
      timer = undefined
      if (latest) updateSessionView(sessionId, 'focus', latest)
    }
    const flush = (): void => {
      if (timer === undefined) return
      clearTimeout(timer)
      save()
    }
    const onAct = (): void => {
      acted = true
    }
    const onFocusChange = (): void => {
      // Only a remembered target counts; a press on a button keeps the last one.
      const memory = readFocusMemory(doc.activeElement)
      if (!memory) return
      latest = memory
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(save, FOCUS_SAVE_DELAY_MS)
    }
    const onVisibility = (): void => {
      if (doc.visibilityState === 'hidden') {
        flush()
        return
      }
      const active = doc.activeElement
      if (!active || active === doc.body) restore()
    }
    doc.addEventListener('pointerdown', onAct, true)
    doc.addEventListener('keydown', onAct, true)
    doc.addEventListener('focusin', onFocusChange)
    doc.addEventListener('selectionchange', onFocusChange)
    doc.addEventListener('keyup', onFocusChange, true)
    doc.addEventListener('pointerup', onFocusChange, true)
    doc.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', flush)
    restore()
    return () => {
      flush()
      stopRestore?.()
      doc.removeEventListener('pointerdown', onAct, true)
      doc.removeEventListener('keydown', onAct, true)
      doc.removeEventListener('focusin', onFocusChange)
      doc.removeEventListener('selectionchange', onFocusChange)
      doc.removeEventListener('keyup', onFocusChange, true)
      doc.removeEventListener('pointerup', onFocusChange, true)
      doc.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', flush)
    }
  }, [isForegroundSession, sessionId])
}
