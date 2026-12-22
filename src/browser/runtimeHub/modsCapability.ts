/**
 * `mods` — every session's mod state (F-25): `mods.list` and the `mods/state` topic, both `observe`
 * (metadata only); a session-limited connection sees only its sessions' slots. A refused, failed or
 * dead module is also a `modState` notification, once per (session, module, generation).
 */
import {
  MODS_ACTION_SCOPES,
  MODS_CAPABILITY,
  MODS_STATE_EVENT,
  MODS_STATE_TOPIC,
  MODS_UI_COMPOSER_EVENT,
  MODS_UI_PAGE_EVENT,
  MODS_UI_STALE_EVENT,
  MODS_UI_STATE_EVENT,
  MODS_UI_TOAST_EVENT,
  MODS_UI_TOPIC_PREFIX,
  isModsAskAnswerPayload,
  isModsDevModsAnswerPayload,
  isModsComposerAnswerPayload,
  isModsPromptEditPayload,
  isModsPromptAutocompletePayload,
  isModsPromptChangePayload,
  isModsListPayload,
  isModsPageAnswerPayload,
  isModsPanePayload,
  isModsPaneFullPayload,
  isModsSeatPayload,
  isModsRenderPayload,
  isModsRenderRowPayload,
  isModsSetOptionsPayload,
  isModsUiInputPayload,
  isModsUiPointerPayload,
  parseTopic,
  topic,
  wireError,
  type ModStateRow,
  type ModsAskAnswerPayload,
  type ModsDevModsAnswerPayload,
  type ModsComposerAnswerPayload,
  type ModsPromptEditPayload,
  type ModsPromptAutocompletePayload,
  type ModsPromptAutocompleteResult,
  type ModsPromptChangePayload,
  type ModsPromptEditResult,
  type ModsPageAnswerPayload,
  type ModsRenderPayload,
  type ModsRenderRowPayload,
  type ModsRenderResult,
  type ModsUiInputPayload,
  type ModsUiInputResult,
  type ModsUiPointerPayload,
  type ModsPanePayload,
  type ModsPaneFullPayload,
  type ModsSeatPayload,
  type ModsSetOptionsPayload,
  type ModsSessionState,
  type ModsStatePayload,
  type RuntimeNotification,
  type TopicId,
} from '../runtimeProtocol'
import { withoutPictureBytes } from '../../mods/modPicture'
import { isDesktopWindow } from './presence'
import {
  answerDevModsAsk,
  modSlotDrawing,
  modSlotStates,
  modSlotUiState,
  onModSlotsChanged,
  onModUiEvents,
  type ModSlotStatus,
} from '../../mods/modSlotRegistry'
import {
  modContributionsState,
  onModContributionsChanged,
  resolveTopbarItem,
  whenModContributionsSynced,
  type TopbarResolution,
} from '../../mods/ui/contributionsState'
import {
  MODS_CONTRIBUTIONS_EVENT,
  MODS_CONTRIBUTIONS_TOPIC,
  isModsPressTopbarPayload,
  type ContributedApp,
  type ModContributionsState,
  type ModsPressTopbarPayload,
  type ModsPressTopbarResult,
} from '../runtimeProtocol/modContributions'
import { scopeAllows, type CapabilityRegistry } from './CapabilityRegistry'
import { registerModsAppTopic } from './modsAppTopic'
import { dispatchAppPress } from '../../mods/app/appActionBus'
import { MCP_AUTH_ACTION_SCOPES } from '../../mcp/oauth/mcpAuthProtocol'
import { buildRegisteredApp, refreshRegisteredApp, runRegisteredAppAction, viewRegisteredApp } from '../../mods/app/appSurfaceRegistry'
import {
  isModsAppActionPayload,
  isModsAppPagePayload,
  isModsAppPressPayload,
  isModsAppViewPayload,
  isModsBuildAppPayload,
  isModsAppRefreshPayload,
  type ModsAppActionPayload,
  type AppPressIntent,
  type ModsAppPressPayload,
  type ModsAppPressResult,
  type ModsAppViewPayload,
  type ModsAppActionResult,
  type ModsBuildAppPayload,
  type ModsAppRefreshPayload,
  type ModsBuildAppResult,
  type ModsAppPagePayload,
  type ModsAppPageResult,
} from '../runtimeProtocol/modApps'
import { readAppPage } from '../../mods/app/appPage'
import { readConsentedGrants } from '../../pluginHost/providerPluginConsent'
import { resolveHostHome } from './hostFs'
import type { TopicBroker } from './TopicBroker'
import type { ConnectionInfo, SnapshotPage, TopicProvider } from './types'

