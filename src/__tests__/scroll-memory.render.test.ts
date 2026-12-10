// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import {
  CONVERSATION_SCROLL_STORAGE_KEY,
  SCROLL_RESTORE_CONTENT_WAIT_MS,
  SCROLL_RESTORE_KEEP_MS,
  SCROLL_SAVE_DELAY_MS,
  SIDEBAR_SCROLL_STORAGE_KEY,
  anchorRow,
  conversationRestoreTarget,
  finishConversationRestore,
  finishSidebarRestore,
  isScrollRestorePending,
  CONVERSATION_SCROLL_MAX_SESSIONS,
  anchorOffsetFor,
  parseConversationScrolls,
  readConversationScroll,
  writeConversationScroll,
  parseSidebarScroll,
  resetScrollRestoreForTesting,
  scrollDeltaToAnchor,
  markSidebarRestoreTaken,
  sidebarRestoreTarget,
  subscribeScrollRestore,
} from '../browser/webview/scrollMemory'
import { ACTIVE_SESSION_STORAGE_KEY } from '../browser/webview/bootSessionPointer'
import { UI_STATE_ITEM_KEYS } from '../browser/webview/uiState/uiStateItems'
import { useSidebarScrollMemory } from '../browser/webview/useSidebarScrollMemory'
import { useConversationScrollMemory } from '../browser/webview/useConversationScrollMemory'
import { keepScroll } from '../browser/webview/scrollKeeper'
import { keepConversationRowAt } from '../browser/webview/conversationScrollRestore'
import { beginReveal } from '../browser/webview/revealThreadMessage'

beforeEach(() => {
  localStorage.clear()
  resetScrollRestoreForTesting()
})

describe('saved positions', () => {
  it('reads a sidebar offset, and nothing for top, junk or none', () => {
    expect(parseSidebarScroll('340')).toBe(340)
    expect(parseSidebarScroll('0')).toBeNull()
    expect(parseSidebarScroll('x')).toBeNull()
    expect(parseSidebarScroll(null)).toBeNull()
  })

  it('reads each session row anchor or bottom, and leaves damaged entries out', () => {
    const all = parseConversationScrolls(JSON.stringify({
      a: { messageId: 'm', offsetPx: -12.4, rowHeightPx: 300, viewWidthPx: 800 },
      b: { atBottom: true },
      c: { messageId: 'm' },
    }))
    expect(all.get('a')).toEqual({ messageId: 'm', offsetPx: -12, rowHeightPx: 300, viewWidthPx: 800 })
    expect(all.get('b')).toEqual({ atBottom: true })
    expect(all.has('c')).toBe(false)
    expect(parseConversationScrolls('{').size).toBe(0)
  })

  it('keeps one position per session, the newest last, at most the cap', () => {
    writeConversationScroll({ sessionId: 'a', atBottom: true })
    writeConversationScroll({ sessionId: 'b', messageId: 'm', offsetPx: -5 })
    writeConversationScroll({ sessionId: 'a', messageId: 'n', offsetPx: -9 })
    expect(readConversationScroll('a')).toEqual({ messageId: 'n', offsetPx: -9 })
    expect(readConversationScroll('b')).toEqual({ messageId: 'm', offsetPx: -5 })
    for (let i = 0; i < CONVERSATION_SCROLL_MAX_SESSIONS; i++) {
      writeConversationScroll({ sessionId: `s${i}`, atBottom: true })
    }
    expect(readConversationScroll('b')).toBeNull()
    expect(readConversationScroll('a')).toBeNull()
    expect(readConversationScroll(`s${CONVERSATION_SCROLL_MAX_SESSIONS - 1}`)).toEqual({ atBottom: true })
  })

  it('are UI-state items, so the runtime keeps them for the next window', () => {
    expect(UI_STATE_ITEM_KEYS.sidebarScroll).toBe(SIDEBAR_SCROLL_STORAGE_KEY)
    expect(UI_STATE_ITEM_KEYS.conversationScroll).toBe(CONVERSATION_SCROLL_STORAGE_KEY)
  })
})

