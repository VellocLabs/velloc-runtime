/**
 * Contract: `ui.render` on the `desktop` surface (F-25): the elements it draws and
 * their bounds; `modRenderValidate.ts` decides what makes a tree invalid. An
 * invalid tree is not drawn; the engine draws its own
 * and logs `ui.render (<Component>): a hook returned a tree that does not validate`.
 * Bounds: Markdown/Code text 10000, Svg 131072, Link href 2048, plus node count and
 * depth. Pure.
 */

import type { TraceEntry } from './modTypes'
import type { PlacedRenderProps } from './modPlaces'
import type { BackdropRenderProps } from './modTheme'
import type { ShaderProgramForm } from './shader/shaderForm'
import type { UnderlayListRenderProps, UnderlayRenderProps } from './underlayLayers'
import type { CommandRowRenderProps, ContextMenuRenderProps, PlaceholderRenderProps } from './modSurfaceSites'
import type { BesidePromptListRenderProps, BesidePromptRenderProps } from './besidePromptCells'
import type { AgentRowRenderProps } from './agentRowSite'

/** The sites Velloc draws — the three with no engine drawing (`Placed`, a
 *  row a plugin placed in the transcript, is the third) ("go
 *  first; then the sites whose props are nearly text"), and `UserMessage`,
 *  `AssistantMessage`, `CommandOutput`, `ToolUse`, `ToolResult` and
 *  `ToolGroup`, the ones with one, `PromptHint`, the composer's hint line,
 *  `Backdrop`, a theme's scene behind the conversation, `Underlay`, the
 *  layers under the interface, with `UnderlayList`, their order, and the
 *  three in the desktop's own controls (`modSurfaceSites.ts`): `ContextMenu`,
 *  `CommandRow` and `Placeholder`, the cells beside the prompt
 *  (`BesidePrompt`, `besidePromptCells.ts`) with `BesidePromptList`, their
 *  order, and `AgentRow`, a background agent's row (`agentRowSite.ts`). A hook on
 *  another site is refused at admission: "a site Velloc has no adapter for
 *  is simply not raised, and a mod that hooks only such sites is refused". */
export const RENDER_SITES = [
  'Pane',
  'AbovePrompt',
  'AbovePromptList',
  'UserMessage',
  'AssistantMessage',
  'CommandOutput',
  'ToolUse',
  'ToolResult',
  'ToolGroup',
  'PromptHint',
  'Placed',
  'Backdrop',
  'Underlay',
  'UnderlayList',
  'ContextMenu',
  'CommandRow',
  'Placeholder',
  'BesidePrompt',
  'BesidePromptList',
  'AgentRow',
] as const

/** `PromptHint`'s one instance: "one instance", as the band is `band`. */
export const PROMPT_HINT_ID = 'hint'
export type RenderSite = (typeof RENDER_SITES)[number]

/** The surface Velloc draws: `desktop`, a remote surface drawing the tree
 *  itself. */
export const RENDER_SURFACE = 'desktop'

/** The elements of the desktop table (`Elements['desktop']`), less `Client`,
 *  which Velloc does not draw. `Shader` draws in a `Backdrop` alone. */
export const DESKTOP_ELEMENTS = [
  'Box',
  'Text',
  'Button',
  'Input',
  'Select',
  'Svg',
  'Link',
  'Code',
  'Markdown',
  'Progress',
  'Shader',
  'Image',
] as const
export type DesktopElementType = (typeof DESKTOP_ELEMENTS)[number]

/** "The size of what the surface draws into, in character cells … and
 *  whether its layout docks a pane." */
export type RenderViewport = { columns: number; rows: number; isFullscreen?: boolean }

export type SiteScroll = { offset: number; bodyRows: number }
export type SiteView = { agentId?: string }

/** `RenderPropsOf['Pane']`. */
export type PaneRenderProps = {
  title: string
  isFocused: boolean
  bodyColumns: number
  placement: 'dock' | 'inline' | 'full'
  scroll: SiteScroll
  view: SiteView
}

