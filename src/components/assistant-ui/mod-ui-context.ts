/**
 * The mods' lines a thread draws (F-25): status lines, the tool-call dialog notice and
 * toasts. In its own file so its consumers do not import each other.
 */
import { createContext, useContext } from 'react'
import { MODS_NAMED_ONLY_RENDER_SITES } from '@/browser/runtimeProtocol'
import type {
  ModStateName,
  ModsDevModsAnswer,
  ModsUiFault,
  ModsPageAnswer,
  ModsPageRequest,
  ModsPromptAutocompleteQuery,
  ModsPromptChange,
  ModsPromptEdit,
  ModsPromptSuggestion,
  ModsPromptVirtualText,
  ModsUiPlacedRow,
  ModsUiTheme,
} from '@/browser/runtimeProtocol'

export type ModUiStatusLine = { plugin: string; text: string }
/** Who a plugin is, for the card on its icon above the prompt: the
 *  manifest's version and description and the worst state of its modules,
 *  from `mods/state`. */
export type ModUiPluginInfo = { version?: string; description?: string; state?: ModStateName }
export type ModUiNoticeLine = { toolUseId: string; plugin: string; text: string }
export type ModUiToastRow = {
  /** The client's own id for the row (the runtime sends none). */
  id: string
  plugin: string
  text: string
  timeoutMs: number
}

/** One open pane: a tab while several are open; its body is the
 *  tree `render` answers for `{ component: 'Pane', requestId: id }`. */
export type ModUiPaneRow = {
  plugin: string
  id: string
  title: string
  isShown: boolean
  isFocused: boolean
  closeOnEscape: boolean
  /** False while a mod's own open waits for a page that places it. */
  isPlaced?: boolean
  /** An open of the person's not yet shown: a docked page shows it, once
   *  per `openSeq`. */
  asked?: boolean
  /** An open with `focus` not yet shown: shown as an asked one is. */
  focus?: boolean
  openSeq?: number
  rows?: number
  columns?: number
  /** Painted under the body while shown: a theme key, a raw color or
   *  `transparent`. */
  backgroundColor?: string
  /** Its latest open asked for the whole window: offered again after the
   *  person leaves it. */
  wantsFull?: true
  /** Seated in the whole window now (`ModFullPane`). */
  isFull?: true
}

/** Where this page draws a session's panes (`mods.seat`): inline above the
 *  prompt, docked in a Right Panel shown or hidden, or not at all. */
export type ModUiSeat = 'inline' | 'dock-visible' | 'dock-hidden' | 'none'
export type ModUiSeatPlaces = 'all' | readonly { plugin: string; id: string }[]

/** A `ui.render` site some loaded hook may draw; the client asks for hooked
 *  sites alone ("an unhooked site is never asked for"). */
export type ModUiHookedSite = { plugin: string; component?: string; requestId?: string; site?: string }

export type ModUiRenderSite =
  | 'Pane'
  | 'AbovePrompt'
  | 'UserMessage'
  | 'AssistantMessage'
  | 'CommandOutput'
  | 'ToolUse'
  | 'ToolResult'
  | 'ToolGroup'
  | 'PromptHint'
  | 'Placed'
  | 'Backdrop'
  | 'Underlay'
  | 'UnderlayList'
  | 'ContextMenu'
  | 'CommandRow'
  | 'Placeholder'
  | 'BesidePrompt'
  | 'AgentRow'

/** Sites a hook hooks only by naming them: an entry with no component does
 *  not reach them. */
const NAMED_ONLY_SITES: ReadonlySet<string> = new Set(MODS_NAMED_ONLY_RENDER_SITES)

export type ModUiViewport = { columns: number; rows: number; isFullscreen?: boolean }

/** A hook's rewrite of an engine drawing's props: a UserMessage's, an
 *  AssistantMessage's or a CommandOutput's `text`; a ToolUse's `input` / `output`, each present only
 *  when a hook changed it; a ToolResult's `output`; a ToolGroup's
 *  `isExpanded`; a PromptHint's line (`hint`, always carried) and `tail`; an
 *  AgentRow's `label`, `body` and `isHidden`. */
export type ModUiEngineRewrite =
  | { text: string }
  | ModUiToolUseRewrite
  | { isExpanded: boolean }
  | ModUiPromptHintRewrite
  | ModUiAgentRowRewrite
