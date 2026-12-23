// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { I18nProvider } from '../browser/webview/i18n'
import { en } from '../browser/webview/i18n/messages/en'
import { NexusTopBar } from '../browser/webview/topbar/NexusTopBar'
import type { RemoteConnectSource } from '../browser/webview/topbar/RemoteConnectButton'
import { qrModules, qrPath } from '../browser/webview/remote/QrCodeSvg'
import type { RemoteAccessState } from '../browser/runtimeHub/remoteAccessDriver'

const clipboard = vi.hoisted(() => ({ writeClipboard: vi.fn<(text: string) => Promise<boolean>>() }))
vi.mock('../utils/clipboard', async importOriginal => ({
  ...(await importOriginal<typeof import('../utils/clipboard')>()),
  writeClipboard: clipboard.writeClipboard,
}))

/**
 * The desktop top bar's remote-access control (F-24): a monitor icon while
 * remote access is off, whose popover switches it on after the warning; once
 * on, a QR-code icon whose wider popover keeps the switch, draws the share
 * link as a QR code, opens it in the default browser and copies it.
 */

const FRAGMENT = 'pair=p1.s3cr3t'
const LINK = `http://192.168.1.20:8765/#${FRAGMENT}`

function access(over: Partial<RemoteAccessState> = {}): RemoteAccessState {
  return {
    supported: true,
    enabled: true,
    bindAddress: '0.0.0.0',
    port: 8765,
    state: 'listening',
    // The virtual adapter comes first; the recommended address is the LAN one.
    addresses: [
      { address: '172.26.0.5', interfaceName: 'vEthernet (WSL)' },
      { address: '192.168.1.20', interfaceName: 'Wi-Fi' },
    ],
    clients: 0,
    ...over,
  }
}

function source(
  over: Partial<RemoteAccessState> = {},
  pairing: unknown = { pairId: 'p1', fragment: FRAGMENT },
  answers: {
    browser?: string | null
    opened?: unknown
    canSetAccess?: boolean
    canOpenLink?: boolean
    /** The installed app-window browsers; 'fail' rejects the request. Given, the source may open app windows. */
    appBrowsers?: string[] | 'fail'
    openedApp?: unknown
  } = {},
): RemoteConnectSource & { request: ReturnType<typeof vi.fn> } {
  const request = vi.fn(async (route: string) => {
    if (route === 'remote.currentPairing') return pairing
    if (route === 'remote.defaultBrowser') return { name: answers.browser ?? null }
    if (route === 'remote.openShareLink') return answers.opened ?? { opened: true }
    if (route === 'remote.appBrowsers') {
      if (answers.appBrowsers === 'fail') throw new Error('denied')
      return { browsers: answers.appBrowsers ?? [] }
    }
    if (route === 'remote.openShareLinkApp') return answers.openedApp ?? { opened: true }
    return {}
  })
  return {
    access: access(over),
    pairingKey: 'p1',
    connection: { request } as unknown as RemoteConnectSource['connection'],
    canSetAccess: answers.canSetAccess ?? true,
    canOpenLink: answers.canOpenLink ?? true,
    canOpenApp: answers.appBrowsers !== undefined,
    request,
  }
}

const OFF = { enabled: false, state: 'off' as const, addresses: [] }

function renderBar(props: Record<string, unknown>) {
  const onOpenSettings = vi.fn()
  const tree = (next: Record<string, unknown>) =>
    createElement(
      I18nProvider,
      { locale: 'en' as const },
      createElement(NexusTopBar, {
        catalog: null,
        selection: null,
        onSelectModel: () => {},
        onOpenSettings,
        ...next,
      } as Parameters<typeof NexusTopBar>[0]),
    )
  const { rerender } = render(tree(props))
  return { onOpenSettings, rerender: (next: Record<string, unknown>) => rerender(tree(next)) }
}

function openPopover() {
  fireEvent.click(screen.getByTestId('topbar-remote-devices'))
}

/** The module grid a rendered QR path draws, for comparing with an encoding. */
function drawnPath(): string {
  const svg = screen.getByTestId('topbar-remote-connect-qr')
  expect(svg.tagName.toLowerCase()).toBe('svg')
  return svg.querySelector('path')?.getAttribute('d') ?? ''
}

