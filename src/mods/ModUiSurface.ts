/**
 * A mod slot's UI surface (F-25): the drawings its render sites answer, the
 * person's presses and typings routed back to their handlers, panes, the
 * page and prompt-box round trips, the prompt box's edit / autocomplete /
 * change hooks, the `$.state` values each drawing read, and `$.ui.invalidate`.
 * ModTurnRaises extends this with the turn-seam raises and commands.
 */

import type { DispatchContext, TraceEntry } from './modTypes'
import type { ModInstance } from './ModInstance'
import { ModComposerBridge, type DecoratedPromptBox, type ModComposerAnswer } from './modComposer'
import { ModEngineEvents } from './ModEngineEvents'
import { errorMessage } from './chainRules'
import {
  BAND_LIST_COMPONENT,
  bandListPropsProblem,
  bandRowsOf,
  hearsBandList,
  isStackOf,
  stackRows,
  type AbovePromptListRenderProps,
} from './bandArrangement'
import { ModPageBridge, type ModPageAnswer } from './modPage'
import type { ModPlaceRegistry } from './modPlaces'
import { isPaneCloseValue, ModPaneRegistry, type ModPaneCloseOrigin, type ModPaneSeat } from './modPanes'
import { BACKDROP_REQUEST_ID, type ModThemeState } from './modTheme'
import { holdsBlur, sceneTreeProblem } from './sceneLimits'
import type { ShaderModuleEntry } from './shader/shaderForm'
import { shaderAnswerProblem, shaderMatchIn, shaderRefusalLine } from './shader/shaderSurface'
import { UNDERLAY_COMPONENT, UNDERLAY_LIST_COMPONENT, UNDERLAY_REQUEST_ID, underlayPropsOf } from './underlayLayers'
import { renderUnderlay } from './underlayRender'
import { BESIDE_PROMPT_COMPONENT, BESIDE_PROMPT_LIST_COMPONENT, BESIDE_PROMPT_REQUEST_ID, besidePromptPropsOf } from './besidePromptCells'
import { renderBesidePrompt } from './besidePromptRender'
import { agentRowPropsOf } from './agentRowSite'
import type { ModAgentInfo } from './modAgents'
import { ModUiState, type ModUiAskAnswer, type ModUiEvent, type ModUiSnapshot, type ModUiStale } from './modUi'
import {
  RENDER_SURFACE,
  drawnBy,
  drewOf,
  sectionsOf,
  handlesIn,
  engineNodesIn,
  renderMatcherSite,
  type AbovePromptRenderProps,
  type EngineRewrite,
  type RenderElement,
  type RenderInput,
  type RenderOutcome,
  type RenderSection,
  type RenderSite,
} from './modRender'
import { isRenderAnswer, validateRenderTree } from './modRenderValidate'
import { engineRewriteOf } from './modRenderRewrites'
import { applyPromptEdit, raisePromptEdit, type PromptEdit } from './modPromptEdit'
import { NAMED_ONLY_SITES, contextMenuPlugins, namesSite, siteTreeProblem } from './modSurfaceSites'
import type { ModCall } from './ModInstance'
import {
  EMPTY_BOX,
  namesPlugin,
  rowDataProblem,
  rowFallbackTree,
  rowNameParts,
  rowRequestIdOf,
  rowTextOf,
  type UiRenderArgs,
} from './modPluginSites'
import { drawPluginSite } from './pluginSiteRender'
import {
  raisePromptAutocomplete,
  raisePromptChange,
  type PromptAutocompleteInput,
  type PromptAutocompleteSuggestion,
  type PromptChangeInput,
} from './promptBoxEvents'

export abstract class ModUiSurface extends ModEngineEvents {
  abstract readonly ui: ModUiState
  abstract readonly panes: ModPaneRegistry
  abstract readonly places: ModPlaceRegistry
  abstract readonly theme: ModThemeState
  protected abstract readonly composer: ModComposerBridge | undefined
  protected abstract readonly page: ModPageBridge | undefined
  protected abstract instanceOf(plugin: string): ModInstance | undefined
  /** The `Shader` files `plugin`'s loaded hooks module names (F-25). */
  protected abstract shaderModulesOf(plugin: string): readonly ShaderModuleEntry[] | undefined
  /** Each refused Shader file's line, reported once. */
  private readonly reportedShaders = new Set<string>()
  /** How many of the person's presses, typings and picks are being answered
   *  now: a `$.ui.scroll` of a transcript row is theirs to ask. */
  protected personInputs = 0
  /** Each drawing's handlers, by drawing then plugin: what the worker keeps
   *  "for the lifetime of the drawing", dropped when it is drawn again. */
  private readonly drawings = new Map<string, Map<string, Set<number>>>()
  /** Row-data drops already reported, by plugin and problem: a dropped row
   *  is reported once, not on every ask for it. */
  private readonly reportedRowDataDrops = new Set<string>()
  /** Beside-prompt refusals already reported, shared across casts. */
  private readonly reportedBesideRefusals = new Set<string>()
  /** The ask of each drawing's render still in flight, the latest only. */
  private readonly latestRender = new Map<string, number>()
  private renderAsks = 0
  /** The trees `$.ui.render` answered while each drawing was made, by the
   *  ask that made them: what the drawing does not place is dropped once it
   *  settles, and an overtaken ask's trees once it does. */
  private readonly componentTrees = new Map<string, Array<{ ask: number; tree: unknown }>>()
  /** Which drawings read which `$.state` value while drawn, both ways. */
  private readonly readersOf = new Map<string, Set<string>>()
  private readonly readsOf = new Map<string, Set<string>>()
  /** `$.ui.invalidate` folds, "ten a second at most": a plugin's open
   *  window, and whether a call came in during it. */
  private readonly invalidations = new Map<string, { timer: ReturnType<typeof setTimeout>; isPending: boolean }>()

  // ── `ui.render`, the panes, and the input a drawing raises ──

