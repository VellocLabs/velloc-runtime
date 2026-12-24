// @vitest-environment happy-dom
/**
 * Where the call bar stands (F-24): beside the message box when there is room,
 * above it when there is not, in the corner on a screen without one.
 */
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '../browser/webview/i18n'
import { clearVoiceCall, publishVoiceCall } from '../browser/webview/remote/activeVoiceCall'
import { VoiceCallBar } from '../components/assistant-ui/voice-call-bar'
import { CALL_BAR_ROOM, callBarPlace, useCallBarPlace, type Box } from '../components/assistant-ui/voice-call-bar-place'

const box = (left: number, top: number, right: number, bottom: number): Box => ({ left, top, right, bottom })

describe('callBarPlace', () => {
  const page = box(0, 0, 1920, 1000)
  const thread = box(280, 40, 1920, 1000)

  it('stands right of the message box, against the bottom edge of the conversation', () => {
    const footer = box(748, 840, 1452, 1000)
    expect(callBarPlace(page, thread, footer)).toEqual({ at: 'beside', right: 12, bottom: 12, maxWidth: 444 })
    // With a pane at the end, the bar stays in the conversation's column.
    expect(callBarPlace(box(0, 0, 2320, 1000), thread, footer)).toMatchObject({ at: 'beside', right: 412 })
  })

  it('goes above the message box and the button centred over it once the side is too narrow', () => {
    const withRoom = (room: number) =>
      callBarPlace(page, thread, box(1920 - room - 24 - 704, 840, 1920 - room - 24, 1000))
    expect(withRoom(CALL_BAR_ROOM).at).toBe('beside')
    expect(withRoom(CALL_BAR_ROOM - 1)).toEqual({ at: 'above', right: 0, bottom: 56, maxWidth: 576 })
    expect(callBarPlace(box(0, 0, 400, 800), box(0, 40, 400, 800), box(8, 640, 392, 800)).maxWidth).toBe(384)
  })

  it('goes above the greeting of an empty session', () => {
    const place = callBarPlace(box(0, 0, 400, 800), box(0, 40, 400, 800), box(8, 400, 392, 560), box(8, 336, 392, 376))
    expect(place.bottom).toBe(72)
  })

  it('stays in the view over a message box as tall as it', () => {
    const place = callBarPlace(box(0, 0, 600, 300), box(0, 40, 600, 300), box(0, 60, 600, 300))
    expect(60 - place.bottom - 40).toBe(48)
  })

  it('stands in the page corner where no message box is on screen', () => {
    expect(callBarPlace(page, null, null)).toEqual({ at: 'corner', right: 12, bottom: 12, maxWidth: 576 })
    expect(callBarPlace(box(0, 0, 375, 700), null, null).maxWidth).toBe(351)
  })
})

