// @vitest-environment happy-dom
/**
 * Focus and caret in a session's view (F-43): what had focus is saved as it changes, and put back
 * after the conversation's position when the session comes to the front again, and when the window
 * is shown again with nothing focused; the composer when nothing is remembered; never over the
 * person's own press or key.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

import {
  applyFocusMemory,
  caretAppliesToFile,
  readFocusMemory,
  setFocusAdapter,
} from '@/browser/webview/sessionView/focusMemory'
import {
  FOCUS_RESTORE_WAIT_MS,
  FOCUS_SAVE_DELAY_MS,
  restoreSessionFocus,
  useSessionViewRestore,
} from '@/browser/webview/sessionView/useSessionViewRestore'
import {
  getSessionView,
  resetSessionViewsForTests,
  updateSessionView,
} from '@/browser/webview/sessionView/sessionViewStore'
import { resetScrollRestoreForTesting } from '@/browser/webview/scrollMemory'

const memoryStorage = new Map<string, string>()

/** Timers, frames and the clock the restore reads, all under the test's hand. */
function fakeClock(): void {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'],
  })
}

/** An element the page lays out: happy-dom gives none a box. */
function shown<T extends HTMLElement>(element: T): T {
  element.getClientRects = () => [{}] as unknown as DOMRectList
  document.body.appendChild(element)
  return element
}

function textarea(name: string, value: string): HTMLTextAreaElement {
  const box = document.createElement('textarea')
  box.setAttribute('data-view-focus', name)
  box.value = value
  return box
}

beforeEach(() => {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => memoryStorage.get(k) ?? null,
    setItem: (k: string, v: string) => void memoryStorage.set(k, String(v)),
    removeItem: (k: string) => void memoryStorage.delete(k),
    clear: () => memoryStorage.clear(),
  })
  memoryStorage.clear()
  resetSessionViewsForTests()
  resetScrollRestoreForTesting()
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('focus memory', () => {
  it('reads the named target and its selection, and nothing outside a target', () => {
    const box = shown(textarea('composer', 'hello world'))
    box.focus()
    box.setSelectionRange(2, 5, 'backward')
    expect(readFocusMemory(document.activeElement)).toEqual({ target: 'composer', caret: { start: 2, end: 5, backward: true } })
    const button = shown(document.createElement('button'))
    expect(readFocusMemory(button)).toBeNull()
  })

  it('applies a caret only to the file it was saved in, and to an unknown file', () => {
    expect(caretAppliesToFile({ start: 1, end: 1, file: '/a.ts' }, '/a.ts')).toBe(true)
    expect(caretAppliesToFile({ start: 1, end: 1, file: '/a.ts' }, '/b.ts')).toBe(false)
    expect(caretAppliesToFile({ start: 1, end: 1 }, '/b.ts')).toBe(true)
    expect(caretAppliesToFile({ start: 1, end: 1, file: '/a.ts' }, undefined)).toBe(true)
    expect(caretAppliesToFile({ start: 1, end: 1, file: 'C:\\work\\a.ts' }, 'c:/work/a.ts')).toBe(true)
  })

  it('puts focus and the caret back, clamped to the text now there, only in a shown element', () => {
    const hidden = textarea('composer', 'abc')
    hidden.getClientRects = () => [] as unknown as DOMRectList
    document.body.appendChild(hidden)
    const box = shown(textarea('composer', 'abcdef'))
    expect(applyFocusMemory(document, { target: 'composer', caret: { start: 4, end: 40 } })).toBe(true)
    expect(document.activeElement).toBe(box)
    expect([box.selectionStart, box.selectionEnd]).toEqual([4, 6])
    expect(applyFocusMemory(document, { target: 'files-editor' })).toBe(false)
  })

  it('goes through an adapter for an editor that keeps its own caret', () => {
    const host = shown(document.createElement('div'))
    host.setAttribute('data-view-focus', 'files-editor')
    const inner = document.createElement('div')
    inner.tabIndex = 0
    host.appendChild(inner)
    const focus = vi.fn(() => inner.focus())
    setFocusAdapter(host, { getCaret: () => ({ start: 7, end: 9 }), focus })
    inner.focus()
    expect(readFocusMemory(document.activeElement)).toEqual({ target: 'files-editor', caret: { start: 7, end: 9 } })
    document.body.focus()
    expect(applyFocusMemory(document, { target: 'files-editor', caret: { start: 1, end: 2 } })).toBe(true)
    expect(focus).toHaveBeenCalledWith({ start: 1, end: 2 })
  })

  it('falls back to the composer once the remembered element never shows up', () => {
    fakeClock()
    const composer = shown(textarea('composer', 'draft'))
    updateSessionView('s1', 'focus', { target: 'terminal' })
    const stop = restoreSessionFocus('s1', document, () => false, 50)
    expect(document.activeElement).not.toBe(composer)
    vi.advanceTimersByTime(100)
    expect(document.activeElement).toBe(composer)
    stop()
  })
})

describe('restoreSessionFocus', () => {
  it('waits for a draft put back after it, then puts the whole caret back', () => {
    fakeClock()
    const composer = shown(textarea('composer', ''))
    updateSessionView('s1', 'focus', { target: 'composer', caret: { start: 6, end: 11 } })
    const stop = restoreSessionFocus('s1', document, () => false, 500)
    composer.value = 'hello world'
    vi.advanceTimersByTime(50)
    expect(document.activeElement).toBe(composer)
    expect([composer.selectionStart, composer.selectionEnd]).toEqual([6, 11])
    stop()
  })

  it('clamps the caret once the wait is over', () => {
    fakeClock()
    const composer = shown(textarea('composer', 'hey'))
    updateSessionView('s1', 'focus', { target: 'composer', caret: { start: 6, end: 11 } })
    const stop = restoreSessionFocus('s1', document, () => false, 50)
    vi.advanceTimersByTime(100)
    expect(document.activeElement).toBe(composer)
    expect([composer.selectionStart, composer.selectionEnd]).toEqual([3, 3])
    stop()
  })
})

