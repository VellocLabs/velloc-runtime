// @vitest-environment happy-dom
/**
 * Voice from the desktop's composer (F-24): where its buttons are offered, the
 * first press asking which browser and saying what it switches on, a later one
 * opening at once, and what is said when the browser does not open.
 */
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { I18nProvider } from '../browser/webview/i18n'
import { en } from '../browser/webview/i18n/messages/en'
import { RuntimeCapabilitiesContext } from '../browser/webview/useCan'
import { ComposerVoiceSlotContext } from '../components/assistant-ui/composer-voice-context'
import { ComposerVoiceLaunchButtons } from '../components/assistant-ui/composer-voice-launch'
import { RemoteClientPageContext, SessionRailContext } from '../components/assistant-ui/session-rail-context'
import { TooltipProvider } from '../components/ui/tooltip'

function desktop({ enabled = false, browsers = ['chrome', 'edge'] as string[], opened = true } = {}) {
  const request = vi.fn(async (route: string, _payload?: unknown) => {
    if (route === 'remote.appBrowsers') return { browsers }
    if (route === 'remote.openShareLinkApp') return { opened, reason: 'refused:UI_ERROR' }
    return {}
  })
  const connection = {
    request,
    subscribe: (_topic: string, listener: (event: unknown) => void) => {
      listener({ payload: { access: { supported: true, enabled, state: 'listening', addresses: [] } } })
      return () => {}
    },
  }
  return { request, runtimeConnection: async () => connection as never }
}

type Shown = {
  host: ReturnType<typeof desktop>
  remotePage?: boolean
  can?: (cap: string, act?: string) => boolean
  sessionId?: string
}

const settle = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 0))))

async function show({ host, remotePage = false, can = () => true, sessionId = 's-1' }: Shown) {
  render(
    createElement(
      I18nProvider,
      { locale: 'en' as const },
      createElement(
        TooltipProvider,
        null,
        createElement(
          RuntimeCapabilitiesContext.Provider,
          { value: { can } },
          createElement(
            RemoteClientPageContext.Provider,
            { value: remotePage },
            createElement(
              SessionRailContext.Provider,
              { value: { sessionId: 's-1', started: true, refreshKey: '', runtimeConnection: host.runtimeConnection } },
              createElement(
                ComposerVoiceSlotContext.Provider,
                { value: { slot: null, sessionId, onActiveChange: () => {} } },
                createElement(ComposerVoiceLaunchButtons),
              ),
            ),
          ),
        ),
      ),
    ),
  )
  await settle()
}

const talk = () => screen.queryByTestId('composer-voice-launch-talk')
const openings = (host: ReturnType<typeof desktop>) =>
  host.request.mock.calls.filter(call => call[0] === 'remote.openShareLinkApp').map(call => call[1])

beforeEach(() => localStorage.clear())
afterEach(cleanup)

describe('where it is offered', () => {
  it('not on a remote page, not without a browser to open, not without the rights', async () => {
    await show({ host: desktop(), remotePage: true })
    expect(talk()).toBeNull()
    cleanup()
    await show({ host: desktop({ browsers: [] }) })
    expect(talk()).toBeNull()
    cleanup()
    await show({ host: desktop(), can: (_cap, act) => act !== 'setAccess' })
    expect(talk()).toBeNull()
  })
})

describe('pressing it', () => {
  it('offers the browsers in one row, Edge first and recommended', async () => {
    await show({ host: desktop({ enabled: true }) })
    fireEvent.click(talk()!)
    const edge = screen.getByTestId('voice-launch-edge')
    const chrome = screen.getByTestId('voice-launch-chrome')
    expect(edge.nextElementSibling).toBe(chrome)
    expect(edge.textContent).toBe(en['remote.voiceLaunch.recommended'])
    expect(chrome.textContent).toBe('')
    expect(chrome.getAttribute('aria-label')).toContain('Google Chrome')
    expect(edge.querySelector('img')?.getAttribute('src')).toContain('browser_edge_64.png')
  })

  it('waits for the session to be known', async () => {
    await show({ host: desktop(), sessionId: 'pending' })
    expect(talk()!.hasAttribute('disabled')).toBe(true)
  })

  it('opens one window for presses made while it is on its way', async () => {
    localStorage.setItem('nexus.voiceBrowser', 'edge')
    const host = desktop({ enabled: true })
    await show({ host })
    fireEvent.click(talk()!)
    fireEvent.click(screen.getByTestId('composer-voice-launch-dictate'))
    fireEvent.click(talk()!)
    await settle()
    expect(openings(host)).toEqual([{ browser: 'edge', voice: { sessionId: 's-1', mode: 'talk' } }])
    expect(screen.getByTestId('voice-launch-status').dataset.phase).toBe('opened')
  })

  it('asks first, says what it switches on, and opens this session in the browser picked', async () => {
    const host = desktop()
    await show({ host })
    fireEvent.click(talk()!)
    expect(screen.getByTestId('voice-launch-access-note').textContent).toBe(en['remote.voiceLaunch.accessNote'])
    expect(openings(host)).toEqual([])
    fireEvent.click(screen.getByTestId('voice-launch-edge'))
    await settle()
    expect(host.request).toHaveBeenCalledWith('remote.setAccess', { enabled: true, bindAddress: '127.0.0.1' })
    expect(openings(host)).toEqual([{ browser: 'edge', voice: { sessionId: 's-1', mode: 'talk' } }])
    expect(screen.getByTestId('voice-launch-status').dataset.phase).toBe('opened')
  })

  it('opens the browser chosen before at once while remote access is on', async () => {
    localStorage.setItem('nexus.voiceBrowser', 'chrome')
    const host = desktop({ enabled: true })
    await show({ host })
    fireEvent.click(screen.getByTestId('composer-voice-launch-dictate'))
    await settle()
    expect(openings(host)).toEqual([{ browser: 'chrome', voice: { sessionId: 's-1', mode: 'dictate' } }])
    // The person picked no browser on this press, so the text names none.
    expect(screen.getByTestId('voice-launch-status').textContent).toBe(en['remote.voiceLaunch.opened'])
    expect(screen.getByTestId('voice-launch-status').textContent).not.toMatch(/Chrome|Edge/)
  })

  it('asks again before switching remote access back on', async () => {
    localStorage.setItem('nexus.voiceBrowser', 'chrome')
    const host = desktop()
    await show({ host })
    fireEvent.click(talk()!)
    await settle()
    expect(openings(host)).toEqual([])
    expect(screen.getByTestId('voice-launch-access-note')).toBeTruthy()
  })

  it('says a browser that did not open and offers both again', async () => {
    const host = desktop({ enabled: true, opened: false })
    await show({ host })
    fireEvent.click(talk()!)
    fireEvent.click(screen.getByTestId('voice-launch-edge'))
    await settle()
    expect(screen.getByTestId('voice-launch-status').textContent).toContain("Microsoft Edge didn't open")
    expect(screen.getByTestId('voice-launch-chrome').hasAttribute('disabled')).toBe(false)
  })
})
