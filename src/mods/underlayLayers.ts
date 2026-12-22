/**
 * `ui.render` for `Underlay` and `UnderlayList` (F-25): layers over the whole
 * conversation that lie under the interface and take no input. Each plugin
 * that hooks `Underlay` draws its own layer; `UnderlayList` orders them, first
 * on top. Pure shapes and checks; the chains run in the extension runtime.
 */

import type { RenderElement, RenderSection, SiteView } from './modRender'

export const UNDERLAY_COMPONENT = 'Underlay'
export const UNDERLAY_LIST_COMPONENT = 'UnderlayList'
/** The underlay's one instance. */
export const UNDERLAY_REQUEST_ID = 'underlay'

/** `RenderPropsOf['Underlay']`: the box the layer is laid out in, in cells. */
export type UnderlayRenderProps = {
  columns: number
  rows: number
  isWorking: boolean
  view: SiteView
}

/** `RenderPropsOf['UnderlayList']`: the plugins that drew a layer, in chain order. */
export type UnderlayListRenderProps = {
  plugins: readonly string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a hook hears `UnderlayList`: one naming it, or a bare `*` hook. */
export function hearsUnderlayList(link: { pattern: string; matcher?: unknown }): boolean {
  if (link.pattern === '*') return true
  return isRecord(link.matcher) && link.matcher.component === UNDERLAY_LIST_COMPONENT
}

/** Whether a `ui.render` matcher may draw an `Underlay` layer: one naming it,
 *  or naming no component. */
export function hooksUnderlay(matcher: unknown): boolean {
  if (!isRecord(matcher) || matcher.component === undefined) return true
  return matcher.component === UNDERLAY_COMPONENT
}

/** The props a client asks an underlay with, checked; undefined when they are
 *  not an underlay's. */
export function underlayPropsOf(value: unknown): UnderlayRenderProps | undefined {
  if (!isRecord(value)) return undefined
  const isCells = (cells: unknown): cells is number => typeof cells === 'number' && Number.isInteger(cells) && cells >= 1 && cells <= 10_000
  if (!isCells(value.columns) || !isCells(value.rows) || typeof value.isWorking !== 'boolean') return undefined
  const view = value.view
  if (!isRecord(view) || (view.agentId !== undefined && typeof view.agentId !== 'string')) return undefined
  return {
    columns: value.columns,
    rows: value.rows,
    isWorking: value.isWorking,
    view: typeof view.agentId === 'string' ? { agentId: view.agentId } : {},
  }
}

/**
 * Why a validated tree is no underlay layer, or null: a layer holds `Box` and
 * `Text` alone, with no `hover` and nothing a person could press.
 */
export function underlayTreeProblem(tree: unknown): string | null {
  if (typeof tree === 'string') return null
  if (!isRecord(tree)) return 'a node is neither an element nor a string'
  if (tree.type === 'engine') return null
  if (tree.type !== 'Box' && tree.type !== 'Text') return `an underlay holds Box and Text alone, not ${String(tree.type)}`
  if (tree.press !== undefined) return `an underlay takes no input, so its ${tree.type} takes no handler`
  if (isRecord(tree.props) && tree.props.blur !== undefined) return 'an underlay takes no blur'
  if (isRecord(tree.props) && tree.props.hover !== undefined) return `an underlay takes no input, so its ${tree.type} takes no hover`
  if (Array.isArray(tree.children)) {
    for (const child of tree.children) {
      const problem = underlayTreeProblem(child)
      if (problem) return problem
    }
  }
  return null
}

/** Whether a layer's tree draws anything: an engine node alone draws nothing. */
export function isUnderlayLayer(tree: unknown): tree is RenderElement {
  return isRecord(tree) && (tree.type === 'Box' || tree.type === 'Text')
}

/**
 * The order a rewrite hands `next`: names it was handed, each once at most.
 * Returns the reason it is refused, or null.
 */
export function underlayOrderProblem(handed: readonly string[], arrived: unknown): string | null {
  if (!isRecord(arrived)) return 'props is not an object'
  if (Object.keys(arrived).some(key => key !== 'plugins')) return 'only plugins may change'
  const plugins = arrived.plugins
  if (!Array.isArray(plugins)) return 'plugins is not an array'
  const seen = new Set<string>()
  for (const plugin of plugins) {
    if (typeof plugin !== 'string' || !handed.includes(plugin)) return 'a plugin is not one it was handed'
    if (seen.has(plugin)) return `${plugin} is named twice`
    seen.add(plugin)
  }
  return null
}

/** What the surface draws of `layers`: one box, the first layer on top. */
export function stackLayers(layers: readonly RenderSection[]): RenderElement {
  return { type: 'Box', props: {}, children: layers.map(layer => layer.tree) }
}
