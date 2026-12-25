// @vitest-environment happy-dom
/** Pressing a picture of the conversation shows it at its own size over the darkened window (F-22). */
import { createElement as h, Fragment, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { I18nProvider } from '../browser/webview/i18n'
import { ImageLightboxLayer, LightboxTrigger } from '../components/assistant-ui/image-lightbox'
import { StaticMarkdown } from '../components/assistant-ui/static-markdown'
import { ToolDetailTree } from '../components/assistant-ui/tool-detail-tree'

const SRC = 'data:image/png;base64,AA=='

/** happy-dom decodes nothing, so each picture is told whether it loaded. */
function settle(img: Element, naturalWidth: number): HTMLImageElement {
  Object.defineProperty(img, 'complete', { configurable: true, value: true })
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: naturalWidth })
  return img as HTMLImageElement
}

function mount(children: ReactNode) {
  const page = (content: ReactNode) =>
    h(I18nProvider, { locale: 'en' }, h(Fragment, null, h(ImageLightboxLayer), content))
  const view = render(page(children))
  return { ...view, show: (content: ReactNode) => view.rerender(page(content)) }
}

const picture = () => screen.queryByTestId('image-lightbox-picture')

afterEach(() => {
  const close = screen.queryByTestId('image-lightbox-close')
  if (close) fireEvent.click(close)
  cleanup()
})

describe('image lightbox', () => {
  const trigger = () => h(LightboxTrigger, { label: 'shot.png' }, h('img', { src: SRC, alt: '' }))

  const openTrigger = () => {
    const button = screen.getByRole('button', { name: 'shot.png' })
    settle(button.querySelector('img')!, 627)
    button.focus()
    fireEvent.click(button)
    return button
  }

  it('shows nothing until a picture is pressed', () => {
    mount(trigger())
    expect(picture()).toBeNull()
    openTrigger()
    expect(picture()?.getAttribute('src')).toBe(SRC)
  })

  it('focuses the close button, which closes the picture and returns the focus', async () => {
    mount(trigger())
    const button = openTrigger()
    const close = screen.getByTestId('image-lightbox-close')
    expect(document.activeElement).toBe(close)
    fireEvent.click(close)
    expect(picture()).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(button))
  })

  it('returns the focus without scrolling the conversation back to the picture', async () => {
    mount(trigger())
    const focus = vi.spyOn(openTrigger(), 'focus')
    fireEvent.click(screen.getByTestId('image-lightbox-close'))
    await waitFor(() => expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]))
  })

  it('closes on a press beside the picture, not on the picture', () => {
    mount(trigger())
    openTrigger()
    fireEvent.click(picture()!)
    expect(picture()).not.toBeNull()
    fireEvent.click(screen.getByTestId('image-lightbox'))
    expect(picture()).toBeNull()
  })

  it('keeps Escape and presses from the surfaces under it', () => {
    const under = vi.fn()
    document.addEventListener('keydown', under)
    document.addEventListener('pointerdown', under)
    try {
      mount(trigger())
      openTrigger()
      fireEvent.pointerDown(picture()!)
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(picture()).toBeNull()
      expect(under).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', under)
      document.removeEventListener('pointerdown', under)
    }
  })

  it('stays open when the row that opened it unmounts', () => {
    const { show } = mount(trigger())
    openTrigger()
    act(() => show(null))
    expect(picture()?.getAttribute('src')).toBe(SRC)
  })

  it('opens nothing for a picture that failed to load', () => {
    mount(trigger())
    const button = screen.getByRole('button', { name: 'shot.png' })
    settle(button.querySelector('img')!, 0)
    fireEvent.click(button)
    expect(picture()).toBeNull()
  })
})

describe('pictures that open it', () => {
  it('a markdown picture, by press and by key', () => {
    mount(h(StaticMarkdown, { content: `![A chart](https://example.test/chart.png)` }))
    const img = settle(screen.getByRole('button', { name: 'A chart' }), 40)
    fireEvent.keyDown(img, { key: 'Enter' })
    expect(picture()?.getAttribute('src')).toBe('https://example.test/chart.png')
    expect(picture()?.getAttribute('alt')).toBe('A chart')
    fireEvent.click(screen.getByTestId('image-lightbox-close'))
    fireEvent.click(img)
    expect(picture()).not.toBeNull()
  })

  it('not a markdown picture inside a link, which follows the link', () => {
    const { container } = mount(
      h(StaticMarkdown, { content: `[![Badge](https://example.test/b.png)](https://example.test/)` }),
    )
    const img = settle(container.querySelector('a img')!, 40)
    expect(img.getAttribute('role')).toBeNull()
    fireEvent.click(img)
    expect(picture()).toBeNull()
  })

  it('a screenshot in a tool result', () => {
    mount(h(ToolDetailTree, { value: { type: 'image', image: 'AA==', mimeType: 'image/png' } }))
    const button = screen.getByRole('button', { name: 'Page screenshot' })
    settle(button.querySelector('img')!, 1280)
    fireEvent.click(button)
    expect(picture()?.getAttribute('src')).toBe(SRC)
  })
})
