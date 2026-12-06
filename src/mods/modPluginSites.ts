/**
 * A plugin's own `ui.render` sites (F-25): the components a mod offers for
 * others to draw (`$.ui.render`), and the rows it names in its own
 * `$.session.append`. The rules both share — names, the call's arguments,
 * the elements a caller hands in `props`, a named row's text and data.
 */

import { isRecord } from './modNounKit'
import { DESKTOP_ELEMENTS, type RenderElement, type RenderViewport } from './modRender'

/** A plugin's component name: a lowercase letter, then up to 63 letters and
 *  digits, so it is never one of the engine's sites. */
const COMPONENT_NAME = /^[a-z][A-Za-z0-9]{0,63}$/

/** `$.ui.render`'s argument as the runtime takes it. */
export type UiRenderArgs = {
  plugin: string
  component: string
  requestId?: string
  props: Record<string, unknown>
}

/** The `e` of `ui.render` at a plugin's own address. */
export type PluginRenderInput = {
  surface: 'desktop'
  plugin: string
  component: string
  requestId: string
  viewport?: RenderViewport
  props: Record<string, unknown>
}

/** The props of a named row's drawing. */
export type NamedRowProps = { text: string; data?: unknown }

/** Bounds on a named row's `data`. */
export const ROW_DATA_MAX_CHARS = 100_000
export const ROW_DATA_MAX_VALUES = 20_000
export const ROW_DATA_MAX_DEPTH = 32

/** Where a caller's elements stand in `props` while the component's hooks
 *  draw: engine nodes numbered from here, apart from a site's own. */
const PLACED_REF_BASE = 1_000_000

export const EMPTY_BOX: RenderElement = Object.freeze({ type: 'Box', props: {}, children: [] }) as RenderElement

export function isPluginComponentName(value: unknown): value is string {
  return typeof value === 'string' && COMPONENT_NAME.test(value)
}

/** Whether a `ui.render` matcher names `plugin`: only such a hook hears a
 *  plugin's own site. */
export function namesPlugin(link: { matcher?: unknown }): boolean {
  return isRecord(link.matcher) && typeof link.matcher.plugin === 'string' && link.matcher.plugin !== ''
}

export function uiRenderArgsOf(value: unknown): UiRenderArgs {
  if (!isRecord(value)) throw new TypeError('$.ui.render(args): args must be { plugin, component, props, requestId? }')
  const { plugin, component, requestId, props } = value
  if (typeof plugin !== 'string' || plugin === '') throw new TypeError('$.ui.render: plugin must be a plugin name')
  if (!isPluginComponentName(component)) {
    throw new TypeError(
      '$.ui.render: component must be a lowercase letter then up to 63 letters and digits',
    )
  }
  if (requestId !== undefined && (typeof requestId !== 'string' || requestId === '')) {
    throw new TypeError('$.ui.render: requestId must be a non-empty string')
  }
  if (props !== undefined && !isRecord(props)) throw new TypeError('$.ui.render: props must be an object')
  return {
    plugin,
    component,
    ...(requestId !== undefined ? { requestId } : {}),
    props: (props ?? {}) as Record<string, unknown>,
  }
}

/** An element as a hook builds it, or an engine node: a node the surface draws.
 *  Data that merely carries a desktop element's name in `type` is the caller's
 *  own until it has an element's structure: a `props` record or `children`. */
function isElementNode(value: Record<string, unknown>): boolean {
  const shaped =
    (value.type === 'engine' && typeof value.ref === 'number') ||
    isRecord(value.props) ||
    Array.isArray(value.children)
  return (
    typeof value.type === 'string' &&
    (value.type === 'engine' || (DESKTOP_ELEMENTS as readonly string[]).includes(value.type)) &&
    shaped
  )
}

/**
 * The caller's elements in `props`, each replaced by an engine node the
 * component's hooks place as they would the engine's own. `placed` maps
 * each node's ref back to the element.
 */