export type ModUiAgentRowRewrite = { label?: string; body?: string; isHidden?: boolean }
export type ModUiPromptHintRewrite = { hint: string; tail?: string }
export type ModUiToolUseRewrite = { input?: unknown; output?: unknown }

/** One plugin's own part of the band's tree, when two or more drew it. */
export type ModUiRenderSection = { plugin: string; tree: unknown }

export type ModUiRenderResult =
  | { kind: 'engine'; rewrite?: ModUiEngineRewrite }
  | {
      kind: 'tree'
      tree: unknown
      plugin?: string
      plugins?: string[]
      sections?: ModUiRenderSection[]
      rewrites?: Record<string, ModUiEngineRewrite>
      shaderProgram?: unknown
      /** An AgentRow's props as the chain's last `next` left them. */
      rewrite?: ModUiEngineRewrite
    }

export type ModUiInputRequest = {
  kind: 'press' | 'input' | 'select'
  plugin: string
  element: string
  /** An engine site, or a plugin's own component. */
  component: ModUiRenderSite | string
  requestId: string
  handle: number
  inputKind?: 'change' | 'submit'
  value?: string
  link?: { href: string }
}

/** What is to be asked for again: `all` bumps on a plugin-wide
 *  invalidation, `sites[component\u0000requestId]` on one drawing's. */
export type ModUiStale = { all: number; sites: Readonly<Record<string, number>> }

export const staleKeyOf = (component: string, requestId: string): string => `${component}\u0000${requestId}`

/** The live stale counters, read apart from the rest of the view: a bump
 *  redraws the drawings it names, never the page around them. */
export type ModUiStaleSource = {
  subscribe: (listener: () => void) => () => void
  read: () => ModUiStale
}

/** A request to the prompt box (`$.prompt.read` / `.fill` / `.suggest` / `.paint`). */
export type ModUiComposerRequest =
  | { requestId: string; op: 'read' }
  | { requestId: string; op: 'fill'; text: string; mode: 'replace' | 'append' | 'insert'; decorations?: ModsPromptVirtualText[] }
  | { requestId: string; op: 'suggest'; text: string }
  | { requestId: string; op: 'paint'; plugin: string; text?: string; decorations: ModsPromptVirtualText[] }

export type ModUiPromptBox = { text: string; cursor: number }

/** A box with the mods' virtual text drawn over its draft. */
export type ModUiDecoratedBox = ModUiPromptBox & { decorations?: ModsPromptVirtualText[] }

export type ModUiComposerAnswer =
  | { requestId: string; op: 'read'; box: ModUiPromptBox }
  | { requestId: string; op: 'fill'; isFilled: boolean; refusal?: 'no_composer' | 'dialog'; box: ModUiPromptBox }
  | { requestId: string; op: 'suggest'; isShown: boolean }
  | { requestId: string; op: 'paint'; isPainted: boolean; box: ModUiPromptBox }

/** A mod's question waiting for the person (`$.ui.ask`). The question, the
 *  chip and the labels are the mod's own text; a label the engine padded a
 *  short list with carries `engine`, and is drawn in the person's language. */
export type ModUiAskRow = {
  requestId: string
  plugin: string
  question: string
  header?: string
  options: ReadonlyArray<{ label: string; engine?: 'yes' | 'no' }>
  multiSelect: boolean
}

/** The person's answer: the label chosen, the chosen labels comma-joined, or
 *  the text typed under "Other"; or that they dismissed the question. */
export type ModUiAskAnswer = { requestId: string; answer: string } | { requestId: string; dismissed: true }