/** `RenderPropsOf['AbovePrompt']`. */
export type AbovePromptRenderProps = {
  hasSurvey: boolean
  isWorking: boolean
  maxRows: number
  bodyColumns: number
  scroll: SiteScroll
  view: SiteView
}

/** `RenderPropsOf['PromptHint']`: "the dim hint line under the prompt".
 *  Velloc's is the composer's hint line (Enter to send, a command's usage);
 *  `hint` is `""` where the line draws nothing (an empty prompt, which the
 *  placeholder covers). `tail` is "absent as the engine hands it". */
export type PromptHintRenderProps = {
  isDraft: boolean
  isWorking: boolean
  hint: string
  tail?: string
}

/** `PromptOrigin`, as a `UserMessage` row carries it: "where the stored
 *  message came from, as `prompt.submit` named it … `unclassified` … for a
 *  message stored before stamps". Velloc stamps a stored row with its plugin
 *  alone (`pluginPrompt`); every other row is `unclassified` (F-25). */
export type UserMessageOrigin = { kind: 'plugin'; name: string; asUser?: true } | { kind: 'unclassified' }

/** `RenderPropsOf['UserMessage']`, less `task` and `from` (the rows that
 *  carry them, a task notification's and a teammate's, are Velloc's cards
 *  and are not raised) and `onScreen` ("absent where the surface does not
 *  say"). */
export type UserMessageRenderProps = {
  text: string
  origin: UserMessageOrigin
  isExpanded: boolean
}

/** `RenderPropsOf['AssistantMessage']`, less `onScreen` ("absent where the
 *  surface does not say"): "one text block of an assistant reply in the
 *  transcript; a rewrite changes the drawing and leaves the stored message
 *  alone". Velloc's block is one settled text part of a reply row;
 *  `isFirstOfReply` is true on the row's first text part (F-25). */
export type AssistantMessageRenderProps = {
  text: string
  isFirstOfReply: boolean
}

/** `RenderPropsOf['CommandOutput']`, less `onScreen` ("absent where the
 *  surface does not say"): "the output row a slash command printed in the
 *  transcript, under its echo". `command` (no slash), `args` and
 *  `isErrored` are read-only; `text` is markdown, as the row draws it. */
export type CommandOutputRenderProps = {
  command: string
  args: string
  text: string
  isErrored: boolean
}

/** `RenderPropsOf['ToolUse']`, less `onScreen`: "a tool call's row in the
 *  transcript … the call was decided by `tool.call`, so a rewrite here
 *  changes the row alone". `output` is absent while the call runs. */
export type ToolUseRenderProps = {
  tool_use_id: string
  tool: string
  input: unknown
  isRunning: boolean
  isErrored: boolean
  isInterrupted: boolean
  output?: unknown
}

/** `RenderPropsOf['ToolResult']`, less `onScreen`: "the result block drawn
 *  under a standalone tool row … which the tool's own result renderer draws
 *  from `output`". */
export type ToolResultRenderProps = {
  tool_use_id: string
  tool: string
  output: unknown
  isErrored: boolean
}

/** `ToolGroupCall`: "one tool call of a ToolGroup, as `ui.render` sees it
 *  under `calls`" — a `ToolUse`'s props. */
export type ToolGroupCall = ToolUseRenderProps

/** `RenderPropsOf['ToolGroup']`, less `onScreen`: "a run of tool calls the
 *  transcript folds into one count line". Velloc's is the plan card a run
 *  of calls draws as (F-25). */
export type ToolGroupRenderProps = {
  calls: ToolGroupCall[]
  isActive: boolean
  isExpanded: boolean
}

/** The `e` of `ui.render` as Velloc raises it. */
export type RenderInput = {
  surface: typeof RENDER_SURFACE
  component: RenderSite
  requestId: string
  /** Whose drawing this is, where it is one plugin's: the plugin that opened
   *  a `Pane`, or set the theme whose scene a `Backdrop` draws. A hook whose
   *  matcher leaves it out hears its own plugin's drawings alone;
   *  `{ plugin: '*' }` hears every plugin's. */
  plugin?: string
  viewport?: RenderViewport
  props:
    | PaneRenderProps
    | AbovePromptRenderProps
    | UserMessageRenderProps
    | AssistantMessageRenderProps
    | CommandOutputRenderProps
    | ToolUseRenderProps
    | ToolResultRenderProps
    | ToolGroupRenderProps
    | PromptHintRenderProps
    | PlacedRenderProps
    | BackdropRenderProps
    | UnderlayRenderProps
    | UnderlayListRenderProps
    | ContextMenuRenderProps
    | CommandRowRenderProps
    | PlaceholderRenderProps
    | BesidePromptRenderProps
    | BesidePromptListRenderProps
    | AgentRowRenderProps
}

