import { useEffect, type RefObject } from 'react'
import { keepScroll, type ScrollKeeper } from './scrollKeeper'
import {
  SCROLL_SAVE_DELAY_MS,
  finishSidebarRestore,
  sidebarRestoreTarget,
  writeSidebarScroll,
} from './scrollMemory'

/**
 * Contract: while `enabled`, the docked sidebar list's `scrollTop` is saved once it has been still
 * for `SCROLL_SAVE_DELAY_MS`, and when the page leaves. A saved position is put back once and kept
 * while the list fills (`keepScroll`); the ready signal waits for it to land, and saving starts once
 * keeping has ended, so a list still filling never saves a clamped position. A list with no height
 * (the sidebar hidden) has nothing to put back. (P-6)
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
    const onPageHide = () => {
      if (saving && timer !== undefined) {
        clearTimeout(timer)
        save()
      }
    }
    list.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('pagehide', onPageHide)

    const target = list.clientHeight > 0 ? sidebarRestoreTarget() : null
    let keeper: ScrollKeeper | null = null
    if (target === null) {
      finishSidebarRestore()
      saving = true
    } else {
      keeper = keepScroll({
        scope: list,
        watched: () => [list, ...Array.from(list.children)],
        isPersonInput,
        correct: () => {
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
      window.removeEventListener('pagehide', onPageHide)
    }
  }, [listRef, enabled, isPersonInput])
}
