// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { PermissionAskFooterControl } from '../components/assistant-ui/permission-ask-footer-control'
import { PermissionAskContext } from '../components/assistant-ui/permission-ask-context'

afterEach(() => cleanup())

const button = (slot: string) => document.querySelector(`[data-slot="${slot}"]`) as HTMLButtonElement

describe('the card shown while the user has the browser tab', () => {
  it('offers to hand the tab back or keep it, and nothing that reads as a permission', () => {
    const resolve = vi.fn()
    const pending = { toolCallId: 'tc', request: { toolName: 'BrowserScreenshot', suggestedRule: 'BrowserScreenshot', reason: 'tabHandBack' as const } }
    render(
      createElement(
        PermissionAskContext.Provider,
        { value: { pending, resolve, canAlwaysAllow: true } },
        createElement(PermissionAskFooterControl),
      ),
    )
    const banner = document.querySelector('[data-slot="permission-banner"]')!
    expect(banner.getAttribute('data-reason')).toBe('tabHandBack')
    expect(banner.textContent).toContain('You have the browser tab.')
    expect(banner.querySelectorAll('button')).toHaveLength(2)
    expect(banner.querySelector('input')).toBeNull()
    expect(button('permission-allow-once').textContent).toBe("I'm done, continue")

    button('permission-allow-once').click()
    expect(resolve).toHaveBeenCalledWith('allow-once')
  })

  it('"Not yet" answers deny', () => {
    const resolve = vi.fn()
    const pending = { toolCallId: 'tc', request: { toolName: 'BrowserClick', suggestedRule: 'BrowserClick', reason: 'tabHandBack' as const } }
    render(createElement(PermissionAskContext.Provider, { value: { pending, resolve } }, createElement(PermissionAskFooterControl)))
    button('permission-deny').click()
    expect(resolve).toHaveBeenCalledWith('deny')
  })
})
