import { useEffect, useRef, type RefObject } from 'react'
import type { ThreadMessageLike } from '@assistant-ui/react'

import { useConversationScrollMemory } from '../useConversationScrollMemory'
import { applyFocusMemory, COMPOSER_FOCUS_TARGET, readFocusMemory } from './focusMemory'
import type { FocusMemory } from './sessionViewRecord'
import { getSessionView, updateSessionView } from './sessionViewStore'

/** A focus change is saved once the caret has been still this long. */
export const FOCUS_SAVE_DELAY_MS = 150
/** How long a restore waits for its element to be shown (a lazy editor, a pane still opening). */
export const FOCUS_RESTORE_WAIT_MS = 1000

/** The cause a session's view is put back for; `show` is the window shown again (tray, unminimize). */
export type SessionViewRestoreCause = 'enter' | 'show'

function savedFocus(sessionId: string): FocusMemory {
  return getSessionView(sessionId)?.focus ?? { target: COMPOSER_FOCUS_TARGET }
}

/**
 * Put `sessionId`'s focus and caret back in `doc`, trying each frame until its element is shown
 * and holds text up to the caret, or `FOCUS_RESTORE_WAIT_MS` passes: then the caret is clamped, and
 * an element never shown gives way to the composer. `cancelled` stops it (the person acted).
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
    if (applyFocusMemory(doc, memory, { waitForText: waiting })) return
    if (waiting) {
      frame = requestAnimationFrame(attempt)
      return
    }
    if (memory.target !== COMPOSER_FOCUS_TARGET) applyFocusMemory(doc, { target: COMPOSER_FOCUS_TARGET })
  }
  attempt()
  return () => {
    stopped = true
    if (frame) cancelAnimationFrame(frame)
  }
}

/**
 * Contract: the one place a session's view is put back (F-43, P-6). Each time the thread comes to
 * the foreground — a switch back, a remount after it was unmounted or its session restarted, a
 * reopened window — the conversation's position is put back first (`useConversationScrollMemory`),
 * then, once it has settled, what had focus and its caret; a session with nothing remembered
 * focuses the composer. When the window is shown again (tray, unminimize) with nothing focused, the
 * focus comes back alone. Nothing is put back over the person: a press or key after the session
 * came to the front cancels the focus restore. While in the foreground, the focused element and
 * caret are saved as they change, and at once when the page is hidden or the session leaves. The
 * pane layout and terminal tabs are read from the same view by their owners as they render.
 */
export function useSessionViewRestore(options: {
  sessionId: string
  messages: readonly ThreadMessageLike[]
  isForegroundSession: boolean
  threadRootRef: RefObject<HTMLDivElement | null>
  lockToBottomRef: { current: boolean }
}): void {
  const { sessionId, isForegroundSession } = options
  const scrollSettled = useConversationScrollMemory(options)
  const actedRef = useRef(false)
  const restoredRef = useRef(false)

  // A foreground stay: watch for the person acting, save focus changes, restore on show.
  useEffect(() => {
    restoredRef.current = false
    actedRef.current = false
    if (!isForegroundSession) return
    const doc = document
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopShowRestore: (() => void) | null = null
    const save = (): void => {
      timer = undefined
      const memory = readFocusMemory(doc.activeElement)
      if (memory) updateSessionView(sessionId, 'focus', memory)
    }
    const schedule = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(save, FOCUS_SAVE_DELAY_MS)
    }
    const flush = (): void => {
      if (timer === undefined) return
      clearTimeout(timer)
      save()
    }
    const onAct = (): void => {
      actedRef.current = true
    }
    const onFocusIn = (): void => {
      // Only a remembered target counts; a press on a button keeps the last one.
      if (readFocusMemory(doc.activeElement)) schedule()
    }
    const onShow = (): void => {
      if (doc.visibilityState !== 'visible') return
      const active = doc.activeElement
      if (active && active !== doc.body) return
      stopShowRestore?.()
      actedRef.current = false
      stopShowRestore = restoreSessionFocus(sessionId, doc, () => actedRef.current)
    }
    const onVisibility = (): void => {
      if (doc.visibilityState === 'hidden') flush()
      else onShow()
    }
    doc.addEventListener('pointerdown', onAct, true)
    doc.addEventListener('keydown', onAct, true)
    doc.addEventListener('focusin', onFocusIn)
    doc.addEventListener('selectionchange', onFocusIn)
    doc.addEventListener('keyup', onFocusIn, true)
    doc.addEventListener('pointerup', onFocusIn, true)
    doc.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onShow)
    window.addEventListener('pagehide', flush)
    return () => {
      flush()
      stopShowRestore?.()
      doc.removeEventListener('pointerdown', onAct, true)
      doc.removeEventListener('keydown', onAct, true)
      doc.removeEventListener('focusin', onFocusIn)
      doc.removeEventListener('selectionchange', onFocusIn)
      doc.removeEventListener('keyup', onFocusIn, true)
      doc.removeEventListener('pointerup', onFocusIn, true)
      doc.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onShow)
      window.removeEventListener('pagehide', flush)
    }
  }, [isForegroundSession, sessionId])

  // Focus follows the scroll: once the position has settled, once per foreground stay.
  useEffect(() => {
    if (!isForegroundSession || !scrollSettled || restoredRef.current) return
    restoredRef.current = true
    if (actedRef.current) return
    return restoreSessionFocus(sessionId, document, () => actedRef.current)
  }, [isForegroundSession, scrollSettled, sessionId])
}
