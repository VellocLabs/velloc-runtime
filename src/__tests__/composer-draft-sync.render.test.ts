// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import {
  COMPOSER_DRAFT_DEBOUNCE_MS,
  useComposerDraftSync,
  type ComposerDraftRuntime,
} from '../browser/webview/useComposerDraftSync'
import { hasUnsavedEdits } from '../glic/unsavedEditsGate'

// ---------------------------------------------------------------------------
// Restoring a saved composer draft must never look like typing.
//
// `lastComposerEditAt` is half the sidebar's sort key (`sessionActivityTime`),
// so a restore that flushed through `onComposerEdit` stamped `now` and floated
// the session to the top of the list purely for being opened — the row the
// user just clicked jumped out from under the cursor.
// ---------------------------------------------------------------------------

/** Minimal stand-in for assistant-ui's ComposerRuntime. */
function createComposer(initialText = ''): ComposerDraftRuntime & {
  type: (text: string) => void
} {
  let text = initialText
  const listeners = new Set<() => void>()
  const notify = () => {
    for (const listener of [...listeners]) listener()
  }
  return {
    getState: () => ({ text }),
    setText: (next: string) => {
      text = next
      notify()
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    // Same mechanics as setText; named for intent in the tests below.
    type: (next: string) => {
      text = next
      notify()
    },
  }
}

describe('useComposerDraftSync', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not report an edit when a draft arrives AFTER mount and is restored', () => {
    const composer = createComposer()
    const onComposerEdit = vi.fn()
    // First render with no draft — the `session.list` broadcast that carries it
    // hasn't landed yet (the case the rehydrate effect exists for).
    const { rerender } = renderHook(
      ({ draft }: { draft?: string }) =>
        useComposerDraftSync(composer, draft, onComposerEdit),
      { initialProps: {} as { draft?: string } },
    )

    rerender({ draft: 'saved draft' })
    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS * 2)

    expect(composer.getState().text).toBe('saved draft')
    expect(onComposerEdit).not.toHaveBeenCalled()
  })

  it('reports the first keystroke into an empty composer at once and later ones after the debounce', () => {
    const composer = createComposer()
    const onComposerEdit = vi.fn()
    renderHook(() => useComposerDraftSync(composer, undefined, onComposerEdit))

    composer.type('t')
    expect(onComposerEdit).toHaveBeenCalledWith('t', expect.any(Number))
    composer.type('typed by hand')
    expect(onComposerEdit).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS)

    expect(onComposerEdit).toHaveBeenLastCalledWith('typed by hand', expect.any(Number))
  })

  it('still reports an edit that retypes exactly the restored text', () => {
    const composer = createComposer()
    const onComposerEdit = vi.fn()
    const { rerender } = renderHook(
      ({ draft }: { draft?: string }) =>
        useComposerDraftSync(composer, draft, onComposerEdit),
      { initialProps: {} as { draft?: string } },
    )
    rerender({ draft: 'saved draft' })
    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS * 2)
    onComposerEdit.mockClear()

    // User clears the composer, then types the same text back. The
    // restore guard is one-shot, so this must persist.
    composer.type('')
    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS)
    composer.type('saved draft')
    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS)

    expect(onComposerEdit).toHaveBeenLastCalledWith(
      'saved draft',
      expect.any(Number),
    )
  })

  it('does not report an edit for a draft already present at mount', () => {
    const composer = createComposer()
    const onComposerEdit = vi.fn()
    renderHook(() => useComposerDraftSync(composer, 'saved draft', onComposerEdit))
    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS * 2)

    expect(composer.getState().text).toBe('saved draft')
    expect(onComposerEdit).not.toHaveBeenCalled()
  })

  it('never clobbers text the user typed before the draft arrived', () => {
    const composer = createComposer()
    const onComposerEdit = vi.fn()
    const { rerender } = renderHook(
      ({ draft }: { draft?: string }) =>
        useComposerDraftSync(composer, draft, onComposerEdit),
      { initialProps: {} as { draft?: string } },
    )
    composer.type('in progress')
    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS)
    onComposerEdit.mockClear()

    rerender({ draft: 'saved draft' })
    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS * 2)

    expect(composer.getState().text).toBe('in progress')
    expect(onComposerEdit).not.toHaveBeenCalled()
  })

  it('never restores the echo of a draft the user already cleared', () => {
    // The race the plan-approval e2e hit under load: the user types mid-turn,
    // the debounced persist round-trips through `session.list`, and the prop
    // lands AFTER the user cleared the composer. Restoring it would refill
    // text the user deliberately deleted (and, since Stop hides while the
    // composer has content, make the Stop button vanish). Any genuine user
    // edit must disarm the one-shot rehydrate for good.
    const composer = createComposer()
    const onComposerEdit = vi.fn()
    const { rerender } = renderHook(
      ({ draft }: { draft?: string }) =>
        useComposerDraftSync(composer, draft, onComposerEdit),
      { initialProps: {} as { draft?: string } },
    )

    composer.type('draft typed while approval is pending')
    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS)
    composer.type('')
    // The earlier persist now echoes back as the saved-draft prop.
    rerender({ draft: 'draft typed while approval is pending' })
    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS * 2)

    expect(composer.getState().text).toBe('')
  })

  it('reports an emptied composer at once, so a send never leaves its text as the saved draft', () => {
    const composer = createComposer()
    const onComposerEdit = vi.fn()
    renderHook(() => useComposerDraftSync(composer, undefined, onComposerEdit))

    composer.type('prompt about to be sent')
    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS)
    expect(onComposerEdit).toHaveBeenLastCalledWith('prompt about to be sent', expect.any(Number))

    // The send clears the box; no timer may stand between that and the save.
    composer.type('')
    expect(onComposerEdit).toHaveBeenCalledTimes(2)
    expect(onComposerEdit).toHaveBeenLastCalledWith('', expect.any(Number))

    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS * 2)
    expect(onComposerEdit).toHaveBeenCalledTimes(2)
  })

  it('drops a pending typed draft when the composer is emptied before the debounce', () => {
    const composer = createComposer()
    const onComposerEdit = vi.fn()
    renderHook(() => useComposerDraftSync(composer, undefined, onComposerEdit))

    composer.type('typed earlier')
    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS)
    composer.type('typed earlier, then sent before the pause ended')
    composer.type('')
    expect(onComposerEdit).toHaveBeenCalledTimes(2)
    expect(onComposerEdit).toHaveBeenLastCalledWith('', expect.any(Number))

    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS * 2)
    expect(onComposerEdit).toHaveBeenCalledTimes(2)
  })

  it('reports text put back into an emptied composer at once (a refused send handed back)', () => {
    const composer = createComposer()
    const onComposerEdit = vi.fn()
    renderHook(() => useComposerDraftSync(composer, undefined, onComposerEdit))

    composer.type('prompt the gate refused')
    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS)
    composer.type('')
    composer.setText('prompt the gate refused')

    expect(onComposerEdit).toHaveBeenCalledTimes(3)
    expect(onComposerEdit).toHaveBeenLastCalledWith('prompt the gate refused', expect.any(Number))
  })

  it('keeps debouncing typing that continues in a non-empty composer', () => {
    const composer = createComposer()
    const onComposerEdit = vi.fn()
    renderHook(() => useComposerDraftSync(composer, undefined, onComposerEdit))

    composer.type('a')
    expect(onComposerEdit).toHaveBeenCalledTimes(1)
    composer.type('ab')
    composer.type('abc')
    expect(onComposerEdit).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS)
    expect(onComposerEdit).toHaveBeenCalledTimes(2)
    expect(onComposerEdit).toHaveBeenLastCalledWith('abc', expect.any(Number))
  })

  it('flushes a pending edit on unmount (mount-LRU eviction)', () => {
    const composer = createComposer()
    const onComposerEdit = vi.fn()
    const { unmount } = renderHook(() =>
      useComposerDraftSync(composer, undefined, onComposerEdit),
    )

    composer.type('half typed')
    unmount()

    expect(onComposerEdit).toHaveBeenCalledWith('half typed', expect.any(Number))
  })

  it('flushes a pending edit when the page is hidden, since a closed window's page is destroyed without unmounting', () => {
    const composer = createComposer()
    const onComposerEdit = vi.fn()
    renderHook(() => useComposerDraftSync(composer, undefined, onComposerEdit))
    composer.type('a')
    composer.type('almost sent')
    expect(onComposerEdit).toHaveBeenCalledTimes(1)

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    try {
      document.dispatchEvent(new Event('visibilitychange'))
    } finally {
      visibility.mockRestore()
    }

    expect(onComposerEdit).toHaveBeenCalledTimes(2)
    expect(onComposerEdit).toHaveBeenLastCalledWith('almost sent', expect.any(Number))
    vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS * 2)
    expect(onComposerEdit).toHaveBeenCalledTimes(2)
  })

  it('does not flush when the page turns visible', () => {
    const composer = createComposer()
    const onComposerEdit = vi.fn()
    renderHook(() => useComposerDraftSync(composer, undefined, onComposerEdit))
    composer.type('a')
    composer.type('still typing')

    document.dispatchEvent(new Event('visibilitychange'))

    expect(onComposerEdit).toHaveBeenCalledTimes(1)
  })

  it('holds the updater reload gate while the composer has a draft, and releases it', () => {
    // A composer draft is page state the background updater's hidden-page
    // reload would cost the user (glic/unsavedEditsGate.ts). Earlier cases in
    // this file leave their hooks mounted with text, so start from zero.
    ;(globalThis as { __nexusUnsavedEdits?: number }).__nexusUnsavedEdits = 0
    const composer = createComposer()
    const { unmount } = renderHook(() =>
      useComposerDraftSync(composer, undefined, undefined),
    )
    expect(hasUnsavedEdits()).toBe(false)
    composer.type('half typed')
    expect(hasUnsavedEdits()).toBe(true)
    composer.type('   ')
    expect(hasUnsavedEdits()).toBe(false)
    composer.type('again')
    expect(hasUnsavedEdits()).toBe(true)
    unmount()
    expect(hasUnsavedEdits()).toBe(false)
  })
})
