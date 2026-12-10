import { useEffect, useRef, useState, type RefObject } from 'react'
import type { ThreadMessageLike } from '@assistant-ui/react'
import {
  findConversationViewport,
  isConversationViewportAtBottom,
  syncConversationLockFromViewport,
} from './conversationScrollLock'
import { keepConversationRowAt } from './conversationScrollRestore'
import { nextFrame } from './revealThreadMessage'
import type { ScrollKeeper } from './scrollKeeper'
import {
  SCROLL_RESTORE_MAX_MS,
  SCROLL_SAVE_DELAY_MS,
  anchorOffsetFor,
  anchorRow,
  conversationRestoreTarget,
  finishConversationRestore,
  writeConversationScroll,
  type ConversationPosition,
  type RowBox,
} from './scrollMemory'

/** Where one foreground stay of the thread is: putting the saved position back, or saving. */
type Phase = 'away' | 'restoring' | 'saving'

/**
 * Contract: each time the thread comes to the foreground (a switch back, a remount, a reopened
 * window), the session's saved row position is put back and kept while the conversation loads
 * (`keepConversationRowAt`), exact in a viewport as wide as the one it was saved in and as the same
 * fraction of the row in another (`anchorOffsetFor`); "at the bottom" needs nothing. Once keeping ends (the person acted, the
 * page pinned the bottom, or time ran out), or when a transcript that is in lacks the saved message
 * for `SCROLL_RESTORE_MAX_MS`, the position is saved `SCROLL_SAVE_DELAY_MS` after each scroll, on
 * leaving the foreground and when the page goes; so neither a snap to the bottom nor a half-loaded
 * position replaces the saved one. The boot's ready signal waits for the shown session's landing. (P-6)
 */
export function useConversationScrollMemory({
  sessionId,
  messages,
  isForegroundSession,
  threadRootRef,
  lockToBottomRef,
}: {
  sessionId: string
  messages: readonly ThreadMessageLike[]
  isForegroundSession: boolean
  threadRootRef: RefObject<HTMLDivElement | null>
  lockToBottomRef: { current: boolean }
}): void {
  const [phase, setPhase] = useState<Phase>('away')
  const messagesRef = useRef(messages)
  messagesRef.current = messages
  const keeperRef = useRef<ScrollKeeper | null>(null)

  // Each foreground entry starts from the saved position; leaving ends any keeping.
  useEffect(() => {
    if (!isForegroundSession) {
      keeperRef.current?.stop()
      setPhase('away')
      return
    }
    const restoring = conversationRestoreTarget(sessionId) !== null
    if (!restoring) finishConversationRestore()
    setPhase(restoring ? 'restoring' : 'saving')
  }, [isForegroundSession, sessionId])
  useEffect(() => () => keeperRef.current?.stop(), [])

  // The transcript is in but the saved message never shows up: leave the conversation as it is.
  const hasMessages = messages.length > 0
  useEffect(() => {
    if (phase !== 'restoring' || !hasMessages) return
    const timer = setTimeout(() => {
      if (keeperRef.current) return
      finishConversationRestore()
      setPhase('saving')
    }, SCROLL_RESTORE_MAX_MS)
    return () => clearTimeout(timer)
  }, [phase, hasMessages])

  useEffect(() => {
    if (phase !== 'restoring' || keeperRef.current) return
    const target = conversationRestoreTarget(sessionId)
    const root = threadRootRef.current
    if (!target || !root || !findConversationViewport(root)) return
    const index = messages.findIndex(message => message.id === target.messageId)
    if (index < 0) return
    keeperRef.current = keepConversationRowAt({
      root,
      index,
      offsetFor: row =>
        anchorOffsetFor(target, findConversationViewport(root)?.clientWidth ?? 0, row.getBoundingClientRect().height),
      lockToBottomRef,
      onLanded: () => finishConversationRestore(),
      onEnd: reason => {
        keeperRef.current = null
        // Ended by time: the lock follows where the conversation stands, as after a scroll.
        const viewport = findConversationViewport(root)
        if (reason === 'time' && viewport) syncConversationLockFromViewport(lockToBottomRef, viewport)
        finishConversationRestore()
        if (reason !== 'stopped') setPhase('saving')
      },
    })
  }, [phase, sessionId, messages, threadRootRef, lockToBottomRef])

  useEffect(() => {
    if (phase !== 'saving') return
    const root = threadRootRef.current
    if (!root) return
    // Read while the conversation is shown: once it leaves the foreground it is hidden and has no boxes.
    // The viewport is found afresh: the thread under the root can remount.
    const read = (): ConversationPosition | null => {
      const viewport = findConversationViewport(root)
      if (!viewport || viewport.clientHeight === 0) return null
      if (isConversationViewportAtBottom(viewport)) return { atBottom: true }
      const rows: RowBox[] = []
      for (const row of viewport.querySelectorAll<HTMLElement>('[data-message-index]')) {
        const box = row.getBoundingClientRect()
        rows.push({ index: Number(row.dataset.messageIndex), top: box.top, bottom: box.bottom })
      }
      const anchor = anchorRow(viewport.getBoundingClientRect().top, rows)
      const id = anchor ? messagesRef.current[anchor.index]?.id : undefined
      if (!anchor || typeof id !== 'string') return null
      return {
        messageId: id,
        offsetPx: anchor.offsetPx,
        rowHeightPx: anchor.heightPx,
        viewWidthPx: viewport.clientWidth,
      }
    }
    let latest: ConversationPosition | null = null
    let reading = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const save = () => {
      timer = undefined
      if (latest) writeConversationScroll({ sessionId, ...latest })
    }
    const onScroll = () => {
      if (!reading) {
        reading = true
        void nextFrame().then(() => {
          reading = false
          latest = read() ?? latest
        })
      }
      clearTimeout(timer)
      timer = setTimeout(save, SCROLL_SAVE_DELAY_MS)
    }
    const flush = () => {
      if (timer === undefined) return
      clearTimeout(timer)
      save()
    }
    // Coming to the foreground is a position too: the session shown is the one a reopen restores.
    onScroll()
    root.addEventListener('scroll', onScroll, { capture: true, passive: true })
    window.addEventListener('pagehide', flush)
    return () => {
      flush()
      root.removeEventListener('scroll', onScroll, { capture: true })
      window.removeEventListener('pagehide', flush)
    }
  }, [phase, sessionId, threadRootRef])
}
