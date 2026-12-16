// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement, useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'

import { ComposerModePicker, PermissionModeProvider } from '../components/assistant-ui/thread'
import { MENU_VIEWPORT_MARGIN, useMenuRoomAbove } from '../components/assistant-ui/use-menu-room-above'

/**
 * Menus that open upward from the composer fit the room above their anchor
 * and scroll instead of running off the top of the window; Radix menus and
 * popovers fit the room their popper reports.
 */

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function anchorAt(top: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ top, bottom: top + 20, left: 0, right: 100, width: 100, height: 20, x: 0, y: top, toJSON() {} }) as DOMRect,
  )
}

function Upward({ open, cap }: { open: boolean; cap?: number }) {
  const ref = useRef<HTMLDivElement>(null)
  useMenuRoomAbove(ref, open, cap)
  return createElement(
    'div',
    { className: 'anchor', style: { position: 'relative' } },
    open ? createElement('div', { ref, className: 'menu', style: { marginBottom: '4px' } }) : null,
  )
}

const menu = (c: HTMLElement) => c.querySelector('.menu') as HTMLElement

describe('useMenuRoomAbove', () => {
  it('caps the menu to the room above its anchor and makes it scroll', () => {
    anchorAt(120)
    const { container } = render(createElement(Upward, { open: true }))
    expect(menu(container).style.maxHeight).toBe(`${120 - 4 - MENU_VIEWPORT_MARGIN}px`)
    expect(menu(container).style.overflowY).toBe('auto')
  })

  it('keeps the smaller of its own cap and the room', () => {
    anchorAt(1000)
    const { container } = render(createElement(Upward, { open: true, cap: 288 }))
    expect(menu(container).style.maxHeight).toBe('288px')
  })

  it('refits when the window resizes', () => {
    anchorAt(500)
    const { container } = render(createElement(Upward, { open: true }))
    anchorAt(60)
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(menu(container).style.maxHeight).toBe(`${60 - 4 - MENU_VIEWPORT_MARGIN}px`)
  })

  it('refits when the anchor moves without a window resize', () => {
    const observed: ResizeObserverCallback[] = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { observed.push(cb) }
      observe() {}
      disconnect() {}
    })
    anchorAt(500)
    const { container } = render(createElement(Upward, { open: true }))
    anchorAt(80)
    act(() => {
      observed.forEach((cb) => cb([], {} as ResizeObserver))
    })
    expect(menu(container).style.maxHeight).toBe(`${80 - 4 - MENU_VIEWPORT_MARGIN}px`)
    vi.unstubAllGlobals()
  })

  it('never goes negative when the anchor is at the very top', () => {
    anchorAt(0)
    const { container } = render(createElement(Upward, { open: true }))
    expect(menu(container).style.maxHeight).toBe('0px')
  })
})

describe('composer permission-mode menu', () => {
  it('opens capped to the room above the pill', () => {
    anchorAt(100)
    const { container } = render(
      createElement(
        PermissionModeProvider,
        { value: { mode: 'default', isActive: true, setMode: vi.fn(), bypassDisabled: false, known: true } },
        createElement(ComposerModePicker),
      ),
    )
    fireEvent.click(container.querySelector('.aui-composer-mode-pill') as HTMLElement)
    const list = container.querySelector('.aui-composer-mode-menu') as HTMLElement
    expect(list.style.overflowY).toBe('auto')
    expect(parseFloat(list.style.maxHeight)).toBeLessThanOrEqual(100 - MENU_VIEWPORT_MARGIN)
  })
})

describe('Radix menus and popovers', () => {
  const root = join(__dirname, '..')
  it('popover content fits the popper height and scrolls', () => {
    const src = readFileSync(join(root, 'components/ui/popover.tsx'), 'utf8')
    expect(src).toContain('max-h-(--radix-popover-content-available-height) overflow-y-auto')
  })
  it('every dropdown and context menu fits the popper height and scrolls', () => {
    const css = readFileSync(join(root, 'styles/globals.css'), 'utf8')
    const rule = css.slice(css.indexOf('[data-radix-menu-content] {'))
    expect(rule).toContain('--radix-dropdown-menu-content-available-height')
    expect(rule).toContain('--radix-context-menu-content-available-height')
    expect(rule).toContain('overflow-y: auto')
    // The height sits in a layer so a menu's own smaller max-h utility wins.
    const layered = css.slice(css.lastIndexOf('@layer components {', css.indexOf('[data-radix-menu-content] {')))
    expect(layered.indexOf('max-height')).toBeLessThan(layered.indexOf('overflow-y: auto'))
  })
})