  /** The ui state as the client reads it: the lines, the panes, the hooked
   *  sites. */
  uiSnapshot(): ModUiSnapshot {
    return {
      ...this.ui.snapshot(),
      panes: this.panes.list().map(pane => ({
        plugin: pane.plugin,
        id: pane.id,
        title: pane.title,
        isShown: pane.isShown,
        isFocused: pane.isFocused,
        isPlaced: pane.isPlaced,
        asked: pane.asked,
        focus: pane.focus,
        openSeq: pane.openSeq,
        closeOnEscape: pane.closeOnEscape,
        ...(pane.wantsFull ? { wantsFull: true } : {}),
        ...(pane.isFull ? { isFull: true } : {}),
        ...(pane.rows !== undefined ? { rows: pane.rows } : {}),
        ...(pane.columns !== undefined ? { columns: pane.columns } : {}),
        ...(pane.backgroundColor !== undefined ? { backgroundColor: pane.backgroundColor } : {}),
      })),
      placed: this.places.list(),
      ...(this.theme.current() ? { theme: this.theme.current() } : {}),
      hooked: this.renderSites(),
      ...(this.hasPromptEditHooks() ? { editHooked: true } : {}),
      ...(this.hasPromptAutocompleteHooks() ? { autocompleteHooked: true } : {}),
      ...(this.hasPromptChangeHooks() ? { changeHooked: true } : {}),
      ...(this.turnNote ? { turnNote: this.turnNote } : {}),
    }
  }

  protected emitUi(event: ModUiEvent): void {
    try {
      this.options.onUiChanged?.(event.kind === 'state' ? { kind: 'state', state: this.uiSnapshot() } : event)
    } catch (error) {
      this.options.report(`mods: the ui listener failed: ${errorMessage(error)}`)
    }
  }

  protected emitUiState(): void {
    if (this.disposed || !this.options.onUiChanged) return
    this.emitUi({ kind: 'state', state: this.ui.snapshot() })
  }

  /** The `ui.render` sites some loaded hook may draw — "an unhooked site is
   *  never asked for". A matcher naming no component hooks every
   *  site; one naming a site this surface does not draw hooks none. */
  renderSites(): Array<{ plugin: string; component?: string; requestId?: string; site?: string }> {
    if (this.disposed) return []
    return this.dispatcher.matchersFor('ui.render').flatMap(({ plugin, matcher }) => {
      const site = renderMatcherSite(matcher)
      if (site.unraised !== undefined) return []
      return [{
        plugin,
        ...(site.component !== undefined ? { component: site.component } : {}),
        ...(site.requestId !== undefined ? { requestId: site.requestId } : {}),
        ...(site.sitePlugin !== undefined ? { site: site.sitePlugin } : {}),
      }]
    })
  }

  /**
   * `$.ui.render` from a hook drawing `call.scope`'s drawing: the component's
   * tree, an empty Box where no hook drew. Rejects outside a `ui.render` hook.
   */
  async renderComponent(call: ModCall): Promise<RenderElement> {
    const scope = isRecord(call.scope) && isRecord(call.scope.render) ? call.scope.render : undefined
    const key = scope && typeof scope.key === 'string' ? scope.key : undefined
    if (this.disposed || key === undefined) {
      const error = new Error('$.ui.render is called inside a ui.render hook, while its drawing is made')
      error.name = 'InvalidStateError'
      throw error
    }
    const args = call.args[0] as UiRenderArgs
    const viewport = scope && isRecord(scope.viewport) ? (scope.viewport as RenderInput['viewport']) : undefined
    const { tree } = await drawPluginSite({
      dispatcher: this.dispatcher,
      e: {
        surface: RENDER_SURFACE,
        plugin: args.plugin,
        component: args.component,
        requestId: args.requestId ?? drawingOfKey(key).requestId ?? key,
        ...(viewport ? { viewport } : {}),
        props: args.props,
      },
      bottom: () => structuredClone(EMPTY_BOX),
      context: call.context,
      ...(call.signal ? { signal: call.signal } : {}),
      scope: call.scope,
      report: line => this.options.report(line),
      dropTree: tree => this.dropRefused([{ tree }], new Map()),
    })
    // Held until the drawing settles: what its tree does not place is dropped then.
    const ask = scope && typeof scope.ask === 'number' ? scope.ask : 0
    const trees = this.componentTrees.get(key) ?? []
    trees.push({ ask, tree })
    this.componentTrees.set(key, trees)
    return tree
  }

  /**
   * A row a plugin named in its own `$.session.append`, drawn at the address
   * its name spells: `engine` (its text's first line, dim) where no hook drew.
   * Never rejects.
   */
  async renderRow(
    input: { uuid: string; name: string; text: string; data?: unknown; viewport?: RenderInput['viewport']; client?: string },
    signal?: AbortSignal,
  ): Promise<RenderOutcome> {
    const parts = rowNameParts(input.name)
    if (this.disposed || !parts || !this.dispatcher.hasHooksFor('ui.render', namesPlugin)) return { kind: 'engine' }
    const requestId = rowRequestIdOf(input.uuid)
    const key = drawingKeyOf(parts.component, requestId, input.client)
    const ask = ++this.renderAsks
    this.latestRender.set(key, ask)
    this.unsubscribeAll(key)
    const text = rowTextOf(input.text)
    const dataProblem = input.data === undefined ? null : rowDataProblem(input.data)
    const hasData = dataProblem === null && input.data !== undefined
    if (dataProblem !== null) {
      const line = `${parts.plugin}: a row's data was left out: ${dataProblem}`
      if (!this.reportedRowDataDrops.has(line)) {
        this.reportedRowDataDrops.add(line)
        this.options.report(line)
      }
    }
    let drawn: { tree: RenderElement; isBottom: boolean }
    try {
      drawn = await drawPluginSite({
        dispatcher: this.dispatcher,
        e: {
          surface: RENDER_SURFACE,
          plugin: parts.plugin,
          component: parts.component,
          requestId,
          ...(input.viewport ? { viewport: input.viewport } : {}),
          props: { text, ...(hasData ? { data: input.data } : {}) },
        },
        bottom: () => rowFallbackTree(text),
        ...(signal ? { signal } : {}),
        scope: { render: { key, ask, ...(input.viewport ? { viewport: input.viewport } : {}) } },
        report: line => this.options.report(line),
        dropTree: tree => this.dropRefused([{ tree }], new Map()),
      })
    } catch {
      if (this.latestRender.get(key) === ask) {
        this.latestRender.delete(key)
        this.replaceHandles(key, new Map())
      } else {
        this.dropAskTrees(key, ask, this.drawings.get(key) ?? new Map())
      }
      return { kind: 'engine' }
    }
    if (this.latestRender.get(key) !== ask) {
      this.dropAskTrees(key, ask, this.drawings.get(key) ?? new Map())
      this.dropRefused([{ tree: drawn.tree }], this.drawings.get(key) ?? new Map())
      return { kind: 'engine' }
    }
    this.latestRender.delete(key)
    if (drawn.isBottom) {
      this.replaceHandles(key, new Map())
      return { kind: 'engine' }
    }
    this.replaceHandles(key, handlesIn(drawn.tree))
    const plugin = drawnBy(drawn.tree)
    return { kind: 'tree', tree: drawn.tree, ...(plugin !== undefined ? { plugin } : {}) }
  }