export type ModUiContextValue = {
  status: readonly ModUiStatusLine[]
  notices: readonly ModUiNoticeLine[]
  toasts: readonly ModUiToastRow[]
  /** The corner the stack of toasts stands in, as a toast last named one; absent, the top. */
  toastPosition?: 'top' | 'bottom'
  /** "A click takes it off." */
  dismissToast: (id: string) => void
  /** "The pointer over it holds it": pause / resume a toast's timer. */
  holdToast: (id: string, held: boolean) => void
  /** True once the runtime's first state for the session has arrived: before
   *  it, an empty `panes` means "not known yet", not "none open". */
  isLoaded?: boolean
  /** True once the session's mods have loaded and settled: before it, no
   *  `theme` means "not known yet", not "none". */
  modsSettled?: boolean
  /** The open panes and the hooked sites. */
  panes: readonly ModUiPaneRow[]
  /** The rows plugins placed in the transcript, in placing order. */
  placed: readonly ModsUiPlacedRow[]
  /** The session's one theme (`$.theme.set`); absent when none stands. */
  theme?: ModsUiTheme
  /** True where the page docks the panes in its Plugins side pane
   *  (`placement: 'dock'`): the thread then draws none above the prompt. */
  panesDocked?: boolean
  hooked: readonly ModUiHookedSite[]
  stale: ModUiStale
  /** Where present, the counters as they change; `stale` is then only the
   *  value at the view's last change. */
  staleSource?: ModUiStaleSource
  /** What a `turn.complete` hook answered beneath the last answer. */
  turnNote?: { turnId: string; text: string; by?: string[] }
  /** The agent view a mod last asked for (`$.ui.view`); absent before any. */
  view?: { seq: number; agentId?: string; kind?: 'subagent' | 'teammate'; sessionId?: string }
  /** The questions the session's mods asked that wait for the person. */
  asks: readonly ModUiAskRow[]
  /** The bar's one line (`$.ui.toast` with `place: 'bar'`): the text alone,
   *  never a plugin's name. Absent when none waits. */
  bar?: string
  /** Answer or dismiss one. Absent where the connection may not
   *  (`mods.askAnswer` is `control`): the questions are shown, not answerable. */
  answerAsk?: (answer: ModUiAskAnswer) => Promise<void>
  /** Whether to turn on the session's dev mods folder, with the plugins found
   *  in it; absent when no question waits. */
  devModsAsk?: { requestId: string; plugins: readonly string[]; purpose?: 'test' }
  /** The folder turned on without asking, with every plugin it loaded;
   *  dismissed through `answerDevMods` with `dismissed`. */
  devModsOn?: { requestId: string; plugins: readonly string[] }
  /** The session's dev-folder mods' failures not yet handed to the model. */
  devModFaults?: readonly ModsUiFault[]
  /** Answer it. Absent where the connection may not (`mods.devModsAnswer`
   *  is `control`). */
  answerDevMods?: (requestId: string, answer: ModsDevModsAnswer) => Promise<void>
  /** Ask the session's mods to draw a site. Absent where the connection
   *  cannot (no `mods.render`): nothing is drawn. */
  render?: (input: {
    component: ModUiRenderSite
    requestId: string
    props: Record<string, unknown>
    viewport?: ModUiViewport
    /** A `Pane` only: whose pane it is. */
    plugin?: string
  }) => Promise<ModUiRenderResult>
  /** Ask the session's mods to draw a row a plugin named in its own
   *  `$.session.append`. Absent where the connection cannot. */
  renderRow?: (input: {
    uuid: string
    name: string
    text: string
    data?: unknown
    viewport?: ModUiViewport
  }) => Promise<ModUiRenderResult>
  /** A press, a typing or a pick on an element a mod drew. */
  uiInput?: (input: ModUiInputRequest) => Promise<{ ok: boolean }>
  /** A click on the bare backdrop of a scene, from its left and top edge (0)
   *  to its right and bottom (1). Absent where the connection cannot. */
  uiPointer?: (place: { x: number; y: number }) => Promise<void>
  /** The person's close mark on a pane (`ui.close`, origin `person`). */
  closePane?: (plugin: string, id: string) => Promise<void>
  /** The person's click on a pane's tab. */
  showPane?: (plugin: string, id: string) => Promise<void>
  /** The person leaves a pane's whole window (`full` false), or gives it
   *  that seat again (`full` true). */
  setPaneFull?: (plugin: string, id: string, full: boolean) => Promise<void>
  /** Tell the runtime where this page draws the session's panes; `showing`
   *  names the pane whose docked tab is active (`dock-visible` only);
   *  `places` the mod's own opens a hidden dock would bring into view
   *  (`dock-hidden` only). */
  reportSeat?: (
    seat: ModUiSeat,
    showing?: { plugin: string; id: string },
    places?: ModUiSeatPlaces,
  ) => Promise<void>
  /** Hear the session's prompt-box requests; the composer that
   *  registers last answers. Absent where the connection may not answer. */
  onComposerRequest?: (listener: (request: ModUiComposerRequest) => void) => () => void
  answerComposer?: (answer: ModUiComposerAnswer) => Promise<void>
  /** Some loaded hook selects `prompt.edit`: each edit of the box is asked
   *  for (`promptEdit`) before it lands. */
  editHooked?: boolean
  /** `prompt.edit` for one edit: the box to show, or null when the session
   *  has no mod runtime. Absent where the connection may not ask. */
  promptEdit?: (edit: ModsPromptEdit) => Promise<ModUiDecoratedBox | null>
  /** Some loaded hook selects `prompt.autocomplete`: the typeahead asks for
   *  rows (`promptAutocomplete`) for the token at the caret. */
  autocompleteHooked?: boolean
  /** The mods' rows for the token at the caret. Absent where the connection
   *  may not ask. */
  promptAutocomplete?: (query: ModsPromptAutocompleteQuery) => Promise<ModsPromptSuggestion[]>
  /** Some loaded hook selects `prompt.change`: the box's untyped changes are
   *  told (`promptChange`). */
  changeHooked?: boolean
  /** Tell the box's change no one typed (a clear, an undo). Absent where
   *  the connection may not. */
  promptChange?: (change: ModsPromptChange) => Promise<void>
  /** Hear the session's requests for the page's clipboard, focus ring and
   *  windows (`$.ui.copy` / `.focus` / `.scroll`); the responder that
   *  registers last answers. Absent where the connection may not answer. */
  onPageRequest?: (listener: (request: ModsPageRequest) => void) => () => void
  answerPage?: (answer: ModsPageAnswer) => Promise<void>
  /** Who each plugin is, by name. Absent or missing a name: the card names
   *  the plugin alone. */
  plugins?: Readonly<Record<string, ModUiPluginInfo>>
  /** Open Settings → Plugins & Mods at this plugin's row. Absent: no icon is
   *  drawn on the plugin's rows. */
  openPluginSettings?: (plugin: string) => void
}