describe('conversation anchor', () => {
  it('is the first row reaching into the viewport, with its top offset', () => {
    const rows = [
      { index: 3, top: -400, bottom: -20 },
      { index: 4, top: -20, bottom: 300 },
      { index: 5, top: 300, bottom: 900 },
    ]
    expect(anchorRow(0, rows)).toEqual({ index: 4, offsetPx: -20, heightPx: 320 })
    expect(anchorRow(100, rows)).toEqual({ index: 4, offsetPx: -120, heightPx: 320 })
    expect(anchorRow(1000, rows)).toBeNull()
  })

  it('restores the exact offset in a view as wide, and the same fraction of the row in another', () => {
    const saved = { messageId: 'm', offsetPx: -300, rowHeightPx: 1200, viewWidthPx: 800 }
    expect(anchorOffsetFor(saved, 800, 1200)).toBe(-300)
    expect(anchorOffsetFor(saved, 801, 900)).toBe(-300)
    expect(anchorOffsetFor(saved, 600, 1600)).toBe(-400)
    expect(anchorOffsetFor({ ...saved, offsetPx: 12 }, 600, 1600)).toBe(12)
    expect(anchorOffsetFor({ messageId: 'm', offsetPx: -300 }, 600, 1600)).toBe(-300)
  })

  it('moves scrollTop by the row top past its saved offset', () => {
    expect(scrollDeltaToAnchor(500, 100, -20)).toBe(420)
    expect(scrollDeltaToAnchor(80, 100, -20)).toBe(0)
  })
})

describe('restore bookkeeping', () => {
  it('waits for both saved positions and tells its subscribers as each lands', () => {
    localStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, 's1')
    localStorage.setItem(SIDEBAR_SCROLL_STORAGE_KEY, '200')
    localStorage.setItem(CONVERSATION_SCROLL_STORAGE_KEY, '{"s1":{"messageId":"m","offsetPx":-8}}')
    const heard = vi.fn()
    subscribeScrollRestore(heard)
    expect(isScrollRestorePending()).toBe(true)
    expect(sidebarRestoreTarget()).toBe(200)
    expect(conversationRestoreTarget('s2')).toBeNull()
    expect(conversationRestoreTarget('s1')).toEqual({ messageId: 'm', offsetPx: -8 })
    finishSidebarRestore()
    expect(isScrollRestorePending()).toBe(true)
    finishConversationRestore()
    expect(isScrollRestorePending()).toBe(false)
    expect(heard).toHaveBeenCalledTimes(2)
    // Until a list starts putting it back.
    expect(sidebarRestoreTarget()).toBe(200)
    markSidebarRestoreTaken()
    expect(sidebarRestoreTarget()).toBeNull()
  })

  it('has nothing to wait for at the bottom, at the top, or for another session', () => {
    localStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, 's2')
    localStorage.setItem(CONVERSATION_SCROLL_STORAGE_KEY, '{"s1":{"messageId":"m","offsetPx":0}}')
    expect(isScrollRestorePending()).toBe(false)
    resetScrollRestoreForTesting()
    localStorage.setItem(CONVERSATION_SCROLL_STORAGE_KEY, '{"s2":{"atBottom":true}}')
    localStorage.setItem(SIDEBAR_SCROLL_STORAGE_KEY, '0')
    expect(isScrollRestorePending()).toBe(false)
  })
})

/** A scroll box whose content height can grow, with `scrollTop` clamped as a browser clamps it. */
function scrollBox(clientHeight: number, scrollHeight: number) {
  const el = document.createElement('div')
  const box = { scrollHeight, top: 0, clientHeight }
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => box.clientHeight })
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => box.scrollHeight })
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => box.top,
    set: (value: number) => {
      if (box.clientHeight === 0) return
      const next = Math.max(0, Math.min(value, Math.max(0, box.scrollHeight - box.clientHeight)))
      if (next === box.top) return
      box.top = next
      el.dispatchEvent(new Event('scroll'))
    },
  })
  document.body.append(el)
  return { el, box }
}

