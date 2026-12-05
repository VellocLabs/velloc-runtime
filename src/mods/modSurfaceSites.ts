/**
 * Contract: the `ui.render` sites drawn in the desktop's own controls rather than
 * the transcript (F-25): `ContextMenu` (rows a plugin adds to the transcript's
 * context menu), `CommandRow` (a command's label in the slash picker) and
 * `Placeholder` (the example line in a new session's empty prompt box). Each
 * site's props, the trees it takes and the props rewrite it allows. Pure.
 */

import type { RenderElement, RenderNode } from './modRender'

/** The context menu's one instance: one menu is open at a time, so each
 *  opening replaces the previous one's handlers. */
export const CONTEXT_MENU_REQUEST_ID = 'menu'
/** A command row's instance is this prefix and the command's name. */
export const COMMAND_ROW_REQUEST_PREFIX = 'site:command-row:'
/** The placeholder's one instance. */
export const PLACEHOLDER_REQUEST_ID = 'placeholder'

/** Sites a hook hears only where its matcher names the component as a
 *  string: a hook naming no component, or `on('*')`, never hears them. */
export const NAMED_ONLY_SITES: ReadonlySet<string> = new Set(['CommandRow', 'Placeholder'])

/** Whether a chain link may hear the named-only `site`. */
export function namesSite(site: string): (link: { pattern: string; matcher?: unknown }) => boolean {
  return link => isRecord(link.matcher) && link.matcher.component === site
}

/** `RenderPropsOf['ContextMenu']`: what the pointer was on when the person
 *  opened the menu, each absent when it was on none. Read-only. */
export type ContextMenuRenderProps = {
  row?: { component: 'UserMessage' | 'AssistantMessage'; requestId: string }
  link?: { href: string; text?: string }
  selection?: { text: string; requestId?: string }
  code?: { text: string; isBlock: boolean }
}

/** `RenderPropsOf['CommandRow']`: the command a slash-picker row offers.
 *  Read-only. */
export type CommandRowRenderProps = {
  name: string
  description: string
  source: 'builtin' | 'plugin' | 'user' | 'mcp'
  plugin?: string
}

/** `RenderPropsOf['Placeholder']`: `text` is null as raised (the built-in
 *  example stands beneath the hooks); `sessionId` and `file` are read-only,
 *  `file` null as Velloc picks no project file for it. */
export type PlaceholderRenderProps = {
  text: string | null
  sessionId: string
  file: string | null
}

/** The `Text` props a command row's label draws; any other refuses it. */
const COMMAND_ROW_TEXT_PROPS: ReadonlySet<string> = new Set([
  'color',
  'backgroundColor',
  'dimColor',
  'weight',
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'inverse',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function commandRowNodeProblem(node: RenderNode): string | null {
  if (typeof node === 'string') return null
  if (node.type === 'engine') return null
  if (node.type !== 'Box' && node.type !== 'Text') {
    return `a CommandRow label holds Box and Text alone, not ${node.type}`
  }
  const allowed = node.type === 'Box' ? new Set(['key']) : COMMAND_ROW_TEXT_PROPS
  for (const name of Object.keys(node.props ?? {})) {
    if (!allowed.has(name)) return `a CommandRow ${node.type} takes no prop "${name}"`
  }
  for (const child of node.children ?? []) {
    const problem = commandRowNodeProblem(child)
    if (problem) return problem
  }
  return null
}

/**
 * What makes a tree that already validates unfit for its site: a command row's
 * label is Box and Text with text styles alone; the placeholder takes no tree of
 * its own (only what `next` answered). Null when the site takes it.
 */
export function siteTreeProblem(component: string, tree: RenderElement): string | null {
  if (component === 'CommandRow') return commandRowNodeProblem(tree)
  if (component === 'Placeholder' && tree.type !== 'engine') {
    return 'Placeholder takes no tree of its own: pass a new text to next'
  }
  return null
}

type RewriteCheck = { ok: true; rewrite?: { text: string } } | { ok: false; reason: string }

/** Whether two plain-data values are equal, object keys in any order. */
function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((each, i) => sameData(each, b[i]))
  }
  if (!isRecord(a) || !isRecord(b)) return false
  const keys = Object.keys(a).filter(key => a[key] !== undefined)
  if (keys.length !== Object.keys(b).filter(key => b[key] !== undefined).length) return false
  return keys.every(key => sameData(a[key], b[key]))
}

/** Props a hook can't change: what arrives at core is what was raised. */
export function readOnlyPropsRewrite(component: string, raised: unknown, arrived: unknown): RewriteCheck {
  if (arrived === undefined || sameData(arrived, raised)) return { ok: true }
  return { ok: false, reason: `${component} props are read-only` }
}

/** Velloc's bound on a placeholder line. */
export const PLACEHOLDER_MAX_CHARS = 1_000

/** One plain line: a line break is a space, a tab stays, other controls go. */
export function placeholderLineOf(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\r\n|[\r\n]/g, ' ').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
}

/**
 * The props a `Placeholder` core received, against the raised ones: `text`
 * alone may change. A string draws as the example line (empty: a bare box); a
 * null keeps the built-in example. `rewrite` is absent when nothing changed.
 */
export function placeholderRewrite(raised: PlaceholderRenderProps, arrived: unknown): RewriteCheck {
  if (arrived === undefined) return { ok: true }
  if (!isRecord(arrived)) return { ok: false, reason: 'the props are not an object' }
  for (const key of Object.keys(arrived)) {
    if (key !== 'text' && key !== 'sessionId' && key !== 'file') {
      return { ok: false, reason: `Placeholder takes no prop named "${key}"` }
    }
  }
  if (arrived.sessionId !== raised.sessionId) return { ok: false, reason: 'sessionId is read-only' }
  if (arrived.file !== raised.file) return { ok: false, reason: 'file is read-only' }
  if (arrived.text === null || arrived.text === undefined) return { ok: true }
  if (typeof arrived.text !== 'string') return { ok: false, reason: 'text is not a string' }
  if (arrived.text.length > PLACEHOLDER_MAX_CHARS) {
    return { ok: false, reason: `text is longer than ${PLACEHOLDER_MAX_CHARS} characters` }
  }
  return { ok: true, rewrite: { text: placeholderLineOf(arrived.text) } }
}

/** The plugins whose `ui.render` hooks may draw context-menu rows: each is
 *  asked once, as `e.plugin`. */
export function contextMenuPlugins(links: ReadonlyArray<{ plugin: string; matcher?: unknown }>): string[] {
  const plugins: string[] = []
  for (const { plugin, matcher } of links) {
    const component = isRecord(matcher) ? matcher.component : undefined
    if (component !== undefined && component !== 'ContextMenu') continue
    if (!plugins.includes(plugin)) plugins.push(plugin)
  }
  return plugins
}