  /**
   * `ui.render` for one instance: the chain's tree validated for this surface, or
   * `engine` (an invalid tree or props draws the engine's own). The drawing's
   * handlers replace the previous drawing's. Never rejects.
   */
  async render(
    input: {
      component: RenderSite
      requestId: string
      props: RenderInput['props']
      viewport?: RenderInput['viewport']
      /** A `Pane` only: whose pane the client draws. */
      plugin?: string
      /** The client drawing it: each client's drawing of a site holds its
       *  own handles, so two clients never drop each other's. */
      client?: string
    },
    signal?: AbortSignal,
  ): Promise<RenderOutcome> {
    if (this.disposed || !this.dispatcher.hasHooksFor('ui.render')) return { kind: 'engine' }
    // The band's arrangement is raised inside the band's own drawing, never asked for.
    if (input.component === BAND_LIST_COMPONENT) return { kind: 'engine' }
    // The underlay's order is raised inside the underlay's own drawing too.
    if (input.component === UNDERLAY_LIST_COMPONENT) return { kind: 'engine' }
    if (input.component === UNDERLAY_COMPONENT) return this.drawUnderlay(input, signal)
    // So is the gutter's order, inside the gutter's drawing.
    if (input.component === BESIDE_PROMPT_LIST_COMPONENT) return { kind: 'engine' }
    if (input.component === BESIDE_PROMPT_COMPONENT) return this.drawBesidePrompt(input, signal)
    if (input.component === 'AgentRow') {
      // The row's props are the session's agent list's, never the client's.
      // A list that cannot be read draws the card's own row, as an unknown id does.
      let agents: readonly ModAgentInfo[]
      try {
        agents = this.options.session.agents?.list() ?? []
      } catch {
        return { kind: 'engine' }
      }
      const props = agentRowPropsOf(agents, input.requestId, input.props)
      if (!props) return { kind: 'engine' }
      input = { ...input, props }
    }
    // A scene is its theme's plugin's to draw; with none standing no hook is asked.
    const isBackdrop = input.component === 'Backdrop'
    if (isBackdrop && !this.theme.hasScene()) return { kind: 'engine' }
    if (input.component === 'ContextMenu') return this.renderContextMenu(input, signal)
    const key = drawingKeyOf(input.component, input.requestId, input.client)
    // The latest ask for a drawing is the one its client shows: an earlier
    // one still in flight must not replace its handles when it settles.
    const ask = ++this.renderAsks
    this.latestRender.set(key, ask)
    const overtaken = (): boolean => this.latestRender.get(key) !== ask
    this.unsubscribeAll(key)
    const owner =
      input.component === 'Pane'
        ? this.paneOwnerOf(input.requestId, input.plugin)
        : isBackdrop
          ? this.theme.current()?.plugin
          : undefined
    const e: RenderInput = {
      surface: RENDER_SURFACE,
      component: input.component,
      requestId: input.requestId,
      ...(owner !== undefined ? { plugin: owner } : {}),
      ...(input.viewport ? { viewport: input.viewport } : {}),
      props: input.props,
    }
    let ref = 0
    const rewrites = new Map<number, EngineRewrite>()
    const core = async (arrived: unknown) => {
      const drawn = ref++
      const checked = engineRewriteOf(
        input.component,
        input.props,
        isRecord(arrived) ? arrived.props : undefined,
      )
      if (checked && !checked.ok) {
        this.options.report(
          `hooks: ui.render (${input.component}) props refused: ${checked.reason}; the engine drew the original`,
        )
      } else if (checked?.rewrite) {
        rewrites.set(drawn, checked.rewrite)
      }
      return { type: 'engine', ref: drawn }
    }
    const rewriteOf = (node: unknown): EngineRewrite | undefined =>
      isRecord(node) && typeof node.ref === 'number' ? rewrites.get(node.ref) : undefined
    let result: unknown
    let trace: readonly TraceEntry[] = []
    // Each hook's tree is checked as it answers: a refused one fails that hook
    // alone, so what the hooks beneath drew stands in its place.
    const refused: Array<{ plugin: string; tree: unknown; reason: string }> = []
    try {
      result = await this.dispatcher.dispatch('ui.render', e, core, {
        ...(signal ? { signal } : {}),
        scope: { render: { key, ask, ...(input.viewport ? { viewport: input.viewport } : {}) } },
        ownerKey: 'plugin',
        ...(NAMED_ONLY_SITES.has(input.component) ? { admits: namesSite(input.component) } : {}),
        accepts: (answer, plugin) => {
          if (!isRenderAnswer(answer)) return false
          const checked = validateRenderTree(answer)
          const siteProblem = checked.ok ? siteTreeProblem(input.component, checked.tree) : null
          const reason = !checked.ok
            ? checked.reason
            : siteProblem ??
              shaderAnswerProblem(answer, isBackdrop, plugin, name => this.shaderModulesOf(name)) ??
              (isBackdrop ? (holdsBlur(answer) ? 'a Backdrop takes no blur' : sceneTreeProblem(answer)) : null)
          if (reason !== null) refused.push({ plugin, tree: answer, reason })
          return reason === null
        },
        trace: entries => {
          trace = entries
        },
      })
    } catch (error) {
      if (!signal?.aborted) {
        this.options.report(
          `mods: ui.render (${input.component}) failed: ${errorMessage(error)}; the engine drew its own`,
        )
      }
      if (overtaken()) {
        this.dropAskTrees(key, ask, this.drawings.get(key) ?? new Map())
        this.dropRefused(refused, this.drawings.get(key) ?? new Map())
        return { kind: 'engine' }
      }
      this.latestRender.delete(key)
      this.replaceHandles(key, new Map())
      this.dropRefused(refused, new Map())
      return { kind: 'engine' }
    }
    const held = handlesIn(result)
    // A scene that went, or passed to another plugin, while it was drawn is nobody's.
    const isSceneGone = isBackdrop && (!this.theme.hasScene() || this.theme.current()?.plugin !== owner)
    if (overtaken() || isSceneGone) {
      if (!overtaken()) {
        this.latestRender.delete(key)
        this.unsubscribeAll(key)
      }
      // Nobody shows this tree: its handlers, and the refused trees', go.
      const current = this.drawings.get(key) ?? new Map<string, Set<number>>()
      this.dropAskTrees(key, ask, current)
      this.dropRefused([...refused, { tree: result }], current)
      return { kind: 'engine' }
    }
    this.latestRender.delete(key)
    // "The engine draws its own instead": the transcript's `<plugin>: ui.render
    // (<Component>) refused: <reason>`, for each hook whose tree was left out.
    const isEngine = isRecord(result) && result.type === 'engine'
    for (const each of refused) {
      this.options.report(
        `${each.plugin}: ui.render (${input.component}) refused: ${each.reason}; ${isEngine ? 'the engine drew its own' : 'the rest was drawn without it'}`,
      )
    }
    this.dropRefused(refused, held)
    if (isEngine) {
      this.replaceHandles(key, new Map())
      const rewrite = rewriteOf(result)
      return rewrite ? { kind: 'engine', rewrite } : { kind: 'engine' }
    }
    const validated = validateRenderTree(result)
    if (!validated.ok) {
      // "The engine draws its own instead and writes to the debug log a line
      // beginning `ui.render (<Component>): a hook returned a tree that does
      // not validate`" — and the transcript's `<plugin>: ui.render
      // (<Component>) refused: <reason>; the engine drew its own`.
      this.options.report(
        `${drawnBy(result) ?? 'hooks'}: ui.render (${input.component}) refused: ${validated.reason}; the engine drew its own`,
      )
      this.replaceHandles(key, new Map())
      // The refused tree's handlers are nobody's: dropped at once.
      for (const [plugin, handles] of held) this.instanceOf(plugin)?.dropHandles([...handles])
      return { kind: 'engine' }
    }
    let tree = validated.tree
    let plugin = drawnBy(tree)
    let plugins = drewOf(trace)
    let sections = input.component === 'AbovePrompt' ? sectionsOf(trace, tree, plugins) : undefined
    if (input.component === 'AbovePrompt' && this.dispatcher.hasHooksFor('ui.render', hearsBandList)) {
      // A later ask for the band, arriving while it is arranged, overtakes it.
      this.latestRender.set(key, ask)
      const arranged = await this.arrangeBand(e, key, bandRowsOf(tree, sections, plugin ?? plugins[0]), signal)
      const isOvertaken = overtaken()
      if (!isOvertaken) this.latestRender.delete(key)
      if (isOvertaken) {
        this.dropAskTrees(key, ask, this.drawings.get(key) ?? new Map())
        this.dropRefused([{ tree: result }, ...(arranged && arranged !== 'aborted' ? [{ tree: arranged.tree }] : [])], this.drawings.get(key) ?? new Map())
        return { kind: 'engine' }
      }
      if (arranged === 'aborted') {
        this.replaceHandles(key, new Map())
        this.dropRefused([{ tree: result }], new Map())
        return { kind: 'engine' }
      }
      if (arranged) {
        const kept = arranged.tree ? handlesIn(arranged.tree) : new Map<string, Set<number>>()
        this.dropRefused([{ tree: result }], kept)
        if (!arranged.tree) {
          this.replaceHandles(key, new Map())
          return { kind: 'engine' }
        }
        ;({ tree, sections, plugins } = arranged)
        plugin = drawnBy(tree)
        this.replaceHandles(key, kept)
      } else {
        this.replaceHandles(key, held)
      }
    } else {
      this.replaceHandles(key, held)
    }
    const shader = isBackdrop ? shaderMatchIn(tree, name => this.shaderModulesOf(name), plugin) : undefined
    if (shader && 'refusal' in shader) {
      const line = shaderRefusalLine(shader)
      if (!this.reportedShaders.has(line)) {
        this.reportedShaders.add(line)
        this.options.report(line)
      }
    }
    const drawnRewrites: Record<string, EngineRewrite> = {}
    for (const node of engineNodesIn(tree)) {
      const rewrite = rewriteOf(node)
      if (rewrite) drawnRewrites[String(node.ref)] = rewrite
    }
    return {
      kind: 'tree',
      tree,
      ...(plugin !== undefined ? { plugin } : {}),
      ...(plugins.length > 0 ? { plugins } : {}),
      ...(sections ? { sections } : {}),
      ...(Object.keys(drawnRewrites).length > 0 ? { rewrites: drawnRewrites } : {}),
      ...(shader && 'program' in shader ? { shaderProgram: shader.program } : {}),
      // An agent row is left out by what the last `next` passed, whoever drew.
      ...(input.component === 'AgentRow' && rewrites.get(ref - 1) ? { rewrite: rewrites.get(ref - 1)! } : {}),
    }
  }

