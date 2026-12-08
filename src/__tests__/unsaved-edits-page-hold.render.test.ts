// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

const pageHold = vi.hoisted(() => {
  const state = { held: 0 }
  const holdParkedPage = vi.fn(() => {
    state.held += 1
    let released = false
    return () => {
      if (released) return
      released = true
      state.held -= 1
    }
  })
  return { state, holdParkedPage }
})

vi.mock('../glic/parkedPageHold', () => ({ holdParkedPage: pageHold.holdParkedPage }))

import { registerUnsavedEdits, unsavedEditsHold, useUnsavedEditsGate } from '../glic/unsavedEditsGate'
import { useComposerDraftSync, type ComposerDraftRuntime } from '../browser/webview/useComposerDraftSync'

/**
 * Page state that exists nowhere else keeps a closed window's page from being
 * destroyed (P-2); state the runtime already keeps does not.
 */

function createComposer(): ComposerDraftRuntime & {
  set: (next: { text: string; attachments?: unknown[] }) => void
} {
  let state: { text: string; attachments?: unknown[] } = { text: '' }
  const listeners = new Set<() => void>()
  return {
    getState: () => state,
    setText: (text: string) => {
      state = { ...state, text }
      for (const listener of [...listeners]) listener()
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set: next => {
      state = next
      for (const listener of [...listeners]) listener()
    },
  }
}

beforeEach(() => {
  pageHold.state.held = 0
  pageHold.holdParkedPage.mockClear()
})

afterEach(() => {
  ;(globalThis as { __nexusUnsavedEdits?: number }).__nexusUnsavedEdits = 0
})

describe('unsaved edits hold the closed window page', () => {
  it('a registered hold keeps the page until it is released', () => {
    const release = registerUnsavedEdits({})
    expect(pageHold.state.held).toBe(1)
    release()
    release()
    expect(pageHold.state.held).toBe(0)
  })

  it('state saved elsewhere holds the reload gate but not the page', () => {
    const target: { __nexusUnsavedEdits?: number } = {}
    const release = registerUnsavedEdits(target, { savedElsewhere: true })
    expect(target.__nexusUnsavedEdits).toBe(1)
    expect(pageHold.holdParkedPage).not.toHaveBeenCalled()
    release()
  })

  it('a page-lifetime collection holds the page while it has anything in it', () => {
    const sync = unsavedEditsHold()
    sync(true)
    sync(true)
    expect(pageHold.state.held).toBe(1)
    sync(false)
    expect(pageHold.state.held).toBe(0)
  })

  it('a surface gate holds the page while active and mounted', () => {
    const { rerender, unmount } = renderHook(({ active }: { active: boolean }) => useUnsavedEditsGate(active), {
      initialProps: { active: true },
    })
    expect(pageHold.state.held).toBe(1)
    rerender({ active: false })
    expect(pageHold.state.held).toBe(0)
    rerender({ active: true })
    unmount()
    expect(pageHold.state.held).toBe(0)
  })

  it('composer text never holds the page; attachments do', () => {
    const composer = createComposer()
    const { unmount } = renderHook(() => useComposerDraftSync(composer, undefined, undefined))
    composer.set({ text: 'typed' })
    expect(pageHold.state.held).toBe(0)
    composer.set({ text: 'typed', attachments: [{ id: 'a' }] })
    expect(pageHold.state.held).toBe(1)
    composer.set({ text: 'typed' })
    expect(pageHold.state.held).toBe(0)
    composer.set({ text: '', attachments: [{ id: 'a' }] })
    expect(pageHold.state.held).toBe(1)
    unmount()
    expect(pageHold.state.held).toBe(0)
  })
})
