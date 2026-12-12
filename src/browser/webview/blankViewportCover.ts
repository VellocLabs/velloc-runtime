import type { MessageRange } from './messageVirtualization'

/**
 * The cover the message list lays over its viewport while the viewport shows only spacers (F-22).
 * A jump (a dragged scrollbar, a reveal) lands where no row is rendered yet, and the rows rendered for
 * the jump may be out of view again by the time they mount. Instead of a blank viewport, the cover shows
 * copies of real rows: the newest rendered window, or the rows last seen in view. It goes as soon as a
 * row is in view.
 */

/** A row's box, in px from the viewport's top edge. */
export type CoverRowBox = {
  index: number
  top: number
  bottom: number
}

/** A row the cover shows, and where, in px from the viewport's top edge. */
export type CoverPlacement = {
  index: number
  top: number
}

export type CoverPlan = {
  /** Identifies the rows shown, so an unchanged cover is not rebuilt. */
  key: string
  /** `rows` say which elements to copy: `'window'` the mounted ones, `'seen'` the last seen in view. */
  source: 'window' | 'seen'
  rows: CoverPlacement[]
}

export type CoverDecision =
  | { action: 'none' }
  | { action: 'hide' }
  | { action: 'show'; plan: CoverPlan }

function intersects(top: number, bottom: number, viewportHeight: number): boolean {
  return bottom > 0 && top < viewportHeight
}

/** The rows of `rows` that intersect a viewport `viewportHeight` px tall, in index order. */
export function rowsInView(
  rows: readonly CoverRowBox[],
  viewportHeight: number,
): CoverRowBox[] {
  return rows
    .filter(row => row.bottom > row.top && intersects(row.top, row.bottom, viewportHeight))
    .sort((a, b) => a.index - b.index)
}

/**
 * What the cover does next. Blank means a spacer is in view and no row is. Then the cover shows the
 * mounted rows of `range`, stacked from the top until the viewport is full; with none mounted, it keeps
 * what it shows, or, showing nothing, the rows of `lastSeen` where they were, or with none seen yet any
 * mounted rows, stacked. With a row in view the cover goes.
 */
export function planBlankCover(params: {
  /** Every mounted row. */
  rows: readonly CoverRowBox[]
  /** Every spacer, as `{ top, bottom }`. */
  spacers: readonly { top: number; bottom: number }[]
  viewportHeight: number
  /** The window the list rendered. */
  range: MessageRange
  /** Key of the cover on screen, or null. */
  shown: string | null
  /** The rows in view the last time any row was. */
  lastSeen: readonly CoverRowBox[]
}): CoverDecision {
  const { rows, spacers, viewportHeight, range, shown, lastSeen } = params
  if (viewportHeight <= 0) return { action: 'none' }
  const blank =
    rowsInView(rows, viewportHeight).length === 0 &&
    spacers.some(spacer => intersects(spacer.top, spacer.bottom, viewportHeight))
  if (!blank) return shown === null ? { action: 'none' } : { action: 'hide' }

  const stack = (stacked: readonly CoverRowBox[]): CoverDecision => {
    const placed: CoverPlacement[] = []
    let top = 0
    for (const row of stacked) {
      if (top >= viewportHeight) break
      placed.push({ index: row.index, top })
      top += row.bottom - row.top
    }
    const key = `window:${placed.map(row => row.index).join(',')}`
    if (key === shown) return { action: 'none' }
    return { action: 'show', plan: { key, source: 'window', rows: placed } }
  }
  const mounted = rows.filter(row => row.bottom > row.top).sort((a, b) => a.index - b.index)
  const windowRows = mounted.filter(row => row.index >= range.start && row.index < range.end)
  if (windowRows.length > 0) return stack(windowRows)

  if (shown !== null) return { action: 'none' }
  if (lastSeen.length === 0) return mounted.length > 0 ? stack(mounted) : { action: 'none' }
  return {
    action: 'show',
    plan: {
      key: `seen:${lastSeen.map(row => row.index).join(',')}`,
      source: 'seen',
      rows: lastSeen.map(row => ({ index: row.index, top: row.top })),
    },
  }
}

/** Attributes a copy must not carry: lookups by them must find only the real rows. */
const COPY_STRIPPED_ATTRIBUTES = [
  'id',
  'data-testid',
  'data-slot',
  'data-message-index',
  'data-line-from',
  'data-line-to',
  'data-line-ordinal',
] as const

const COPY_STRIPPED_SELECTOR = COPY_STRIPPED_ATTRIBUTES.map(name => `[${name}]`).join(',')

/** A deep copy of `element` with the lookup attributes removed from it and everything in it. */
export function copyForCover(element: HTMLElement): HTMLElement {
  const copy = element.cloneNode(true) as HTMLElement
  const strip = (node: Element): void => {
    for (const name of COPY_STRIPPED_ATTRIBUTES) node.removeAttribute(name)
  }
  strip(copy)
  for (const node of copy.querySelectorAll(COPY_STRIPPED_SELECTOR)) strip(node)
  return copy
}

/**
 * Fill `host` with copies of `elements` placed by `plan`, in a layer `viewportHeight` px tall.
 * Rows without an element are skipped.
 */
export function fillCover(
  host: HTMLElement,
  plan: CoverPlan,
  elements: ReadonlyMap<number, HTMLElement>,
  viewportHeight: number,
): void {
  const doc = host.ownerDocument
  const layer = doc.createElement('div')
  layer.className = 'aui-blank-cover-layer bg-background'
  layer.style.cssText = `position:absolute;left:0;right:0;top:0;height:${viewportHeight}px;overflow:hidden;`
  for (const row of plan.rows) {
    const element = elements.get(row.index)
    if (!element) continue
    const holder = doc.createElement('div')
    holder.style.cssText = `position:absolute;left:0;right:0;top:${row.top}px;`
    holder.appendChild(copyForCover(element))
    layer.appendChild(holder)
  }
  host.replaceChildren(layer)
}
