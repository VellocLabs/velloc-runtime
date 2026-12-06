// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { PermissionAskFooterControl } from '../components/assistant-ui/permission-ask-footer-control'
import {
  PermissionAskContext,
  type PermissionAskContextValue,
} from '../components/assistant-ui/permission-ask-context'
import { AwaitingOwnerApprovalNotice } from '../components/assistant-ui/awaiting-owner-approval-notice'
import { AwaitingOwnerApprovalProvider } from '../components/assistant-ui/thread-contexts'

/** The ask a sub-agent or teammate relayed to its owner (F-13 5-10-13). */
function renderAsk(value: PermissionAskContextValue) {
  render(createElement(PermissionAskContext.Provider, { value }, createElement(PermissionAskFooterControl)))
  return document.querySelector('[data-slot="permission-banner"]') as HTMLElement | null
}

afterEach(() => cleanup())

describe('a relayed permission ask', () => {
  it('names who started it and carries the origin attributes (5-10-13.1)', () => {
    const resolve = vi.fn()
    const banner = renderAsk({
      pending: {
        toolCallId: 'subagent-x:tc-1',
        request: { toolName: 'Bash', suggestedRule: 'Bash' },
        origin: { kind: 'subagent', name: 'Survey the repo' },
      },
      resolve,
    })
    expect(banner?.getAttribute('data-origin-kind')).toBe('subagent')
    expect(banner?.getAttribute('data-origin-name')).toBe('Survey the repo')
    expect(document.querySelector('[data-slot="permission-origin"]')?.textContent).toBe('Started by Survey the repo')
    // Answering goes through the same resolve as a local ask (5-10-13.4).
    ;(document.querySelector('[data-slot="permission-deny"]') as HTMLButtonElement).click()
    expect(resolve).toHaveBeenCalledWith('deny', undefined)
  })

  it('an ask without an origin has no such line (5-10-13.2)', () => {
    const banner = renderAsk({ pending: { toolCallId: 'tc', request: { toolName: 'Bash', suggestedRule: 'Bash' } } })
    expect(banner?.hasAttribute('data-origin-kind')).toBe(false)
    expect(document.querySelector('[data-slot="permission-origin"]')).toBeNull()
  })
})

describe("a teammate's thread while its ask waits in the lead session", () => {
  it('shows the waiting line only then (5-10-13.5)', () => {
    render(createElement(AwaitingOwnerApprovalProvider, { value: true }, createElement(AwaitingOwnerApprovalNotice)))
    expect(document.querySelector('[data-slot="awaiting-owner-approval"]')?.textContent).toBe('Waiting for approval in the lead session')
    cleanup()
    render(createElement(AwaitingOwnerApprovalProvider, { value: false }, createElement(AwaitingOwnerApprovalNotice)))
    expect(document.querySelector('[data-slot="awaiting-owner-approval"]')).toBeNull()
  })
})