  /** `ui.render` for the underlay: every hooking plugin's layer, in the order
   *  `UnderlayList` settles. The latest ask of a client is the one it shows. */
  private async drawUnderlay(
    input: { requestId: string; props: unknown; viewport?: RenderInput['viewport']; client?: string },
    signal?: AbortSignal,
  ): Promise<RenderOutcome> {
    const props = underlayPropsOf(input.props)
    if (!props || input.requestId !== UNDERLAY_REQUEST_ID) return { kind: 'engine' }
    const key = drawingKeyOf(UNDERLAY_COMPONENT, UNDERLAY_REQUEST_ID, input.client)
    const ask = ++this.renderAsks
    this.latestRender.set(key, ask)
    this.unsubscribeAll(key)
    const drawn = await renderUnderlay(
      {
        dispatcher: this.dispatcher,
        report: line => this.options.report(line),
        dropTree: tree => this.dropRefused([{ tree }], new Map()),
      },
      { props, key, ...(input.viewport ? { viewport: input.viewport } : {}) },
      signal,
    )
    if (this.latestRender.get(key) !== ask) return { kind: 'engine' }
    this.latestRender.delete(key)
    return drawn
  }

  /** `ui.render` for the gutter beside the prompt: every hooking plugin's
   *  cell, in the order `BesidePromptList` settles, that fits. The latest
   *  ask of a client is the one it shows. */
  private async drawBesidePrompt(
    input: { requestId: string; props: unknown; viewport?: RenderInput['viewport']; client?: string },
    signal?: AbortSignal,
  ): Promise<RenderOutcome> {
    const props = besidePromptPropsOf(input.props)
    if (!props || input.requestId !== BESIDE_PROMPT_REQUEST_ID) return { kind: 'engine' }
    const key = drawingKeyOf(BESIDE_PROMPT_COMPONENT, BESIDE_PROMPT_REQUEST_ID, input.client)
    const ask = ++this.renderAsks
    this.latestRender.set(key, ask)
    this.unsubscribeAll(key)
    const drawn = await renderBesidePrompt(
      {
        dispatcher: this.dispatcher,
        report: line => this.options.report(line),
        reportedRefusals: this.reportedBesideRefusals,
        dropTree: tree => this.dropRefused([{ tree }], new Map()),
      },
      { props, key, ...(input.viewport ? { viewport: input.viewport } : {}) },
      signal,
    )
    if (this.latestRender.get(key) !== ask) return { kind: 'engine' }
    this.latestRender.delete(key)
    return drawn
  }