describe('useCallBarPlace', () => {
  const thread = (id: string) =>
    `<div class="aui-thread-root" id="${id}"><div class="aui-thread-viewport-footer"></div></div>`
  const lay = (element: Element, at: Box) => {
    element.getBoundingClientRect = () =>
      ({ ...at, width: at.right - at.left, height: at.bottom - at.top }) as DOMRect
  }
  const layThread = (id: string, thread: Box, footer: Box) => {
    lay(document.getElementById(id)!, thread)
    lay(document.querySelector(`#${id} > div`)!, footer)
  }

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    document.body.innerHTML = ''
    Reflect.deleteProperty(document.documentElement, 'getBoundingClientRect')
  })

  it('follows the main conversation on screen, not a hidden one or a side chat, and lets go of it', () => {
    vi.useFakeTimers()
    document.body.innerHTML = `${thread('side')}<div data-slot="pane-chat-content">${thread('hidden')}${thread('shown')}</div>`
    lay(document.documentElement, box(0, 0, 1920, 1000))
    layThread('side', box(1500, 40, 1920, 1000), box(1510, 800, 1910, 1000))
    layThread('hidden', box(0, 0, 0, 0), box(0, 0, 0, 0))
    layThread('shown', box(280, 40, 1920, 1000), box(748, 840, 1452, 1000))
    const view = renderHook(({ shown }) => useCallBarPlace(shown), { initialProps: { shown: true } })
    expect(view.result.current).toEqual({ at: 'beside', seat: null, style: { right: 12, bottom: 12, maxWidth: 444 } })

    // The column narrows with nothing rendered again.
    layThread('shown', box(280, 40, 1200, 1000), box(388, 840, 1092, 1000))
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(view.result.current).toMatchObject({ at: 'above', style: { right: 0, bottom: 'calc(100% + 56px)' } })
    expect(view.result.current.seat).toBe(document.querySelector('#shown > div'))

    view.rerender({ shown: false })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives way to a pane that floats over the end of the conversation', () => {
    vi.useFakeTimers()
    document.body.innerHTML = `<div data-slot="pane-chat-content">${thread('main')}</div><div data-pane-slot="files" id="pane"></div>`
    lay(document.documentElement, box(0, 0, 2600, 1000))
    layThread('main', box(280, 40, 2600, 1000), box(1088, 840, 1792, 1000))
    const pane = document.getElementById('pane')!
    lay(pane, box(2200, 40, 2600, 1000))
    const view = renderHook(() => useCallBarPlace(true))
    const paneMovesTo = (at: Box) => {
      lay(pane, at)
      act(() => {
        vi.advanceTimersByTime(500)
      })
    }
    expect(view.result.current).toMatchObject({ at: 'beside', style: { right: 412, maxWidth: 384 } })
    paneMovesTo(box(1900, 40, 2600, 1000))
    expect(view.result.current.at).toBe('above')
    // Over the message box itself: that box is out of view.
    paneMovesTo(box(1500, 40, 2600, 1000))
    expect(view.result.current.at).toBe('corner')
    // At the conversation's start it takes nothing from the end.
    paneMovesTo(box(280, 40, 900, 1000))
    expect(view.result.current).toMatchObject({ at: 'beside', style: { right: 12 } })
  })

  it("stands by a maximized side chat's own message box", () => {
    document.body.innerHTML = `<div data-slot="pane-chat-content">${thread('main')}</div><div data-pane-slot="sidechat" id="pane">${thread('side')}</div>`
    lay(document.documentElement, box(0, 0, 1000, 1000))
    layThread('main', box(0, 0, 0, 0), box(0, 0, 0, 0))
    lay(document.getElementById('pane')!, box(280, 40, 1000, 1000))
    layThread('side', box(280, 80, 1000, 1000), box(290, 840, 990, 1000))
    const view = renderHook(() => useCallBarPlace(true))
    expect(view.result.current).toMatchObject({ at: 'above', seat: document.querySelector('#side > div') })
  })

  it('draws the bar in the footer above the message box, and in the page elsewhere', () => {
    vi.useFakeTimers()
    document.body.innerHTML = `<div data-slot="pane-chat-content">${thread('shown')}</div>`
    lay(document.documentElement, box(0, 0, 800, 1000))
    layThread('shown', box(0, 40, 800, 1000), box(48, 840, 752, 1000))
    const owner = {}
    publishVoiceCall({ owner, sessionId: 'a', onScreen: false, mode: 'listening', muted: false, failure: null, setMuted: () => {}, end: () => {} })
    render(createElement(I18nProvider, { locale: 'en' as const }, createElement(VoiceCallBar, { titleOf: () => 'Parser fix', onOpenSession: () => {} })))
    const footer = document.querySelector('#shown > div')!
    const bar = () => screen.getByTestId('voice-call-bar')
    expect(footer.contains(bar())).toBe(true)
    expect([bar().dataset.callBar, bar().style.right, bar().style.maxWidth]).toEqual(['above', '0px', '576px'])

    layThread('shown', box(0, 0, 0, 0), box(0, 0, 0, 0))
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(footer.contains(bar())).toBe(false)
    expect([bar().dataset.callBar, bar().style.right, bar().style.bottom]).toEqual(['corner', '12px', '12px'])
    act(() => clearVoiceCall(owner))
    expect(screen.queryByTestId('voice-call-bar')).toBeNull()
  })
})