function rowOf(status: ModSlotStatus): ModStateRow {
  return {
    plugin: status.plugin,
    path: status.path,
    state: status.state,
    ...(status.reason !== undefined ? { reason: status.reason } : {}),
    ...(status.generation !== undefined ? { generation: status.generation } : {}),
    ...(status.events !== undefined ? { events: [...status.events] } : {}),
    ...(status.uses !== undefined && status.uses.calls.length > 0 ? { calls: [...status.uses.calls] } : {}),
    ...(status.nouns !== undefined && status.nouns.length > 0 ? { nouns: [...status.nouns] } : {}),
    ...(status.usedBy !== undefined && status.usedBy.length > 0 ? { usedBy: [...status.usedBy] } : {}),
    ...(status.version !== undefined ? { version: status.version } : {}),
    ...(status.description !== undefined ? { description: status.description } : {}),
    ...(status.provenance !== undefined ? { provenance: status.provenance } : {}),
    ...(status.root !== undefined ? { root: status.root } : {}),
    ...(status.tier !== undefined ? { tier: status.tier } : {}),
    ...(status.config !== undefined
      ? {
          config: {
            fields: Object.fromEntries(
              Object.entries(status.config.fields).map(([name, field]) => [
                name,
                { ...field, ...(field.options ? { options: [...field.options] } : {}) },
              ]),
            ),
            values: { ...status.config.values },
          },
        }
      : {}),
  }
}

/** The whole state, as the topic and `mods.list` answer it. */
export function modsStatePayload(): ModsStatePayload {
  return {
    sessions: modSlotStates().map(({ sessionId, mods }) => ({ sessionId, mods: mods.map(rowOf) })),
  }
}

/** A drawing as `conn` is sent it: a client that is no desktop window gets its
 *  pictures' `alt` in place of their bytes. */
export function drawnFor(drawn: ModsRenderResult, conn: ConnectionInfo): ModsRenderResult {
  if (drawn.kind !== 'tree' || isDesktopWindow(conn)) return drawn
  return {
    ...drawn,
    tree: withoutPictureBytes(drawn.tree),
    ...(drawn.sections ? { sections: drawn.sections.map(section => ({ ...section, tree: withoutPictureBytes(section.tree) })) } : {}),
  }
}

/** The payload as `conn` may see it: its sessions' slots alone. */
export function projectModsState(payload: ModsStatePayload, conn: ConnectionInfo): ModsStatePayload {
  if (conn.scope.sessions === 'all') return payload
  const allowed = conn.scope.sessions
  return { sessions: payload.sessions.filter(session => allowed.includes(session.sessionId)) }
}

export function modsStateTopicProvider(getState: () => ModsStatePayload = modsStatePayload): TopicProvider {
  return {
    matches: (id: TopicId) => id === MODS_STATE_TOPIC,
    authorize: (_id, conn) => scopeAllows(conn.scope.mode, 'observe'),
    async *snapshot(_id, conn): AsyncIterable<SnapshotPage> {
      yield { type: MODS_STATE_EVENT, payload: projectModsState(getState(), conn) }
    },
    project: (_id, conn, evt) => projectModsState(evt.payload as ModsStatePayload, conn),
  }
}

/**
 * `mods/ui/<sessionId>` — one slot's mod-authored lines (F-25): the
 * snapshot and every `state` delta carry the status lines and the notices;
 * a `toast` delta is a moment. Session-bound: a connection sees the topic of
 * a session in its scope alone.
 */