/** What an engine node draws with when a hook rewrote its props: "`next(e)`
 *  resolves to the drawing: return it, wrap it, draw your own, or rewrite
 *  `props`". For `UserMessage`, `AssistantMessage` and `CommandOutput` the one prop a rewrite
 *  changes is `text`; for `ToolUse`, `input` and `output` (each present only
 *  when it changed); for `ToolResult`, `output`; for `ToolGroup`,
 *  `isExpanded`; for `PromptHint`, `hint` (always carried) and `tail`; for
 *  `Placeholder`, `text`; for `AgentRow`, `label`, `body` and `isHidden`. */
export type EngineRewrite =
  | { text: string }
  | AgentRowRewrite
  | { input?: unknown; output?: unknown }
  | { isExpanded: boolean }
  | PromptHintRewrite

/** An `AgentRow` rewrite: the row's words, the text standing for its whole
 *  body, and whether it is left out; each present only when it changed. */
export type AgentRowRewrite = { label?: string; body?: string; isHidden?: boolean }

/** A `PromptHint` rewrite: the line to draw, and the text a hook added after
 *  it. */
export type PromptHintRewrite = { hint: string; tail?: string }

/** What a site draws: the engine's own (with its props rewritten, when a
 *  hook rewrote them), or a hook's tree, its engine nodes drawn with the
 *  props each `next` carried, keyed by the node's `ref`. */
export type RenderOutcome =
  | { kind: 'engine'; rewrite?: EngineRewrite }
  | {
      kind: 'tree'
      tree: RenderElement
      plugin?: string
      /** Every plugin whose hook drew part of the tree, outermost first
       *  (`drewOf`): what the client's plugin icons name. */
      plugins?: string[]
      /** `AbovePrompt` only, when two or more plugins drew into the band:
       *  each one's own part, outermost first (`sectionsOf`). */
      sections?: RenderSection[]
      rewrites?: Record<string, EngineRewrite>
      /** `Backdrop` only, when the tree holds a `Shader` whose file compiled:
       *  the checked form the page plays over its Svg (F-25). */
      shaderProgram?: ShaderProgramForm
      /** `AgentRow` only: the props the last `next` of the chain passed,
       *  where they changed, whether or not the tree places its node. */
      rewrite?: EngineRewrite
    }

/** Where a leaf's handler lives: "the plugin whose hook drew the element,
 *  and the handle its environment keeps the closure under". */
export type PressRef = { plugin: string; handle: number }

export type RenderNode = RenderElement | string

/** "Whose part of the drawing starts here, set by the engine on each hook's
 *  returned root"; a Box's or a Text's alone. */
export type PartStamp = { plugin: string }

export type RenderElement =
  | { type: 'Box'; props?: Record<string, unknown>; part?: PartStamp; children?: RenderNode[] }
  | { type: 'Text'; props?: Record<string, unknown>; part?: PartStamp; children?: RenderNode[] }
  | { type: 'Button'; props: Record<string, unknown> & { key: string; label?: string }; press: PressRef; children?: RenderNode[] }
  | { type: 'Input'; props: Record<string, unknown> & { key: string }; press: PressRef }
  | { type: 'Select'; props: Record<string, unknown> & { key: string; options: unknown[] }; press: PressRef }
  | { type: 'Link'; props: { href: string; label?: string }; children?: RenderNode[] }
  | { type: 'Code'; props: Record<string, unknown> & { source: string } }
  | { type: 'Markdown'; props: Record<string, unknown> & { text: string }; press?: PressRef }
  | { type: 'Svg'; props: Record<string, unknown> & { source: string; alt: string } }
  | { type: 'Progress'; props: ProgressProps }
  | { type: 'Shader'; props: ShaderProps; shader?: PartStamp; children: RenderNode[] }
  | { type: 'Image'; props: Record<string, unknown> & { source: unknown; columns: number; rows: number; alt: string } }
  | { type: 'engine'; ref: number }