  /**
   * A click on the bare backdrop of a scene: `ui.pointer`, heard by the hooks
   * of the plugin that set the theme alone. Observe only: a hook's answer
   * changes nothing, and it is no ask of the person's. Never rejects;
   * nothing is raised with no scene standing.
   */
  async uiPointer(input: { x: number; y: number }, signal?: AbortSignal): Promise<void> {
    const theme = this.theme.current()
    const backdrop = theme?.backdrop
    if (this.disposed || !theme || !backdrop || !('scene' in backdrop)) return
    const owner = theme.plugin
    const admits = (link: { plugin: string }): boolean => link.plugin === owner
    if (!this.dispatcher.hasHooksFor('ui.pointer', admits)) return
    const e = {
      surface: RENDER_SURFACE,
      component: 'Backdrop',
      requestId: BACKDROP_REQUEST_ID,
      scene: backdrop.scene,
      type: 'click',
      x: pointerStep(input.x),
      y: pointerStep(input.y),
    }
    try {
      await this.dispatcher.dispatch('ui.pointer', e, async () => ({}), {
        ...(signal ? { signal } : {}),
        admits,
        accepts: result => isRecord(result),
      })
    } catch (error) {
      if (!signal?.aborted) this.options.report(`${owner}: ui.pointer failed: ${errorMessage(error)}`)
    }
  }

  /**
   * `ui.render` for `ContextMenu`: asked once for each plugin that hooks it,
   * `e.plugin` naming that plugin, so a hook hears its own plugin's rows unless it
   * names another or `*`. Each plugin's answer is validated alone: a refused one,
   * a failed chain or `next(e)` adds no rows, and the other plugins' stand. The
   * tree is a column of the plugins' answers, `sections` each one's own. Never
   * rejects.
   */
  protected async renderContextMenu(
    input: { component: RenderSite; requestId: string; props: RenderInput['props']; viewport?: RenderInput['viewport']; client?: string },
    signal?: AbortSignal,
  ): Promise<RenderOutcome> {
    const key = drawingKeyOf(input.component, input.requestId, input.client)
    const ask = ++this.renderAsks
    this.latestRender.set(key, ask)
    this.unsubscribeAll(key)
    const sections: RenderSection[] = []
    const held = new Map<string, Set<number>>()
    const dropped: Array<{ tree: unknown }> = []
    for (const plugin of contextMenuPlugins(this.dispatcher.matchersFor('ui.render'))) {
      if (signal?.aborted) break
      const e: RenderInput = {
        surface: RENDER_SURFACE,
        component: input.component,
        requestId: input.requestId,
        plugin,
        ...(input.viewport ? { viewport: input.viewport } : {}),
        props: input.props,
      }
      const refused: Array<{ plugin: string; tree: unknown; reason: string }> = []
      let result: unknown
      try {
        result = await this.dispatcher.dispatch(
          'ui.render',
          e,
          (arrived: unknown) => {
            const checked = engineRewriteOf(input.component, input.props, isRecord(arrived) ? arrived.props : undefined)
            if (checked && !checked.ok) {
              this.options.report(`hooks: ui.render (${input.component}) props refused: ${checked.reason}; no rows were added`)
            }
            return { type: 'engine', ref: 0 }
          },
          {
            ...(signal ? { signal } : {}),
            scope: { render: { key } },
            ownerKey: 'plugin',
            accepts: (answer, by) => {
              if (!isRenderAnswer(answer)) return false
              const checked = validateRenderTree(answer)
              if (!checked.ok) refused.push({ plugin: by, tree: answer, reason: checked.reason })
              return checked.ok
            },
          },
        )
      } catch (error) {
        if (!signal?.aborted) {
          this.options.report(`mods: ui.render (${input.component}) failed for ${plugin}: ${errorMessage(error)}; its rows were left out`)
        }
        dropped.push(...refused)
        continue
      }
      for (const each of refused) {
        this.options.report(`${each.plugin}: ui.render (${input.component}) refused: ${each.reason}; its rows were left out`)
      }
      dropped.push(...refused)
      if (isRecord(result) && result.type === 'engine') continue
      const validated = validateRenderTree(result)
      if (!validated.ok) {
        dropped.push({ tree: result })
        continue
      }
      sections.push({ plugin, tree: validated.tree })
      for (const [owner, handles] of handlesIn(validated.tree)) {
        const into = held.get(owner) ?? new Set<number>()
        for (const handle of handles) into.add(handle)
        held.set(owner, into)
      }
    }
    if (this.latestRender.get(key) !== ask || signal?.aborted) {
      this.dropRefused([...dropped, ...sections], this.drawings.get(key) ?? new Map())
      return { kind: 'engine' }
    }
    this.latestRender.delete(key)
    this.dropRefused(dropped, held)
    this.replaceHandles(key, held)
    if (sections.length === 0) return { kind: 'engine' }
    return {
      kind: 'tree',
      tree: { type: 'Box', props: { flexDirection: 'column' }, children: sections.map(section => section.tree) },
      plugins: sections.map(section => section.plugin),
      sections,
    }
  }

