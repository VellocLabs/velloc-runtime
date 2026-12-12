// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  type CoverPlan,
  type CoverRowBox,
  bandsClipPath,
  blankBands,
  copyForCover,
  fillCover,
  isCoverJump,
  planBlankCover,
  rowsInView,
} from '../browser/webview/blankViewportCover'

/**
 * The blank-viewport cover: shown over the parts of the viewport that show spacers, filled from the
 * rendered window when it has rows and from the rows last seen otherwise; while a jump is in progress it
 * also copies the rows in view; gone with no spacer in view and no jump in progress.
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

const base = {
  viewportHeight: HEIGHT,
  range: { start: 8, end: 14 },
  shown: null,
  lastSeen: [],
  holding: false,
} as const

const seenPlan: CoverPlan = {
  fill: { source: 'seen', rows: [{ index: 1, top: 0 }] },
  live: [],
  bands: null,
}

describe('blankBands', () => {
  it('clips spacers to the viewport and drops those outside it, top to bottom', () => {
    expect(
      blankBands(
        [
          { top: 400, bottom: 900 },
          { top: -300, bottom: 100 },
          { top: 700, bottom: 800 },
        ],
        HEIGHT,
      ),
    ).toEqual([
      { top: 0, bottom: 100 },
      { top: 400, bottom: 600 },
    ])
  })
})

describe('isCoverJump', () => {
  it('is a scroll of half the viewport or more in one event', () => {
    expect(isCoverJump(1000, 1000 + HEIGHT / 2, HEIGHT, 90000)).toBe(true)
    expect(isCoverJump(1000, 1000 - HEIGHT, HEIGHT, 90000)).toBe(true)
    expect(isCoverJump(1000, 1000 + HEIGHT / 2 - 1, HEIGHT, 90000)).toBe(false)
    expect(isCoverJump(0, 5000, 0, 90000)).toBe(false)
  })

  it('is not a scroll that lands at the bottom, where the tail rows are always rendered', () => {
    expect(isCoverJump(1000, 90000 - HEIGHT, HEIGHT, 90000)).toBe(false)
  })
})

describe('planBlankCover', () => {
  it('does nothing while rows fill the viewport', () => {
    expect(
      planBlankCover({ ...base, rows: [box(10, -100, 800)], spacers: [{ top: 700, bottom: 900 }] }),
    ).toEqual({ action: 'none' })
  })

  it('hides a cover once rows fill the viewport and no jump is in progress', () => {
    expect(
      planBlankCover({ ...base, rows: [box(10, -100, 800)], spacers: [], shown: seenPlan }),
    ).toEqual({ action: 'hide' })
  })

  it('covers only the band a spacer shows in when a row is in view too, stacking from the band', () => {
    const decision = planBlankCover({
      ...base,
      // Row 10 covers the top 200 px; below it the spacer; row 12 is mounted out of view.
      rows: [box(10, 0), box(12, 5000)],
      spacers: [{ top: 200, bottom: 4000 }],
    })
    expect(decision).toEqual({
      action: 'show',
      plan: {
        fill: { source: 'window', rows: [{ index: 12, top: 200 }] },
        live: [],
        bands: [{ top: 200, bottom: HEIGHT }],
      },
    })
  })

  it('shows the rows last seen, where they were, when the window has no mounted row', () => {
    const decision = planBlankCover({
      ...base,
      // Only the tail is mounted, far below.
      rows: [box(99, 40000)],
      spacers: spacerInView,
      range: { start: 50, end: 60 },
      lastSeen: [box(20, -50), box(21, 150)],
    })
    expect(decision).toEqual({
      action: 'show',
      plan: {
        fill: {
          source: 'seen',
          rows: [
            { index: 20, top: -50 },
            { index: 21, top: 150 },
          ],
        },
        live: [],
        bands: null,
      },
    })
  })

  it('stacks any mounted rows when the window has none and no row was seen yet', () => {
    expect(
      planBlankCover({
        ...base,
        rows: [box(99, 40000), box(98, 39800)],
        spacers: spacerInView,
        range: { start: 50, end: 60 },
      }),
    ).toEqual({
      action: 'show',
      plan: {
        fill: {
          source: 'window',
          rows: [
            { index: 98, top: 0 },
            { index: 99, top: 200 },
          ],
        },
        live: [],
        bands: null,
      },
    })
  })

  it('keeps a cover it shows while the window has no mounted row', () => {
    expect(
      planBlankCover({
        ...base,
        rows: [],
        spacers: spacerInView,
        range: { start: 50, end: 60 },
        shown: seenPlan,
        lastSeen: [box(20, -50)],
      }),
    ).toEqual({ action: 'none' })
  })

  it('replaces the cover with the rendered window, stacked until the viewport is full', () => {
    const decision = planBlankCover({
      ...base,
      // The window rendered for a scroll position already left behind.
      rows: [box(50, 9000), box(51, 9200, 300), box(52, 9500), box(53, 9700), box(99, 40000)],
      spacers: spacerInView,
      range: { start: 50, end: 54 },
      shown: seenPlan,
    })
    expect(decision).toEqual({
      action: 'show',
      plan: {
        fill: {
          source: 'window',
          rows: [
            { index: 50, top: 0 },
            { index: 51, top: 200 },
            { index: 52, top: 500 },
          ],
        },
        live: [],
        bands: null,
      },
    })
  })

  it('leaves an unchanged cover alone', () => {
    const shown: CoverPlan = {
      fill: { source: 'window', rows: [{ index: 50, top: 0 }] },
      live: [],
      bands: null,
    }
    expect(
      planBlankCover({
        ...base,
        rows: [box(50, 9000, 700)],
        spacers: spacerInView,
        range: { start: 50, end: 54 },
        shown,
      }),
    ).toEqual({ action: 'none' })
  })

  it('copies the rows in view, where they are, while a jump is in progress', () => {
    expect(
      planBlankCover({ ...base, rows: [box(10, -100, 800), box(30, 9000)], spacers: [], holding: true }),
    ).toEqual({
      action: 'show',
      plan: { fill: { source: 'window', rows: [] }, live: [{ index: 10, top: -100 }], bands: [] },
    })
  })

  it('does nothing without a laid-out viewport', () => {
    expect(
      planBlankCover({
        ...base,
        rows: [],
        spacers: spacerInView,
        viewportHeight: 0,
        range: { start: 0, end: 0 },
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

  it('leaves named controls out of the real groups and empties frames and media', () => {
    const row = document.createElement('div')
    row.innerHTML =
      '<input type="radio" name="pick" checked><iframe class="map" src="about:blank"></iframe><video src="x.mp4"></video>'
    document.body.append(row)
    const copy = copyForCover(row)
    expect(copy.ownerDocument).toBe(document)
    expect(copy.querySelector('input')!.hasAttribute('name')).toBe(false)
    expect(copy.querySelector('iframe, video')).toBeNull()
    expect(copy.querySelector('div.map')).not.toBeNull()
    document.body.append(copy)
    expect((row.querySelector('input') as HTMLInputElement).checked).toBe(true)
    row.remove()
    copy.remove()
  })
})

describe('fillCover', () => {
  const element = (text: string): HTMLElement => {
    const el = document.createElement('div')
    el.textContent = text
    return el
  }

  it('places one copy per row with an element, replacing what the host held', () => {
    const host = document.createElement('div')
    host.append(document.createElement('span'))
    const a = element('a')
    fillCover(
      host,
      {
        fill: { source: 'seen', rows: [{ index: 1, top: 40 }, { index: 2, top: 90 }] },
        live: [],
        bands: null,
      },
      { window: new Map(), seen: new Map([[1, a]]) },
      HEIGHT,
    )
    expect(host.children).toHaveLength(1)
    const layer = host.firstElementChild as HTMLElement
    expect(layer.style.height).toBe(`${HEIGHT}px`)
    const fill = layer.firstElementChild as HTMLElement
    expect(fill.style.clipPath).toBe('')
    expect(fill.children).toHaveLength(1)
    const holder = fill.firstElementChild as HTMLElement
    expect(holder.style.top).toBe('40px')
    expect(holder.textContent).toBe('a')
    expect(holder.firstElementChild).not.toBe(a)
  })

  it('clips the fill to the bands, puts live copies on an opaque layer, and moves copies it already made', () => {
    const host = document.createElement('div')
    const elements = { window: new Map([[5, element('five')], [6, element('six')]]), seen: new Map() }
    const plan: CoverPlan = {
      fill: { source: 'window', rows: [{ index: 6, top: 0 }] },
      live: [{ index: 5, top: -20 }],
      bands: [{ top: 300, bottom: HEIGHT }],
    }
    fillCover(host, plan, elements, HEIGHT)
    const layer = host.firstElementChild as HTMLElement
    const fill = layer.firstElementChild as HTMLElement
    expect(layer.classList.contains('bg-background')).toBe(true)
    expect(fill.style.clipPath).toBe(bandsClipPath(plan.bands!))
    const liveCopy = layer.lastElementChild as HTMLElement
    expect(liveCopy.textContent).toBe('five')
    const fillCopy = fill.firstElementChild!.firstElementChild

    fillCover(host, { ...plan, live: [{ index: 5, top: -400 }] }, elements, HEIGHT)
    expect(host.firstElementChild).toBe(layer)
    expect(fill.firstElementChild!.firstElementChild).toBe(fillCopy)
    expect(layer.lastElementChild).toBe(liveCopy)
    expect(liveCopy.style.top).toBe('-400px')

    fillCover(host, { ...plan, live: [] }, elements, HEIGHT)
    expect(layer.classList.contains('bg-background')).toBe(false)
    expect(layer.children).toHaveLength(1)
  })
})

describe('bandsClipPath', () => {
  it('outlines each band across the full width, and hides everything without bands', () => {
    expect(bandsClipPath([{ top: 0, bottom: 100 }, { top: 400, bottom: 600 }])).toBe(
      'polygon(0 0px, 100% 0px, 100% 100px, 0 100px, 0 400px, 100% 400px, 100% 600px, 0 600px)',
    )
    expect(bandsClipPath([])).toBe('inset(100%)')
  })
})

describe('cover styles', () => {
  it('stops copies from replaying the entrance animation, which starts them transparent', () => {
    const css = readFileSync(join(__dirname, '..', 'styles', 'globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const rule = css.match(/([^{}]*\.aui-blank-cover-layer \.animate-in[^{}]*)\{([^}]*)\}/)
    expect(rule?.[2]).toMatch(/animation:\s*none/)
    const layer = document.createElement('div')
    fillCover(layer, seenPlan, { window: new Map(), seen: new Map() }, HEIGHT)
    expect(layer.firstElementChild?.classList.contains('aui-blank-cover-layer')).toBe(true)
  })
})
