// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'

import {
  type CoverRowBox,
  copyForCover,
  fillCover,
  planBlankCover,
  rowsInView,
} from '../browser/webview/blankViewportCover'

/**
 * The blank-viewport cover: shown only while a spacer and no row is in view, filled from the rendered
 * window when it has rows and from the rows last seen otherwise, and gone once a row is in view.
 */

const HEIGHT = 600

const box = (index: number, top: number, height = 200): CoverRowBox => ({
  index,
  top,
  bottom: top + height,
})

const spacerInView = [{ top: -5000, bottom: 5000 }]

describe('rowsInView', () => {
  it('keeps rows that intersect the viewport, in index order, and drops empty ones', () => {
    const rows = [box(3, 500), box(1, -300), box(2, -100), box(4, 600), box(5, 10, 0)]
    expect(rowsInView(rows, HEIGHT).map(row => row.index)).toEqual([2, 3])
  })
})

describe('planBlankCover', () => {
  it('does nothing while a row is in view', () => {
    expect(
      planBlankCover({
        rows: [box(10, 100)],
        spacers: spacerInView,
        viewportHeight: HEIGHT,
        range: { start: 8, end: 14 },
        shown: null,
        lastSeen: [],
      }),
    ).toEqual({ action: 'none' })
  })

  it('hides a cover once a row is in view', () => {
    expect(
      planBlankCover({
        rows: [box(10, 100)],
        spacers: spacerInView,
        viewportHeight: HEIGHT,
        range: { start: 8, end: 14 },
        shown: 'seen:1',
        lastSeen: [],
      }),
    ).toEqual({ action: 'hide' })
  })

  it('is not blank when no spacer is in view either', () => {
    expect(
      planBlankCover({
        rows: [box(10, 2000)],
        spacers: [{ top: 3000, bottom: 4000 }],
        viewportHeight: HEIGHT,
        range: { start: 8, end: 14 },
        shown: null,
        lastSeen: [box(1, 0)],
      }),
    ).toEqual({ action: 'none' })
  })

  it('shows the rows last seen, where they were, when the window has no mounted row', () => {
    const decision = planBlankCover({
      // Only the tail is mounted, far below.
      rows: [box(99, 40000)],
      spacers: spacerInView,
      viewportHeight: HEIGHT,
      range: { start: 50, end: 60 },
      shown: null,
      lastSeen: [box(20, -50), box(21, 150)],
    })
    expect(decision).toEqual({
      action: 'show',
      plan: {
        key: 'seen:20,21',
        source: 'seen',
        rows: [
          { index: 20, top: -50 },
          { index: 21, top: 150 },
        ],
      },
    })
  })

  it('stacks any mounted rows when the window has none and no row was seen yet', () => {
    expect(
      planBlankCover({
        rows: [box(99, 40000), box(98, 39800)],
        spacers: spacerInView,
        viewportHeight: HEIGHT,
        range: { start: 50, end: 60 },
        shown: null,
        lastSeen: [],
      }),
    ).toEqual({
      action: 'show',
      plan: {
        key: 'window:98,99',
        source: 'window',
        rows: [
          { index: 98, top: 0 },
          { index: 99, top: 200 },
        ],
      },
    })
  })

  it('keeps a cover it shows while the window has no mounted row', () => {
    expect(
      planBlankCover({
        rows: [],
        spacers: spacerInView,
        viewportHeight: HEIGHT,
        range: { start: 50, end: 60 },
        shown: 'seen:20,21',
        lastSeen: [box(20, -50)],
      }),
    ).toEqual({ action: 'none' })
  })

  it('replaces the cover with the rendered window, stacked until the viewport is full', () => {
    const decision = planBlankCover({
      // The window rendered for a scroll position already left behind.
      rows: [box(50, 9000), box(51, 9200, 300), box(52, 9500), box(53, 9700), box(99, 40000)],
      spacers: spacerInView,
      viewportHeight: HEIGHT,
      range: { start: 50, end: 54 },
      shown: 'seen:20,21',
      lastSeen: [],
    })
    expect(decision).toEqual({
      action: 'show',
      plan: {
        key: 'window:50,51,52',
        source: 'window',
        rows: [
          { index: 50, top: 0 },
          { index: 51, top: 200 },
          { index: 52, top: 500 },
        ],
      },
    })
  })

  it('leaves an unchanged window cover alone', () => {
    expect(
      planBlankCover({
        rows: [box(50, 9000, 700)],
        spacers: spacerInView,
        viewportHeight: HEIGHT,
        range: { start: 50, end: 54 },
        shown: 'window:50',
        lastSeen: [],
      }),
    ).toEqual({ action: 'none' })
  })

  it('does nothing without a laid-out viewport', () => {
    expect(
      planBlankCover({
        rows: [],
        spacers: spacerInView,
        viewportHeight: 0,
        range: { start: 0, end: 0 },
        shown: null,
        lastSeen: [box(1, 0)],
      }),
    ).toEqual({ action: 'none' })
  })
})

describe('copyForCover', () => {
  it('copies the row without the attributes lookups use', () => {
    const row = document.createElement('div')
    row.className = 'aui-message-slot'
    row.dataset.slot = 'message-slot'
    row.dataset.messageIndex = '7'
    row.innerHTML =
      '<p id="x" data-testid="text" data-line-ordinal="3" class="aui-md">hello</p>'
    const copy = copyForCover(row)
    expect(copy.className).toBe('aui-message-slot')
    expect(copy.textContent).toBe('hello')
    expect(copy.hasAttribute('data-slot')).toBe(false)
    expect(copy.hasAttribute('data-message-index')).toBe(false)
    const text = copy.querySelector('p')!
    expect(text.className).toBe('aui-md')
    for (const name of ['id', 'data-testid', 'data-line-ordinal']) {
      expect(text.hasAttribute(name)).toBe(false)
    }
    // The real row is untouched.
    expect(row.dataset.messageIndex).toBe('7')
  })
})

describe('fillCover', () => {
  it('places one copy per row with an element, replacing what the host held', () => {
    const host = document.createElement('div')
    host.append(document.createElement('span'))
    const a = document.createElement('div')
    a.textContent = 'a'
    const elements = new Map<number, HTMLElement>([[1, a]])
    fillCover(
      host,
      { key: 'seen:1,2', source: 'seen', rows: [{ index: 1, top: 40 }, { index: 2, top: 90 }] },
      elements,
      HEIGHT,
    )
    expect(host.children).toHaveLength(1)
    const layer = host.firstElementChild as HTMLElement
    expect(layer.style.height).toBe(`${HEIGHT}px`)
    expect(layer.children).toHaveLength(1)
    const holder = layer.firstElementChild as HTMLElement
    expect(holder.style.top).toBe('40px')
    expect(holder.textContent).toBe('a')
    expect(holder.firstElementChild).not.toBe(a)
  })
})
