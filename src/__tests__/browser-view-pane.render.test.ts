// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { BrowserTabPictureArea } from '../browser/webview/browserView/BrowserTabPictureArea'
import { useBrowserTabPicture, type BrowserViewConnection } from '../browser/webview/browserView/browserViewClient'
import { BrowserTabStrip, BrowserAddressBar } from '../browser/webview/panes/BrowserPaneChrome'

// The browser pane on a paired device (F-24): the picture or a line saying why there is none, tabs
// without close buttons, and an address it shows but does not take.

describe('browser pane on a paired device', () => {
  afterEach(() => cleanup())

  it('shows the latest picture, scaled to fit', () => {
    render(
      createElement(BrowserTabPictureArea, {
        picture: { kind: 'frame', frame: { tabId: 1, seq: 4, mime: 'image/jpeg', data: 'QUJD', width: 10, height: 10 } },
        title: 'Docs',
      }),
    )
    const img = screen.getByTestId('browser-view-picture') as HTMLImageElement
    expect(img.getAttribute('src')).toBe('data:image/jpeg;base64,QUJD')
    expect(img.getAttribute('alt')).toBe('Picture of Docs')
    expect(img.dataset.seq).toBe('4')
  })

  it.each([
    [{ kind: 'waiting' }, 'Waiting for a picture from the desktop.'],
    [{ kind: 'ended', reason: 'tab_closed' }, 'This tab is no longer open on the desktop.'],
    [{ kind: 'ended', reason: 'disabled' }, 'The desktop turned off showing its browser tabs.'],
    [{ kind: 'ended', reason: 'host_gone' }, "This tab can't be shown right now."],
    [{ kind: 'failed', reason: 'limit' }, 'This device is already showing as many tabs as it can.'],
    [{ kind: 'failed', reason: 'not_found' }, 'This tab is no longer open on the desktop.'],
  ] as const)('says why there is no picture: %o', (picture, text) => {
    render(createElement(BrowserTabPictureArea, { picture, title: 'Docs' }))
    expect(screen.getByTestId('browser-view-status').textContent).toBe(text)
    expect(screen.queryByTestId('browser-view-picture')).toBeNull()
  })

  it('reports the area size so the watch can ask for a picture that fits', () => {
    const sizes: Array<{ width: number; height: number }> = []
    const original = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = () =>
      ({ width: 390, height: 600, top: 0, left: 0, right: 390, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    try {
      render(createElement(BrowserTabPictureArea, { picture: { kind: 'waiting' }, title: 'Docs', onSize: s => sizes.push(s) }))
      expect(sizes).toEqual([{ width: 390, height: 600 }])
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original
    }
  })

  it('watches the tab at the size the pane gives', async () => {
    const requests: Array<{ route: string; payload: unknown }> = []
    const connection = {
      request: async (route: string, payload: unknown) => {
        requests.push({ route, payload })
        return route === 'browserView.watch' ? { watchId: 'w1' } : { ok: true }
      },
      subscribe: () => () => undefined,
    } as unknown as BrowserViewConnection
    const open = async () => connection
    const target = { sessionId: 's1', tabId: 3, maxWidth: 390, maxHeight: 600 }
    const { result } = renderHook(() => useBrowserTabPicture(open, target))
    await vi.waitFor(() =>
      expect(requests[0]).toEqual({
        route: 'browserView.watch',
        payload: { sessionId: 's1', tabId: 3, maxWidth: 390, maxHeight: 600 },
      }),
    )
    expect(result.current).toEqual({ kind: 'waiting' })
  })

  it('a strip without a close handler draws no close buttons', () => {
    render(
      createElement(BrowserTabStrip, {
        tabs: [{ id: 1, title: 'Docs', url: 'https://example.com', active: true }],
        onActivate: () => undefined,
      }),
    )
    expect(screen.getByTestId('pane-browser-tab-activate:1')).not.toBeNull()
    expect(screen.queryByTestId('pane-browser-tab-close:1')).toBeNull()
  })

  it('a read-only address field shows the tab address and takes no edits', () => {
    const navigated: string[] = []
    render(
      createElement(BrowserAddressBar, {
        tab: { id: 1, title: 'Docs', url: 'https://example.com/a', active: true },
        onNavigate: (_tabId, text) => {
          navigated.push(text)
        },
        readOnly: true,
      }),
    )
    const field = screen.getByTestId('pane-browser-address') as HTMLInputElement
    expect(field.readOnly).toBe(true)
    expect(field.value).toBe('https://example.com/a')
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(navigated).toEqual([])
  })
})