const anyInput = () => true

describe('keepScroll', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('keeps correcting while the content grows, lands, and keeps the position after landing', async () => {
    const { el, box } = scrollBox(400, 500)
    const landed = vi.fn()
    const ended = vi.fn()
    keepScroll({
      scope: el,
      watched: () => [el],
      isPersonInput: anyInput,
      correct: () => {
        el.scrollTop = 900
        return el.scrollTop - 900
      },
      onLanded: landed,
      onEnd: ended,
    })
    await vi.advanceTimersByTimeAsync(1000)
    expect(el.scrollTop).toBe(100)
    expect(landed).not.toHaveBeenCalled()
    box.scrollHeight = 2000
    await vi.advanceTimersByTimeAsync(300)
    expect(el.scrollTop).toBe(900)
    expect(landed).toHaveBeenCalledWith(true)
    // The page pulls it to the bottom after the landing: corrected at once.
    box.top = 1600
    el.dispatchEvent(new Event('scroll'))
    await vi.advanceTimersByTimeAsync(60)
    expect(el.scrollTop).toBe(900)
    expect(ended).not.toHaveBeenCalled()
  })

  it('ends on the person input, at the time limit, or on stop; reports no landing if never landed', async () => {
    const { el } = scrollBox(400, 500)
    const correct = () => {
      el.scrollTop = 900
      return el.scrollTop - 900
    }
    const first = { landed: vi.fn(), ended: vi.fn() }
    keepScroll({ scope: el, watched: () => [el], isPersonInput: anyInput, correct, onLanded: first.landed, onEnd: first.ended })
    document.dispatchEvent(new Event('keydown'))
    expect(first.ended).toHaveBeenCalledWith('input')
    expect(first.landed).toHaveBeenCalledWith(false)

    const second = { landed: vi.fn(), ended: vi.fn() }
    keepScroll({ scope: el, watched: () => [el], isPersonInput: anyInput, correct, onLanded: second.landed, onEnd: second.ended })
    await vi.advanceTimersByTimeAsync(SCROLL_RESTORE_CONTENT_WAIT_MS + 100)
    expect(second.landed).toHaveBeenCalledWith(false)
    expect(second.ended).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(SCROLL_RESTORE_KEEP_MS)
    expect(second.ended).toHaveBeenCalledWith('time')

    const fourth = { landed: vi.fn(), ended: vi.fn() }
    const sizeless = scrollBox(0, 500)
    keepScroll({
      scope: sizeless.el,
      watched: () => [sizeless.el],
      shown: () => sizeless.el.clientHeight > 0,
      isPersonInput: anyInput,
      correct: () => {
        sizeless.el.scrollTop = 50
        return sizeless.el.scrollTop - 50
      },
      onLanded: fourth.landed,
      onEnd: fourth.ended,
    })
    await vi.advanceTimersByTimeAsync(SCROLL_RESTORE_KEEP_MS + 1000)
    // No box yet: nothing corrected, no clock running.
    expect(fourth.landed).not.toHaveBeenCalled()
    expect(fourth.ended).not.toHaveBeenCalled()
    sizeless.box.clientHeight = 400
    sizeless.el.dispatchEvent(new Event('scroll'))
    await vi.advanceTimersByTimeAsync(300)
    expect(sizeless.el.scrollTop).toBe(50)
    expect(fourth.landed).toHaveBeenCalledWith(true)
    await vi.advanceTimersByTimeAsync(SCROLL_RESTORE_KEEP_MS)
    expect(fourth.ended).toHaveBeenCalledWith('time')

    const third = { ended: vi.fn() }
    const keeper = keepScroll({ scope: el, watched: () => [el], isPersonInput: anyInput, correct, onLanded: () => {}, onEnd: third.ended })
    keeper.stop()
    expect(third.ended).toHaveBeenCalledWith('stopped')
  })

  it('takes only trusted input as the person by default', () => {
    const { el } = scrollBox(400, 500)
    const ended = vi.fn()
    const keeper = keepScroll({ scope: el, watched: () => [el], correct: () => 0, onLanded: () => {}, onEnd: ended })
    document.dispatchEvent(new Event('wheel'))
    expect(ended).not.toHaveBeenCalled()
    keeper.stop()
  })
})