  /**
   * `ui.render` for `AbovePromptList`: the settled band's rows, heard by the
   * hooks naming it (or `*`). Core stacks the rows it is handed; a rewrite may
   * hide or reorder them, an answer may wrap what `next` drew. Resolves to the
   * band to draw (`tree` null: no row left), undefined when the chain failed
   * or changed nothing and the band stands as it settled, or `aborted`.
   * Never rejects.
   */
  protected async arrangeBand(
    band: RenderInput,
    key: string,
    rows: RenderSection[],
    signal?: AbortSignal,
  ): Promise<{ tree: RenderElement | null; sections?: RenderSection[]; plugins: string[] } | 'aborted' | undefined> {
    if (rows.length === 0) return undefined
    const props: AbovePromptListRenderProps = { ...(band.props as AbovePromptRenderProps), rows }
    const e = { ...band, component: BAND_LIST_COMPONENT, props }
    let kept: RenderSection[] = rows
    let trace: readonly TraceEntry[] = []
    const refused: Array<{ tree: unknown }> = []
    const rowHandles = handlesIn(stackRows(rows))
    try {
      const result = await this.dispatcher.dispatch(
        'ui.render',
        e,
        (arrived: unknown) => {
          const arrivedProps = isRecord(arrived) ? arrived.props : undefined
          const problem = bandListPropsProblem(props, arrivedProps)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          kept = [...(arrivedProps as AbovePromptListRenderProps).rows]
          return stackRows(kept)
        },
        {
          ...(signal ? { signal } : {}),
          scope: { render: { key } },
          admits: hearsBandList,
          accepts: answer => {
            const ok = isRenderAnswer(answer) && validateRenderTree(answer).ok
            if (!ok) refused.push({ tree: answer })
            return ok
          },
          trace: entries => {
            trace = entries
          },
        },
      )
      const rowPlugins = [...new Set(kept.map(row => row.plugin))]
      if (isStackOf(result, kept)) {
        this.dropRefused(refused, rowHandles)
        if (JSON.stringify(kept) === JSON.stringify(rows)) return undefined
        if (kept.length === 0) return { tree: null, plugins: [] }
        return { tree: stackRows(kept), ...(kept.length > 1 ? { sections: kept } : {}), plugins: rowPlugins }
      }
      const tree = validateRenderTree(result)
      if (!tree.ok) throw new Error(tree.reason)
      this.dropRefused(refused, handlesIn(tree.tree))
      return { tree: tree.tree, plugins: [...new Set([...drewOf(trace), ...rowPlugins])] }
    } catch (error) {
      this.dropRefused(refused, rowHandles)
      if (signal?.aborted) return 'aborted'
      this.options.report(`mods: ui.render (${BAND_LIST_COMPONENT}) refused: ${errorMessage(error)}; the band was drawn as it settled`)
      return undefined
    }
  }

  /** The handlers of refused trees that the drawing does not hold: nobody's,
   *  so dropped at once. */
  protected dropRefused(
    refused: ReadonlyArray<{ tree: unknown }>,
    held: ReadonlyMap<string, ReadonlySet<number>>,
  ): void {
    for (const { tree } of refused) {
      for (const [plugin, handles] of handlesIn(tree)) {
        const kept = held.get(plugin)
        const gone = [...handles].filter(handle => !kept?.has(handle))
        if (gone.length > 0) this.instanceOf(plugin)?.dropHandles(gone)
      }
    }
  }

  /**
   * A press, a typing or a pick on an element a drawing holds: `ui.press`,
   * `ui.input`, `ui.select` — "`next(e)` runs the hooks beneath, then core:
   * the element's own closure, in its plugin's environment, resolving to
   * `{ element }`" (`{ element, value }`). Never rejects: a drawing that is
   * gone, a closure that threw, a chain that failed each answer `ok: false`
   * with the reason, said in the report.
   */
  async uiInput(
    input: {
      kind: 'press' | 'input' | 'select'
      plugin: string
      element: string
      /** An engine site, or a plugin's own component. */
      component: string
      requestId: string
      handle: number
      inputKind?: 'change' | 'submit'
      value?: string
      link?: { href: string }
      /** The client pressing: only its own drawing's handles press. */
      client?: string
    },
    signal?: AbortSignal,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (this.disposed) return { ok: false, reason: 'the mod runtime is disposed' }
    const key = drawingKeyOf(input.component, input.requestId, input.client)
    const owned = this.drawings.get(key)?.get(input.plugin)?.has(input.handle) === true
    if (!owned) return { ok: false, reason: 'the drawing is gone' }
    const instance = this.instanceOf(input.plugin)
    if (!instance) return { ok: false, reason: `${input.plugin} is not loaded` }
    const event = input.kind === 'press' ? 'ui.press' : input.kind === 'input' ? 'ui.input' : 'ui.select'
    const base = {
      plugin: input.plugin,
      element: input.element,
      component: input.component,
      requestId: input.requestId,
      surface: RENDER_SURFACE,
    }
    const e: Record<string, unknown> =
      input.kind === 'press'
        ? { ...base, ...(input.link ? { link: input.link } : {}) }
        : input.kind === 'input'
          ? { ...base, kind: input.inputKind ?? 'submit', value: input.value ?? '' }
          : { ...base, value: input.value ?? '' }
    const core = async (arrived: unknown): Promise<unknown> => {
      const got = isRecord(arrived) ? arrived : e
      const value = typeof got.value === 'string' ? got.value : (e.value as string | undefined)
      if (input.kind === 'press') {
        const link = isRecord(got.link) && typeof got.link.href === 'string' ? got.link : undefined
        await instance.runHandle(input.handle, undefined, [link ? { ...got, link } : got], signal)
        return { element: input.element }
      }
      if (input.kind === 'input') {
        const which = got.kind === 'change' ? 'change' : 'submit'
        await instance.runHandle(input.handle, which, [value ?? '', got], signal)
        return { element: input.element, value: value ?? '' }
      }
      await instance.runHandle(input.handle, undefined, [value ?? '', got], signal)
      return { element: input.element, value: value ?? '' }
    }
    // While it is answered, a `$.ui.scroll` of a transcript row is the
    // person's own ask.
    this.personInputs += 1
    try {
      await this.dispatcher.dispatch(event, e, core, {
        ...(signal ? { signal } : {}),
        accepts: result => isRecord(result) && typeof result.element === 'string',
      })
      return { ok: true }
    } catch (error) {
      const reason = errorMessage(error)
      if (!signal?.aborted) this.options.report(`${input.plugin}: ${event} on ${input.element} failed: ${reason}`)
      return { ok: false, reason }
    } finally {
      this.personInputs -= 1
    }
  }

  /**
   * The person closes a pane (its close mark): `ui.close` with origin
   * `person` — "a hook answering without `next` keeps the pane open". True
   * when the pane went.
   */
  async closePane(plugin: string, id: string, signal?: AbortSignal): Promise<boolean> {
    if (this.disposed || !this.panes.get(plugin, id)) return false
    if (!this.dispatcher.hasHooksFor('ui.close')) return this.closePaneNow(plugin, id, 'person')
    let closed = false
    try {
      await this.dispatcher.dispatch(
        'ui.close',
        { id, origin: { kind: 'person' } },
        async arrived => {
          // The person's close carries no value; a hook beneath may set one.
          const value = isRecord(arrived) ? arrived.value : undefined
          closed = this.closePaneNow(plugin, id, 'person', isPaneCloseValue(value) ? value : undefined)
          return { value: undefined }
        },
        { ...(signal ? { signal } : {}), accepts: () => true },
      )
    } catch (error) {
      if (!signal?.aborted) this.options.report(`mods: ui.close failed: ${errorMessage(error)}; the pane closes`)
      return this.closePaneNow(plugin, id, 'person')
    }
    return closed
  }