export function modsUiTopicProvider(
  getState: (sessionId: string) => { status: unknown[]; notices: unknown[] } = modSlotUiState,
): TopicProvider {
  const sessionOf = (id: TopicId): string | undefined => {
    const parsed = parseTopic(id)
    return parsed?.family === 'modsUi' ? parsed.sessionId : undefined
  }
  return {
    matches: (id: TopicId) => id.startsWith(MODS_UI_TOPIC_PREFIX) && sessionOf(id) !== undefined,
    authorize: (id, conn) => {
      if (!scopeAllows(conn.scope.mode, 'observe')) return false
      const sessionId = sessionOf(id)
      return sessionId !== undefined && (conn.scope.sessions === 'all' || conn.scope.sessions.includes(sessionId))
    },
    async *snapshot(id): AsyncIterable<SnapshotPage> {
      const sessionId = sessionOf(id)
      yield { type: MODS_UI_STATE_EVENT, payload: sessionId ? getState(sessionId) : { status: [], notices: [] } }
    },
  }
}

/**
 * Security: a sign-in or sign-out intent names one of the person's servers
 * by URL, and the client carries it out with `mcpAuth`; a connection that
 * may not send that `mcpAuth` action (F-10) gets no intent, and its press
 * goes on as one with no answer.
 */
export function appPressIntentFor(intent: AppPressIntent, conn: ConnectionInfo): boolean {
  return (intent.kind !== 'signIn' && intent.kind !== 'signOut') || scopeAllows(conn.scope.mode, MCP_AUTH_ACTION_SCOPES[intent.kind])
}

/**
 * The contributions as `conn` may see them: an app's `signInUrls` name the
 * person's servers, which `mcpAuth/status` shows from `manager` up, so a
 * connection below it gets the apps without them (F-10). An app's `view` ask
 * made before `conn` was made or resumed is left out, so a page that loads
 * or comes back does not carry out an ask it was not there for (F-40). An
 * app's `settingsAsk` is held back the same way, and from a connection below
 * `manager`, which has no settings to open (F-27).
 */
export function projectModContributions(state: ModContributionsState, conn: ConnectionInfo): ModContributionsState {
  if (!state.apps) return state
  const withSignIn = scopeAllows(conn.scope.mode, 'manager')
  const stale = (app: ContributedApp): boolean => app.view !== undefined && app.view.seq < conn.connectedAt
  const keepsAsk = (app: ContributedApp): boolean => app.settingsAsk === undefined || (withSignIn && app.settingsAsk.seq >= conn.connectedAt)
  if (withSignIn && !state.apps.some(app => stale(app) || !keepsAsk(app))) return state
  return {
    ...state,
    apps: state.apps.map(app => {
      const { signInUrls, view, settingsAsk, ...rest } = app
      return {
        ...rest,
        ...(settingsAsk && keepsAsk(app) ? { settingsAsk } : {}),
        ...(withSignIn && signInUrls ? { signInUrls } : {}),
        ...(view && !stale(app) ? { view } : {}),
      }
    }),
  }
}

/**
 * `mods/contributions` â€” the launchers and topbar items of the person's
 * plugins (F-25). Not session-bound: every `observe` connection sees it. The
 * snapshot is withheld until the first plugin scan is judged: the pre-scan
 * state is empty, and a page reading it as "no plugin offers anything" would
 * hide every plugin-type session at boot. A delta published meanwhile waits
 * behind the snapshot (the broker's order), so nothing is lost by waiting.
 */
export function modsContributionsTopicProvider(
  getState: () => ModContributionsState = modContributionsState,
  whenSynced: () => Promise<void> = whenModContributionsSynced,
): TopicProvider {
  return {
    matches: (id: TopicId) => id === MODS_CONTRIBUTIONS_TOPIC,
    authorize: (_id, conn) => scopeAllows(conn.scope.mode, 'observe'),
    async *snapshot(_id, conn): AsyncIterable<SnapshotPage> {
      await whenSynced()
      yield { type: MODS_CONTRIBUTIONS_EVENT, payload: projectModContributions(getState(), conn) }
    },
    project: (_id, conn, evt) => projectModContributions(evt.payload as ModContributionsState, conn),
  }
}