/** A `Backdrop`'s scene played on the GPU over its one `Svg` child: the
 *  plugin's shader file `module` names, fed `values`. */
export type ShaderProps = { module: string; values?: Record<string, number> }

/** How far along a task is: `value` of `max` (absent, 1); no finite `value`
 *  or no positive finite `max` draws it as running. */
export type ProgressProps = { label: string; value?: number; max?: number; valueText?: string; color?: string }

// ── bounds ──

/** "At most 10000 characters" (Markdown `text`, Code `source`); a Text's
 *  string "is bounded the same way". */
export const RENDER_TEXT_MAX_CHARS = 10_000
/** "The SVG document … at most 131072 characters." */
export const RENDER_SVG_MAX_CHARS = 131_072
/** "At most 2048 characters" of a Link's href. */
export const RENDER_HREF_MAX_CHARS = 2_048
/** Velloc's: the nodes one tree may hold, and how deep it may nest. */
export const RENDER_MAX_NODES = 5_000
export const RENDER_MAX_DEPTH = 64
/** A Select's options, at most. */
export const RENDER_MAX_OPTIONS = 500


function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The handles of every handler in `tree`, by plugin: what the worker keeps
 *  alive "for the lifetime of the drawing". */
export function handlesIn(tree: unknown): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>()
  const visit = (node: unknown): void => {
    if (!isRecord(node)) return
    const press = node.press
    if (isRecord(press) && typeof press.plugin === 'string' && typeof press.handle === 'number') {
      let set = out.get(press.plugin)
      if (!set) {
        set = new Set()
        out.set(press.plugin, set)
      }
      set.add(press.handle)
    }
    if (Array.isArray(node.children)) for (const child of node.children) visit(child)
  }
  visit(tree)
  return out
}

/** Every `{ type: 'engine', ref }` node in `tree`: the places the engine's
 *  own drawing goes. */
export function engineNodesIn(tree: unknown): Array<{ type: 'engine'; ref: number }> {
  const out: Array<{ type: 'engine'; ref: number }> = []
  const visit = (node: unknown): void => {
    if (!isRecord(node)) return
    if (node.type === 'engine' && typeof node.ref === 'number') out.push({ type: 'engine', ref: node.ref })
    if (Array.isArray(node.children)) for (const child of node.children) visit(child)
  }
  visit(tree)
  return out
}

/** The plugin a Box's or a Text's `part` names; `undefined` for any other node. */
function partOf(node: unknown): string | undefined {
  if (!isRecord(node) || (node.type !== 'Box' && node.type !== 'Text')) return undefined
  const part = node.part
  return isRecord(part) && typeof part.plugin === 'string' && part.plugin !== '' ? part.plugin : undefined
}

/** Whether walking `tree` as the validator does passes its node or depth
 *  bound: a cyclic tree, or one whose shared subtrees expand past them. */
function passesRenderBounds(tree: unknown): boolean {
  let nodes = 0
  const visit = (node: unknown, depth: number): boolean => {
    if (!isRecord(node)) return false
    nodes += 1
    if (nodes > RENDER_MAX_NODES || depth > RENDER_MAX_DEPTH) return true
    return Array.isArray(node.children) && node.children.some(child => visit(child, depth + 1))
  }
  return visit(tree, 0)
}

/** How many `part` stamps of each plugin `tree` holds, added into `into`;
 *  nothing for a tree past the render bounds. */
export function partStampsIn(tree: unknown, into: Map<string, number> = new Map()): Map<string, number> {
  if (passesRenderBounds(tree)) return into
  const visit = (node: unknown): void => {
    if (!isRecord(node)) return
    const owner = partOf(node)
    if (owner !== undefined) into.set(owner, (into.get(owner) ?? 0) + 1)
    if (Array.isArray(node.children)) node.children.forEach(visit)
  }
  visit(tree)
  return into
}