describe('useSessionViewRestore', () => {
  const props = (fg: boolean) => ({
    sessionId: 's1',
    messages: [],
    isForegroundSession: fg,
    threadRootRef: { current: null },
    lockToBottomRef: { current: true },
  })

  it('focuses the composer with its caret when the session comes to the front', () => {
    const composer = shown(textarea('composer', 'hello world'))
    updateSessionView('s1', 'focus', { target: 'composer', caret: { start: 3, end: 3 } })
    renderHook(() => useSessionViewRestore(props(true)))
    expect(document.activeElement).toBe(composer)
    expect([composer.selectionStart, composer.selectionEnd]).toEqual([3, 3])
  })

  it('focuses the composer when nothing is remembered', () => {
    const composer = shown(textarea('composer', ''))
    renderHook(() => useSessionViewRestore(props(true)))
    expect(document.activeElement).toBe(composer)
  })

  it("saves the focus and caret as they change, and at once when the session leaves", () => {
    fakeClock()
    shown(textarea('composer', 'hello world'))
    const search = shown(textarea('transcript-search', 'find me'))
    const view = renderHook(({ fg }) => useSessionViewRestore(props(fg)), { initialProps: { fg: true } })
    search.focus()
    search.setSelectionRange(1, 4)
    document.dispatchEvent(new Event('selectionchange'))
    vi.advanceTimersByTime(FOCUS_SAVE_DELAY_MS)
    expect(getSessionView('s1')?.focus).toEqual({ target: 'transcript-search', caret: { start: 1, end: 4 } })
    search.setSelectionRange(5, 5)
    document.dispatchEvent(new Event('selectionchange'))
    // The switch moves focus away before the session leaves: the caret read before is what is saved.
    shown(document.createElement('button')).focus()
    view.rerender({ fg: false })
    expect(getSessionView('s1')?.focus).toEqual({ target: 'transcript-search', caret: { start: 5, end: 5 } })
  })

  it("does not take the focus back from the person's own press", async () => {
    const composer = shown(textarea('composer', 'x'))
    const other = shown(textarea('transcript-search', 'y'))
    updateSessionView('s1', 'focus', { target: 'composer' })
    // A restore that waits: the remembered element is not shown yet.
    composer.getClientRects = () => [] as unknown as DOMRectList
    renderHook(() => useSessionViewRestore(props(true)))
    document.dispatchEvent(new Event('pointerdown'))
    other.focus()
    composer.getClientRects = () => [{}] as unknown as DOMRectList
    await new Promise(resolve => requestAnimationFrame(() => resolve(null)))
    expect(document.activeElement).toBe(other)
  })

  describe('with a panel open', () => {
    const panel = (role: string) => {
      const box = shown(document.createElement('div'))
      box.setAttribute('role', role)
      box.dataset.state = 'open'
      box.tabIndex = -1
      box.focus()
      return box
    }

    it.each(['dialog', 'alertdialog', 'menu', 'listbox'])('leaves the focus in a %s when the session comes to the front late', role => {
      fakeClock()
      shown(textarea('composer', ''))
      const view = renderHook(({ fg }) => useSessionViewRestore(props(fg)), { initialProps: { fg: false } })
      const open = panel(role)
      view.rerender({ fg: true })
      vi.advanceTimersByTime(FOCUS_RESTORE_WAIT_MS * 2)
      expect(document.activeElement).toBe(open)
    })

    it('puts nothing back either when the page is shown again and nothing in the panel has the focus', () => {
      fakeClock()
      const composer = shown(textarea('composer', ''))
      renderHook(() => useSessionViewRestore(props(true)))
      panel('dialog').blur()
      document.dispatchEvent(new Event('visibilitychange'))
      vi.advanceTimersByTime(FOCUS_RESTORE_WAIT_MS * 2)
      expect(document.activeElement).not.toBe(composer)
    })

    it('focuses the composer once a panel that is closing has closed', () => {
      fakeClock()
      const composer = shown(textarea('composer', ''))
      const open = panel('dialog')
      renderHook(() => useSessionViewRestore(props(true)))
      expect(document.activeElement).toBe(open)
      open.dataset.state = 'closed'
      vi.advanceTimersByTime(50)
      expect(document.activeElement).toBe(composer)
    })

    it('does not count a panel that is not on screen', () => {
      const composer = shown(textarea('composer', ''))
      panel('dialog').getClientRects = () => [] as unknown as DOMRectList
      renderHook(() => useSessionViewRestore(props(true)))
      expect(document.activeElement).toBe(composer)
    })
  })

  it('puts the focus back when the page is shown again with nothing focused', () => {
    const composer = shown(textarea('composer', 'hello'))
    updateSessionView('s1', 'focus', { target: 'composer', caret: { start: 2, end: 2 } })
    renderHook(() => useSessionViewRestore(props(true)))
    composer.blur()
    expect(document.activeElement).toBe(document.body)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(document.activeElement).toBe(composer)
    expect(composer.selectionStart).toBe(2)
  })

  it('puts no focus back on a touch screen, where it would raise the keyboard', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }))
    const composer = shown(textarea('composer', 'hello'))
    renderHook(() => useSessionViewRestore(props(true)))
    expect(document.activeElement).not.toBe(composer)
  })
})
