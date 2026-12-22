/**
 * `ui.render` for `BesidePrompt` and `BesidePromptList` (F-25): small cells in
 * the gutter right of the prompt box, one per plugin that hooks the site, and
 * their order. A cell's root stands in the gutter; an outermost
 * `position: "absolute"` Box of it floats over the transcript. Pure shapes and
 * checks; the chains run in the extension runtime.
 */

import type { RenderElement, RenderNode, RenderSection, SiteView } from './modRender'
import { underlayOrderProblem } from './underlayLayers'

export const BESIDE_PROMPT_COMPONENT = 'BesidePrompt'
export const BESIDE_PROMPT_LIST_COMPONENT = 'BesidePromptList'
/** The gutter's one instance. */
export const BESIDE_PROMPT_REQUEST_ID = 'beside'

/** `RenderPropsOf['BesidePrompt']`. `maxColumns`: what all cells may take
 *  together, one blank between each two. `floatRows` / `floatColumns`: how far
 *  a floating Box may reach above what is stacked on the prompt, and in from
 *  the chat pane's right edge. */
export type BesidePromptRenderProps = {
  maxColumns: number
  floatRows: number
  floatColumns: number
  isWorking: boolean
  view: SiteView
}

/** `RenderPropsOf['BesidePromptList']`: the plugins that drew a cell, in
 *  chain order. */
export type BesidePromptListRenderProps = {
  plugins: readonly string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a hook hears `BesidePromptList`: one naming it, or a bare `*` hook. */
export function hearsBesideList(link: { pattern: string; matcher?: unknown }): boolean {
  if (link.pattern === '*') return true
  return isRecord(link.matcher) && link.matcher.component === BESIDE_PROMPT_LIST_COMPONENT
}

/** Whether a `ui.render` matcher may draw a `BesidePrompt` cell: one naming
 *  it, or naming no component. */
export function hooksBesidePrompt(matcher: unknown): boolean {
  if (!isRecord(matcher) || matcher.component === undefined) return true
  return matcher.component === BESIDE_PROMPT_COMPONENT
}

const CELLS_MAX = 10_000

/** The props a client asks the gutter with, checked; undefined when they are
 *  not the gutter's. */
export function besidePromptPropsOf(value: unknown): BesidePromptRenderProps | undefined {
  if (!isRecord(value)) return undefined
  const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= CELLS_MAX
  if (!isCount(value.maxColumns) || !isCount(value.floatRows) || !isCount(value.floatColumns)) return undefined
  if (typeof value.isWorking !== 'boolean') return undefined
  const view = value.view
  if (!isRecord(view) || (view.agentId !== undefined && typeof view.agentId !== 'string')) return undefined
  return {
    maxColumns: value.maxColumns,
    floatRows: value.floatRows,
    floatColumns: value.floatColumns,
    isWorking: value.isWorking,
    view: typeof view.agentId === 'string' ? { agentId: view.agentId } : {},
  }
}

/**
 * Why a validated tree is no cell, or null: a cell holds `Box` and `Text`
 * alone, with no `hover` and no handler. `anchor` is the outermost floating
 * Box's alone: `position: "absolute"`, no `top`, no floating Box above it.
 */
export function cellTreeProblem(tree: unknown): string | null {
  return cellNodeProblem(tree, false)
}

function cellNodeProblem(node: unknown, isInFloat: boolean): string | null {
  if (typeof node === 'string') return null
  if (!isRecord(node)) return 'a node is neither an element nor a string'
  if (node.type === 'engine') return null
  if (node.type !== 'Box' && node.type !== 'Text') return `a BesidePrompt cell holds Box and Text alone, not ${String(node.type)}`
  if (node.press !== undefined) return `a BesidePrompt cell takes no input, so its ${node.type} takes no handler`
  const props = isRecord(node.props) ? node.props : {}
  if (props.hover !== undefined) return `a BesidePrompt cell takes no hover, so its ${node.type} takes none`
  if (props.blur !== undefined) return 'a BesidePrompt cell takes no blur'
  const isFloat = node.type === 'Box' && props.position === 'absolute'
  if (props.anchor !== undefined) {
    if (!isFloat) return 'anchor is for a Box drawn position: "absolute"'
    if (isInFloat) return 'anchor is for the outermost floating Box of a cell'
    if (props.top !== undefined) return 'anchor is never set with top'
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const problem = cellNodeProblem(child, isInFloat || isFloat)
      if (problem) return problem
    }
  }
  return null
}

/** Whether a cell's tree draws anything: an engine node alone draws nothing. */
export function isCell(tree: unknown): tree is RenderElement {
  return isRecord(tree) && (tree.type === 'Box' || tree.type === 'Text')
}

/** The cells a string takes: two for a wide character, none for a combining
 *  mark, one for the rest; a line break starts a new line. */