describe('keepConversationRowAt', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  /** A viewport at top 0 whose row 3 starts 159 px into the content. */
  function conversation(scrollHeight: number) {
    const { el: viewport, box } = scrollBox(500, scrollHeight)
    viewport.className = 'aui-thread-viewport'
    const root = document.createElement('div')
    root.append(viewport)
    document.body.append(root)
    const row = document.createElement('div')
    row.dataset.messageIndex = '3'
    viewport.append(row)
    viewport.getBoundingClientRect = () => ({ top: 0 }) as DOMRect
    row.getBoundingClientRect = () => ({ top: 159 - viewport.scrollTop }) as DOMRect
    return { root, viewport, box }
  }

  it('holds the row at its offset as the conversation grows past the clamp, with the lock off', async () => {
    const { root, viewport, box } = conversation(1153)
    const lock = { current: true }
    const landed = vi.fn()
    keepConversationRowAt({
      root, index: 3, offsetFor: () => -831, lockToBottomRef: lock,
      isPersonInput: anyInput, onLanded: landed, onEnd: () => {},
    })
    await vi.advanceTimersByTimeAsync(500)
    expect(viewport.scrollTop).toBe(653)
    expect(landed).not.toHaveBeenCalled()
    expect(lock.current).toBe(false)
    box.scrollHeight = 2974
    await vi.advanceTimersByTimeAsync(300)
    expect(viewport.scrollTop).toBe(990)
    expect(landed).toHaveBeenCalledWith(true)
    // The page pulls it to the bottom without pinning: put back within a frame.
    viewport.scrollTop = 2474
    await vi.advanceTimersByTimeAsync(60)
    expect(viewport.scrollTop).toBe(990)
  })

  it('follows a viewport the thread replaces while keeping', async () => {
    const { root, viewport } = conversation(3000)
    keepConversationRowAt({
      root, index: 3, offsetFor: () => -831, lockToBottomRef: { current: false },
      isPersonInput: anyInput, onLanded: () => {}, onEnd: () => {},
    })
    await vi.advanceTimersByTimeAsync(300)
    expect(viewport.scrollTop).toBe(990)
    // The thread remounts: a new viewport at the top, holding a new row element.
    viewport.remove()
    const { el: fresh } = scrollBox(500, 3000)
    fresh.className = 'aui-thread-viewport'
    const row = document.createElement('div')
    row.dataset.messageIndex = '3'
    fresh.append(row)
    fresh.getBoundingClientRect = () => ({ top: 0 }) as DOMRect
    row.getBoundingClientRect = () => ({ top: 159 - fresh.scrollTop }) as DOMRect
    root.append(fresh)
    await vi.advanceTimersByTimeAsync(120)
    expect(fresh.scrollTop).toBe(990)
  })

  it('yields to a pin to the bottom the page makes on purpose', async () => {
    const { root, viewport } = conversation(3000)
    const lock = { current: true }
    const ended = vi.fn()
    keepConversationRowAt({
      root, index: 3, offsetFor: () => -100, lockToBottomRef: lock,
      isPersonInput: anyInput, onLanded: () => {}, onEnd: ended,
    })
    await vi.advanceTimersByTimeAsync(300)
    lock.current = true
    viewport.dispatchEvent(new Event('scroll'))
    await vi.advanceTimersByTimeAsync(60)
    expect(ended).toHaveBeenCalledWith('yielded')
    expect(lock.current).toBe(true)
  })

  it('ends when a newer reveal starts', async () => {
    const { root, viewport } = conversation(3000)
    const ended = vi.fn()
    keepConversationRowAt({
      root, index: 3, offsetFor: () => -100, lockToBottomRef: { current: false },
      isPersonInput: anyInput, onLanded: () => {}, onEnd: ended,
    })
    beginReveal()
    viewport.dispatchEvent(new Event('scroll'))
    await vi.advanceTimersByTimeAsync(60)
    expect(ended).toHaveBeenCalledWith('stopped')
  })
})

