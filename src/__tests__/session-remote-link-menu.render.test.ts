// @vitest-environment happy-dom
/**
 * The rail's Remote Control menu (F-24): the share link as a QR code, opening
 * it in the desktop's default browser through the runtime (no URL sent), and
 * copying it.
 */
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { I18nProvider } from '../browser/webview/i18n'
import { RemoteLinkMenu } from '../components/assistant-ui/session-remote-link-menu'
import type { RemoteAccessState } from '../browser/runtimeHub/remoteAccessDriver'
import type { RuntimeConnection } from '../browser/runtimeClient/RuntimeConnection'

const clipboard = vi.hoisted(() => ({ writeClipboard: vi.fn<(text: string) => Promise<boolean>>() }))
vi.mock('../utils/clipboard', async importOriginal => ({
  ...(await importOriginal<typeof import('../utils/clipboard')>()),
  writeClipboard: clipboard.writeClipboard,
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const FRAGMENT = 'rt=abc'
const LINK = `http://192.168.1.20:8765/#${FRAGMENT}`

function access(over: Partial<RemoteAccessState> = {}): RemoteAccessState {
  return {
    supported: true,
    enabled: true,
    bindAddress: '0.0.0.0',
    port: 8765,
    state: 'listening',
    addresses: [{ address: '192.168.1.20', interfaceName: 'Wi-Fi' }],
    clients: 0,
    ...over,
  }
}

function connection(
  browser: string | null,
  pairing: unknown = { pairId: 'p1', fragment: FRAGMENT },
  opened: unknown = { opened: true },
) {
  const request = vi.fn(async (route: string) => {
    if (route === 'remote.currentPairing') return pairing
    if (route === 'remote.defaultBrowser') return { name: browser }
    if (route === 'remote.openShareLink') return opened
    return null
  })
  return { request, conn: { request } as unknown as Pick<RuntimeConnection, 'request'> }
}

function open(state: RemoteAccessState, conn: Pick<RuntimeConnection, 'request'>) {
  render(
    createElement(I18nProvider, { locale: 'en' as const }, createElement(RemoteLinkMenu, { access: state, connection: conn })),
  )
  fireEvent.pointerDown(screen.getByTestId('session-env-remote-menu'), { button: 0, ctrlKey: false })
}

describe('the Remote Control menu', () => {
  it('draws the link as a QR code and names the default browser', async () => {
    const { conn } = connection('Google Chrome')
    open(access(), conn)
    await screen.findByTestId('session-env-remote-qr')
    await waitFor(() => expect(screen.getByTestId('session-env-remote-open').textContent).toBe('Open in Google Chrome'))
    expect(screen.getByTestId('session-env-remote-menu-content').textContent).not.toContain(FRAGMENT)
  })

  it('opening asks the runtime, sending no URL', async () => {
    const { conn, request } = connection(null)
    open(access(), conn)
    await screen.findByTestId('session-env-remote-qr')
    expect(screen.getByTestId('session-env-remote-open').textContent).toBe('Open in browser')
    fireEvent.click(screen.getByTestId('session-env-remote-open'))
    expect(request).toHaveBeenCalledWith('remote.openShareLink', {})
    await waitFor(() => expect(screen.queryByTestId('session-env-remote-menu-content')).toBeNull())
  })

  it('a failed open keeps the menu open and says so', async () => {
    const { conn } = connection(null, undefined, { opened: false, reason: 'no_host' })
    open(access(), conn)
    await screen.findByTestId('session-env-remote-qr')
    fireEvent.click(screen.getByTestId('session-env-remote-open'))
    expect((await screen.findByTestId('session-env-remote-open-failed')).textContent).toBe(
      "Couldn't open the browser. Copy the link instead.",
    )
    expect(screen.getByTestId('session-env-remote-menu-content')).toBeTruthy()
  })

  it('Copy link copies the recommended link', async () => {
    clipboard.writeClipboard.mockResolvedValue(true)
    const { conn } = connection(null)
    open(access(), conn)
    await screen.findByTestId('session-env-remote-qr')
    fireEvent.click(screen.getByTestId('session-env-remote-copy'))
    expect(clipboard.writeClipboard).toHaveBeenCalledWith(LINK)
  })

  it('with no address there is no code and both items are disabled', async () => {
    const { conn, request } = connection(null)
    open(access({ addresses: [] }), conn)
    await screen.findByTestId('session-env-remote-menu-content')
    expect(screen.queryByTestId('session-env-remote-qr')).toBeNull()
    expect(screen.getByTestId('session-env-remote-open').hasAttribute('data-disabled')).toBe(true)
    expect(screen.getByTestId('session-env-remote-copy').hasAttribute('data-disabled')).toBe(true)
    expect(request).not.toHaveBeenCalledWith('remote.currentPairing', {})
  })
})