function stringColumns(text: string): number {
  let widest = 0
  for (const line of text.split('\n')) {
    let width = 0
    for (const char of line) {
      const code = char.codePointAt(0)!
      if (/\p{Mn}|\p{Me}|‍|️/u.test(char)) continue
      width += isWide(code) ? 2 : 1
    }
    widest = Math.max(widest, width)
  }
  return widest
}

/** The Unicode East Asian Wide and Fullwidth ranges, `[first, last]`. */
const WIDE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x115f],
  [0x2e80, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1faff],
  [0x20000, 0x3fffd],
]

function isWide(code: number): boolean {
  return WIDE_RANGES.some(([first, last]) => code >= first && code <= last)
}

function sideCells(props: Record<string, unknown>, name: 'padding' | 'margin'): number {
  const all = props[name]
  const across = props[`${name}X`] ?? all
  const left = props[`${name}Left`] ?? across
  const right = props[`${name}Right`] ?? across
  const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
  return count(left) + count(right)
}

/**
 * The columns a cell's tree takes in the gutter, in character cells: a Box's
 * `width` where it is a number, else its children side by side (a column's
 * widest), plus its padding, margin and border; a Text's text; a floating Box
 * takes none.
 */
export function cellColumns(node: RenderNode): number {
  if (typeof node === 'string') return stringColumns(node)
  if (node.type === 'engine') return 0
  const props = (node.props ?? {}) as Record<string, unknown>
  if (node.type === 'Box' && props.position === 'absolute') return 0
  const children = 'children' in node && Array.isArray(node.children) ? node.children : []
  if (node.type === 'Text') {
    return children.reduce<number>((sum, child) => sum + cellColumns(child), 0)
  }
  if (props.display === 'none') return 0
  const margin = sideCells(props, 'margin')
  if (typeof props.width === 'number' && Number.isFinite(props.width)) return Math.max(0, Math.ceil(props.width)) + margin
  const direction = props.flexDirection
  const isColumn = direction === 'column' || direction === 'column-reverse'
  const sizes = children.map(child => cellColumns(child))
  const gap = typeof (props.columnGap ?? props.gap) === 'number' ? Number(props.columnGap ?? props.gap) : 0
  const inner = isColumn
    ? Math.max(0, ...sizes)
    : sizes.reduce((sum, size) => sum + size, 0) + Math.max(0, gap) * Math.max(0, sizes.filter(size => size > 0).length - 1)
  const border = props.borderStyle !== undefined ? 2 : 0
  return Math.ceil(inner + sideCells(props, 'padding') + border + margin)
}

/**
 * The cells that fit `maxColumns` with one blank between each two, left to
 * right; those that do not fit are left out, from the last. A cell of width 0
 * always fits and takes no room.
 */
export function fitCells(cells: readonly RenderSection[], maxColumns: number): Array<RenderSection & { columns: number }> {
  const sized = cells.map(cell => ({ ...cell, columns: cellColumns(cell.tree) }))
  const kept = [...sized]
  const taken = (list: typeof sized): number => {
    const wide = list.filter(cell => cell.columns > 0)
    return wide.reduce((sum, cell) => sum + cell.columns, 0) + Math.max(0, wide.length - 1)
  }
  while (taken(kept) > maxColumns) {
    let last = kept.length - 1
    while (last >= 0 && kept[last]!.columns === 0) last -= 1
    if (last < 0) break
    kept.splice(last, 1)
  }
  return kept
}

/** The order a `BesidePromptList` rewrite hands `next`: names it was
 *  handed, each once at most; the reason it is refused, or null. */
export const besideOrderProblem = underlayOrderProblem

/**
 * The clip that keeps a cell's floating Boxes inside the thread and clear of
 * the composer: the gutter's box plus the transcript above the footer's top
 * edge, in the gutter's own coordinates. A Box that leaves it is cut.
 */
export function besideClipPath(
  gutter: { left: number; top: number; width: number; height: number },
  footerTop: number,
  root: { left: number; top: number; right: number },
): string {
  const px = (value: number): string => `${Math.round(value * 10) / 10}px`
  const left = Math.max(0, gutter.left - root.left)
  const right = Math.max(0, root.right - (gutter.left + gutter.width))
  const up = Math.max(0, gutter.top - root.top)
  const footer = footerTop - gutter.top
  const w = gutter.width
  const h = gutter.height
  return `polygon(${px(-left)} ${px(-up)}, ${px(w + right)} ${px(-up)}, ${px(w + right)} ${px(footer)}, ${px(w)} ${px(footer)}, ${px(w)} ${px(h)}, ${px(0)} ${px(h)}, ${px(0)} ${px(footer)}, ${px(-left)} ${px(footer)})`
}

/** What the surface draws of `cells`: one row, a blank between each two. */
export function rowOfCells(cells: readonly RenderSection[]): RenderElement {
  return { type: 'Box', props: { flexDirection: 'row', columnGap: 1 }, children: cells.map(cell => cell.tree) }
}