export function holdPropElements(props: Record<string, unknown>): {
  props: Record<string, unknown>
  placed: Map<number, unknown>
} {
  const placed = new Map<number, unknown>()
  const visit = (value: unknown, depth: number): unknown => {
    if (depth > ROW_DATA_MAX_DEPTH) return value
    if (Array.isArray(value)) return value.map(item => visit(item, depth + 1))
    if (!isRecord(value)) return value
    if (isElementNode(value)) {
      const ref = PLACED_REF_BASE + placed.size
      placed.set(ref, value)
      return { type: 'engine', ref }
    }
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) out[key] = visit(item, depth + 1)
    return out
  }
  return { props: visit(props, 0) as Record<string, unknown>, placed }
}

/**
 * The component's tree with each held element put back where its node was
 * placed. Refused when it places one twice, or holds an engine node that is
 * no held element's.
 */
export function placeHeldElements(
  tree: unknown,
  placed: ReadonlyMap<number, unknown>,
): { tree: unknown } | { problem: string } {
  const used = new Set<number>()
  let problem: string | null = null
  const visit = (node: unknown): unknown => {
    if (problem !== null || !isRecord(node)) return node
    if (node.type === 'engine') {
      const ref = node.ref
      if (typeof ref !== 'number' || !placed.has(ref)) {
        problem = 'it holds an engine node no caller handed it'
        return node
      }
      if (used.has(ref)) {
        problem = 'it places an element from props twice'
        return node
      }
      used.add(ref)
      return placed.get(ref)
    }
    if (!Array.isArray(node.children)) return node
    const children = node.children.map(visit)
    return children.every((child, index) => child === (node.children as unknown[])[index]) ? node : { ...node, children }
  }
  const out = visit(tree)
  return problem !== null ? { problem } : { tree: out }
}

/** A row name's component, when `name` is `<plugin>.<component>`. */
export function rowNameParts(name: string): { plugin: string; component: string } | null {
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return null
  const component = name.slice(dot + 1)
  return isPluginComponentName(component) ? { plugin: name.slice(0, dot), component } : null
}

/** Why `name` is no row name of `plugin`'s, or null. */
export function rowNameProblem(name: unknown, plugin: string): string | null {
  if (typeof name !== 'string') return 'message.name must be a string'
  const parts = rowNameParts(name)
  if (!parts) {
    return `message.name "${name}" must be the plugin's name, a dot, then a lowercase letter and up to 63 letters and digits`
  }
  if (Object.prototype.hasOwnProperty.call(Object.prototype, parts.component)) {
    return `message.name "${name}" is a name every object has`
  }
  if (parts.plugin !== plugin) return `message.name "${name}" is not under ${plugin}`
  return null
}

/** Why `data` is no row data (plain JSON inside the bounds), or null. */
export function rowDataProblem(data: unknown): string | null {
  let values = 0
  const walk = (value: unknown, depth: number): string | null => {
    values += 1
    if (values > ROW_DATA_MAX_VALUES) return `message.data holds more than ${ROW_DATA_MAX_VALUES} values`
    if (depth > ROW_DATA_MAX_DEPTH) return `message.data nests deeper than ${ROW_DATA_MAX_DEPTH}`
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return null
    if (typeof value === 'number') return Number.isFinite(value) ? null : 'message.data holds a number that is not finite'
    if (Array.isArray(value)) {
      for (const item of value) {
        const problem = walk(item, depth + 1)
        if (problem) return problem
      }
      return null
    }
    if (isRecord(value) && Object.getPrototypeOf(value) === Object.prototype) {
      for (const item of Object.values(value)) {
        const problem = walk(item, depth + 1)
        if (problem) return problem
      }
      return null
    }
    return 'message.data is not plain JSON'
  }
  const problem = walk(data, 1)
  if (problem) return problem
  if (JSON.stringify(data).length > ROW_DATA_MAX_CHARS) return `message.data is longer than ${ROW_DATA_MAX_CHARS} characters`
  return null
}

/** A named row's text as its drawing gets it: control characters dropped,
 *  line breaks and tabs kept. */
export function rowTextOf(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
}

/** What `next(e)` ends in for a named row: its text's first line, dim. */
export function rowFallbackTree(text: string): RenderElement {
  const first = rowTextOf(text).split('\n', 1)[0] ?? ''
  return { type: 'Text', props: { dimColor: true }, children: [first] }
}

/** The requestId of a named row's drawing. */
export function rowRequestIdOf(uuid: string): string {
  return `row:${uuid}`
}