/**
 * Contract: `tree` as it leaves `plugin`'s `ui.render` hook (F-25). A Box or
 * Text root is stamped `part: { plugin }`. Beneath it the hook's own stamps
 * stay; another plugin's stay at most as often as `handed` (what its `next`
 * calls settled to) held them, wherever the hook moved them; every other
 * `part` is dropped. A tree that draws as one of `handedTrees` (a link that
 * handed on what was beneath it) is that tree, its stamps as handed. A tree
 * past the render bounds is returned as it came, for the validator to refuse.
 * Otherwise returns a copy; `tree` is not changed.
 */
export function stampRenderRoot(
  tree: unknown,
  plugin: string,
  handed: ReadonlyMap<string, number>,
  handedTrees: readonly unknown[] = [],
): unknown {
  if (!isRecord(tree) || passesRenderBounds(tree)) return tree
  const json = treeJson(tree)
  const relayed = json === undefined ? undefined : handedTrees.find(each => treeJson(each) === json)
  if (relayed !== undefined) return relayed
  const left = new Map(handed)
  const copy = (node: unknown): unknown => {
    if (!isRecord(node)) return node
    const { part: _part, ...out } = node
    const owner = partOf(node)
    const budget = owner === undefined ? 0 : (left.get(owner) ?? 0)
    if (owner === plugin) out.part = { plugin }
    else if (owner !== undefined && budget > 0) {
      left.set(owner, budget - 1)
      out.part = { plugin: owner }
    }
    if (node.type === 'Shader' && !isRecord(node.shader)) out.shader = { plugin }
    if (Array.isArray(node.children)) out.children = node.children.map(copy)
    return out
  }
  const { part: _part, ...root } = tree
  if (Array.isArray(tree.children)) root.children = tree.children.map(copy)
  if (tree.type === 'Box' || tree.type === 'Text') root.part = { plugin }
  if (tree.type === 'Shader' && !isRecord(tree.shader)) root.shader = { plugin }
  return root
}

/**
 * Security: why `tree`, as `plugin`'s hook answered it, holds a Shader stamped
 * as another plugin's that its `next` calls did not hand it with the same
 * `module` (F-25): a hook may change only the `values` of a Shader handed to
 * it. Null when every such Shader was handed.
 */
export function shaderStampProblem(tree: unknown, plugin: string, handedTrees: readonly unknown[]): string | null {
  const handed: Array<{ plugin: string; module: unknown }> = []
  const collect = (node: unknown, into: (stamp: string, module: unknown) => void, depth: number): void => {
    if (!isRecord(node) || depth > RENDER_MAX_DEPTH) return
    if (node.type === 'Shader' && isRecord(node.shader) && typeof node.shader.plugin === 'string') {
      into(node.shader.plugin, isRecord(node.props) ? node.props.module : undefined)
    }
    if (Array.isArray(node.children)) for (const child of node.children) collect(child, into, depth + 1)
  }
  for (const each of handedTrees) collect(each, (stamp, module) => handed.push({ plugin: stamp, module }), 0)
  let problem: string | null = null
  collect(
    tree,
    (stamp, module) => {
      if (problem || stamp === plugin) return
      const at = handed.findIndex(each => each.plugin === stamp && each.module === module)
      if (at < 0) problem = `a Shader handed by ${stamp} keeps its module; a hook changes only its values`
      else handed.splice(at, 1)
    },
    0,
  )
  return problem
}

/** A tree's JSON without its `part` stamps: two trees that differ only in
 *  whose part starts where draw the same. */
function treeJson(value: unknown): string | undefined {
  try {
    return JSON.stringify(withoutParts(value))
  } catch {
    return undefined
  }
}

/** `value` with the `part` of each element left out; other values as they are. */
function withoutParts(value: unknown): unknown {
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value)) {
    if (key === 'part' && typeof value.type === 'string') continue
    const each = value[key]
    out[key] = key === 'children' && Array.isArray(each) ? each.map(withoutParts) : each
  }
  return out
}