export const EMPTY_MOD_UI: ModUiContextValue = {
  status: [],
  notices: [],
  toasts: [],
  dismissToast: () => {},
  holdToast: () => {},
  panes: [],
  placed: [],
  hooked: [],
  stale: { all: 0, sites: {} },
  asks: [],
}

/** Whether some loaded hook may draw `component` (and, for a Pane, this
 *  `requestId`): a matcher naming neither hooks every site. */
export function isSiteHooked(hooked: readonly ModUiHookedSite[], component: ModUiRenderSite, requestId: string): boolean {
  return hooked.some(
    site =>
      (site.component === component || (site.component === undefined && !NAMED_ONLY_SITES.has(component))) &&
      (site.requestId === undefined || site.requestId === requestId),
  )
}

/** Whether some loaded hook names `plugin` and may draw its `component`: a
 *  plugin's own site is heard only by a matcher naming the plugin. */
export function isPluginSiteHooked(hooked: readonly ModUiHookedSite[], plugin: string, component: string): boolean {
  return hooked.some(
    site =>
      (site.site === plugin || site.site === '*') && (site.component === undefined || site.component === component),
  )
}

export const ModUiContext = createContext<ModUiContextValue>(EMPTY_MOD_UI)

/** A tool row's rewrite, for the bodies that draw the call's
 *  arguments and result: a rewritten value stands in for the transcript's
 *  and for the detail the expanded body loads. Absent outside a hooked row. */
export const ModToolUseRewriteContext = createContext<ModUiToolUseRewrite | undefined>(undefined)

/** The value a tool row's body draws for its arguments or result: the
 *  hook's rewrite when it made one, else what the body would draw. */
export function modToolUseValue(
  rewrite: ModUiToolUseRewrite | undefined,
  key: 'input' | 'output',
  fallback: unknown,
): unknown {
  return rewrite && key in rewrite ? rewrite[key] : fallback
}

export function useModToolUseRewrite(): ModUiToolUseRewrite | undefined {
  return useContext(ModToolUseRewriteContext)
}

export function useModUi(): ModUiContextValue {
  return useContext(ModUiContext)
}
