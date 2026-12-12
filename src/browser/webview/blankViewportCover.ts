import type { MessageRange } from './messageVirtualization'

/**
 * The cover the message list lays over its viewport where the viewport shows spacers (F-22). A jump (a
 * dragged scrollbar, a reveal) lands where no row is rendered yet, and the rows rendered for it may be
 * out of view again by the time they mount. Each part of the viewport that shows a spacer (a band) is
 * covered with copies of real rows: the newest rendered window, or the rows last seen filling the view.
 * While a jump is in progress the cover also copies the rows in view where they are: the compositor can
 * scroll on before the page catches up, and the frames in between show those copies, not a blank.
 */

/** A scroll moving this fraction of the viewport height or more in one event is a jump. */
export const COVER_JUMP_FRACTION = 0.5
/** How long after the last jump the cover keeps holding the rows in view. */
export const COVER_HOLD_MS = 150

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

/** A span of the viewport, in px from its top edge. */
export type CoverBand = {
  top: number
  bottom: number
}

/** Which elements copies are made of: `'window'` the mounted rows, `'seen'` the rows last seen. */
export type CoverSource = 'window' | 'seen'

export type CoverPlan = {
  /** Copies shown only inside `bands`. */
  fill: { source: CoverSource; rows: CoverPlacement[] }
  /** Copies of the mounted rows in view, where they are; only while a jump is in progress. */
  live: CoverPlacement[]
  /** The parts of the viewport `fill` shows in; null for all of it. */
  bands: CoverBand[] | null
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

/** The parts of a viewport `viewportHeight` px tall that `spacers` show in, top to bottom. */
export function blankBands(
  spacers: readonly CoverBand[],
  viewportHeight: number,
): CoverBand[] {
  return spacers
    .map(spacer => ({ top: Math.max(0, spacer.top), bottom: Math.min(viewportHeight, spacer.bottom) }))
    .filter(band => band.bottom > band.top)
    .sort((a, b) => a.top - b.top)
}

/**
 * Whether a scroll from `previousTop` to `top` is a jump, in a viewport `viewportHeight` px tall over
 * `scrollHeight` px of content. A scroll that lands at the bottom is not: the tail rows are always rendered.
 */
export function isCoverJump(
  previousTop: number,
  top: number,
  viewportHeight: number,
  scrollHeight: number,
): boolean {
  return (
    viewportHeight > 0 &&
    top + viewportHeight < scrollHeight - 1 &&
    Math.abs(top - previousTop) >= viewportHeight * COVER_JUMP_FRACTION
  )
}

function stack(rows: readonly CoverRowBox[], viewportHeight: number, from: number): CoverPlacement[] {
  const placed: CoverPlacement[] = []
  let top = from
  for (const row of rows) {
    if (top >= viewportHeight) break
    placed.push({ index: row.index, top })
    top += row.bottom - row.top
  }
  return placed
}

/**
 * What the cover does next. The bands are filled with the mounted rows of `range` that are out of view,
 * stacked from the top of the first band; with none, with what the cover fills them with now; with nothing shown, with
 * `lastSeen` where those rows were; with none seen yet, with any mounted rows out of view, stacked the same. With
 * no row in view the fill covers the whole viewport. While `holding`, the rows in view are copied too.
 * With no band in view and no jump in progress the cover goes.
 */
export function planBlankCover(params: {
  /** Every mounted row. */
  rows: readonly CoverRowBox[]
  /** Every spacer. */
  spacers: readonly CoverBand[]
  viewportHeight: number
  /** The window the list rendered. */
  range: MessageRange
  /** The plan on screen, or null. */
  shown: CoverPlan | null
  /** The rows in view the last time rows filled the view. */
  lastSeen: readonly CoverRowBox[]
  /** A jump is in progress. */
  holding: boolean
}): CoverDecision {
  const { rows, spacers, viewportHeight, range, shown, lastSeen, holding } = params
  if (viewportHeight <= 0) return { action: 'none' }
  const gone: CoverDecision = shown === null ? { action: 'none' } : { action: 'hide' }
  const inView = rowsInView(rows, viewportHeight)
  const bands = blankBands(spacers, viewportHeight)
  const live = holding ? inView.map(row => ({ index: row.index, top: row.top })) : []
  if (bands.length === 0 && live.length === 0) return gone

  let fill: CoverPlan['fill'] = { source: 'window', rows: [] }
  if (bands.length > 0) {
    const shownIndices = new Set(inView.map(row => row.index))
    const outOfView = rows
      .filter(row => row.bottom > row.top && !shownIndices.has(row.index))
      .sort((a, b) => a.index - b.index)
    const windowRows = outOfView.filter(row => row.index >= range.start && row.index < range.end)
    const from = inView.length === 0 ? 0 : bands[0]!.top
    if (windowRows.length > 0) fill = { source: 'window', rows: stack(windowRows, viewportHeight, from) }
    else if (shown !== null && shown.fill.rows.length > 0) fill = shown.fill
    else if (lastSeen.length > 0)
      fill = { source: 'seen', rows: lastSeen.map(row => ({ index: row.index, top: row.top })) }
    else if (outOfView.length > 0) fill = { source: 'window', rows: stack(outOfView, viewportHeight, from) }
  }
  if (fill.rows.length === 0 && live.length === 0) return gone

  const plan: CoverPlan = { fill, live, bands: inView.length === 0 ? null : bands }
  if (shown !== null && JSON.stringify(shown) === JSON.stringify(plan)) return { action: 'none' }
  return { action: 'show', plan }
}

/**
 * Attributes a copy must not carry: lookups by them must find only the real rows, and a named form
 * control in the copy would join the real row's group (a checked radio unchecks the real one).
 */
const COPY_STRIPPED_ATTRIBUTES = [
  'id',
  'name',
  'form',
  'data-testid',
  'data-slot',
  'data-message-index',
  'data-line-from',
  'data-line-to',
  'data-line-ordinal',
] as const

/** Elements a copy holds as empty boxes of their size: copied, they would load, play or run again. */
const COPY_EMPTIED_SELECTOR = 'iframe, frame, object, embed, video, audio, canvas'

const COPY_STRIPPED_SELECTOR = COPY_STRIPPED_ATTRIBUTES.map(name => `[${name}]`).join(',')

let copyDocument: Document | null = null

/**
 * A deep copy of `element` for `element`'s document, without the stripped attributes and with the
 * emptied elements as boxes. It is made in a document with no window, where nothing it holds loads.
 */
export function copyForCover(element: HTMLElement): HTMLElement {
  copyDocument ??= element.ownerDocument.implementation.createHTMLDocument('')
  const copy = copyDocument.importNode(element, true)
  const strip = (node: Element): void => {
    for (const name of COPY_STRIPPED_ATTRIBUTES) node.removeAttribute(name)
  }
  strip(copy)
  for (const node of copy.querySelectorAll(COPY_STRIPPED_SELECTOR)) strip(node)
  const originals = element.querySelectorAll<HTMLElement>(COPY_EMPTIED_SELECTOR)
  copy.querySelectorAll<HTMLElement>(COPY_EMPTIED_SELECTOR).forEach((node, i) => {
    const box = copy.ownerDocument.createElement('div')
    box.className = node.getAttribute('class') ?? ''
    const original = originals[i]
    const width = original?.offsetWidth ?? 0
    const height = original?.offsetHeight ?? 0
    if (width > 0) box.style.width = `${width}px`
    if (height > 0) box.style.height = `${height}px`
    node.replaceWith(box)
  })
  return element.ownerDocument.adoptNode(copy)
}

const LAYER_CLASS = 'aui-blank-cover-layer'
const FILL_CLASS = 'aui-blank-cover-fill'

/** A clip-path showing only `bands` of an element. */
export function bandsClipPath(bands: readonly CoverBand[]): string {
  if (bands.length === 0) return 'inset(100%)'
  const points = bands.flatMap(band => [
    `0 ${band.top}px`,
    `100% ${band.top}px`,
    `100% ${band.bottom}px`,
    `0 ${band.bottom}px`,
  ])
  return `polygon(${points.join(', ')})`
}

/** Make `container`'s copies the rows of `rows`, keeping a copy already made for a row. */
function placeCopies(
  container: HTMLElement,
  rows: readonly CoverPlacement[],
  elements: ReadonlyMap<number, HTMLElement>,
  tag: string,
): void {
  const existing = new Map<string, HTMLElement>()
  for (const child of container.children) {
    const key = (child as HTMLElement).dataset.coverCopy
    if (key !== undefined) existing.set(key, child as HTMLElement)
  }
  const kept = new Set<HTMLElement>()
  for (const row of rows) {
    const key = `${tag}:${row.index}`
    let holder = existing.get(key)
    if (!holder) {
      const element = elements.get(row.index)
      if (!element) continue
      holder = container.ownerDocument.createElement('div')
      holder.dataset.coverCopy = key
      holder.style.cssText = 'position:absolute;left:0;right:0;'
      holder.appendChild(copyForCover(element))
      container.appendChild(holder)
    }
    holder.style.top = `${row.top}px`
    kept.add(holder)
  }
  for (const holder of existing.values()) if (!kept.has(holder)) holder.remove()
}

/**
 * Show `plan` in `host`, in a layer `viewportHeight` px tall: the fill copies clipped to the plan's bands,
 * the live copies over an opaque layer. Copies already in `host` for the same row and source are moved,
 * not made again. Rows without an element are skipped.
 */
export function fillCover(
  host: HTMLElement,
  plan: CoverPlan,
  elements: Readonly<Record<CoverSource, ReadonlyMap<number, HTMLElement>>>,
  viewportHeight: number,
): void {
  const doc = host.ownerDocument
  let layer = host.firstElementChild as HTMLElement | null
  let fillLayer = layer?.firstElementChild as HTMLElement | null | undefined
  if (!layer || !layer.classList.contains(LAYER_CLASS) || !fillLayer?.classList.contains(FILL_CLASS)) {
    layer = doc.createElement('div')
    layer.className = LAYER_CLASS
    layer.style.cssText = 'position:absolute;left:0;right:0;top:0;overflow:hidden;'
    fillLayer = doc.createElement('div')
    fillLayer.className = `${FILL_CLASS} bg-background`
    fillLayer.style.cssText = 'position:absolute;inset:0;'
    layer.appendChild(fillLayer)
    host.replaceChildren(layer)
  }
  layer.style.height = `${viewportHeight}px`
  layer.classList.toggle('bg-background', plan.live.length > 0)
  fillLayer.style.clipPath = plan.bands === null ? '' : bandsClipPath(plan.bands)
  placeCopies(fillLayer, plan.fill.rows, elements[plan.fill.source], `${plan.fill.source}`)
  placeCopies(layer, plan.live, elements.window, 'live')
}