/**
 * The plugins whose hooks drew a settled `ui.render` tree, outermost first, from the
 * dispatch trace; a pass-through draws nothing.
 */
export function drewOf(entries: readonly TraceEntry[]): string[] {
  const out: string[] = []
  const same = (a: unknown, b: unknown): boolean => {
    const json = treeJson(a)
    return json !== undefined && json === treeJson(b)
  }
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    if (entry.plugin === 'engine') continue
    if (entry.outcome !== 'returned' && entry.outcome !== 'caught') continue
    const beneath = entries.slice(i + 1).find(below => below.outcome !== 'skipped')
    if (beneath && beneath.outcome !== 'rejected' && same(entry.returned, beneath.returned)) continue
    if (!out.includes(entry.plugin)) out.push(entry.plugin)
  }
  return out
}

/** One plugin's own part of a settled tree: what its hook drew, without the
 *  parts the other hooks drew. */
export type RenderSection = { plugin: string; tree: RenderElement }

/** Whether `node` draws something a person sees: a non-empty string or any
 *  leaf element; an engine node, an empty box and a hidden one (`display:
 *  'none'`) draw nothing. */
export function drawsContent(node: unknown): boolean {
  if (typeof node === 'string') return node.trim() !== ''
  if (!isRecord(node)) return false
  if (node.type === 'engine') return false
  if (isRecord(node.props) && node.props.display === 'none') return false
  if (node.type !== 'Box' && node.type !== 'Text') return true
  return Array.isArray(node.children) && node.children.some(drawsContent)
}

/** The JSON of `tree` and of every Box in it: the parts its plugin hands up
 *  whole. */
function wholesOf(tree: unknown): Set<string> {
  const out = new Set<string>()
  const visit = (node: unknown): void => {
    if (!isRecord(node)) return
    if (node === tree || node.type === 'Box') {
      const json = treeJson(node)
      if (json !== undefined) out.add(json)
    }
    if (Array.isArray(node.children)) for (const child of node.children) visit(child)
  }
  visit(tree)
  return out
}

/** A Box that stacks its children top to bottom. */
function isColumn(node: unknown): node is RenderElement & { children: unknown[] } {
  return isRecord(node) && node.type === 'Box' && isRecord(node.props) && node.props.flexDirection === 'column' && Array.isArray(node.children)
}

/**
 * A settled tree cut into its drawing plugins' parts, top to bottom (F-25):
 * a node goes to its `part` stamp's plugin below the root, else to the
 * innermost plugin beneath its holder whose returned root or Box it is, else
 * to its holder (its nearest credited ancestor's, the outermost's for the
 * root). A mixed column is cut between its children, each run keeping the
 * column's props. `undefined` with fewer than two parts, an outermost tree
 * not `tree`, or an uncuttable mixed element. `drew` is `drewOf(entries)`.
 */