describe('useSidebarScrollMemory', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('puts the saved offset back as the list fills, then ends the wait, and saves only after keeping', async () => {
    localStorage.setItem(SIDEBAR_SCROLL_STORAGE_KEY, '240')
    const { el, box } = scrollBox(400, 450)
    renderHook(() => useSidebarScrollMemory({ current: el }, true, anyInput))
    await vi.advanceTimersByTimeAsync(0)
    expect(el.scrollTop).toBe(50)
    await vi.advanceTimersByTimeAsync(500)
    expect(isScrollRestorePending()).toBe(true)
    box.scrollHeight = 1200
    await vi.advanceTimersByTimeAsync(300)
    expect(el.scrollTop).toBe(240)
    expect(isScrollRestorePending()).toBe(false)
    expect(localStorage.getItem(SIDEBAR_SCROLL_STORAGE_KEY)).toBe('240')
    // The person scrolls: keeping ends and the new position is saved once still.
    document.dispatchEvent(new Event('wheel'))
    el.scrollTop = 130
    await vi.advanceTimersByTimeAsync(SCROLL_SAVE_DELAY_MS)
    expect(localStorage.getItem(SIDEBAR_SCROLL_STORAGE_KEY)).toBe('130')
  })

  it('stops waiting for a list that never fills, without saving its clamped offset', async () => {
    localStorage.setItem(SIDEBAR_SCROLL_STORAGE_KEY, '240')
    const { el } = scrollBox(400, 450)
    renderHook(() => useSidebarScrollMemory({ current: el }, true, anyInput))
    await vi.advanceTimersByTimeAsync(SCROLL_RESTORE_CONTENT_WAIT_MS + 100)
    expect(isScrollRestorePending()).toBe(false)
    expect(localStorage.getItem(SIDEBAR_SCROLL_STORAGE_KEY)).toBe('240')
  })

  it('saves from the start when there is nothing to put back', async () => {
    const { el } = scrollBox(400, 1200)
    renderHook(() => useSidebarScrollMemory({ current: el }, true, anyInput))
    el.scrollTop = 130
    await vi.advanceTimersByTimeAsync(SCROLL_SAVE_DELAY_MS - 1)
    expect(localStorage.getItem(SIDEBAR_SCROLL_STORAGE_KEY)).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(localStorage.getItem(SIDEBAR_SCROLL_STORAGE_KEY)).toBe('130')
  })

  it('saves at once when a scroll ends or the page is hidden, before the still delay', async () => {
    const { el } = scrollBox(400, 1200)
    renderHook(() => useSidebarScrollMemory({ current: el }, true, anyInput))
    el.scrollTop = 130
    el.dispatchEvent(new Event('scrollend'))
    expect(localStorage.getItem(SIDEBAR_SCROLL_STORAGE_KEY)).toBe('130')
    el.scrollTop = 170
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    visibility.mockRestore()
    expect(localStorage.getItem(SIDEBAR_SCROLL_STORAGE_KEY)).toBe('170')
  })

  it('waits for a list with no height yet, without a clock, and puts the offset back once it has one', async () => {
    localStorage.setItem(SIDEBAR_SCROLL_STORAGE_KEY, '240')
    const { el, box } = scrollBox(0, 1200)
    renderHook(() => useSidebarScrollMemory({ current: el }, true, anyInput))
    await vi.advanceTimersByTimeAsync(SCROLL_RESTORE_KEEP_MS + 1000)
    expect(el.scrollTop).toBe(0)
    expect(isScrollRestorePending()).toBe(true)
    expect(localStorage.getItem(SIDEBAR_SCROLL_STORAGE_KEY)).toBe('240')
    // The page gets its size (a size change of the list is what the browser reports).
    box.clientHeight = 400
    el.append(document.createElement('div'))
    await vi.advanceTimersByTimeAsync(300)
    expect(el.scrollTop).toBe(240)
    expect(isScrollRestorePending()).toBe(false)
  })

  it('keeps the saved offset for a list docked after one unmounted unshown', async () => {
    localStorage.setItem(SIDEBAR_SCROLL_STORAGE_KEY, '240')
    const hidden = scrollBox(0, 1200)
    renderHook(() => useSidebarScrollMemory({ current: hidden.el }, true, anyInput)).unmount()
    const { el } = scrollBox(400, 1200)
    renderHook(() => useSidebarScrollMemory({ current: el }, true, anyInput))
    await vi.advanceTimersByTimeAsync(300)
    expect(el.scrollTop).toBe(240)
  })

  it('keeps the saved offset for a list docked after the rail was shown first', async () => {
    localStorage.setItem(SIDEBAR_SCROLL_STORAGE_KEY, '240')
    // The rail releases the boot's wait, not the position.
    finishSidebarRestore()
    const { el } = scrollBox(400, 1200)
    renderHook(() => useSidebarScrollMemory({ current: el }, true, anyInput))
    await vi.advanceTimersByTimeAsync(300)
    expect(el.scrollTop).toBe(240)
  })
})