/** The states a person is told about: the module is not running and will not
 *  come back on its own. */
const NOTIFIED_STATES: ReadonlySet<ModStateRow['state']> = new Set(['refused', 'failed', 'dead'])

/** What a mod notification carries beside the text: the client composes the
 *  line in the user's language from these. */
export type ModStateNotification = RuntimeNotification & {
  mod: { plugin: string; state: ModStateRow['state']; reason?: string }
}

export function registerModsCapability(
  registry: CapabilityRegistry,
  broker: TopicBroker,
  options: {
    getState?: () => ModsStatePayload
    notify?: (notification: ModStateNotification) => void
    /** `mods.reload`: every session reloads its changed mods. */
    reloadAll?: () => void
    /** The drawing half of a session's slot; defaults to the registry's. */
    drawing?: (sessionId: string) => ReturnType<typeof modSlotDrawing>
    /** `mods.setOptions`: write a plugin's `userConfig` values and reload
     *  every session's plugins. Absent: the action is refused. */
    setOptions?: (
      plugin: string,
      options: ModsSetOptionsPayload['options'],
      keep?: readonly string[],
    ) => Promise<void>
    /** `mods.pressTopbar`: submit to a session the runtime holds; false when
     *  it holds none. Absent: every press is `no-session`. */
    submit?: (sessionId: string, payload: Record<string, unknown>) => boolean
    /** The published contributions; defaults to the realm's. */
    contributions?: () => ModContributionsState
    onContributionsChanged?: (listener: (state: ModContributionsState) => void) => () => void
    /** Settles when the contributions may be read; defaults to the realm's first judged scan. */
    contributionsSynced?: () => Promise<void>
    resolveTopbar?: (id: string) => TopbarResolution
    /** `mods.buildApp`: build a session's app; defaults to the realm's registry. */
    buildApp?: (sessionId: string) => Promise<ModsBuildAppResult> | undefined
    /** `mods.appRefresh`: refresh or reinstall a session's app; defaults to the realm's registry. */
    appRefresh?: (sessionId: string, reinstall: boolean) => Promise<ModsBuildAppResult> | undefined
    /** `mods.appAction`: offer a surface action to a session's app; defaults to the realm's registry. */
    appAction?: (sessionId: string, action: string, context: unknown) => Promise<ModsAppActionResult> | undefined
    /** `mods.appView`: what a client shows of a session's app; defaults to the realm's registry. */
    appView?: (sessionId: string, client: string, layout: ModsAppViewPayload['layout']) => void
    /** `mods.appPress`: offer a press on an app's icon to its module; defaults to the realm's seated dispatch. */
    appPress?: (appId: string, trigger: ModsAppPressPayload['trigger'], item: string | undefined, client: string) => Promise<AppPressIntent | null>
    /** `mods.appPage`: the page of an app drawn as one sandboxed page; defaults to reading the plugin's file. */
    appPage?: (appId: string) => Promise<ModsAppPageResult>
  } = {},
): { publish(): void; dispose(): void } {
  const getState = options.getState ?? modsStatePayload
  const getContributions = options.contributions ?? modContributionsState
  // The drawing actions reach one session's slot: a connection
  // bound to a list of sessions may draw and press in those alone.
  const inScope = (conn: ConnectionInfo, sessionId: string): boolean =>
    conn.scope.sessions === 'all' || conn.scope.sessions.includes(sessionId)
  const slotOf = (conn: ConnectionInfo, sessionId: string) => {
    if (!inScope(conn, sessionId)) throw wireError('forbidden_scope', `session ${sessionId} is not in this connection's scope`)
    return options.drawing?.(sessionId) ?? modSlotDrawing(sessionId)
  }
  registry.registerCapability({
    cap: MODS_CAPABILITY,
    actions: {
      list: { scope: MODS_ACTION_SCOPES.list, guard: isModsListPayload },
      reload: { scope: MODS_ACTION_SCOPES.reload, guard: isModsListPayload },
      render: { scope: MODS_ACTION_SCOPES.render, guard: isModsRenderPayload },
      renderRow: { scope: MODS_ACTION_SCOPES.renderRow, guard: isModsRenderRowPayload },
      uiInput: { scope: MODS_ACTION_SCOPES.uiInput, guard: isModsUiInputPayload },
      uiPointer: { scope: MODS_ACTION_SCOPES.uiPointer, guard: isModsUiPointerPayload },
      closePane: { scope: MODS_ACTION_SCOPES.closePane, guard: isModsPanePayload },
      showPane: { scope: MODS_ACTION_SCOPES.showPane, guard: isModsPanePayload },
      paneFull: { scope: MODS_ACTION_SCOPES.paneFull, guard: isModsPaneFullPayload },
      seat: { scope: MODS_ACTION_SCOPES.seat, guard: isModsSeatPayload },
      setOptions: { scope: MODS_ACTION_SCOPES.setOptions, guard: isModsSetOptionsPayload },
      composerAnswer: { scope: MODS_ACTION_SCOPES.composerAnswer, guard: isModsComposerAnswerPayload },
      promptEdit: { scope: MODS_ACTION_SCOPES.promptEdit, guard: isModsPromptEditPayload },
      promptAutocomplete: { scope: MODS_ACTION_SCOPES.promptAutocomplete, guard: isModsPromptAutocompletePayload },
      promptChange: { scope: MODS_ACTION_SCOPES.promptChange, guard: isModsPromptChangePayload },
      askAnswer: { scope: MODS_ACTION_SCOPES.askAnswer, guard: isModsAskAnswerPayload },
      devModsAnswer: {
        scope: MODS_ACTION_SCOPES.devModsAnswer,
        guard: isModsDevModsAnswerPayload,
        sessionOf: payload => (payload as ModsDevModsAnswerPayload).sessionId,
      },
      pageAnswer: { scope: MODS_ACTION_SCOPES.pageAnswer, guard: isModsPageAnswerPayload },
      contributions: { scope: MODS_ACTION_SCOPES.contributions, guard: isModsListPayload },
      pressTopbar: {
        scope: MODS_ACTION_SCOPES.pressTopbar,
        guard: isModsPressTopbarPayload,
        sessionOf: payload => (payload as ModsPressTopbarPayload).sessionId,
      },
      buildApp: {
        scope: MODS_ACTION_SCOPES.buildApp,
        guard: isModsBuildAppPayload,
        sessionOf: payload => (payload as ModsBuildAppPayload).sessionId,
      },
      appRefresh: {
        scope: MODS_ACTION_SCOPES.appRefresh,
        guard: isModsAppRefreshPayload,
        sessionOf: payload => (payload as ModsAppRefreshPayload).sessionId,
      },
      appAction: {
        scope: MODS_ACTION_SCOPES.appAction,
        guard: isModsAppActionPayload,
        sessionOf: payload => (payload as ModsAppActionPayload).sessionId,
      },
      appView: {
        scope: MODS_ACTION_SCOPES.appView,
        guard: isModsAppViewPayload,
        sessionOf: payload => (payload as ModsAppViewPayload).sessionId,
      },
      // Security: an app's icon is not a session's, as `mods/contributions` is
      // not, so a press is not session-bound (F-40).
      appPress: {
        scope: MODS_ACTION_SCOPES.appPress,
        guard: isModsAppPressPayload,
      },
      // Not session-bound for the same reason as `appPress`: it names an app, not a session.
      appPage: {
        scope: MODS_ACTION_SCOPES.appPage,
        guard: isModsAppPagePayload,
      },
    },
    handle: async (request, context) => {
      switch (request.route.act) {
        case 'reload':
          options.reloadAll?.()
          return {}
        case 'list':
          return projectModsState(getState(), request.conn)
        case 'render': {
          const payload = request.payload as ModsRenderPayload
          const slot = slotOf(request.conn, payload.sessionId)
          if (!slot?.render) return { kind: 'engine' } satisfies ModsRenderResult
          const drawn = await slot.render({
            component: payload.component,
            requestId: payload.requestId,
            props: payload.props as never,
            ...(payload.viewport ? { viewport: payload.viewport } : {}),
            ...(payload.plugin !== undefined ? { plugin: payload.plugin } : {}),
            client: request.conn.connectionId,
          })
          return drawnFor(drawn, request.conn)
        }
        case 'renderRow': {
          const payload = request.payload as ModsRenderRowPayload
          const slot = slotOf(request.conn, payload.sessionId)
          if (!slot?.renderRow) return { kind: 'engine' } satisfies ModsRenderResult
          const drawn = await slot.renderRow({
            uuid: payload.uuid,
            name: payload.name,
            text: payload.text,
            ...(payload.data !== undefined ? { data: payload.data } : {}),
            ...(payload.viewport ? { viewport: payload.viewport } : {}),
            client: request.conn.connectionId,
          })
          return drawnFor(drawn, request.conn)
        }
        case 'uiInput': {
          const payload = request.payload as ModsUiInputPayload
          const slot = slotOf(request.conn, payload.sessionId)
          if (!slot?.uiInput) return { ok: false, reason: 'the session has no mod runtime' } satisfies ModsUiInputResult
          const { sessionId: _sessionId, ...input } = payload
          return (await slot.uiInput({ ...input, client: request.conn.connectionId })) satisfies ModsUiInputResult
        }
        case 'uiPointer': {
          const payload = request.payload as ModsUiPointerPayload
          await slotOf(request.conn, payload.sessionId)?.uiPointer?.({ x: payload.x, y: payload.y })
          return { ok: true }
        }
        case 'closePane': {
          const payload = request.payload as ModsPanePayload
          const slot = slotOf(request.conn, payload.sessionId)
          return { closed: (await slot?.closePane?.(payload.plugin, payload.id)) === true }
        }
        case 'showPane': {
          const payload = request.payload as ModsPanePayload
          const slot = slotOf(request.conn, payload.sessionId)
          return { shown: slot?.showPane?.(payload.plugin, payload.id) === true }
        }
        case 'paneFull': {
          const payload = request.payload as ModsPaneFullPayload
          const slot = slotOf(request.conn, payload.sessionId)
          return { changed: slot?.setPaneFull?.(payload.plugin, payload.id, payload.full) === true }
        }
        case 'seat': {
          // Kept by connection: "client references live only on the
          // connection" — its close drops the seat (`clientGone`).
          const payload = request.payload as ModsSeatPayload
          const slot = slotOf(request.conn, payload.sessionId)
          slot?.seat?.(
            request.conn.connectionId,
            payload.seat === 'none'
              ? null
              : payload.seat === 'dock-visible'
                ? { kind: 'dock-visible', ...(payload.showing ? { showing: payload.showing } : {}) }
                : payload.seat === 'dock-hidden'
                  ? { kind: 'dock-hidden', ...(payload.places ? { places: payload.places } : {}) }
                  : { kind: payload.seat },
          )
          return {}
        }
        case 'composerAnswer': {
          // The first page to answer settles the request; a late one is
          // told nothing waits for it.
          const { sessionId, ...answer } = request.payload as ModsComposerAnswerPayload
          const slot = slotOf(request.conn, sessionId)
          return { accepted: slot?.composerAnswer?.(answer) === true }
        }
        case 'promptEdit': {
          const { sessionId, edit } = request.payload as ModsPromptEditPayload
          const slot = slotOf(request.conn, sessionId)
          if (!slot?.promptEdit) return { box: null } satisfies ModsPromptEditResult
          return { box: await slot.promptEdit(edit) } satisfies ModsPromptEditResult
        }
        case 'promptAutocomplete': {
          const { sessionId, query } = request.payload as ModsPromptAutocompletePayload
          const slot = slotOf(request.conn, sessionId)
          if (!slot?.promptAutocomplete) return { suggestions: [] } satisfies ModsPromptAutocompleteResult
          return { suggestions: await slot.promptAutocomplete(query) } satisfies ModsPromptAutocompleteResult
        }
        case 'promptChange': {
          const { sessionId, change } = request.payload as ModsPromptChangePayload
          await slotOf(request.conn, sessionId)?.promptChange?.(change)
          return {}
        }
        case 'askAnswer': {
          // The first page to answer settles the question; a late one (the
          // person answered in another window) is told nothing waits.
          const { sessionId, ...answer } = request.payload as ModsAskAnswerPayload
          const slot = slotOf(request.conn, sessionId)
          return { accepted: slot?.askAnswer?.(answer) === true }
        }
        case 'devModsAnswer': {
          const { sessionId, requestId, answer } = request.payload as ModsDevModsAnswerPayload
          if (!inScope(request.conn, sessionId)) throw wireError('forbidden_scope', `session ${sessionId} is not in this connection's scope`)
          return { accepted: answerDevModsAsk(sessionId, requestId, answer) }
        }
        case 'pageAnswer': {
          // The first page to succeed settles the request; a failure waits
          // a moment for another page to do better (`modPage.ts`).
          const { sessionId, ...answer } = request.payload as ModsPageAnswerPayload
          const slot = slotOf(request.conn, sessionId)
          return { accepted: slot?.pageAnswer?.(answer) === true }
        }
        case 'contributions':
          return projectModContributions(getContributions(), request.conn)
        case 'pressTopbar': {
          const payload = request.payload as ModsPressTopbarPayload
          if (!inScope(request.conn, payload.sessionId)) {
            throw wireError('forbidden_scope', `session ${payload.sessionId} is not in this connection's scope`)
          }
          const target = (options.resolveTopbar ?? resolveTopbarItem)(payload.id)
          if (target.kind !== 'run') return { ok: false, reason: target.kind } satisfies ModsPressTopbarResult
          const submitted =
            options.submit?.(payload.sessionId, {
              prompt: '',
              pluginCommand: {
                plugin: target.plugin,
                command: target.command,
                ...(target.args !== undefined ? { args: target.args } : {}),
              },
            }) === true
          return (submitted ? { ok: true } : { ok: false, reason: 'no-session' }) satisfies ModsPressTopbarResult
        }
        case 'buildApp': {
          const { sessionId } = request.payload as ModsBuildAppPayload
          if (!inScope(request.conn, sessionId)) {
            throw wireError('forbidden_scope', `session ${sessionId} is not in this connection's scope`)
          }
          const built = (options.buildApp ?? buildRegisteredApp)(sessionId)
          return (await built) ?? ({ ok: false, message: 'this session is not an open app' } satisfies ModsBuildAppResult)
        }
        case 'appRefresh': {
          const { sessionId, reinstall } = request.payload as ModsAppRefreshPayload
          if (!inScope(request.conn, sessionId)) {
            throw wireError('forbidden_scope', `session ${sessionId} is not in this connection's scope`)
          }
          const done = (options.appRefresh ?? refreshRegisteredApp)(sessionId, reinstall === true)
          return (await done) ?? ({ ok: false, message: 'this session is not an open app' } satisfies ModsBuildAppResult)
        }
        case 'appAction': {
          const { sessionId, action, context } = request.payload as ModsAppActionPayload
          if (!inScope(request.conn, sessionId)) {
            throw wireError('forbidden_scope', `session ${sessionId} is not in this connection's scope`)
          }
          const offered = (options.appAction ?? runRegisteredAppAction)(sessionId, action, context ?? null)
          return (await offered) ?? ({ handled: false } satisfies ModsAppActionResult)
        }
        case 'appView': {
          // Kept by connection: its close drops what it showed (`appViewClientGone`).
          const { sessionId, layout } = request.payload as ModsAppViewPayload
          if (!inScope(request.conn, sessionId)) {
            throw wireError('forbidden_scope', `session ${sessionId} is not in this connection's scope`)
          }
          ;(options.appView ?? viewRegisteredApp)(sessionId, request.conn.connectionId, layout)
          return {}
        }
        case 'appPress': {
          const { appId, trigger, item } = request.payload as ModsAppPressPayload
          const intent = await (options.appPress ?? dispatchAppPress)(appId, trigger, item, request.conn.connectionId)
          return (intent && appPressIntentFor(intent, request.conn) ? { intent } : {}) satisfies ModsAppPressResult
        }
        case 'appPage': {
          const { appId } = request.payload as ModsAppPagePayload
          if (options.appPage) return options.appPage(appId)
          return readAppPage(appId, context.fs, undefined, async consentId => {
            const homeDir = await resolveHostHome(context).catch(() => '')
            return homeDir ? (await readConsentedGrants({ homeDir }, context.fs)).get(consentId) : undefined
          })
        }
        case 'setOptions': {
          const payload = request.payload as ModsSetOptionsPayload
          if (!options.setOptions) throw wireError('host_unavailable', 'this runtime stores no plugin options')
          await options.setOptions(payload.plugin, payload.options, payload.keep)
          return {}
        }
        default:
          throw wireError('unknown_route', `mods has no action '${request.route.act}'`)
      }
    },
  })
  broker.registerProvider(modsStateTopicProvider(getState))
  broker.registerProvider(modsUiTopicProvider())
  const unsubscribeApps = registerModsAppTopic(broker)
  broker.registerProvider(modsContributionsTopicProvider(getContributions, options.contributionsSynced))
  const unsubscribeContributions = (options.onContributionsChanged ?? onModContributionsChanged)(state =>
    broker.publish(MODS_CONTRIBUTIONS_TOPIC, state, { type: MODS_CONTRIBUTIONS_EVENT }),
  )
  const unsubscribeUi = onModUiEvents((sessionId, event) => {
    if (event.kind === 'state') {
      broker.publish(topic.modsUi(sessionId), event.state, { type: MODS_UI_STATE_EVENT })
    } else if (event.kind === 'toast') {
      broker.publish(topic.modsUi(sessionId), event.toast, { type: MODS_UI_TOAST_EVENT })
    } else if (event.kind === 'composer') {
      broker.publish(topic.modsUi(sessionId), event.composer, { type: MODS_UI_COMPOSER_EVENT })
    } else if (event.kind === 'page') {
      broker.publish(topic.modsUi(sessionId), event.page, { type: MODS_UI_PAGE_EVENT })
    } else {
      broker.publish(topic.modsUi(sessionId), event.stale, { type: MODS_UI_STALE_EVENT })
    }
  })

  // Told once per (session, module, generation) that reached a final state.
  const told = new Set<string>()
  const tell = (state: ModsStatePayload): void => {
    if (!options.notify) return
    for (const session of state.sessions) {
      for (const row of session.mods) {
        if (!NOTIFIED_STATES.has(row.state)) continue
        const key = `${session.sessionId}\u0000${row.path}\u0000${row.generation ?? 0}\u0000${row.state}`
        if (told.has(key)) continue
        told.add(key)
        options.notify({
          // English, for a client that does not know the kind; a client that
          // does composes the line from `mod` in the user's language.
          message: describeModState(row),
          title: row.plugin,
          notificationType: `mod_${row.state}`,
          sessionId: session.sessionId,
          mod: {
            plugin: row.plugin,
            state: row.state,
            ...(row.reason !== undefined ? { reason: row.reason } : {}),
          },
        })
      }
    }
  }

  const publish = (): void => {
    const state = getState()
    broker.publish(MODS_STATE_TOPIC, state, { type: MODS_STATE_EVENT })
    tell(state)
  }
  const unsubscribe = onModSlotsChanged(() => publish())
  return {
    publish,
    dispose: () => {
      unsubscribe()
      unsubscribeUi()
      unsubscribeContributions()
      unsubscribeApps()
      told.clear()
    },
  }
}

/** The English line behind a mod notification. */
export function describeModState(row: ModStateRow): string {
  switch (row.state) {
    case 'refused':
      return `The plugin's hooks module was refused${row.reason ? `: ${row.reason}` : ''}`
    case 'failed':
      return `The plugin's hooks module did not load${row.reason ? `: ${row.reason}` : ''}`
    case 'dead':
      return `The plugin's hooks module stopped and stays off${row.reason ? `: ${row.reason}` : ''}`
    case 'crashed':
      return `The plugin's hooks module is restarting${row.reason ? `: ${row.reason}` : ''}`
    default:
      return `The plugin's hooks module is loaded`
  }
}

export type { ModsSessionState }