export function sectionsOf(
  entries: readonly TraceEntry[],
  tree: RenderElement,
  drew: readonly string[] = drewOf(entries),
): RenderSection[] | undefined {
  if (drew.length < 2) return undefined
  const returnedBy = (plugin: string): unknown => entries.find(entry => entry.plugin === plugin && (entry.outcome === 'returned' || entry.outcome === 'caught'))?.returned
  if (treeJson(returnedBy(drew[0]!)) !== treeJson(tree)) return undefined
  // The outermost's wholes are never asked for: nothing is beneath its holder.
  const wholes = drew.map((plugin, i) => (i === 0 ? new Set<string>() : wholesOf(returnedBy(plugin))))
  /** The index in `drew` of the plugin that drew `node`, held by `holder`'s part. */
  const creditOf = (node: Record<string, unknown>, holder: number): number => {
    const stamp = node === tree ? undefined : partOf(node)
    const stamped = stamp === undefined ? -1 : drew.indexOf(stamp)
    if (stamped >= 0) return stamped
    if (holder === drew.length - 1) return holder
    const json = treeJson(node)
    for (let i = drew.length - 1; i > holder; i--) if (json !== undefined && wholes[i]!.has(json)) return i
    return holder
  }
  /** The plugins whose drawing `node` shows: a Box is credited with what its
   *  children draw, a string or any other element that draws with its own. */
  const drawersIn = (node: unknown, holder: number): Set<number> => {
    const out = new Set<number>()
    const visit = (each: unknown, by: number): void => {
      if (typeof each === 'string') {
        if (each.trim() !== '') out.add(by)
        return
      }
      if (!isRecord(each) || !drawsContent(each)) return
      const credited = creditOf(each, by)
      if (each.type === 'Box' && Array.isArray(each.children)) each.children.forEach(child => visit(child, credited))
      else out.add(credited)
    }
    visit(node, holder)
    return out
  }
  type Piece = { by: number | undefined; node: unknown }
  /** Consecutive pieces of one plugin together; one that draws nothing joins
   *  the run before it, or the first run when none is. */
  const runsOf = (pieces: readonly Piece[]): Array<{ by: number | undefined; nodes: unknown[] }> => {
    const runs: Array<{ by: number | undefined; nodes: unknown[] }> = []
    let leading: unknown[] = []
    for (const { by, node } of pieces) {
      const last = runs[runs.length - 1]
      if (by === undefined) {
        if (last) last.nodes.push(node)
        else leading.push(node)
      } else if (last?.by === by) {
        last.nodes.push(node)
      } else {
        runs.push({ by, nodes: [...leading, node] })
        leading = []
      }
    }
    return runs.length > 0 ? runs : [{ by: undefined, nodes: leading }]
  }
  const cut = (node: unknown, holder: number): Piece[] | undefined => {
    const drawers = drawersIn(node, holder)
    if (drawers.size <= 1) return [{ by: drawers.values().next().value, node }]
    if (!isColumn(node)) return undefined
    const credited = creditOf(node, holder)
    const pieces: Piece[] = []
    for (const child of node.children) {
      const inner = cut(child, credited)
      if (!inner) return undefined
      pieces.push(...inner)
    }
    const { part: _part, ...shell } = node as Record<string, unknown>
    return runsOf(pieces).map(run => ({ by: run.by, node: { ...shell, children: run.nodes } }))
  }
  const pieces = cut(tree, 0)
  if (!pieces || pieces.length < 2) return undefined
  return pieces.map(({ by, node }) => ({ plugin: drew[by ?? 0]!, tree: node as RenderElement }))
}

/** The plugin whose hook drew `tree`, read off its handlers; `undefined` for
 *  a tree with none. */
export function drawnBy(tree: unknown): string | undefined {
  const plugins = [...handlesIn(tree).keys()]
  return plugins.length === 1 ? plugins[0] : undefined
}

/** Whether `name` is a pane id: "1-64 of letters, digits, `_` and `-`". */
export function isPaneId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)
}

/** The site a `ui.render` matcher names, when it names one Velloc draws:
 *  `{ component }` and, for a Pane, its id (for a UserMessage or a
 *  CommandOutput, the row's; for an AssistantMessage, `<row id>:<part index>`; for a ToolUse or a ToolResult, its `tool_use_id`; for a PromptHint, `hint`; for a ToolGroup, its first
 *  call's). A matcher naming another
 *  component is a site this engine does not raise. */
export function renderMatcherSite(
  matcher: unknown,
): { component?: string; requestId?: string; unraised?: string; sitePlugin?: string } {
  if (!isRecord(matcher)) return {}
  const component = matcher.component
  // A matcher naming `plugin` hears that plugin's own sites too (F-25).
  const sitePlugin = typeof matcher.plugin === 'string' && matcher.plugin !== '' ? { sitePlugin: matcher.plugin } : {}
  const requestId = typeof matcher.requestId === 'string' ? { requestId: matcher.requestId } : {}
  if (component === undefined) return { ...requestId, ...sitePlugin }
  if (typeof component !== 'string') return { unraised: String(component) }
  if (/^[a-z][A-Za-z0-9]{0,63}$/.test(component) && 'sitePlugin' in sitePlugin) {
    return { component, ...requestId, ...sitePlugin }
  }
  if (!(RENDER_SITES as readonly string[]).includes(component)) return { unraised: component }
  return { component, ...requestId, ...sitePlugin }
}
