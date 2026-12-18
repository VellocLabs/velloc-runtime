// @vitest-environment happy-dom
/**
 * Native `title=` tooltips are drawn by the shared tooltip layer (F-22): the
 * native title is parked while hovered or focused, one styled tooltip shows,
 * and the title comes back on leave, blur, removal and unmount.
 */
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import {
  TITLE_TOOLTIP_DELAY_MS,
  TitleTooltipLayer,
} from '../components/ui/title-tooltip-layer'

function over(el: Element, from: Element | null = null) {
  act(() => {
    el.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: from }))
  })
}
function out(el: Element, to: Element | null = null) {
  act(() => {
    el.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: to }))
  })
}
function elapse(ms = TITLE_TOOLTIP_DELAY_MS) {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}
const tip = () => document.querySelector('[role="tooltip"]')

function mount(html: string) {
  const host = document.createElement('div')
  host.innerHTML = html
  document.body.appendChild(host)
  const view = render(createElement(TitleTooltipLayer))
  return { host, view }
}

describe('TitleTooltipLayer', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    cleanup()
    document.body.innerHTML = ''
    vi.useRealTimers()
  })

  it('shows the styled tooltip after the delay and hides it on leave', () => {
    const { host } = mount('<button id="b" title="Copy path">x</button>')
    const b = host.querySelector('#b')!
    over(b)
    expect(b.hasAttribute('title')).toBe(false)
    expect(b.getAttribute('data-nexus-title')).toBe('Copy path')
    expect(tip()).toBeNull()
    elapse()
    expect(tip()?.textContent).toBe('Copy path')
    expect(tip()?.className).toContain('bg-tooltip')
    expect(tip()?.className).toContain('text-tooltip-foreground')
    out(b)
    expect(tip()).toBeNull()
    expect(b.getAttribute('title')).toBe('Copy path')
    expect(b.hasAttribute('data-nexus-title')).toBe(false)
  })

  it('shows for a hover inside the titled element and ignores empty titles', () => {
    const { host } = mount('<div title=" "><span id="e">e</span></div><div title="Row"><span id="c">c</span></div>')
    over(host.querySelector('#e')!)
    elapse()
    expect(tip()).toBeNull()
    over(host.querySelector('#c')!)
    elapse()
    expect(tip()?.textContent).toBe('Row')
  })

  it('shows on keyboard focus and restores on blur', () => {
    const { host } = mount('<button id="b" title="Stop">x</button>')
    const b = host.querySelector<HTMLButtonElement>('#b')!
    act(() => b.focus())
    elapse()
    expect(tip()?.textContent).toBe('Stop')
    act(() => b.blur())
    expect(tip()).toBeNull()
    expect(b.getAttribute('title')).toBe('Stop')
  })

  it('nested titles: the innermost wins, the outer is restored', () => {
    const { host } = mount('<div id="o" title="Outer"><button id="i" title="Inner">x</button></div>')
    const o = host.querySelector('#o')!
    const i = host.querySelector('#i')!
    over(o)
    elapse()
    expect(tip()?.textContent).toBe('Outer')
    out(o, i)
    over(i, o)
    expect(o.getAttribute('title')).toBe('Outer')
    expect(tip()?.textContent).toBe('Inner')
    out(i, o)
    over(o, i)
    expect(i.getAttribute('title')).toBe('Inner')
    expect(tip()?.textContent).toBe('Outer')
  })

  it('removing the hovered element hides the tooltip and restores its title', async () => {
    const { host } = mount('<button id="b" title="Gone">x</button>')
    const b = host.querySelector('#b')!
    over(b)
    elapse()
    expect(tip()).not.toBeNull()
    await act(async () => {
      b.remove()
      await Promise.resolve()
    })
    expect(tip()).toBeNull()
    expect(b.getAttribute('title')).toBe('Gone')
  })

  it('unmounting the layer restores a parked title', () => {
    const { host, view } = mount('<button id="b" title="Keep">x</button>')
    const b = host.querySelector('#b')!
    over(b)
    view.unmount()
    expect(b.getAttribute('title')).toBe('Keep')
  })

  it('skips webviews and iframes', () => {
    const { host } = mount('<webview id="w" title="Page"></webview><iframe id="f" title="Frame"></iframe>')
    over(host.querySelector('#w')!)
    over(host.querySelector('#f')!)
    elapse()
    expect(tip()).toBeNull()
    expect(host.querySelector('#w')!.getAttribute('title')).toBe('Page')
    expect(host.querySelector('#f')!.getAttribute('title')).toBe('Frame')
  })
  it('a click focusing the element does not reopen the tooltip', () => {
    const { host } = mount('<button id="b" title="Run">x</button>')
    const b = host.querySelector<HTMLButtonElement>('#b')!
    over(b)
    elapse()
    act(() => {
      b.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      b.focus()
    })
    elapse()
    expect(tip()).toBeNull()
    expect(b.getAttribute('title')).toBe('Run')
  })

  it('an element named only by its title keeps that name while parked', () => {
    const { host } = mount('<button id="i" title="Stop"></button><button id="t" title="More">Text</button>')
    const icon = host.querySelector('#i')!
    over(icon)
    expect(icon.getAttribute('aria-label')).toBe('Stop')
    out(icon)
    expect(icon.hasAttribute('aria-label')).toBe(false)
    const text = host.querySelector('#t')!
    over(text)
    expect(text.hasAttribute('aria-label')).toBe(false)
  })

  it('a title changed while hovered updates the tooltip and stays parked', async () => {
    const { host } = mount('<button id="b" title="Restart">x</button>')
    const b = host.querySelector('#b')!
    over(b)
    elapse()
    await act(async () => {
      b.setAttribute('title', 'Restart failed')
      await Promise.resolve()
    })
    expect(b.hasAttribute('title')).toBe(false)
    expect(tip()?.textContent).toBe('Restart failed')
    out(b)
    expect(b.getAttribute('title')).toBe('Restart failed')
  })

  it('only a scroll that moves the element hides the tooltip', () => {
    const { host } = mount('<div id="other"></div><div id="pane"><button id="b" title="Pin">x</button></div>')
    const b = host.querySelector('#b')!
    over(b)
    elapse()
    act(() => {
      host.querySelector('#other')!.dispatchEvent(new Event('scroll'))
    })
    expect(tip()?.textContent).toBe('Pin')
    act(() => {
      host.querySelector('#pane')!.dispatchEvent(new Event('scroll'))
    })
    expect(tip()).toBeNull()
  })
})