beforeEach(() => {
  clipboard.writeClipboard.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('NexusTopBar remote connect control', () => {
  it('shows while remote access is enabled with no device connected', () => {
    renderBar({ remoteConnect: source(), remoteDeviceCount: 0 })
    const button = screen.getByTestId('topbar-remote-devices')
    expect(button.getAttribute('aria-label')).toBe('Connect a device')
    expect(button.hasAttribute('data-count')).toBe(false)
  })

  it('is absent while off to a connection that may not switch it on, and on a remote client page', () => {
    renderBar({ remoteConnect: source(OFF, undefined, { canSetAccess: false }) })
    expect(screen.queryByTestId('topbar-remote-devices')).toBeNull()
    cleanup()
    renderBar({
      remoteConnect: source(),
      remoteDeviceCount: 2,
      remoteHost: { address: '192.168.1.10:47615', hostName: 'studio-pc', osName: 'Windows 11' },
      onRemoteLogOut: () => {},
    })
    expect(screen.queryByTestId('topbar-remote-devices')).toBeNull()
  })

  it('draws the recommended address link as a QR code, never as text', async () => {
    const src = source()
    renderBar({ remoteConnect: src })
    // Nothing is read, and no code is drawn, until the popover opens.
    expect(src.request).not.toHaveBeenCalled()
    expect(screen.queryByTestId('topbar-remote-connect-qr')).toBeNull()

    openPopover()
    await screen.findByTestId('topbar-remote-connect-qr')
    expect(src.request).toHaveBeenCalledWith('remote.currentPairing', {})
    expect(drawnPath()).toBe(qrPath(qrModules(LINK)))
    expect(drawnPath()).not.toBe(qrPath(qrModules(`http://172.26.0.5:8765/#${FRAGMENT}`)))
    expect(document.body.textContent).not.toContain(FRAGMENT)
    expect(document.body.innerHTML).not.toContain(FRAGMENT)
    // The popover's left edge lines up with the icon's left edge.
    expect(screen.getByTestId('topbar-remote-connect').getAttribute('data-align')).toBe('start')
  })

  it('falls back to the first address when none is recommended', async () => {
    renderBar({
      remoteConnect: source({
        addresses: [
          { address: '127.0.0.1', interfaceName: 'Loopback' },
          { address: '172.26.0.5', interfaceName: 'vEthernet (WSL)' },
        ],
      }),
    })
    openPopover()
    await screen.findByTestId('topbar-remote-connect-qr')
    expect(drawnPath()).toBe(qrPath(qrModules(`http://172.26.0.5:8765/#${FRAGMENT}`)))
  })

  it('copies exactly that link, and says when the copy fails', async () => {
    clipboard.writeClipboard.mockResolvedValueOnce(true)
    renderBar({ remoteConnect: source() })
    openPopover()
    const copy = await screen.findByTestId('topbar-remote-connect-copy')
    expect(copy.textContent).toBe('Copy link')
    fireEvent.click(copy)
    await waitFor(() => expect(copy.textContent).toBe('Copied'))
    expect(clipboard.writeClipboard).toHaveBeenCalledWith(LINK)

    clipboard.writeClipboard.mockRejectedValueOnce(new Error('denied'))
    fireEvent.click(copy)
    await waitFor(() => expect(copy.textContent).toBe('Copy failed'))
    expect(clipboard.writeClipboard).toHaveBeenLastCalledWith(LINK)

    clipboard.writeClipboard.mockResolvedValueOnce(false)
    cleanup()
    renderBar({ remoteConnect: source() })
    openPopover()
    const again = await screen.findByTestId('topbar-remote-connect-copy')
    fireEvent.click(again)
    await waitFor(() => expect(again.textContent).toBe('Copy failed'))
  })

  it.each([
    ['the listener is starting', { state: 'starting' as const }, undefined, 'Remote access is starting…'],
    ['the listener failed', { state: 'error' as const }, undefined, "Remote access couldn't start. Open its settings for details."],
    ['there is no address', { addresses: [] }, undefined, 'This computer has no network address to share yet.'],
    ['the pairing cannot be read', {}, null, "The access link isn't available. Open Remote access settings to create one."],
  ])('says so instead of drawing a code when %s', async (_name, over, pairing, note) => {
    const src = source(over, pairing === undefined ? { pairId: 'p1', fragment: FRAGMENT } : pairing)
    renderBar({ remoteConnect: src })
    openPopover()
    await waitFor(() =>
      expect(screen.getByTestId('topbar-remote-connect-note').textContent).toBe(note),
    )
    expect(screen.queryByTestId('topbar-remote-connect-qr')).toBeNull()
    expect(screen.queryByTestId('topbar-remote-connect-copy')).toBeNull()
  })

  it('reads the link again, while open, when the pairing is regenerated', async () => {
    const { rerender } = renderBar({ remoteConnect: source() })
    openPopover()
    await screen.findByTestId('topbar-remote-connect-qr')
    const next = source({}, { pairId: 'p2', fragment: 'pair=p2.n3w' })
    rerender({ remoteConnect: { ...next, pairingKey: 'p2' } })
    await waitFor(() =>
      expect(drawnPath()).toBe(qrPath(qrModules('http://192.168.1.20:8765/#pair=p2.n3w'))),
    )
  })

  it('carries the connected-device count and opens Remote access settings', async () => {
    const { onOpenSettings } = renderBar({ remoteConnect: source(), remoteDeviceCount: 2 })
    const button = screen.getByTestId('topbar-remote-devices')
    expect(button.getAttribute('data-count')).toBe('2')
    expect(button.textContent).toContain('2')
    expect(button.getAttribute('aria-label')).toBe('2 remote devices connected')

    openPopover()
    expect((await screen.findByTestId('topbar-remote-connect-devices')).textContent).toBe(
      '2 remote devices connected',
    )
    fireEvent.click(screen.getByTestId('topbar-remote-connect-settings'))
    expect(onOpenSettings).toHaveBeenCalledWith('remoteAccess')
    await waitFor(() => expect(screen.queryByTestId('topbar-remote-connect')).toBeNull())
  })

  it('ends with the switch row, whose settings entry is an icon beside the switch', async () => {
    renderBar({ remoteConnect: source() })
    openPopover()
    const copy = await screen.findByTestId('topbar-remote-connect-copy')
    const toggle = screen.getByTestId('topbar-remote-toggle')
    const settings = screen.getByTestId('topbar-remote-connect-settings')
    expect(copy.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(toggle.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(settings.parentElement).toBe(toggle.parentElement)
    expect(settings.textContent).toBe('')
    expect(settings.getAttribute('aria-label')).toBe('Remote access settings')
    expect(settings.getAttribute('title')).toBeNull()
    fireEvent.focus(settings)
    expect((await screen.findByRole('tooltip')).textContent).toBe('Remote access settings')
    expect(screen.getByText('Remote access').parentElement).toBe(toggle.parentElement)
  })

  it('while off, is a monitor icon offering to enable remote access, with only the switch inside', async () => {
    const src = source(OFF)
    renderBar({ remoteConnect: src })
    const button = screen.getByTestId('topbar-remote-devices')
    expect(button.getAttribute('aria-label')).toBe('Enable remote access')
    expect(button.getAttribute('data-remote')).toBe('off')
    expect(button.querySelector('.lucide-monitor')).not.toBeNull()
    openPopover()
    const toggle = await screen.findByTestId('topbar-remote-toggle')
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByTestId('topbar-remote-connect').getAttribute('data-remote')).toBe('off')
    expect(screen.queryByTestId('topbar-remote-connect-qr')).toBeNull()
    expect(screen.queryByTestId('topbar-remote-connect-copy')).toBeNull()
    expect(src.request).not.toHaveBeenCalled()
  })

  it('switches on only after the warning, then grows into the share panel and changes the icon', async () => {
    const src = source(OFF)
    const { rerender } = renderBar({ remoteConnect: src })
    openPopover()
    fireEvent.click(await screen.findByTestId('topbar-remote-toggle'))
    const confirm = await screen.findByTestId('topbar-remote-enable-confirm')
    expect(confirm.textContent).toContain('Enable')
    // Cancel leaves it off and sends nothing.
    fireEvent.click(screen.getByText('Cancel'))
    expect(screen.queryByTestId('topbar-remote-enable-confirm')).toBeNull()
    expect(src.request).not.toHaveBeenCalled()
    // Switching back while the warning shows cancels it too, sending nothing.
    fireEvent.click(screen.getByTestId('topbar-remote-toggle'))
    await screen.findByTestId('topbar-remote-enable-confirm')
    expect(document.activeElement).toBe(screen.getByTestId('topbar-remote-enable-confirm-button'))
    fireEvent.click(screen.getByTestId('topbar-remote-toggle'))
    expect(screen.queryByTestId('topbar-remote-enable-confirm')).toBeNull()
    expect(src.request).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('topbar-remote-toggle'))
    fireEvent.click(await screen.findByTestId('topbar-remote-enable-confirm-button'))
    await waitFor(() => expect(src.request).toHaveBeenCalledWith('remote.setAccess', { enabled: true }))

    // The published state turns it on: same popover, now the share panel.
    const on = source({}, undefined, { browser: 'Google Chrome' })
    rerender({ remoteConnect: on })
    await screen.findByTestId('topbar-remote-connect-qr')
    expect(screen.getByTestId('topbar-remote-connect').getAttribute('data-remote')).toBe('on')
    expect(screen.getByTestId('topbar-remote-toggle').getAttribute('aria-checked')).toBe('true')
    const button = screen.getByTestId('topbar-remote-devices')
    expect(button.getAttribute('data-remote')).toBe('on')
    expect(button.querySelector('.lucide-qr-code')).not.toBeNull()
    await waitFor(() =>
      expect(screen.getByTestId('topbar-remote-connect-open').textContent).toBe('Open in Google Chrome'),
    )
  })

  it('switches off at once with nobody connected, and asks first with devices connected', async () => {
    const idle = source()
    renderBar({ remoteConnect: idle })
    openPopover()
    fireEvent.click(await screen.findByTestId('topbar-remote-toggle'))
    await waitFor(() => expect(idle.request).toHaveBeenCalledWith('remote.setAccess', { enabled: false }))
    cleanup()

    const busy = source({ clients: 2 })
    renderBar({ remoteConnect: busy, remoteDeviceCount: 2 })
    openPopover()
    fireEvent.click(await screen.findByTestId('topbar-remote-toggle'))
    await screen.findByTestId('topbar-remote-disable-confirm')
    expect(busy.request).not.toHaveBeenCalledWith('remote.setAccess', { enabled: false })
    fireEvent.click(screen.getByTestId('topbar-remote-disable-confirm-button'))
    await waitFor(() => expect(busy.request).toHaveBeenCalledWith('remote.setAccess', { enabled: false }))
  })

  it('says so when the switch request fails', async () => {
    const src = source()
    src.request.mockImplementation(async (route: string) => {
      if (route === 'remote.setAccess') throw new Error('denied')
      return route === 'remote.currentPairing' ? { pairId: 'p1', fragment: FRAGMENT } : {}
    })
    renderBar({ remoteConnect: src })
    openPopover()
    fireEvent.click(await screen.findByTestId('topbar-remote-toggle'))
    expect((await screen.findByTestId('topbar-remote-toggle-failed')).textContent).toBe(
      "Couldn't change remote access. Open its settings for details.",
    )
  })

  it('opens the link in the default browser through the runtime, sending no URL', async () => {
    const src = source()
    renderBar({ remoteConnect: src })
    openPopover()
    const open = await screen.findByTestId('topbar-remote-connect-open')
    expect(open.textContent).toBe('Open in browser')
    fireEvent.click(open)
    expect(src.request).toHaveBeenCalledWith('remote.openShareLink', {})
    await waitFor(() => expect(screen.queryByTestId('topbar-remote-connect')).toBeNull())
  })

  it('offers no Open item, and asks no browser name, to a connection that may not open the link', async () => {
    const src = source({}, undefined, { canOpenLink: false })
    renderBar({ remoteConnect: src })
    openPopover()
    await screen.findByTestId('topbar-remote-connect-copy')
    expect(screen.queryByTestId('topbar-remote-connect-open')).toBeNull()
    expect(src.request).not.toHaveBeenCalledWith('remote.defaultBrowser', {})
  })

  it('a failed open keeps the popover open and says so', async () => {
    renderBar({ remoteConnect: source({}, undefined, { opened: { opened: false, reason: 'no_host' } }) })
    openPopover()
    fireEvent.click(await screen.findByTestId('topbar-remote-connect-open'))
    expect((await screen.findByTestId('topbar-remote-connect-open-failed')).textContent).toBe(
      "Couldn't open the browser. Copy the link instead.",
    )
    expect(screen.getByTestId('topbar-remote-connect')).toBeTruthy()
  })

  it('offers one app-window button per installed browser, in place of the default-browser item', async () => {
    const src = source({}, undefined, { appBrowsers: ['chrome', 'edge'] })
    renderBar({ remoteConnect: src })
    openPopover()
    const row = await screen.findByTestId('topbar-remote-connect-open-app')
    expect(row.textContent).toBe('Open in an app window')
    expect(screen.getByTestId('topbar-remote-connect-open-chrome').getAttribute('aria-label')).toBe('Open in Google Chrome')
    expect(screen.getByTestId('topbar-remote-connect-open-edge').getAttribute('aria-label')).toBe('Open in Microsoft Edge')
    expect(row.querySelectorAll('button')).toHaveLength(2)
    expect(row.querySelector('[data-browser="chrome"]')).not.toBeNull()
    expect(row.querySelector('[data-browser="edge"]')).not.toBeNull()
    expect(screen.queryByTestId('topbar-remote-connect-open')).toBeNull()
    expect(src.request).not.toHaveBeenCalledWith('remote.defaultBrowser', {})
  })

  it('shows only the browser that is installed', async () => {
    renderBar({ remoteConnect: source({}, undefined, { appBrowsers: ['edge'] }) })
    openPopover()
    await screen.findByTestId('topbar-remote-connect-open-edge')
    expect(screen.queryByTestId('topbar-remote-connect-open-chrome')).toBeNull()
    expect(screen.getByTestId('topbar-remote-connect-open-app').querySelectorAll('button')).toHaveLength(1)
  })

  it('opens the link in the pressed browser through the runtime, sending only its id', async () => {
    const src = source({}, undefined, { appBrowsers: ['chrome', 'edge'] })
    renderBar({ remoteConnect: src })
    openPopover()
    fireEvent.click(await screen.findByTestId('topbar-remote-connect-open-edge'))
    expect(src.request).toHaveBeenCalledWith('remote.openShareLinkApp', { browser: 'edge' })
    expect(src.request).not.toHaveBeenCalledWith('remote.openShareLink', {})
    await waitFor(() => expect(screen.queryByTestId('topbar-remote-connect')).toBeNull())
  })

  it('a failed app-window open keeps the popover open and says so', async () => {
    renderBar({
      remoteConnect: source({}, undefined, { appBrowsers: ['chrome'], openedApp: { opened: false, reason: 'refused:UI_ERROR' } }),
    })
    openPopover()
    fireEvent.click(await screen.findByTestId('topbar-remote-connect-open-chrome'))
    expect((await screen.findByTestId('topbar-remote-connect-open-failed')).textContent).toBe(
      "Couldn't open the browser. Copy the link instead.",
    )
    expect(screen.getByTestId('topbar-remote-connect')).toBeTruthy()
  })

  it('falls back to the default browser when no app-window browser is installed or the list cannot be read', async () => {
    const none = source({}, undefined, { appBrowsers: [], browser: 'Firefox' })
    renderBar({ remoteConnect: none })
    openPopover()
    await screen.findByTestId('topbar-remote-connect-open')
    await waitFor(() => expect(screen.getByTestId('topbar-remote-connect-open').textContent).toBe('Open in Firefox'))
    expect(screen.queryByTestId('topbar-remote-connect-open-app')).toBeNull()
    cleanup()

    const failing = source({}, undefined, { appBrowsers: 'fail' })
    renderBar({ remoteConnect: failing })
    openPopover()
    fireEvent.click(await screen.findByTestId('topbar-remote-connect-open'))
    expect(failing.request).toHaveBeenCalledWith('remote.openShareLink', {})
    expect(failing.request).not.toHaveBeenCalledWith('remote.openShareLinkApp', expect.anything())
  })

  it('the QR code and Copy link keep the shared address beside the app-window buttons', async () => {
    renderBar({ remoteConnect: source({}, undefined, { appBrowsers: ['chrome', 'edge'] }) })
    openPopover()
    await screen.findByTestId('topbar-remote-connect-open-app')
    await waitFor(() => expect(drawnPath()).toBe(qrPath(qrModules(LINK))))
    clipboard.writeClipboard.mockResolvedValueOnce(true)
    fireEvent.click(screen.getByTestId('topbar-remote-connect-copy'))
    await waitFor(() => expect(clipboard.writeClipboard).toHaveBeenCalledWith(LINK))
    // The popover never prints a link, the loopback one included.
    expect(screen.getByTestId('topbar-remote-connect').textContent).not.toContain('127.0.0.1')
  })

  it('closes on Escape and returns focus to the button', async () => {
    renderBar({ remoteConnect: source() })
    openPopover()
    await screen.findByTestId('topbar-remote-connect-qr')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('topbar-remote-connect')).toBeNull())
    expect(document.activeElement).toBe(screen.getByTestId('topbar-remote-devices'))
  })
})

describe('a listener for this computer alone', () => {
  it('shows no link, and lets other devices in only after the usual warning', async () => {
    const made = source({ enabled: true, state: 'listening', bindAddress: '127.0.0.1' })
    renderBar({ remoteConnect: made })
    openPopover()
    expect(screen.queryByTestId('topbar-remote-connect-qr')).toBeNull()
    fireEvent.click(screen.getByTestId('remote-local-only-allow'))
    expect(screen.getByTestId('remote-local-only-confirm').textContent).toContain(en['settings.remoteAccess.confirmEnableBody'])
    expect(made.request).not.toHaveBeenCalledWith('remote.setAccess', expect.anything())
    fireEvent.click(screen.getByTestId('remote-local-only-confirm-button'))
    expect(made.request).toHaveBeenCalledWith('remote.setAccess', { enabled: true })
  })
})