  /** A page's answer to a `page` request (`mods.pageAnswer`). */
  pageAnswer(answer: ModPageAnswer): boolean {
    return !this.disposed && this.page?.answer(answer) === true
  }

  /** A page's answer to a `composer` request (`mods.composerAnswer`). */
  composerAnswer(answer: ModComposerAnswer): boolean {
    return !this.disposed && this.composer?.answer(answer) === true
  }

  /** Whether any loaded hook selects `prompt.edit`: the page asks for its
   *  edits only then. */
  hasPromptEditHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('prompt.edit')
  }

  /** `prompt.edit` for one edit the person made in the page's box
   *  (`mods.promptEdit`): the box the page shows. Never rejects. */
  async promptEdit(edit: PromptEdit, signal?: AbortSignal): Promise<DecoratedPromptBox> {
    if (this.disposed) return applyPromptEdit(edit)
    return raisePromptEdit(this.dispatcher, edit, this.options.report, signal)
  }

  /** Whether any loaded hook selects `prompt.autocomplete`: the page asks
   *  for rows only then. */
  hasPromptAutocompleteHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('prompt.autocomplete')
  }

  /** `prompt.autocomplete` for the token at a page's caret
   *  (`mods.promptAutocomplete`): the rows the mods add. Never rejects. */
  async promptAutocomplete(input: PromptAutocompleteInput, signal?: AbortSignal): Promise<PromptAutocompleteSuggestion[]> {
    if (this.disposed) return []
    try {
      return await raisePromptAutocomplete(this.dispatcher, input, this.options.report, signal)
    } catch {
      return []
    }
  }

  /** Whether any loaded hook selects `prompt.change`: the page tells its
   *  box's untyped changes only then. */
  hasPromptChangeHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('prompt.change')
  }

  /** `prompt.change` for a change of the box no one typed: a page's clear or
   *  undo (`mods.promptChange`), a plugin's fill (`context` its call). Never
   *  rejects. */
  async promptChange(change: PromptChangeInput, context?: DispatchContext): Promise<void> {
    if (this.disposed) return
    await raisePromptChange(this.dispatcher, change, this.options.report, context)
  }

  /** A page's answer to a `$.ui.ask` question, or the person dismissing it
   *  (`mods.askAnswer`). False when nothing waits for it. */
  askAnswer(answer: ModUiAskAnswer): boolean {
    return !this.disposed && this.ui.answerAsk(answer)
  }

  /** Security: the plugin whose open pane `id` is. The client's `asked` is
   *  kept only when that plugin has that pane open; else the one plugin with
   *  a pane of that id, or none when several have. */
  protected paneOwnerOf(id: string, asked?: string): string | undefined {
    if (asked !== undefined && this.panes.get(asked, id)) return asked
    const owners = this.panes.list().filter(pane => pane.id === id)
    return owners.length === 1 ? owners[0].plugin : undefined
  }

  /** The person clicked a pane's tab. */
  showPane(plugin: string, id: string): boolean {
    return !this.disposed && this.panes.showPane(plugin, id)
  }

  /** Where a client draws this session's panes (`mods.seat`), null when it
   *  stopped drawing the session: what `isPlaced` and `isShown` read. */
  seat(client: string, seat: ModPaneSeat | null): void {
    if (this.disposed || client === '') return
    this.panes.setSeat(client, seat)
  }

  /** The person left a pane's whole window (`full` false) or gave it that
   *  seat again (`full` true), on a surface that seats it so. True when the
   *  seat changed. */
  setPaneFull(plugin: string, id: string, full: boolean): boolean {
    if (this.disposed) return false
    return full ? this.panes.enterFull(plugin, id) : this.panes.leaveFull(plugin, id)
  }

  protected closePaneNow(plugin: string, id: string, origin: ModPaneCloseOrigin = 'plugin', value?: unknown): boolean {
    const went = this.panes.close(plugin, id, origin, value)
    if (went) for (const key of this.keysOfSite('Pane', id)) this.forgetDrawing(key, plugin)
    return went
  }

  /** Every client's drawing of one site. */
  protected keysOfSite(component: string, requestId: string): string[] {
    const site = siteKeyOf(component, requestId)
    return [...this.drawings.keys()].filter(key => key.startsWith(site))
  }

  /** A client went away: its drawings, their handles in the workers and
   *  their `$.state` subscriptions go with it — nothing in the runtime
   *  outlives the client it was drawn for. */
  clientGone(client: string): void {
    if (this.disposed || client === '') return
    this.panes.setSeat(client, null)
    for (const key of [...this.drawings.keys()]) {
      if (clientOfKey(key) === client) this.forgetDrawing(key)
    }
    // A drawing that holds no handler is in `readsOf` alone.
    for (const key of [...this.readsOf.keys()]) {
      if (clientOfKey(key) === client) this.unsubscribeAll(key)
    }
    for (const key of [...this.componentTrees.keys()]) {
      if (clientOfKey(key) === client) this.dropComponentTrees(key)
    }
  }

  /** `$.ui.invalidate(event)`: the plugin's drawings are asked for again,
   *  folded to ten a second. The first call of a quiet plugin is sent at
   *  once; calls inside the next 100 ms fold into one sent as it ends. */
  protected invalidate(plugin: string, event: string, loop?: { agentId?: string }): void {
    if (this.disposed) return
    if (event === 'tool.offer') {
      this.askToolOfferAgain(loop?.agentId)
      return
    }
    // The describe caches: cleared, and the picker's list built again.
    if (event === 'tool.describe') {
      this.toolDescriptions.clear()
      return
    }
    if (event === 'command.describe') {
      this.commandCache.clear()
      this.options.onCommandsChanged?.()
      return
    }
    if (event === 'config.describe') {
      this.configDescriptions.clear()
      return
    }
    if (event !== 'ui.render') return
    const open = this.invalidations.get(plugin)
    if (open) {
      open.isPending = true
      return
    }
    this.markPluginStale(plugin)
  }

  private markPluginStale(plugin: string): void {
    const fold = {
      isPending: false,
      timer: setTimeout(() => {
        this.invalidations.delete(plugin)
        if (fold.isPending && !this.disposed) this.markPluginStale(plugin)
      }, 100),
    }
    this.invalidations.set(plugin, fold)
    this.emitUi({ kind: 'stale', stale: { plugin } })
  }

  protected stateWritten(address: { plugin: string; key: string; id?: string }): void {
    const readers = this.readersOf.get(stateKeyOf(address))
    if (!readers || readers.size === 0) return
    // One event per site, however many clients draw it: each redraws its own.
    const sites = new Set([...readers].map(key => JSON.stringify(drawingOfKey(key))))
    for (const site of sites) this.emitUi({ kind: 'stale', stale: JSON.parse(site) as ModUiStale })
  }

  protected subscribe(drawing: string, stateKey: string): void {
    let readers = this.readersOf.get(stateKey)
    if (!readers) {
      readers = new Set()
      this.readersOf.set(stateKey, readers)
    }
    readers.add(drawing)
    let reads = this.readsOf.get(drawing)
    if (!reads) {
      reads = new Set()
      this.readsOf.set(drawing, reads)
    }
    reads.add(stateKey)
  }

  protected unsubscribeAll(drawing: string): void {
    const reads = this.readsOf.get(drawing)
    if (!reads) return
    this.readsOf.delete(drawing)
    for (const stateKey of reads) {
      const readers = this.readersOf.get(stateKey)
      readers?.delete(drawing)
      if (readers && readers.size === 0) this.readersOf.delete(stateKey)
    }
  }

  /** The trees `$.ui.render` answered for a drawing: the handlers `held`
   *  does not keep are dropped in their plugins' workers. */
  private dropComponentTrees(drawing: string, held: ReadonlyMap<string, ReadonlySet<number>> = new Map()): void {
    const components = this.componentTrees.get(drawing)
    if (!components) return
    this.componentTrees.delete(drawing)
    this.dropRefused(components.map(({ tree }) => ({ tree })), held)
  }

  /** An overtaken ask's `$.ui.render` trees: nobody shows them. */
  private dropAskTrees(drawing: string, ask: number, held: ReadonlyMap<string, ReadonlySet<number>>): void {
    const components = this.componentTrees.get(drawing)
    if (!components) return
    const mine = components.filter(entry => entry.ask === ask)
    if (mine.length === 0) return
    const rest = components.filter(entry => entry.ask !== ask)
    if (rest.length === 0) this.componentTrees.delete(drawing)
    else this.componentTrees.set(drawing, rest)
    this.dropRefused(mine.map(({ tree }) => ({ tree })), held)
  }

  /** The drawing was drawn again: the handlers it no longer holds are
   *  dropped in their plugins' workers. */
  protected replaceHandles(drawing: string, held: Map<string, Set<number>>): void {
    this.dropComponentTrees(drawing, held)
    const previous = this.drawings.get(drawing)
    if (previous) {
      for (const [plugin, handles] of previous) {
        const kept = held.get(plugin)
        const gone = [...handles].filter(handle => !kept?.has(handle))
        if (gone.length > 0) this.instanceOf(plugin)?.dropHandles(gone)
      }
    }
    if (held.size === 0) this.drawings.delete(drawing)
    else this.drawings.set(drawing, held)
  }

  protected forgetDrawing(drawing: string, plugin?: string): void {
    if (plugin === undefined) this.dropComponentTrees(drawing)
    const held = this.drawings.get(drawing)
    if (!held) return
    for (const [owner, handles] of held) {
      if (plugin !== undefined && owner !== plugin) continue
      this.instanceOf(owner)?.dropHandles([...handles])
      held.delete(owner)
    }
    if (held.size === 0) {
      this.drawings.delete(drawing)
      this.unsubscribeAll(drawing)
    }
  }

  /** The slot is disposed: pending invalidations are cancelled and every
   *  drawing's handlers and `$.state` reads are let go. */
  protected disposeUi(): void {
    for (const fold of this.invalidations.values()) clearTimeout(fold.timer)
    this.invalidations.clear()
    this.drawings.clear()
    this.readersOf.clear()
    this.readsOf.clear()
  }

  /** A plugin unloaded or lost its worker: its panes and placed rows go ("`unload` drops a
   *  pane nothing draws any more … gone before the hooks hear of it"), and
   *  its drawings are forgotten. */
  /** The theme's scene went: its drawings are nobody's, and their handlers
   *  are dropped in the workers that hold them. */
  protected forgetBackdrop(): void {
    for (const key of this.keysOfSite('Backdrop', BACKDROP_REQUEST_ID)) {
      this.forgetDrawing(key)
      this.unsubscribeAll(key)
    }
  }

  /** A plugin unloaded or lost its worker: its panes and its theme go
   *  ("`unload` drops a pane nothing draws any more … gone before the hooks
   *  hear of it"), and its drawings are forgotten. */
  protected pluginGone(plugin: string): void {
    for (const id of this.panes.clearPlugin(plugin)) {
      for (const key of this.keysOfSite('Pane', id)) {
        this.drawings.delete(key)
        this.unsubscribeAll(key)
      }
    }
    for (const requestId of this.places.clearPlugin(plugin)) {
      for (const key of this.keysOfSite('Placed', requestId)) {
        this.drawings.delete(key)
        this.unsubscribeAll(key)
      }
    }
    if (this.theme.clearPlugin(plugin)) this.forgetBackdrop()
    for (const [key, held] of [...this.drawings]) {
      if (held.delete(plugin) && held.size === 0) {
        this.drawings.delete(key)
        this.unsubscribeAll(key)
      }
    }
  }
}

/** A drawing: one client's drawing of one site (`component`, `requestId`). */
function drawingKeyOf(component: string, requestId: string, client = ''): string {
  return `${siteKeyOf(component, requestId)}${client}`
}

/** A place on the backdrop from one edge (0) to the other (1), in steps of 1/64. */
function pointerStep(value: number): number {
  return Math.round(Math.min(1, Math.max(0, value)) * 64) / 64
}

/** The site a drawing key names. */
function drawingOfKey(key: string): ModUiStale {
  const at = key.indexOf('\u0000')
  if (at < 0) return {}
  const end = key.indexOf('\u0001', at + 1)
  return { component: key.slice(0, at), requestId: key.slice(at + 1, end < 0 ? undefined : end) }
}

function clientOfKey(key: string): string {
  const at = key.lastIndexOf('\u0001')
  return at < 0 ? '' : key.slice(at + 1)
}

/** A site's key, every client's drawing of it starting with it. */
export function siteKeyOf(component: string, requestId: string): string {
  return `${component}\u0000${requestId}\u0001`
}

export function stateKeyOf(address: { plugin: string; key: string; id?: unknown }): string {
  return `${address.plugin}\u0000${address.key}\u0000${typeof address.id === 'string' ? address.id : ''}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
