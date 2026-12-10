import { useEffect, type RefObject } from 'react'
import { keepScroll, type ScrollKeeper } from './scrollKeeper'
import {
  SCROLL_SAVE_DELAY_MS,
  finishSidebarRestore,
  markSidebarRestoreTaken,
  sidebarRestoreTarget,
  writeSidebarScroll,
} from './scrollMemory'

/**
 * Contract: while `enabled`, the docked sidebar list's `scrollTop` is saved as each scroll ends, once
 * it has been still for `SCROLL_SAVE_DELAY_MS` where scrolls report no end, and when the page is
 * hidden or leaves; a window closed right after a scroll keeps it. A saved position is put back once and kept
 * while the list fills (`keepScroll`); the ready signal waits for it to land, and saving starts once
 * keeping has ended, so a list still filling never saves a clamped position. A list with no height
 * yet (a page not sized, the sidebar hidden) waits for one before anything is put back. (P-6)
 */
export function useSidebarScrollMemory(
  listRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  isPersonInput?: (event: Event) => boolean,
): void {
  useEffect(() => {
    const list = listRef.current
    if (!enabled || !list) return
    let saving = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const save = () => {
      timer = undefined
      writeSidebarScroll(list.scrollTop)
    }
    const onScroll = () => {
      if (!saving) return
      clearTimeout(timer)
      timer = setTimeout(save, SCROLL_SAVE_DELAY_MS)
    }
    const flush = () => {
      if (saving && timer !== undefined) {
        clearTimeout(timer)
        save()
      }
    }
    const onHidden = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    list.addEventListener('scroll', onScroll, { passive: true })
    list.addEventListener('scrollend', flush)
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onHidden)

    const target = sidebarRestoreTarget()
    let keeper: ScrollKeeper | null = null
    if (target === null) {
      finishSidebarRestore()
      saving = true
    } else {
      keeper = keepScroll({
        scope: list,
        watched: () => [list, ...Array.from(list.children)],
        shown: () => list.clientHeight > 0,
        isPersonInput,
        correct: () => {
          markSidebarRestoreTaken()
          if (Math.abs(list.scrollTop - target) >= 1) list.scrollTop = target
          return list.scrollTop - target
        },
        onLanded: () => finishSidebarRestore(),
        onEnd: () => {
          finishSidebarRestore()
          saving = true
        },
      })
    }

    return () => {
      keeper?.stop()
      clearTimeout(timer)
      list.removeEventListener('scroll', onScroll)
      list.removeEventListener('scrollend', flush)
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onHidden)
    }
  }, [listRef, enabled, isPersonInput])
}
