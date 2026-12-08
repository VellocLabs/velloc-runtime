// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

const thread = { isEmpty: true }
vi.mock('@assistant-ui/react', () => ({
  useAssistantState: (selector: (state: unknown) => unknown) => selector({ thread }),
}))

import { LoadingSkeletonReport } from '../browser/webview/LoadingSkeletonReport'
import { loadingSkeletonState } from '../browser/webview/loadingSkeletonPresence'

const report = (sessionId: string | undefined, loading: boolean) =>
  createElement(LoadingSkeletonReport, { sessionId, loading })

describe('LoadingSkeletonReport', () => {
  afterEach(() => {
    cleanup()
    thread.isEmpty = true
  })

  it('reports the skeleton while the thread loads with no message, and its end', () => {
    const view = render(report('s1', true))
    expect(loadingSkeletonState('s1')).toBe(true)
    thread.isEmpty = false
    view.rerender(report('s1', true))
    expect(loadingSkeletonState('s1')).toBe(false)
  })

  it('reports no skeleton for a thread that is not loading, even with no message', () => {
    render(report('s1', false))
    expect(loadingSkeletonState('s1')).toBe(false)
  })

  it('reports no skeleton at once for a thread that mounts with its messages', () => {
    thread.isEmpty = false
    render(report('s1', true))
    expect(loadingSkeletonState('s1')).toBe(false)
  })

  it('withdraws its report on unmount and moves it when the session changes', () => {
    const view = render(report('s1', true))
    view.rerender(report('s2', true))
    expect(loadingSkeletonState('s1')).toBeUndefined()
    expect(loadingSkeletonState('s2')).toBe(true)
    view.unmount()
    expect(loadingSkeletonState('s2')).toBeUndefined()
  })

  it('reports nothing without a session id', () => {
    render(report(undefined, true))
    expect(loadingSkeletonState('undefined')).toBeUndefined()
  })
})
