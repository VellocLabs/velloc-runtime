// @vitest-environment happy-dom
/** An empty conversation's group stands in the middle of the view and does not jump (F-17). */
import { createElement, useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { groupTop, useEmptyConversationPlace } from '../components/assistant-ui/empty-conversation-place'

const PADDING = 48
const layout = { view: 800, greeting: 60, box: 100, under: 0 }
const heightOf = (element: Element): number => {
  if (element.matches('.view')) return layout.view
  if (element.matches('.aui-composer-root')) return layout.box
  if (element.matches('.greeting')) return layout.greeting
  if (element.matches('.under')) return layout.under
  return 0
}
const topOf = (element: Element): number => {
  if (element.matches('.view')) return 0
  const group = element.closest<HTMLElement>('.group')!
  let top = PADDING + (parseFloat(group.style.marginTop) || 0)
  for (let before = element.previousElementSibling; element !== group && before; before = before.previousElementSibling) top += heightOf(before)
  return top
}

function Page({ isEmpty = true, isKnown = true, sessionId = 's1' }) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const { attach, isHidden } = useEmptyConversationPlace({ viewportRef, isEmpty, isKnown, sessionId })
  return createElement('div', { className: 'view', ref: viewportRef },
    createElement('div', { className: 'group', ref: attach, 'data-hidden': isHidden },
      createElement('div', { className: 'greeting' }),
      createElement('div', { className: 'aui-composer-root' }),
      createElement('div', { className: 'under' })))
}
const group = () => document.querySelector<HTMLElement>('.group')!
const isHidden = () => group().dataset.hidden === 'true'

beforeEach(() => {
  Object.assign(layout, { view: 800, greeting: 60, box: 100, under: 0 })
  vi.useFakeTimers()
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return heightOf(this) })
  // The scrollbar of a view that overflows takes room inside it.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() =>
    layout.greeting + layout.box + layout.under > layout.view ? 694 : 700)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(700)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return heightOf(this) })
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) { return topOf(this) })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return new DOMRect(0, topOf(this), 700, heightOf(this))
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('the place of an empty conversation', () => {
  it('is the middle, and the top once the group is taller than the view', () => {
    expect(groupTop(800, 200)).toBe(300)
    expect(groupTop(300, 700)).toBe(16)
  })

  it('has as much room over the group as under it, with or without cards', () => {
    const page = render(createElement(Page))
    expect(topOf(group())).toBe((800 - 160) / 2)
    layout.under = 240
    page.rerender(createElement(Page))
    expect(topOf(group())).toBe((800 - 400) / 2)
  })

  it('keeps the greeting where it is while the message grows and shrinks', () => {
    const page = render(createElement(Page))
    const before = topOf(group())
    for (const box of [160, 260, 900, 700, 100]) {
      layout.box = box
      page.rerender(createElement(Page))
      expect(topOf(group())).toBe(before)
    }
  })

  it('is taken again for a view of another size', () => {
    const page = render(createElement(Page))
    layout.view = 400
    page.rerender(createElement(Page))
    expect(topOf(group())).toBe((400 - 160) / 2)
  })

  it('is given up with the first message', () => {
    const page = render(createElement(Page))
    page.rerender(createElement(Page, { isEmpty: false }))
    expect(group().style.marginTop).toBe('')
  })

  it('is not drawn until it is known what stands there', () => {
    const page = render(createElement(Page, { isKnown: false }))
    expect(isHidden()).toBe(true)
    layout.under = 240
    page.rerender(createElement(Page))
    expect(isHidden()).toBe(false)
    expect(topOf(group())).toBe(200)
  })

  it('once seen is not hidden again, and stays, while the session is read anew', () => {
    layout.under = 240
    const page = render(createElement(Page))
    layout.under = 0
    page.rerender(createElement(Page, { isKnown: false }))
    expect(isHidden()).toBe(false)
    expect(topOf(group())).toBe(200)
    layout.under = 300
    page.rerender(createElement(Page))
    expect(topOf(group())).toBe(170)
  })

  it('keeps its place while the session is opened anew, and is in the middle again once all is known', () => {
    layout.under = 240
    const page = render(createElement(Page))
    page.rerender(createElement(Page, { isEmpty: false, isKnown: false, sessionId: 'pending' }))
    layout.under = 0
    page.rerender(createElement(Page, { isKnown: false }))
    expect(isHidden()).toBe(false)
    expect(topOf(group())).toBe(200)
    layout.under = 240
    page.rerender(createElement(Page))
    expect(topOf(group())).toBe(200)
  })

  it('that was never on screen waits like a new one', () => {
    layout.view = 0
    const page = render(createElement(Page))
    layout.view = 800
    page.rerender(createElement(Page, { isKnown: false }))
    expect(isHidden()).toBe(true)
    layout.under = 240
    page.rerender(createElement(Page))
    expect(isHidden()).toBe(false)
    expect(topOf(group())).toBe(200)
  })

  it('is drawn after a moment all the same, and then what comes late does not move it', () => {
    const page = render(createElement(Page, { isKnown: false }))
    act(() => { vi.advanceTimersByTime(5_000) })
    expect(isHidden()).toBe(false)
    const before = topOf(group())
    layout.under = 240
    page.rerender(createElement(Page))
    expect(topOf(group())).toBe(before)
  })
})
