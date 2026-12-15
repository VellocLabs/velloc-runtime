// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'

import { ShellGuardUnguardedNotice } from '../../browser/webview/shellGuard/ShellGuardUnguardedNotice'
import { ShellGuardUnguardedContext } from '../../browser/webview/shellGuard/ShellGuardUnguardedProvider'
import type { UnguardedState } from '../../shellGuard/guardUnguarded'

afterEach(cleanup)

function show(state: UnguardedState | null, sessionId: string | null) {
  return render(
    createElement(ShellGuardUnguardedContext.Provider, { value: state }, createElement(ShellGuardUnguardedNotice, { sessionId })),
  )
}

describe('ShellGuardUnguardedNotice (F-45 G23)', () => {
  it('shows one strip per reason for this session, its text from the catalog', () => {
    const view = show({ sessions: { s1: ['dll-missing', 'child-inject-failed'], s2: ['unsupported'] } }, 's1')
    const strips = view.container.querySelectorAll('[data-slot="shell-guard-unguarded-notice"]')
    expect(Array.from(strips, s => s.getAttribute('data-reason'))).toEqual(['dll-missing', 'child-inject-failed'])
    expect(strips[0].textContent).toContain('without the write guard')
    expect(strips[0].textContent).toContain('not installed with this client')
    expect(strips[1].textContent).toContain('the command itself ran with the guard')
    expect(strips[1].textContent).not.toContain('were not limited')
  })

  it('names an unknown reason without its raw id', () => {
    const view = show({ sessions: { s1: ['something-new'] } }, 's1')
    expect(view.container.textContent).toContain('the client gave no reason')
    expect(view.container.textContent).not.toContain('something-new')
  })

  it('dismissing a strip hides that reason only', () => {
    const view = show({ sessions: { s1: ['dll-missing', 'unsupported'] } }, 's1')
    fireEvent.click(view.container.querySelector('[data-slot="shell-guard-unguarded-dismiss"]')!)
    const left = view.container.querySelectorAll('[data-slot="shell-guard-unguarded-notice"]')
    expect(Array.from(left, s => s.getAttribute('data-reason'))).toEqual(['unsupported'])
  })

  it('renders nothing with no state, no session or no reason', () => {
    expect(show(null, 's1').container.innerHTML).toBe('')
    cleanup()
    expect(show({ sessions: { s1: ['dll-missing'] } }, null).container.innerHTML).toBe('')
    cleanup()
    expect(show({ sessions: {} }, 's1').container.innerHTML).toBe('')
  })
})