describe('useConversationScrollMemory', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  /** A mounted thread: its viewport at top 0, row 3 starting 159 px into a 2974 px conversation. */
  function thread() {
    const root = document.createElement('div')
    const { el: viewport } = scrollBox(500, 2974)
    viewport.className = 'aui-thread-viewport'
    root.append(viewport)
    document.body.append(root)
    const rows = [0, 1, 2, 3, 4].map(index => {
      const row = document.createElement('div')
      row.dataset.messageIndex = String(index)
      viewport.append(row)
      const top = [0, 40, 100, 159, 1459][index]
      const height = [40, 60, 59, 1300, 1515][index]
      row.getBoundingClientRect = () => ({ top: top - viewport.scrollTop, bottom: top + height - viewport.scrollTop }) as DOMRect
      return row
    })
    viewport.getBoundingClientRect = () => ({ top: 0 }) as DOMRect
    return { root, viewport, rows }
  }
  const messages = ['u1', 'a1', 'u2', 'a2', 'u3'].map(id => ({ id, role: 'user', content: '' }) as never)

  it('saves at once when a scroll in the conversation ends', async () => {
    const first = thread()
    renderHook(() => useConversationScrollMemory({
      sessionId: 's1', messages, threadRootRef: { current: first.root }, lockToBottomRef: { current: false },
      isForegroundSession: true,
    }))
    await vi.advanceTimersByTimeAsync(300)
    first.viewport.scrollTop = 990
    first.viewport.dispatchEvent(new Event('scrollend'))
    expect(readConversationScroll('s1')).toMatchObject({ messageId: 'a2', offsetPx: -831 })
  })

  it('saves on leaving, and puts the position back when the session returns in a fresh thread', async () => {
    const first = thread()
    const lock = { current: false }
    const props = { sessionId: 's1', messages, threadRootRef: { current: first.root }, lockToBottomRef: lock }
    const view = renderHook(({ fg }) => useConversationScrollMemory({ ...props, isForegroundSession: fg }), {
      initialProps: { fg: true },
    })
    await vi.advanceTimersByTimeAsync(300)
    first.viewport.scrollTop = 990
    await vi.advanceTimersByTimeAsync(60)
    view.rerender({ fg: false })
    expect(readConversationScroll('s1')).toMatchObject({ messageId: 'a2', offsetPx: -831, rowHeightPx: 1300 })
    view.unmount()

    // Its thread was unmounted; the session comes back at the bottom, pinned there.
    const second = thread()
    second.viewport.scrollTop = 2474
    const pinned = { current: true }
    renderHook(() => useConversationScrollMemory({
      ...props, threadRootRef: { current: second.root }, lockToBottomRef: pinned, isForegroundSession: true,
    }))
    await vi.advanceTimersByTimeAsync(300)
    expect(second.viewport.scrollTop).toBe(990)
    expect(pinned.current).toBe(false)
  })
})
