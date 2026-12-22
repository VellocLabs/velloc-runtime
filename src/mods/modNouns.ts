/**
 * Contract: `$`, the nouns this engine implements. A `$` call IS an event
 * (`noun.method`), raised through the chain from the top with the calling hook
 * skipped; the noun's implementation is core. What is not implemented is REFUSED BY
 * NAME (`NotSupportedError`), never a silent `undefined`. `e` is the call's argument
 * object. `modAdmission.RAISED_EVENTS` must list every noun (a test checks).
 */

import {
  HTTP_STREAM_SHAPE,
  MODEL_STREAM_SHAPE,
  httpStreamCore,
  httpStreamInput,
  keepingBodies,
  modelStreamCore,
  serveHeardStream,
  type HeardStreamShape,
  type ModHttpStreamInput,
} from './modHeardStreams'
import type { ModDispatcher } from './ModDispatcher'
import type { ModCall } from './ModInstance'
import type { ModFsAncestorsRequest, ModFsHost } from './modFs'
import {
  processOptionRefusal,
  processRunInput,
  processSpawnInput,
  type ModProcessHost,
  type ModProcessRunInit,
  type ModProcessSpawnChunk,
  type ModProcessSpawnRequest,
  type ModProcessSpawnResult,
} from './modProcess'
import { refusedStream, type DispatchedStream } from './streamChain'
import { checkHttpFetchInput, httpFetchInput, type ModHttpHost } from './modHttp'
import {
  configValueFor,
  isConfigSetResult,
  isConfigValue,
  numberInputHint,
  numberOfInput,
  publicConfigRow,
  type ConfigRowSpec,
  type ConfigSetInput,
  type ConfigSetResult,
  type ConfigValue,
  type ModConfigDescriber,
  type ModConfigHost,
} from './modConfig'
import { modToolSpecOf } from './modRegisteredTools'
import {
  REGISTRATION_DISPOSE_METHOD,
  isRegistrationNoun,
  modRegistrationsOf,
  type ModRegistrationNoun,
  type ModRegistrations,
} from './modRegistrations'
import { checkCallInput, checkConnectServer, mcpCallInput, mcpConnectInput, type ModMcpHost } from './modMcp'
import { modTaskFinishArgsOf, modTaskProgressArgsOf, modTaskStartArgsOf, type ModTaskHost } from './modTasks'
import {
  isModAgentCallAnswer,
  isModAgentOutcome,
  modAgentCallArgsOf,
  modAgentSpawnArgsOf,
  modAgentSpecOf,
  modAgentWaitArgsOf,
  type ModAgentHost,
  type ModAgentSpawnArgs,
  type ModAgentSpec,
} from './modAgents'
import {
  classifyWith,
  modelClassifyInput,
  modelCompleteInput,
  modelForkInput,
  type ModModelClassifyInput,
  type ModModelCompleteRequest,
  type ModModelCompleteResult,
  type ModModelHost,
} from './modModel'
import { heldChildrenOf, type ChildCall, type HeldChildren } from './modChildren'
import { deniable, isDenial, raiseOp } from './modRaise'
import { settledCompletion } from './modModelMessages'
import {
  isModStateAddress,
  toJsonData,
  type ModStateAddress,
  type ModStateRead,
  type ModStateSetResult,
} from './modState'
import { keptLimitProblem, type ModKeptValue } from './modKeptState'
import { ENGINE_STATE_PLUGIN, isEngineStateKey, type EngineStateKey } from './modEngineState'
import type { ModStoreHost } from './modStore'
import { modCommandSpecOf, type ModCommandInfo, type ModCommandSpec } from './modCommands'
import {
  isScriptRunResult,
  scriptRunInputOf,
  scriptTokenOf,
  type ModScriptHost,
  type ModScriptRunInput,
} from './modScript'
import { type ModUiAskArgs, type ModUiState } from './modUi'
import { type ModPageHost } from './modPage'
import { type UiPlaceResult } from './modPlaces'
import { type ThemeResult, type ThemeSetArgs } from './modTheme'
import type { ModPane, ModPaneClosed, ModPaneOpenArgs, ModPaneOpenResult } from './modPanes'
import { isToolInfoList, type ModToolHost } from './toolCallEvent'
import { settingsLayersOf, settingsReadArgsOf } from './modSettingsRead'
import type { StoredRow } from './sessionAppendEvent'
import {
  audioPlayInput,
  audioSpeakInput,
  checkAudioPlayEvent,
  checkAudioSpeakEvent,
  playClip,
  speakText,
  type ModAudioHost,
} from './modAudio'
import {
  apiMessageRows,
  handledMessageRows,
  isSessionMessagesValue,
  isSessionUsage,
  sessionAppendArgsOf,
  sessionCompactArgsOf,
  sessionMessageRows,
  sessionMessagesArgsOf,
  sessionReadDeny,
  sessionSendArgsOf,
  sessionUsageArgsOf,
  USAGE_BREAKDOWN_REFUSAL,
  type ModConversationHost,
  type ModConversationRaise,
  type ModTranscriptHost,
  type SessionAppendArgs,
  type SessionCompactArgs,
  type SessionSendArgs,
} from './sessionNouns'
import type { DispatchContext } from './modTypes'
import { sessionLoadArgsOf, type SessionLoadInput } from './sessionLoadEvent'
import {
  hookEnvOf,
  isHookEnv,
  isSessionInfo,
  isSessionMachine,
  redactText,
  sessionInfoOf,
  sessionRedactArgsOf,
  sessionWaitUntilArgsOf,
  type SessionMachine,
} from './sessionFacts'
import { type ModNotifyHost } from './modNotify'
import { isSessionIdentity, sessionIdentityOf } from './modManagedReads'
import {
  sessionFamilyArgsOf,
  sessionSpawnArgsOf,
  spawnSessionThroughTool,
  type SessionSpawnArgs,
} from './sessionFamilyEvents'
import { getSessionDirectory } from '../sessions/sessionDirectory'
import { LIST_SESSIONS_MAX_LIMIT } from '../sessions/sessionFamilyRules'
import { type ModPromptHost } from './promptNouns'
import { type ModComposerHost } from './modComposer'
import { VOID, isRecord, notSupported, isOpResult, type OpResult } from './modNounKit'
import {
  copyThroughHooks,
  fsWriteData,
  fsWriteEvent,
  removeThroughHooks,
  renameThroughHooks,
  type FsOpContext,
  type FsPair,
} from './modFsOps'
import { UI_NOUNS } from './modUiNouns'
import { WASM_NOUNS, type ModWasmHost } from './modWasm'

/** `$.session.repo()`'s answer — `SessionRepo` in the declaration. */
export type ModSessionRepo = {
  /** "The repository's root, absolute: the main working tree's for a worktree." */
  root: string
  /** "The `origin` remote's URL as git has it (push URL preferred), or null." */
  remote: string | null
  /** "Whether the remote is one of the repositories this build treats as its
   *  own" — Velloc has no such list: always false. */
  internal: boolean
  /** "The repository the allowlist matched" — null, as `internal` is false. */
  name: string | null
}

/** `$.session.version()`'s answer — `SessionVersion` in the declaration. */
export type ModSessionVersion = {
  version: string
  base?: string
  builtAt?: string
}

/** What `$.settings.read({ source })` takes. */
export type ModSettingsSource = 'user' | 'project' | 'local' | 'flag' | 'policy'

/** `$.env` — "the environment of this process". Velloc's runtime is a guest
 *  with no process environment: see `ModRuntime` for the per-slot map that
 *  stands in, and F-25. */
export type ModEnvHost = {
  get(name: string): string | undefined
  set(name: string, value: string | undefined): void
}

/** What `$.state` needs: `ModStateStore` satisfies it. */
export type ModStateHost = {
  get(address: ModStateAddress): ModStateRead
  previous(address: ModStateAddress): unknown
  set(address: ModStateAddress, value: unknown, ifVersion?: number, kept?: boolean): ModStateSetResult
  keptOf(plugin: string): ModKeptValue[]
}

/** What the nouns need of the session they are served for. Everything beyond
 *  `id` and `cwd` is optional: a host that does not supply it has the noun
 *  refused at the call, by name — never answered with a guess. */
export type ModNounHost = {
  /** What the three `register` calls have standing, for their answers'
   *  `dispose()`. A host without one is given its own. */
  registrations?: ModRegistrations
  /** The children the session's modules hold open; one without is given its own. */
  children?: HeldChildren
  /** The session's id — `$.session.id()`. */
  id(): string
  /** The directory the session runs in, absolute — `$.session.cwd()`. */
  cwd(): string
  /** The project root, absolute — `$.session.root()`. Defaults to `cwd`. */
  root?(): string
  /** The session's type id (`code`, `<plugin>:<key>`, …) — `$.session.type()`. */
  type?(): string
  /** The memory directory this session reads and writes, absolute, or null
   *  when memory is off — `$.session.memoryDir()`. */
  memoryDir?(): Promise<string | null>
  /** The session's scratchpad directory, absolute, or null where it has none
   *  — `$.session.scratchpadDir()`. */
  scratchpadDir?(): string | null
  /** "The main loop's model, as `/model` shows it" — `$.session.model()`. */
  model?(): string
  /** "How many prompts the user has sent this session" — `$.session.turns()`. */
  turns?(): number
  /** The engine's version — `$.session.version()`. */
  version?(): ModSessionVersion
  /** The git repository `cwd` is inside, read on each call — `$.session.repo()`. */
  repo?(): Promise<ModSessionRepo | null>
  /** The main conversation's transcript file, absolute, or null where none
   *  is kept — `$.session.info()`. */
  transcriptPath?(): string | null
  /** The host's platform as the host names it (`win32`, …) — `$.session.info()`. */
  hostPlatform?(): string | undefined
  /** The machine the session runs on — `$.session.machine()`. Absent: refused. */
  machine?(): Promise<SessionMachine>
  /** A plugin's folder, absolute — `$.process.hookEnv()`. `ModRuntime`
   *  supplies it when the host has none. */
  pluginRoot?(plugin: string): string | undefined
  /** The resolved settings, or one source's — `$.settings.read()`. */
  settings?(args: { source?: ModSettingsSource }): Promise<unknown>
  /** `$.config.list` / `.set` — the enabled plugins' `userConfig` rows and
   *  their writer (`modConfig.ts`); `describe` is `config.describe` over
   *  them, which `ModRuntime` supplies. Absent: the noun is refused. */
  config?: ModConfigHost & { describe?: ModConfigDescriber }
  /** `$.env` — supplied by `ModRuntime` (a per-slot map) when the host has none. */
  env?: ModEnvHost
  /** `$.state` — the slot's versioned values; `ModRuntime` always supplies one. */
  state?: ModStateHost
  /** The engine's own values under `{ plugin: "engine" }`; absent, each reads
   *  `undefined` at version 0. */
  engineState?: { get(key: EngineStateKey): ModStateRead }
  /** `$.store` — the calling plugin's own store, across sessions. `ModRuntime`
   *  supplies an in-memory one when the host has none. */
  store?: (plugin: string) => ModStoreHost
  /** The session's tools — `$.tool`. Absent where there is no engine to run
   *  them (a test's bare host): the noun is then refused at the call. */
  tools?: ModToolHost
  /** `$.command` — the slot's registered commands and the engine's own;
   *  supplied by `ModRuntime`. */
  commands?: ModCommandHost
  /** `$.ui.status` / `.toast` / `.notice` — the slot's lines, supplied by
   *  `ModRuntime` (`modUi.ts`); `.ask` — the question raised as `tool.call`
   *  with the slot's dialog as core (`ModRuntime.askPerson`, `modAsk.ts`). */
  ui?: Pick<ModUiState, 'setStatus' | 'toast' | 'setNotice'> & {
    /** `$.ui.view`; absent where nothing draws (the noun is refused). */
    setView?: ModUiState['setView']
    ask?(plugin: string, args: ModUiAskArgs, raise: { context: DispatchContext; signal?: AbortSignal }): Promise<string>
  }
  /** `$.ui.open` / `.close` / `.panes` / `.invalidate` — the slot's panes
   *  and drawings, supplied by `ModRuntime`. */
  panes?: ModPaneHost
  /** `$.ui.place` — the session's placed rows (`modPlaces.ts`), supplied by
   *  `ModRuntime`. Absent: the noun is refused by name. */
  places?: { place(plugin: string, id: string): UiPlaceResult }
  /** `$.theme.set` / `.clear` — the session's one theme (`modTheme.ts`),
   *  supplied by `ModRuntime`; a clear takes the calling plugin's theme alone. Absent: the nouns are refused by name. */
  theme?: { set(plugin: string, args: ThemeSetArgs): ThemeResult; clear(plugin: string): ThemeResult }
  /** `$.ui.copy` / `.focus` / `.scroll` — the clipboards, the focus ring and
   *  the windows of the page drawing the session (`modPage.ts`), supplied by
   *  `ModRuntime`. Absent: the nouns are refused by name. */
  page?: ModPageHost
  /** `$.turn.abort` — the engine's running turn; bound late like
   *  `tools`. Absent where there is no engine. */
  turn?: ModTurnHost
  /** `$.ui.notify` — the session's `Notification` hooks (`modNotify.ts`).
   *  Absent: none run, and the call still resolves. */
  notifications?: ModNotifyHost
  /** `$.fs` — the machine's files through the session's fs bridge (`modFs.ts`). Absent where there is no file system (a test's bare host). */
  fs?: ModFsHost
  /** `$.process.run` — a command on the host through the hosted Bash tool;
   *  `$.process.spawn` — a child streamed through `shell.spawn` (`modProcess.ts`). Absent where the session cannot run commands. */
  process?: ModProcessHost
  /** `$.http.fetch` — the bridge's `network.httpRequest` under the C++
   *  egress policy and the user's WebFetch deny rules (`modHttp.ts`). Absent:
   *  the host has no network route. */
  http?: ModHttpHost
  /** `$.audio.play` / `.speak` — sound through a Velloc window (`modAudio.ts`).
   *  Absent: the nouns are refused by name. */
  audio?: ModAudioHost
  /** `$.wasm.compile` — the calling module's admitted `.wasm` files
   *  (`modWasm.ts`), supplied by `ModRuntime`. Absent: the noun is refused. */
  wasm?: ModWasmHost
  /** `$.model.complete` / `.fork` / `.classify` — completions through the
   *  session's own client (`modModel.ts`); bound late like `tools`.
   *  (`model` is `$.session.model`'s getter above.) */
  completions?: ModModelHost
  /** `$.agent.register` / `.list` / `.spawn` — the Agent tool's types, the
   *  session's subagents, a spawn of the plugin's own (`modAgents.ts`);
   *  bound late like `tools`. */
  agents?: ModAgentHost
  /** `$.task` — the plugin's background tasks (`modTasks.ts`). Absent: the
   *  noun is refused. */
  tasks?: ModTaskHost
  /** `$.session.messages` / `.usage` — the engine's transcript and the
   *  status line's figures (`sessionNouns.ts`); bound late like `tools`. */
  transcript?: ModTranscriptHost
  /** `$.session.compact` / `.send` / `.append` — the plugin's own calls of
   *  the three events, raised by the engine (`sessionNouns.ts`); bound
   *  late like `tools`. */
  conversation?: ModConversationHost
  /** `$.prompt.submit` / `.compose` — a plugin's prompt queued as a turn of
   *  its own, the system prompt composed for nobody (`promptNouns.ts`); bound late like `tools`. */
  prompt?: ModPromptHost
  /** `$.mcp.call` / `.connect` — the engine's MCP servers (`modMcp.ts`). Absent where the session takes no MCP (`safe_code`). */
  mcp?: ModMcpHost
  /** `$.prompt.read` / `.fill` / `.suggest` — the person's prompt box, one
   *  round trip to the page each (`modComposer.ts`). `readsBox`: whether the
   *  plugin's module calls `$.prompt.read`, as scanned — the box a fill hands
   *  back goes to such a plugin alone. Absent: answered as headless. */
  composer?: ModComposerHost & { readsBox?(plugin: string): boolean }
  /** `$.script.run` — a script in the kernel's `program` mode, its nouns
   *  served by the calling worker (`modScript.ts`); supplied by `ModRuntime`.
   *  Absent: the noun is refused. */
  scripts?: ModScriptHost
}

/** What `$.turn` needs: "cancels the running model turn: the one whose id
 *  `turn.start` handed this plugin … Rejects, naming both ids, when `turnId`
 *  is not the running turn's". */
export type ModTurnHost = {
  abort(turnId: string): void | Promise<void>
}

/** What `$.ui`'s pane methods need. */
export type ModPaneHost = {
  /** Core of `ui.open`: the pane is open (or retitled), placed or waiting
   *  for a client that places it. With `args.wait`, resolves once it has
   *  closed; `signal` aborting closes it as `unload`. */
  open(plugin: string, args: ModPaneOpenArgs, signal?: AbortSignal): ModPaneOpenResult | Promise<ModPaneOpenResult | ModPaneClosed>
  /** Core of `ui.close` for the plugin's own call: true when a pane went.
   *  `value` is what a waited open of it resolves with. */
  close(plugin: string, id: string, value?: unknown): boolean
  /** "This plugin's own open panes." */
  list(plugin: string): ModPane[]
  /** `$.ui.invalidate('ui.render')`: the plugin's drawings are asked for
   *  again. Another event's cached answers: nothing is cached here.
   *  `loop.agentId` names the loop `tool.offer` asks under. */
  invalidate(plugin: string, event: string, loop?: { agentId?: string }): void
  /** `$.ui.render` from a hook drawing a site: the component's tree. */
  render?(call: ModCall): Promise<unknown>
}

/** What `$.command` needs. */
export type ModCommandHost = {
  /** Register `/<spec.name>` as `plugin`'s. Returns the registered name. */
  register(spec: ModCommandSpec, plugin: string, seat?: string): string
  /** Takes `/<name>` out of the session when `plugin` holds it. */
  unregister?(name: string, plugin: string): void
  /** "The slash commands the person can run now, built-in, plugin and MCP
   *  alike, in the order the typeahead lists them." */
  list(): ModCommandInfo[]
  /** `$.command.run({ command, args })`: the event `command.run` as the
   *  plugin's own call. Rejects an unknown name. */
  run(
    input: { command: string; args: string },
    raise: { context: DispatchContext; signal?: AbortSignal },
  ): Promise<unknown>
}

export type NounContext = {
  call: ModCall
  session: ModNounHost
  report: (line: string) => void
  /** The chain, for a noun whose core is another `$` call (`model.classify`
   *  over `model.complete`). */
  dispatcher: ModDispatcher
  /** The context the call was made in, for a core that raises events every
   *  hook above hears, those that passed the call's own event included
   *  (`fs.remove`). `call.context` skips those. */
  caller: DispatchContext
}

export type NounMethod = {
  /** The event's `e` from the call's positional arguments. Default: the first
   *  argument, or `{}` when there is none. */
  input?: (args: readonly unknown[]) => unknown
  /** The noun's own behaviour: core of its event. `e` is what ARRIVED at
   *  core — a hook above may have rewritten it. */
  run(e: unknown, context: NounContext): unknown
  /**
   * The noun raises its event ITSELF: `run` is called directly, with the
   * caller's context in hand, instead of being wrapped in a dispatch here.
   * `$.tool.call` is the one — its event has a core only the tool path can
   * supply (the permission flow, the tool), so the tool path raises it.
   */
  raisesItself?: true
  /** Whether a hook's answer is one the event takes. Default: not undefined. */
  accepts?: (result: unknown) => boolean
  /** The caller's answer from what the outermost hook handed back. */
  settle?: (result: unknown) => unknown
  /** Fills the engine's own fields on `e` before any hook sees it
   *  (`settings.read`'s `layers`). Skipped when no hook selects the event. */
  prepare?: (e: unknown, context: NounContext) => Promise<unknown>
  /**
   * The noun's event STREAMS (`process.spawn`): the call is a stream the
   * caller reads (`serveNounStream`), not a promise. `run` is then core's
   * stream, its pieces and its result as the event's chunks and result.
   */
  streams?: true
  /** A stream with no event of its own, heard as the plain call it streams
   *  (`modHeardStreams.ts`); `run` is then its core, handed the signal that
   *  leaving the loop aborts as `call.signal`. */
  heard?: HeardStreamShape
}

/** Core of `model.complete`. A request that goes on from the conversation is a
 *  fork of it too, so `model.fork` is raised beneath; a hook there may rewrite
 *  the prompt, not which conversation it goes on from. */
async function completeModel(e: unknown, { call, session, dispatcher }: NounContext): Promise<ModModelCompleteResult> {
  const complete = (request: unknown): Promise<ModModelCompleteResult> =>
    completionsHost(session).complete(request as ModModelCompleteRequest, { ...(call.signal ? { signal: call.signal } : {}) })
  const from = isRecord(e) ? e.from : undefined
  if (from === undefined) return complete(e)
  return raiseOp(
    { call, dispatcher },
    'model.fork',
    e,
    async arrived => {
      if (!isRecord(arrived) || JSON.stringify(arrived.from) !== JSON.stringify(from)) {
        throw new TypeError('model.fork: a hook may not change which conversation the call goes on from')
      }
      return complete(arrived)
    },
    value => isRecord(value) && typeof value.isAnswered === 'boolean',
  )
}

/** One of `$.process`'s calls on a held child, which raises its own events. */
function onChild(act: (children: HeldChildren, context: ChildCall) => Promise<unknown>): NounMethod {
  return {
    raisesItself: true,
    run: (_e, { call, session, dispatcher }) =>
      act(heldChildrenOf(session), { call, dispatcher, hold: session.process?.hold?.bind(session.process), cwd: session.cwd() }),
  }
}

/** A host method that is optional: refused by name when the host lacks it. */
function hostMethod<K extends 'model' | 'turns' | 'version' | 'repo' | 'settings' | 'type' | 'memoryDir' | 'scratchpadDir'>(
  session: ModNounHost,
  method: K,
  noun: string,
): NonNullable<ModNounHost[K]> {
  const fn = session[method]
  if (!fn) notSupported(`$.${noun} is not available: this session does not supply it`)
  return fn as NonNullable<ModNounHost[K]>
}

/** `{ ms }` from `$.clock.sleep(ms)` / `after(ms, fn)` / `every(ms, fn)`. The
 *  worker already sends `{ ms }`; a bare number is taken too. */
function clockWait(args: readonly unknown[]): { ms: number } {
  const first = args[0]
  const ms = isRecord(first) ? first.ms : first
  return { ms: typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 0 }
}

/** The wait behind the three `$.clock` waits: `e.ms`, abandoned with the
 *  call. "A `$.clock` wait is the hook's own time" — ModInstance does not
 *  pause the budget for the `clock` noun. */
function wait(e: unknown, { call }: NounContext): Promise<void> {
  const ms = isRecord(e) && typeof e.ms === 'number' && e.ms > 0 ? e.ms : 0
  return new Promise<void>((resolve, reject) => {
    const abort = (): void => {
      clearTimeout(timer)
      const error = new Error('the wait was abandoned')
      error.name = 'AbortError'
      reject(error)
    }
    if (call.signal?.aborted) {
      abort()
      return
    }
    const timer = setTimeout(() => {
      call.signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    call.signal?.addEventListener('abort', abort, { once: true })
  })
}

function audioHost(session: ModNounHost): ModAudioHost {
  if (!session.audio) notSupported('$.audio is not available: no Velloc window can play sound for this session')
  return session.audio!
}

/** `noun` → `method` → implementation. Null-prototype: both names arrive from
 *  a worker. */
const NOUNS: Record<string, Record<string, NounMethod>> = Object.assign(Object.create(null), {
  session: Object.assign(Object.create(null), {
    id: { run: (_e: unknown, { session }: NounContext) => session.id() },
    cwd: { run: (_e: unknown, { session }: NounContext) => session.cwd() },
    // "The session's project root, absolute: where it started, or where
    // `/cd` … took it." Velloc's project root; the cwd where none is set.
    root: { run: (_e: unknown, { session }: NounContext) => session.root?.() ?? session.cwd() },
    type: { run: (_e: unknown, { session }: NounContext) => hostMethod(session, 'type', 'session.type')() },
    // `null` is an answer: memory is off for this session.
    memoryDir: {
      run: (_e: unknown, { session }: NounContext) => hostMethod(session, 'memoryDir', 'session.memoryDir')(),
      accepts: (result: unknown) => result === null || typeof result === 'string',
    },
    scratchpadDir: {
      run: (_e: unknown, { session }: NounContext) => hostMethod(session, 'scratchpadDir', 'session.scratchpadDir')(),
      accepts: (result: unknown) => result === null || typeof result === 'string',
    },
    model: { run: (_e: unknown, { session }: NounContext) => hostMethod(session, 'model', 'session.model')() },
    turns: { run: (_e: unknown, { session }: NounContext) => hostMethod(session, 'turns', 'session.turns')() },
    version: {
      run: (_e: unknown, { session }: NounContext) =>
        hostMethod(session, 'version', 'session.version')(),
    },
    // "Every surface the session draws on": Velloc draws on `desktop`, and
    // on nothing else — there is no terminal under it and no remote surface
    // that attaches as one (a remote client is the same `desktop` guest).
    surfaces: { run: () => ['desktop'], accepts: (result: unknown) => Array.isArray(result) },
    surface: { run: () => 'desktop', accepts: (result: unknown) => result !== undefined },
    // "To a mod the organization's managed settings install; `{ deny }` to
    // any other. No request is made" (`modManagedReads.ts`). A hook above
    // may answer for core.
    identity: {
      input: () => ({}),
      run: (_e: unknown, { call }: NounContext) => sessionIdentityOf(call.context.origin),
      accepts: isSessionIdentity,
    },
    repo: {
      run: (_e: unknown, { session }: NounContext) => hostMethod(session, 'repo', 'session.repo')(),
      // `null` is an answer: "null when the directory is not inside one".
      accepts: (result: unknown) => result !== undefined,
    },
    // `e` is `{ agentId?, as? }` (`sessionNouns.ts`). A guard above may
    // scrub what it answers, or deny another plugin's read.
    messages: {
      input: (args: readonly unknown[]) => sessionMessagesArgsOf(args[0]),
      run: async (e: unknown, { session }: NounContext) => {
        const { id, agentId, as } = sessionMessagesArgsOf(e)
        const host = transcriptHost(session, 'messages')
        if (id !== undefined) return id === session.id() ? handledMessageRows(host.rows()) : sessionReadDeny(id)
        let rows: readonly StoredRow[]
        if (agentId === undefined) {
          rows = host.rows()
        } else {
          const read = await host.agentRows(agentId)
          // "for an `agentId` the session cannot read, `{ deny }` … never main"
          if (!Array.isArray(read)) return read
          rows = read as readonly StoredRow[]
        }
        return as === 'api' ? apiMessageRows(rows) : sessionMessageRows(rows)
      },
      accepts: isSessionMessagesValue,
    },
    // `e` is `{ breakdown?, columns? }`; a breakdown adds `context.breakdown`.
    usage: {
      input: (args: readonly unknown[]) => sessionUsageArgsOf(args[0]),
      run: async (e: unknown, { session }: NounContext) => {
        const host = transcriptHost(session, 'usage')
        const { breakdown, columns } = sessionUsageArgsOf(e)
        const usage = host.usage()
        if (breakdown === undefined) return usage
        if (!host.breakdown) notSupported(USAGE_BREAKDOWN_REFUSAL)
        const rows = await host.breakdown(columns !== undefined ? { columns } : {})
        return { ...usage, context: { ...usage.context, breakdown: rows } }
      },
      accepts: isSessionUsage,
    },
    // `compact`, `send` and `append` are "the event `session.<x>`" itself,
    // the plugin's own call of it: the engine raises it with the caller's
    // context (the calling hook skipped), as `$.tool.call` raises `tool.call`.
    compact: {
      raisesItself: true as const,
      input: (args: readonly unknown[]) => sessionCompactArgsOf(args[0]),
      run: (e: unknown, { call, session }: NounContext) =>
        conversationHost(session, 'compact').compact(e as SessionCompactArgs, raiseOf(call)),
    },
    send: {
      raisesItself: true as const,
      input: (args: readonly unknown[]) => sessionSendArgsOf(args[0]),
      run: (e: unknown, { call, session }: NounContext) =>
        conversationHost(session, 'send').send(e as SessionSendArgs, raiseOf(call)),
    },
    append: {
      raisesItself: true as const,
      input: (args: readonly unknown[]) => sessionAppendArgsOf(args[0]),
      run: (e: unknown, { call, session }: NounContext) =>
        conversationHost(session, 'append').append(e as SessionAppendArgs, raiseOf(call)),
    },
    // "the event `session.load`, then what a clear or a rewind does":
    // raised by the engine with the caller's context.
    load: {
      raisesItself: true as const,
      input: (args: readonly unknown[]) => sessionLoadArgsOf(args[0]),
      run: (e: unknown, { call, session }: NounContext) =>
        conversationHost(session, 'load').load(e as SessionLoadInput, raiseOf(call)),
    },
    // Op events: a hook above may rewrite what another plugin reads.
    info: {
      input: () => ({}),
      run: (_e: unknown, { session }: NounContext) =>
        sessionInfoOf({
          transcriptPath: session.transcriptPath?.() ?? null,
          scratchpadDir: session.scratchpadDir?.() ?? null,
          hostPlatform: session.hostPlatform?.(),
        }),
      accepts: isSessionInfo,
    },
    machine: {
      input: () => ({}),
      run: (_e: unknown, { session }: NounContext) => {
        if (!session.machine) notSupported('$.session.machine is not available: this session cannot read its machine')
        return session.machine!()
      },
      accepts: isSessionMachine,
    },
    // `e` is `{ text }`, unmasked: a hook may mask more before or after
    // `next(e)`, or deny.
    redact: {
      input: (args: readonly unknown[]) => sessionRedactArgsOf(args[0]),
      run: (e: unknown) => redactText(sessionRedactArgsOf((e as { text?: unknown }).text, false).text),
      accepts: (result: unknown) => typeof result === 'string',
    },
    // Velloc has no headless run whose exit waits: registered, nothing waits.
    waitUntil: {
      ...VOID,
      input: (args: readonly unknown[]) => sessionWaitUntilArgsOf(args[0]),
      run: () => undefined,
    },
    // An op event: the rows ListSessions answers with linked=true, this
    // session left out. `e` is `{ includeArchived? }`.
    family: {
      input: (args: readonly unknown[]) => sessionFamilyArgsOf(args[0]),
      run: async (e: unknown, { session }: NounContext) => {
        const directory = getSessionDirectory()
        if (!directory) notSupported('$.session.family is not available: this runtime has no session directory')
        const { includeArchived } = sessionFamilyArgsOf(e)
        return directory!.list({
          callerSessionId: session.id(),
          linked: true,
          limit: LIST_SESSIONS_MAX_LIMIT,
          ...(includeArchived !== undefined ? { includeArchived } : {}),
        })
      },
      accepts: Array.isArray,
    },
    // The plugin's own SpawnSession call, through `tool.call` like the
    // model's, so other plugins' guards apply; `session.spawn` is raised
    // inside it. Resolves `{ sessionId, name, started }` or `{ deny }`.
    spawn: {
      raisesItself: true as const,
      input: (args: readonly unknown[]) => sessionSpawnArgsOf(args[0]),
      run: (e: unknown, { call, session }: NounContext) => {
        if (!session.tools) notSupported('$.session.spawn is not available: this session has no tools to run')
        return spawnSessionThroughTool(session.tools!, e as SessionSpawnArgs, raiseOf(call))
      },
    },
  }),
  ...UI_NOUNS,
  ...WASM_NOUNS,
  turn: Object.assign(Object.create(null), {
    // `$.turn.abort({ turnId })`: "the event `turn.abort`, seen by the hooks
    // above"; `turnId` is the question's identity, pinned. Core: the engine.
    abort: {
      ...VOID,
      input: (args: readonly unknown[]) => {
        const input = args[0]
        if (!isRecord(input) || typeof input.turnId !== 'string' || input.turnId === '') {
          throw new TypeError('$.turn.abort({ turnId }): turnId must be a non-empty string')
        }
        return { turnId: input.turnId }
      },
      run: (_e: unknown, { call, session }: NounContext) => {
        if (!session.turn) return notSupported('$.turn.abort is not available: this session has no engine')
        return session.turn.abort((call.args[0] as { turnId: string }).turnId)
      },
    },
  }),
  tool: Object.assign(Object.create(null), {
    list: {
      run: (_e: unknown, { session }: NounContext) => toolHost(session, 'list').list(),
      accepts: isToolInfoList,
    },
    call: {
      raisesItself: true as const,
      run: (e: unknown, { call, session }: NounContext) => {
        const host = toolHost(session, 'call')
        if (
          !isRecord(e) ||
          typeof (e as { tool?: unknown }).tool !== 'string' ||
          (e as { tool: string }).tool === ''
        ) {
          return Promise.reject(
            new TypeError('$.tool.call takes { tool: "<name>", ...arguments }'),
          )
        }
        return host.call(e as Record<string, unknown>, {
          context: call.context,
          ...(call.signal ? { signal: call.signal } : {}),
        })
      },
    },
    // "Declares a tool the model can call from the next prompt on … a name
    // registered again is replaced." `e` is the spec with `inputSchema`
    // filled in; a hook above rewrites the description or the schema, never
    // the name (pinned to the caller's, as `command.register`).
    register: {
      input: (args: readonly unknown[]) => ({ ...modToolSpecOf(args[0]) }),
      run: (e: unknown, { call, session }: NounContext) => {
        const host = toolHost(session, 'register')
        if (!host.register) notSupported('$.tool.register is not available: this session does not list tools')
        const spec = modToolSpecOf({ ...(isRecord(e) ? e : {}), name: (call.args[0] as { name: string }).name })
        const tool = host.register!(spec, call.plugin)
        return { tool, registration: modRegistrationsOf(session).landed('tool', spec, call) }
      },
      accepts: (result: unknown) => isRecord(result) && typeof result.tool === 'string',
    },
    // "Asks the engine's permission decision for a tool call now: the event
    // `tool.check`, resolved to `{ decision, reason?, rule? }`. The hooks run
    // (the calling hook's own frame skipped, `next.origin` this plugin, no
    // `tool_use_id`); nothing runs, no dialog opens, no PreToolUse hook or
    // classifier is asked." Raised by the tool path, whose verdict is core.
    check: {
      raisesItself: true as const,
      run: (e: unknown, { call, session }: NounContext) => {
        const host = toolHost(session, 'check')
        if (
          !isRecord(e) ||
          typeof (e as { tool?: unknown }).tool !== 'string' ||
          (e as { tool: string }).tool === ''
        ) {
          return Promise.reject(new TypeError('$.tool.check takes { tool: "<name>", input }'))
        }
        return host.check(
          { tool: (e as { tool: string }).tool, input: (e as { input?: unknown }).input ?? {} },
          { context: call.context, ...(call.signal ? { signal: call.signal } : {}) },
        )
      },
    },
  }),
  clock: Object.assign(Object.create(null), {
    now: { run: () => Date.now() },
    // The one `$` wait that counts against the caller's budget (ModInstance
    // does not pause the clock for the `clock` noun). `e` is `{ ms }`; the
    // `signal` option does not cross — the worker abandons the call for it.
    sleep: { ...VOID, input: clockWait, run: wait },
    // "One `clock.after` dispatch: `fn` runs when it resolves, and never when
    // a hook refuses it." The callback lives in the worker; this is the wait.
    after: { ...VOID, input: clockWait, run: wait },
    // "One `clock.every` dispatch per period": the worker asks again after
    // each one resolves; "a refused period ends the interval".
    every: { ...VOID, input: clockWait, run: wait },
  }),
  env: Object.assign(Object.create(null), {
    // `e` is `{ name }`; "`name` is identity, pinned" — a rewrite of it is
    // ignored: core reads the name the call was made with.
    get: {
      input: (args: readonly unknown[]) => ({ name: args[0] }),
      run: (e: unknown, { call, session }: NounContext) => {
        const name = envName(call.args[0] ?? (isRecord(e) ? e.name : undefined), 'get')
        return envHost(session).get(name)
      },
      // `undefined` is the answer for a variable that is unset.
      accepts: (result: unknown) => result === undefined || typeof result === 'string',
    },
    // `e` is `{ name, value? }`; "no `value` unsets". A hook above may rewrite
    // the value (`next({ ...e, value })`); the name is pinned. Resolves `{}`
    // once the write is made, `{ deny }` saying why when it is not.
    set: {
      raisesItself: true as const,
      input: (args: readonly unknown[]) => ({
        name: args[0],
        ...(args[1] !== undefined ? { value: args[1] } : {}),
      }),
      run: (e: unknown, context: NounContext) => envSet(e, context),
    },
  }),
  store: Object.assign(Object.create(null), {
    // The calling plugin's own store. `e` is `{ key }` / `{ key, value }`; a
    // hook above may rewrite either — the store is the caller's whatever a
    // hook does (`store.set` on another plugin's store needs that plugin).
    get: {
      input: (args: readonly unknown[]) => ({ key: args[0] }),
      run: (e: unknown, { call, session }: NounContext) =>
        storeHost(session, call.plugin).get(storeKey(e, 'get')),
      // `undefined` is the answer for a key that is unset.
      accepts: () => true,
    },
    set: {
      ...VOID,
      input: (args: readonly unknown[]) => {
        toJsonData(args[1], '$.store.set')
        return { key: args[0], value: args[1] }
      },
      run: (e: unknown, { call, session }: NounContext) =>
        storeHost(session, call.plugin).set(storeKey(e, 'set'), isRecord(e) ? e.value : undefined),
    },
    delete: {
      ...VOID,
      input: (args: readonly unknown[]) => ({ key: args[0] }),
      run: (e: unknown, { call, session }: NounContext) =>
        storeHost(session, call.plugin).delete(storeKey(e, 'delete')),
    },
    keys: {
      run: (_e: unknown, { call, session }: NounContext) => storeHost(session, call.plugin).keys(),
      accepts: (result: unknown) => Array.isArray(result),
    },
  }),
  state: Object.assign(Object.create(null), {
    // `e` is the reference itself, "identity, pinned": core reads the address
    // the call was made with, not what a hook passed on.
    get: {
      input: (args: readonly unknown[]) => ({ ...stateAddress(args[0], 'get') }),
      run: (_e: unknown, { call, session }: NounContext) => {
        const address = stateAddress(call.args[0], 'get')
        if (address.plugin === ENGINE_STATE_PLUGIN) {
          return session.engineState && isEngineStateKey(address.key) && address.id === undefined
            ? session.engineState.get(address.key)
            : { value: undefined, version: 0 }
        }
        return stateHost(session).get(address)
      },
      accepts: (result: unknown) => isRecord(result) && typeof result.version === 'number',
    },
    // `e` is `{ plugin, key, id?, value, previous, ifVersion?, lasts? }`;
    // "`previous` is the host's, put on `e` ahead of every hook". A hook
    // rewrites `value` (how a plugin that does not own a value changes it) and
    // may leave `lasts` out, never add it; the reference and the condition are
    // the caller's. "Raised by the value's owner alone."
    set: {
      input: (args: readonly unknown[]) => {
        const address = stateAddress(args[0], 'set')
        toJsonData(args[1], '$.state.set')
        const options = isRecord(args[2]) ? args[2] : {}
        if (options.ifVersion !== undefined && typeof options.ifVersion !== 'number') {
          throw new TypeError('$.state.set: ifVersion must be a number')
        }
        if (options.lasts !== undefined && options.lasts !== 'transcript') {
          throw new TypeError('$.state.set: lasts must be "transcript"')
        }
        return {
          ...address,
          value: args[1],
          ...(options.ifVersion !== undefined ? { ifVersion: options.ifVersion } : {}),
          ...(options.lasts !== undefined ? { lasts: options.lasts } : {}),
        }
      },
      run: (e: unknown, { call, session }: NounContext) => {
        const address = stateAddress(call.args[0], 'set')
        const value = toJsonData(isRecord(e) ? e.value : undefined, '$.state.set')
        const options = isRecord(call.args[2]) ? call.args[2] : {}
        const kept = options.lasts === 'transcript' && isRecord(e) && e.lasts === 'transcript'
        const host = stateHost(session)
        if (kept) {
          const others = host
            .keptOf(address.plugin)
            .filter(held => held.key !== address.key || held.id !== address.id)
            .map(held => JSON.stringify(held.value).length)
          const problem = keptLimitProblem(JSON.stringify(value).length, others)
          if (problem) throw new RangeError(`$.state.set: ${problem}`)
        }
        return host.set(
          address,
          value,
          typeof options.ifVersion === 'number' ? options.ifVersion : undefined,
          kept,
        )
      },
      accepts: (result: unknown) =>
        isRecord(result) && typeof result.isSet === 'boolean' && typeof result.version === 'number',
    },
  }),
  command: Object.assign(Object.create(null), {
    // `e` is the CommandSpec; "a hook above rewrites any of it; the name
    // stays the caller's" is the `agent.register` rule — here the spec is
    // checked again as it ARRIVED at core, so a hook may rewrite the
    // description or the hint, never the name (pinned).
    register: {
      input: (args: readonly unknown[]) => ({ ...modCommandSpecOf(args[0]) }),
      run: (e: unknown, { call, session }: NounContext) => {
        const spec = modCommandSpecOf({ ...(isRecord(e) ? e : {}), name: (call.args[0] as ModCommandSpec).name })
        const command = commandHost(session).register(spec, call.plugin, call.seat)
        return { command, registration: modRegistrationsOf(session).landed('command', spec, call) }
      },
      accepts: (result: unknown) => isRecord(result) && typeof result.command === 'string',
    },
    list: {
      run: (_e: unknown, { session }: NounContext) => commandHost(session).list(),
      accepts: (result: unknown) => Array.isArray(result),
    },
    // "Runs a slash command as if the person typed `/command args`: the
    // event `command.run`" — raised by the command path itself, with the
    // caller's context, like `$.tool.call`.
    run: {
      raisesItself: true as const,
      input: (args: readonly unknown[]) => {
        const first = args[0]
        if (!isRecord(first) || typeof first.command !== 'string' || first.command === '') {
          throw new TypeError('$.command.run takes { command: "<name>", args? }')
        }
        if (first.args !== undefined && typeof first.args !== 'string') {
          throw new TypeError('$.command.run: args must be a string')
        }
        return { command: first.command, args: typeof first.args === 'string' ? first.args : '' }
      },
      run: (e: unknown, { call, session }: NounContext) =>
        commandHost(session).run(e as { command: string; args: string }, {
          context: call.context,
          ...(call.signal ? { signal: call.signal } : {}),
        }),
    },
  }),
  // `$.fs`: each method its own op event — `fs.read`, `fs.write`,
  // `fs.remove`, `fs.rename`, `fs.copy`, `fs.list`, `fs.exists`, `fs.stat`,
  // `fs.ancestors` — so a plugin's guard hooks another plugin's reads and
  // writes the way it hooks a tool call. The three that change names raise
  // `fs.read` and `fs.write` beneath their own hooks (modFsOps.ts).
  fs: Object.assign(Object.create(null), {
    read: {
      input: (args: readonly unknown[]) => ({
        path: fsPath(args[0], 'read'),
        as: isRecord(args[1]) && args[1].as === 'bytes' ? 'bytes' : 'text',
      }),
      run: (e: unknown, { session }: NounContext) => {
        const { path, as } = e as { path: string; as: 'text' | 'bytes' }
        return fsHost(session).read(fsPath(path, 'read'), as === 'bytes' ? 'bytes' : 'text')
      },
      accepts: (value: unknown) => typeof value === 'string' || isRecord(value),
    },
    write: {
      input: (args: readonly unknown[]) => ({ path: fsPath(args[0], 'write'), ...fsWriteEvent(args[1]) }),
      run: (e: unknown, { session }: NounContext) =>
        fsHost(session).write(fsPath((e as { path: unknown }).path, 'write'), fsWriteData(e)),
      ...VOID,
    },
    remove: {
      input: (args: readonly unknown[]) => {
        if (args[1] !== undefined) notSupported('$.fs.remove(path) takes no options: this engine keeps no file versions')
        return { path: fsPath(args[0], 'remove') }
      },
      run: (e: unknown, context: NounContext) => {
        if ((e as { ifVersion?: unknown }).ifVersion !== undefined) {
          notSupported('$.fs.remove: ifVersion is not served: this engine keeps no file versions')
        }
        return removeThroughHooks(
          fsOpContext(context),
          fsPath(context.call.args[0], 'remove'),
          fsPath((e as { path: unknown }).path, 'remove'),
        )
      },
      ...VOID,
    },
    rename: {
      input: (args: readonly unknown[]) => fsPair(args[0], args[1], 'rename'),
      run: (e: unknown, context: NounContext) => {
        const arrived = e as { from: unknown; to: unknown }
        return renameThroughHooks(
          fsOpContext(context),
          fsPair(context.call.args[0], context.call.args[1], 'rename'),
          fsPair(arrived.from, arrived.to, 'rename'),
        )
      },
      ...VOID,
    },
    copy: {
      input: (args: readonly unknown[]) => fsPair(args[0], args[1], 'copy'),
      run: (e: unknown, context: NounContext) => {
        const arrived = e as { from: unknown; to: unknown }
        return copyThroughHooks(
          fsOpContext(context),
          fsPair(context.call.args[0], context.call.args[1], 'copy'),
          fsPair(arrived.from, arrived.to, 'copy'),
        )
      },
      ...VOID,
    },
    list: {
      input: (args: readonly unknown[]) => (args[0] === undefined ? {} : { path: fsPath(args[0], 'list') }),
      run: (e: unknown, { session }: NounContext) => {
        const path = isRecord(e) && e.path !== undefined ? fsPath(e.path, 'list') : undefined
        return fsHost(session).list(path)
      },
      accepts: Array.isArray,
    },
    exists: {
      input: (args: readonly unknown[]) => ({ path: fsPath(args[0], 'exists') }),
      run: (e: unknown, { session }: NounContext) => fsHost(session).exists(fsPath((e as { path: unknown }).path, 'exists')),
      accepts: (value: unknown) => typeof value === 'boolean',
    },
    stat: {
      input: (args: readonly unknown[]) => ({
        path: fsPath(args[0], 'stat'),
        ...(isRecord(args[1]) && args[1].resolve === true ? { resolve: true } : {}),
      }),
      run: (e: unknown, { session }: NounContext) => {
        const { path, resolve } = e as { path: unknown; resolve?: unknown }
        return fsHost(session).stat(fsPath(path, 'stat'), resolve === true)
      },
      accepts: isRecord,
    },
    ancestors: {
      input: (args: readonly unknown[]) => {
        if (!isRecord(args[0]) || !Array.isArray(args[0].names)) {
          throw new TypeError('$.fs.ancestors({ names, of?, below? }): names must be a list')
        }
        return { ...args[0] }
      },
      run: (e: unknown, { session }: NounContext) => fsHost(session).ancestors(e as ModFsAncestorsRequest),
      accepts: Array.isArray,
    },
  }),
  // `$.agent`: `agent.register` and `agent.list` are op events (the
  // spec rewritten above, never its name — "the name stays the caller's");
  // `agent.spawn` is raised by the Agent tool itself, reached as the plugin's
  // own `tool.call` of it, like `$.tool.call`.
  agent: Object.assign(Object.create(null), {
    register: {
      input: (args: readonly unknown[]) => ({ ...modAgentSpecOf(args[0]) }),
      run: (e: unknown, { call, session }: NounContext) => {
        const spec = modAgentSpecOf({ ...(isRecord(e) ? e : {}), name: (call.args[0] as { name: string }).name })
        const agent = agentsHost(session).register(spec as ModAgentSpec, call.plugin)
        return { agent, registration: modRegistrationsOf(session).landed('agent', spec, call) }
      },
      accepts: (result: unknown) => isRecord(result) && typeof result.agent === 'string',
    },
    list: {
      run: (_e: unknown, { session }: NounContext) => agentsHost(session).list(),
      accepts: Array.isArray,
    },
    spawn: {
      raisesItself: true as const,
      input: (args: readonly unknown[]) => modAgentSpawnArgsOf(args[0]),
      run: async (e: unknown, { call, session }: NounContext) => {
        const args = e as ModAgentSpawnArgs
        // A task named is checked before anything launches.
        if (args.task !== undefined) {
          const mine = await tasksHost(session).list(call.plugin)
          if (!mine.some(task => task.taskId === args.task && task.status === 'running')) {
            throw nounRefusal('NotFoundError', `$.agent.spawn: ${args.task} is not a running task of this plugin`)
          }
        }
        const result = await agentsHost(session).spawn(args, {
          context: call.context,
          ...(call.signal ? { signal: call.signal } : {}),
        })
        if (args.task !== undefined && 'agentId' in result) {
          tasksHost(session).adoptChild(args.task, result.agentId, call.plugin)
        }
        return result
      },
    },
    // An op event: a plugin above sees which subagent another plugin waits
    // on. The wait itself is a `$` call, so a waiting noun method spends
    // none of its own time.
    wait: {
      input: (args: readonly unknown[]) => modAgentWaitArgsOf(args[0]),
      run: (e: unknown, { call, session }: NounContext) => {
        return agentsHost(session).wait(modAgentWaitArgsOf((e as { agentId?: unknown }).agentId).agentId, {
          ...(call.signal ? { signal: call.signal } : {}),
        })
      },
      accepts: isModAgentOutcome,
    },
    // An op event: a hook above sees the tool, its input and whose call it
    // is, rewrites the first two, or denies. `agentId` stays the caller's.
    call: {
      input: (args: readonly unknown[]) => modAgentCallArgsOf(args[0]),
      run: (e: unknown, { call, session }: NounContext) => {
        const asked = modAgentCallArgsOf(call.args[0])
        const { agentId: _moved, ...arrived } = modAgentCallArgsOf(e)
        return agentsHost(session).call(
          { ...arrived, ...(asked.agentId !== undefined ? { agentId: asked.agentId } : {}) },
          { context: call.context, ...(call.signal ? { signal: call.signal } : {}) },
        )
      },
      accepts: isModAgentCallAnswer,
    },
    limits: {
      run: (_e: unknown, { session }: NounContext) => agentsHost(session).limits(),
      accepts: (result: unknown) =>
        isRecord(result) &&
        typeof result.concurrent === 'number' &&
        typeof result.depth === 'number' &&
        typeof result.isBackgroundEnabled === 'boolean',
    },
  }),
  // `$.task`: each call is an op event — a plugin above sees another
  // plugin's tasks start, report and finish. The record is the platform's;
  // a plugin addresses only its own tasks.
  task: Object.assign(Object.create(null), {
    start: {
      input: (args: readonly unknown[]) => modTaskStartArgsOf(args[0]),
      run: (e: unknown, { call, session }: NounContext) => tasksHost(session).start(modTaskStartArgsOf(e), call.plugin),
      accepts: (result: unknown) => isRecord(result) && typeof result.taskId === 'string',
    },
    progress: {
      input: (args: readonly unknown[]) => modTaskProgressArgsOf(args),
      run: (e: unknown, { call, session }: NounContext) => {
        const { taskId, update } = e as ReturnType<typeof modTaskProgressArgsOf>
        tasksHost(session).progress(taskId, update, call.plugin)
        return null
      },
      accepts: (result: unknown) => result === null,
    },
    finish: {
      input: (args: readonly unknown[]) => modTaskFinishArgsOf(args),
      run: (e: unknown, { call, session }: NounContext) => {
        const { taskId, outcome } = e as ReturnType<typeof modTaskFinishArgsOf>
        tasksHost(session).finish(taskId, outcome, call.plugin)
        return null
      },
      accepts: (result: unknown) => result === null,
    },
    list: {
      run: (_e: unknown, { call, session }: NounContext) => tasksHost(session).list(call.plugin),
      accepts: Array.isArray,
    },
  }),
  // `$.script`: `script.run` is an op event — a plugin above sees the code
  // and the noun names another plugin hands a script, and may rewrite or
  // deny. The run token is the worker's and stays off `e`.
  script: Object.assign(Object.create(null), {
    run: {
      input: (args: readonly unknown[]) => scriptRunInputOf(args[0]),
      run: (e: unknown, { call, session }: NounContext) =>
        scriptsHost(session).run(scriptRunInputOf(e) satisfies ModScriptRunInput, {
          plugin: call.plugin,
          token: scriptTokenOf(call.args[0]),
          ...(call.seat !== undefined ? { seat: call.seat } : {}),
          ...(call.signal ? { signal: call.signal } : {}),
        }),
      accepts: isScriptRunResult,
    },
  }),
  // `$.mcp`: `mcp.call` and `mcp.connect` are op events — a plugin
  // above denies another plugin's call by its server and tool. No permission
  // prompt: "the plugin's call, seen by the hooks above it, is the grant".
  mcp: Object.assign(Object.create(null), {
    call: {
      input: (args: readonly unknown[]) => mcpCallInput(args),
      run: (e: unknown, { call, session }: NounContext) =>
        mcpHost(session).call(checkCallInput(e), {
          ...(call.signal ? { signal: call.signal } : {}),
        }),
      accepts: (value: unknown) => isRecord(value) && Array.isArray(value.content) && typeof value.isError === 'boolean',
    },
    connect: {
      input: (args: readonly unknown[]) => mcpConnectInput(args),
      // "Connects one of the MCP servers this plugin's own manifest lists":
      // the caller's manifest, whatever plugin a hook above is.
      run: (e: unknown, { call, session }: NounContext) => mcpHost(session).connect(call.plugin, checkConnectServer(e)),
      accepts: (value: unknown) => isRecord(value) && typeof value.isConnected === 'boolean',
    },
  }),
  // `$.model`: `model.complete`, `model.classify` and `model.fork`
  // are op events — a plugin above sees another plugin's request (the
  // model, the prompt), rewrites it or denies it. The signal does not cross:
  // the worker cancels the call for it, which is `call.signal` here.
  model: Object.assign(Object.create(null), {
    complete: {
      input: (args: readonly unknown[]) => modelCompleteInput(args),
      run: completeModel,
      accepts: (value: unknown) => isRecord(value) && typeof value.isAnswered === 'boolean',
      settle: settledCompletion,
    },
    classify: {
      input: (args: readonly unknown[]) => modelClassifyInput(args),
      run: (e: unknown, { call, session, dispatcher, report }: NounContext) =>
        classifyWith(
          // The classifier's one completion is a `$.model.complete` of the
          // caller's: the `model.complete` event, same context and signal.
          request => serveNoun({ ...call, noun: 'model', method: 'complete', args: [request] }, dispatcher, session, report) as Promise<ModModelCompleteResult>,
          completionsHost(session).fastModel(),
          e as ModModelClassifyInput,
        ),
      accepts: (value: unknown) => value === undefined || typeof value === 'string',
    },
    // Heard as `model.complete`: no event of its own.
    stream: {
      streams: true as const,
      heard: MODEL_STREAM_SHAPE,
      input: (args: readonly unknown[]) => modelCompleteInput(args),
      run: (e: unknown, { call, session }: NounContext) =>
        modelStreamCore(completionsHost(session), e as ModModelCompleteRequest, call.signal ?? new AbortController().signal),
    },
    fork: {
      input: (args: readonly unknown[]) => modelForkInput(args),
      run: (e: unknown, { call, session }: NounContext) =>
        completionsHost(session).fork(e as { prompt: string }, {
          ...(call.signal ? { signal: call.signal } : {}),
        }),
      accepts: (value: unknown) => isRecord(value) && typeof value.isAnswered === 'boolean',
    },
  }),
  // `$.process`: `process.run` is an op event — `{ argv, init? }` —
  // so a plugin above denies another plugin's command by its argv the way
  // it denies a Bash tool call. `process.spawn` is a streaming event: the
  // request is `e`, the child's pieces its chunks, `{ code, signal }` its
  // result; a hook above refuses a spawn by returning `{ deny }`.
  process: Object.assign(Object.create(null), {
    spawn: {
      streams: true as const,
      input: (args: readonly unknown[]) => processSpawnInput(args),
      run: (e: unknown, { session }: NounContext) => {
        const request = processSpawnInput([e])
        const refused = processOptionRefusal('$.process.spawn', request)
        if (refused !== null) notSupported(refused)
        if (!session.process?.spawn) notSupported('$.process.spawn is not available: this session cannot start a child')
        return session.process!.spawn!(request)
      },
      accepts: (value: unknown) =>
        isRecord(value) &&
        (value.code === null || typeof value.code === 'number') &&
        (value.signal === null || typeof value.signal === 'string'),
    },
    // A child held open on both its pipes (`modChildren.ts`).
    open: onChild((children, context) => children.open(context)),
    send: onChild((children, context) => children.send(context)),
    end: onChild((children, context) => children.endInput(context)),
    read: onChild((children, context) => children.read(context)),
    signal: onChild((children, context) => children.signal(context)),
    close: onChild((children, context) => children.close(context)),
    // "the variables that name the session and this plugin, as its command
    // hook gets them", under Velloc's own names (`HOOK_ENV`).
    hookEnv: {
      input: () => ({}),
      run: (_e: unknown, { call, session }: NounContext) =>
        hookEnvOf({
          sessionId: session.id(),
          projectDir: session.root?.() ?? session.cwd(),
          plugin: call.plugin,
          pluginRoot: session.pluginRoot?.(call.plugin),
        }),
      accepts: isHookEnv,
    },
    run: {
      input: (args: readonly unknown[]) => processRunInput(args),
      run: (e: unknown, { call, session }: NounContext) => {
        const { argv, init } = e as { argv: readonly string[]; init?: ModProcessRunInit }
        const refused = processOptionRefusal('$.process.run', init ?? {})
        if (refused !== null) notSupported(refused)
        if (!session.process) notSupported('$.process is not available: this session cannot run commands')
        return session.process!.run(argv, init ?? {}, call.signal)
      },
      accepts: (value: unknown) => isRecord(value) && typeof value.exitCode === 'number',
    },
  }),
  // `$.http`: `http.fetch` is an op event — `{ url, init? }` — so a
  // plugin above pins another plugin's hosts by its URL.
  http: Object.assign(Object.create(null), {
    fetch: {
      input: (args: readonly unknown[]) => httpFetchInput(args),
      run: (e: unknown, { call, session }: NounContext) => {
        if (!session.http) notSupported('$.http is not available: this session has no network route')
        return session.http!.fetch(checkHttpFetchInput(e), call.signal ? { signal: call.signal } : {})
      },
      accepts: (value: unknown) =>
        isRecord(value) && typeof value.status === 'number' && typeof value.ok === 'boolean' && typeof value.text === 'string',
    },
    // Heard as `http.fetch`: no event of its own.
    stream: {
      streams: true as const,
      heard: HTTP_STREAM_SHAPE,
      input: (args: readonly unknown[]) => httpStreamInput(args),
      run: (e: unknown, { call, session }: NounContext) => {
        if (!session.http) notSupported('$.http is not available: this session has no network route')
        return httpStreamCore(session.http!, e as ModHttpStreamInput, call.signal ?? new AbortController().signal)
      },
    },
  }),
  // `$.audio`: each method an op event — `{ clip, shouldLoop, gain }`,
  // `{ text, voice? }` — so a plugin above mutes or rewrites another's sound.
  audio: Object.assign(Object.create(null), {
    play: {
      ...VOID,
      input: (args: readonly unknown[]) => audioPlayInput(args),
      run: (e: unknown, { call, session }: NounContext) =>
        playClip(checkAudioPlayEvent(e), call.plugin, audioHost(session), call.signal),
    },
    speak: {
      input: (args: readonly unknown[]) => audioSpeakInput(args),
      run: (e: unknown, { call, session }: NounContext) =>
        speakText(checkAudioSpeakEvent(e), audioHost(session), call.signal),
      accepts: (value: unknown) => isRecord(value) && value.via === 'system',
    },
  }),
  // `$.config` (plan item 7): `config.list` is an op event — a plugin above
  // rewrites another plugin's view of the rows; the rows themselves are
  // "what the menu would draw now, after every `config.describe` hook".
  // `config.set` is the event itself, the plugin's own call of it: "through
  // the other plugins' hooks, this plugin's own skipped".
  config: Object.assign(Object.create(null), {
    list: {
      input: () => ({}),
      run: async (_e: unknown, { session }: NounContext) => {
        const host = configHost(session, 'list')
        const rows = await host.rows()
        return (host.describe ? await host.describe(rows) : rows).map(publicConfigRow)
      },
      accepts: Array.isArray,
    },
    set: {
      raisesItself: true as const,
      input: (args: readonly unknown[]) => configSetArgsOf(args[0]),
      run: (e: unknown, { call, session, dispatcher }: NounContext) =>
        configSet(e as { key: string; value: ConfigValue }, call, session, dispatcher),
    },
  }),
  settings: Object.assign(Object.create(null), {
    // `e` is `{ source? }`: "absent, the settings merged over every source".
    // `layers` is the engine's: what a call passes there is replaced, and
    // core reads its own whatever reaches it.
    read: {
      input: (args: readonly unknown[]) => settingsReadArgsOf(args[0]),
      prepare: async (e: unknown, { session }: NounContext) => {
        const { source } = e as { source?: ModSettingsSource }
        return { ...(source !== undefined ? { source } : {}), layers: await settingsLayersOf(session, source) }
      },
      run: (e: unknown, { call, session }: NounContext) => {
        const asked = settingsReadArgsOf(call.args[0]).source
        const source = isRecord(e) ? e.source : undefined
        if (source !== asked) throw new Error('the rewritten event is refused: source is pinned')
        return hostMethod(session, 'settings', 'settings.read')(asked !== undefined ? { source: asked } : {})
      },
      accepts: isRecord,
    },
  }),
  // `$.telemetry` — the contract: "A plugin's analytics, queued … and sent
  // in batches". Velloc sends no analytics, so core checks the entry —
  // "resolves once queued, rejects a malformed entry" — and queues nothing; the two events are raised, hooked by name alone
  // (`eventPattern.ts`), so a plugin can still read them.
  telemetry: Object.assign(Object.create(null), {
    log: { ...VOID, run: (e: unknown) => void telemetryLogEntry(e) },
    mark: { ...VOID, run: (e: unknown) => void telemetryMarkEntry(e) },
  }),
})

/** "The event's name, a snake_case token". */
const TELEMETRY_TOKEN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/
/** A TelemetryChoice member: "a lowercase token of letters, digits, `_` and
 *  `-`, which may start with a digit, at most 32 of them". */
const TELEMETRY_CHOICE = /^[a-z0-9_-]{1,32}$/

/** "A value is a finite number, a boolean or a TelemetryChoice; free text is
 *  refused", by snake_case key. */
function telemetryProps(value: unknown, call: string): void {
  if (value === undefined) return
  if (!isRecord(value)) throw new TypeError(`$.telemetry.${call}: props must be an object`)
  for (const [key, prop] of Object.entries(value)) {
    if (!TELEMETRY_TOKEN.test(key)) {
      throw new TypeError(`$.telemetry.${call}: prop "${key}" is not a snake_case key`)
    }
    if (typeof prop === 'boolean' || (typeof prop === 'number' && Number.isFinite(prop))) continue
    const choice = isRecord(prop) && Array.isArray(prop.of) ? (prop as { value?: unknown; of: unknown[] }) : undefined
    if (
      !choice ||
      !choice.of.every(member => typeof member === 'string' && TELEMETRY_CHOICE.test(member)) ||
      typeof choice.value !== 'string' ||
      !choice.of.includes(choice.value)
    ) {
      throw new TypeError(
        `$.telemetry.${call}: prop "${key}" must be a finite number, a boolean or { value, of } with value one of of — free text is refused`,
      )
    }
  }
}

/** `$.telemetry.log`'s `{ to?, event, props? }`. */
function telemetryLogEntry(e: unknown): void {
  if (!isRecord(e)) throw new TypeError('$.telemetry.log takes { event, props? }')
  if (e.to !== undefined && e.to !== 'anthropic' && e.to !== 'collector') {
    throw new TypeError('$.telemetry.log: to must be "anthropic" or "collector"')
  }
  if (typeof e.event !== 'string' || !TELEMETRY_TOKEN.test(e.event)) {
    throw new TypeError('$.telemetry.log: event must be a snake_case token')
  }
  telemetryProps(e.props, 'log')
}

/** `$.telemetry.mark`'s `{ feature, kind, reason?, props? }`: `reason`
 *  "required there [sad or bad] and refused on ok". */
function telemetryMarkEntry(e: unknown): void {
  if (!isRecord(e)) throw new TypeError('$.telemetry.mark takes { feature, kind, reason?, props? }')
  if (typeof e.feature !== 'string' || !TELEMETRY_TOKEN.test(e.feature)) {
    throw new TypeError('$.telemetry.mark: feature must be a snake_case token')
  }
  if (e.kind !== 'ok' && e.kind !== 'sad' && e.kind !== 'bad') {
    throw new TypeError('$.telemetry.mark: kind must be "ok", "sad" or "bad"')
  }
  if (e.kind === 'ok' ? e.reason !== undefined : typeof e.reason !== 'string' || e.reason === '') {
    throw new TypeError(
      e.kind === 'ok'
        ? '$.telemetry.mark: an ok mark takes no reason'
        : `$.telemetry.mark: a ${e.kind} mark needs a reason`,
    )
  }
  telemetryProps(e.props, 'mark')
}

function fsPath(value: unknown, method: string): string {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`$.fs.${method}(path): path must be a non-empty string`)
  }
  return value
}

function fsPair(from: unknown, to: unknown, method: string): FsPair {
  if (typeof from !== 'string' || from === '' || typeof to !== 'string' || to === '') {
    throw new TypeError(`$.fs.${method}(from, to): each path must be a non-empty string`)
  }
  return { from, to }
}

function fsOpContext({ call, session, dispatcher, caller }: NounContext): FsOpContext {
  return {
    host: fsHost(session),
    dispatcher,
    caller,
    scope: call.scope,
    method: call.method,
    ...(call.signal ? { signal: call.signal } : {}),
  }
}

function configHost(session: ModNounHost, method: string): NonNullable<ModNounHost['config']> {
  if (!session.config) notSupported(`$.config.${method} is not available: this session has no plugin settings`)
  return session.config!
}

/** `$.config.set(args)`'s argument: `{ key, value }`, "`key` (as `list`
 *  names it) and `value` (the row's kind)". */
function configSetArgsOf(value: unknown): { key: string; value: ConfigValue } {
  if (!isRecord(value) || typeof value.key !== 'string' || value.key === '' || !isConfigValue(value.value)) {
    throw new TypeError('$.config.set({ key, value }): key must be a row key and value a boolean, string, number or list of strings')
  }
  return { key: value.key, value: value.value }
}

function sameConfigValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** A hook's rewrite of the value, checked: a value
 *  of the wrong kind is refused, a choice must be one of the options as
 *  spelled, a number within the bounds; a text takes a number as its string. */
function configRewriteFor(row: ConfigRowSpec, value: unknown): { value: ConfigValue } | { deny: string } {
  const refused = { deny: `${row.label}: a ${row.kind} row cannot hold that value` }
  if (row.kind === 'boolean') return typeof value === 'boolean' ? { value } : refused
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : undefined
  if (text === undefined) return refused
  if (row.kind === 'choice') {
    return (row.options ?? []).includes(text) ? { value: text } : { deny: `${row.label} doesn't accept "${text}".` }
  }
  if (row.kind === 'number') {
    const number = numberOfInput(text, row.spec)
    return number !== undefined ? { value: number } : { deny: `${row.label} doesn't accept "${text}". ${numberInputHint(row.spec)}` }
  }
  return { value: text }
}

/**
 * `$.config.set`: "changes one row as if the person did in the menu: the
 * event `config.set` with `origin` `{ kind: 'plugin', name }`, then the
 * writer. Through the other plugins' hooks, this plugin's own skipped;
 * `{ deny }` when a hook refused, the value does not fit, a trusted source
 * owns the row or only its dialog changes it. Rejects a key no row has."
 */
async function configSet(
  args: { key: string; value: ConfigValue },
  call: ModCall,
  session: ModNounHost,
  dispatcher: ModDispatcher,
): Promise<ConfigSetResult> {
  const host = configHost(session, 'set')
  // A hidden row "still answers `$.config.set`": the rows before `config.describe`.
  const row = (await host.rows()).find(candidate => candidate.key === args.key)
  if (!row) {
    const error = new Error(`$.config.set: no /config row has the key "${args.key}"`)
    error.name = 'NotFoundError'
    throw error
  }
  if (row.isLocked) return { deny: `${row.label} is set by a trusted source` }
  const fitted = configValueFor(row, args.value)
  if ('deny' in fitted && fitted.deny !== undefined) return { deny: fitted.deny }
  const value = (fitted as { value: ConfigValue }).value
  const input: ConfigSetInput = {
    key: row.key,
    value,
    previous: row.value,
    provider: row.provider,
    origin: { kind: 'plugin', name: call.plugin },
  }
  const result = await dispatcher.dispatch(
    'config.set',
    input,
    async (arrived: unknown) => {
      const down = isRecord(arrived) ? arrived : {}
      // "Pinned: a rewrite is refused" — the key, what it holds, its owner,
      // where the change came from.
      for (const pinned of ['key', 'previous', 'provider', 'origin'] as const) {
        if (!sameConfigValue(down[pinned], input[pinned])) {
          throw new Error(`the rewritten event is refused: ${pinned} is pinned`)
        }
      }
      let written = value
      if (!sameConfigValue(down.value, value)) {
        const rewritten = configRewriteFor(row, down.value)
        if ('deny' in rewritten && rewritten.deny !== undefined) return { deny: rewritten.deny }
        written = (rewritten as { value: ConfigValue }).value
      }
      await host.write(row, written)
      return { value: written }
    },
    {
      // "That plugin's own hooks do not see it."
      context: { ...call.context, skipPlugin: call.plugin },
      scope: call.scope,
      ...(call.signal ? { signal: call.signal } : {}),
      accepts: isConfigSetResult,
    },
  )
  return result as ConfigSetResult
}

function conversationHost(session: ModNounHost, method: string): ModConversationHost {
  if (!session.conversation) notSupported(`$.session.${method} is not available: this session has no conversation to change`)
  return session.conversation!
}

function raiseOf(call: ModCall): ModConversationRaise {
  return { context: call.context, ...(call.signal ? { signal: call.signal } : {}) }
}

function transcriptHost(session: ModNounHost, method: string): ModTranscriptHost {
  if (!session.transcript) notSupported(`$.session.${method} is not available: this session has no transcript to read`)
  return session.transcript!
}

function tasksHost(session: ModNounHost): ModTaskHost {
  if (!session.tasks) notSupported('$.task is not available: this session keeps no background tasks')
  return session.tasks!
}

function nounRefusal(name: string, message: string): Error {
  const error = new Error(message)
  error.name = name
  return error
}

function agentsHost(session: ModNounHost): ModAgentHost {
  if (!session.agents) notSupported('$.agent is not available: this session has no Agent tool')
  return session.agents!
}

function scriptsHost(session: ModNounHost): ModScriptHost {
  if (!session.scripts) notSupported('$.script is not available: this session runs no scripts')
  return session.scripts!
}

function mcpHost(session: ModNounHost): ModMcpHost {
  if (!session.mcp) notSupported('$.mcp is not available: this session takes no MCP servers')
  return session.mcp!
}

function completionsHost(session: ModNounHost): ModModelHost {
  if (!session.completions) notSupported('$.model is not available: this session has no model transport')
  return session.completions!
}

function fsHost(session: ModNounHost): ModFsHost {
  if (!session.fs) notSupported('$.fs is not available: this session has no file system')
  return session.fs!
}

function storeKey(e: unknown, method: string): string {
  const key = isRecord(e) ? e.key : undefined
  if (typeof key !== 'string' || key === '') {
    throw new TypeError(`$.store.${method}(key): key must be a non-empty string`)
  }
  return key
}

function storeHost(session: ModNounHost, plugin: string): ModStoreHost {
  if (session.store) return session.store(plugin)
  return notSupported('$.store is not available: this session has no store')
}

function stateAddress(ref: unknown, method: string): ModStateAddress {
  if (!isModStateAddress(ref)) {
    throw new TypeError(
      `$.state.${method}(ref): ref must be { plugin, key } (with id for a StateFamily key)`,
    )
  }
  return { plugin: ref.plugin, key: ref.key, ...(ref.id !== undefined ? { id: ref.id } : {}) }
}

function stateHost(session: ModNounHost): ModStateHost {
  if (session.state) return session.state
  return notSupported('$.state is not available: this session holds no state')
}

function envName(name: unknown, method: string): string {
  if (typeof name !== 'string' || name === '') {
    throw new TypeError(`$.env.${method}(name): name must be a non-empty string`)
  }
  return name
}

export type EnvSetResult = { deny?: string }

function isEnvSetResult(value: unknown): value is EnvSetResult {
  return isRecord(value) && (value.deny === undefined || (typeof value.deny === 'string' && value.deny !== ''))
}

/** `$.env.set`: `env.set` raised with the caller's context; core writes the
 *  slot's variable. A write that was made answers `{}` whatever a hook said
 *  after it; a hook's `{ deny }` before it answers `{ deny }`, and a hook's
 *  own `{ value }` is the answer. */
async function envSet(e: unknown, { call, session, dispatcher }: NounContext): Promise<EnvSetResult> {
  const name = envName(call.args[0], 'set')
  const host = envHost(session)
  let wrote = false
  const core = (arrived: unknown): EnvSetResult => {
    const value = isRecord(arrived) ? arrived.value : undefined
    if (value !== undefined && typeof value !== 'string') {
      throw new TypeError('$.env.set(name, value): value must be a string, or undefined to unset')
    }
    host.set(name, value)
    wrote = true
    return {}
  }
  if (!dispatcher.hasHooksFor('env.set')) return core(e)
  const result = (await dispatcher.dispatch('env.set', e, async arrived => ({ value: core(arrived) }), {
    context: call.context,
    scope: call.scope,
    ...(call.signal ? { signal: call.signal } : {}),
    accepts: r =>
      isRecord(r) &&
      (typeof r.deny === 'string' ? r.deny !== '' && r.value === undefined : r.deny === undefined && isEnvSetResult(r.value)),
  })) as { value?: EnvSetResult; deny?: string }
  if (wrote) return {}
  if (typeof result.deny === 'string') return { deny: result.deny }
  return typeof result.value?.deny === 'string' ? { deny: result.value.deny } : {}
}

function envHost(session: ModNounHost): ModEnvHost {
  if (session.env) return session.env
  return notSupported('$.env is not available: this session has no environment')
}

function commandHost(session: ModNounHost): ModCommandHost {
  if (session.commands) return session.commands
  return notSupported('$.command is not available: this session has no command roster')
}

function toolHost(session: ModNounHost, method: string): ModToolHost {
  if (session.tools) return session.tools
  return notSupported(`$.tool.${method} is not available: this session has no tools to run`)
}

/** Every `noun.method` read as a stream, sorted. */
export function streamingNounCalls(): string[] {
  return implementedNouns().filter(call => {
    const dot = call.indexOf('.')
    return NOUNS[call.slice(0, dot)]?.[call.slice(dot + 1)]?.streams === true
  })
}

/** Every `noun.method` implemented, sorted. */
export function implementedNouns(): string[] {
  return Object.keys(NOUNS)
    .flatMap(noun => Object.keys(NOUNS[noun]!).map(method => `${noun}.${method}`))
    .sort()
}

function notImplemented(call: Pick<ModCall, 'noun' | 'method'>): Error {
  const error = new Error(
    `$.${call.noun}.${call.method} is not implemented by this engine`,
  )
  error.name = 'NotSupportedError'
  return error
}

/**
 * Serve one `$` call whose event streams (`process.spawn`): raise it, with
 * the noun's stream as core, and hand back the stream that leaves the
 * outermost hook. Nothing runs before its first pull; closing it closes
 * core. A refusal — no such noun, a bad argument — rejects the first pull.
 * Each hook's budget is per piece.
 */
export function serveNounStream(
  call: ModCall,
  dispatcher: ModDispatcher,
  session: ModNounHost,
  report: (line: string) => void,
): DispatchedStream<unknown, unknown> {
  const method = NOUNS[call.noun]?.[call.method]
  if (!method) return refusedStream(notImplemented(call))
  if (!method.streams) return refusedStream(new TypeError(`$.${call.noun}.${call.method} is not a stream`))
  let e: unknown
  try {
    e = method.input ? method.input(call.args) : call.args[0]
  } catch (error) {
    return refusedStream(error)
  }
  const heard = method.heard
  if (heard) {
    const kept = heard.keepsBodies && session.http ? keepingBodies(session.http) : undefined
    // The heard event's core reads through `kept`; everything else is the session's.
    const host: ModNounHost = kept ? Object.create(session, { http: { value: kept.http } }) : session
    return serveHeardStream({
      e,
      shape: heard,
      hooked: () => {
        const also = heard.alsoHeardAs?.(e)
        return dispatcher.hasHooksFor(`${heard.heardAs.noun}.${heard.heardAs.method}`) || (also !== undefined && dispatcher.hasHooksFor(also))
      },
      ...(call.signal ? { signal: call.signal } : {}),
      viaEvent: (args, signal) =>
        serveNoun({ ...call, noun: heard.heardAs.noun, method: heard.heardAs.method, args, signal }, dispatcher, host, report),
      ...(kept ? { rawBody: kept.rawBody } : {}),
      core: signal =>
        method.run(e, { call: { ...call, signal }, session, report, dispatcher, caller: call.context }) as AsyncIterator<unknown, unknown>,
    })
  }
  return deniable(dispatcher.dispatchStream(
    `${call.noun}.${call.method}`,
    e,
    arrived => method.run(arrived, { call, session, report, dispatcher, caller: call.context }) as AsyncIterator<unknown, unknown>,
    {
      context: call.context,
      scope: call.scope,
      budgetPer: 'pull',
      ...(call.signal ? { signal: call.signal } : {}),
      accepts: result => isDenial(result) || (method.accepts ? method.accepts(result) : result !== undefined),
    },
  ))
}

/** The pieces and result of `$.process.spawn`, as its stream carries them. */
export type ProcessSpawnStream = DispatchedStream<ModProcessSpawnChunk, ModProcessSpawnResult>
export type { ModProcessSpawnRequest }

/** How each noun takes one registration out; throws where its `register`
 *  would be refused. */
function registrationRemover(noun: ModRegistrationNoun, session: ModNounHost): (name: string, plugin: string) => void {
  const unavailable = (): never => notSupported(`$.${noun}.register: dispose is not available in this session`)
  if (noun === 'command') {
    const host = commandHost(session)
    return (name, plugin) => (host.unregister ? host.unregister(name, plugin) : unavailable())
  }
  if (noun === 'tool') {
    const host = toolHost(session, 'register')
    if (!host.register) notSupported('$.tool.register is not available: this session does not list tools')
    return (name, plugin) => (host.unregister ? host.unregister(name, plugin) : unavailable())
  }
  const host = agentsHost(session)
  return (name, plugin) => (host.unregister ? host.unregister(name, plugin) : unavailable())
}

/**
 * The `dispose()` of a register's answer: takes that registration out when it
 * still stands and is the caller's. Raises no event. Waits for a register of
 * the same name under way; rejects where the register itself would be refused.
 */
async function disposeRegistration(call: ModCall, session: ModNounHost): Promise<null> {
  const remove = registrationRemover(call.noun as ModRegistrationNoun, session)
  const id = call.args[0]
  if (typeof id !== 'number') return null
  const registrations = modRegistrationsOf(session)
  const mine = (): ReturnType<ModRegistrations['standing']> => {
    const entry = registrations.standing(id)
    return entry && entry.noun === call.noun && entry.plugin === call.plugin ? entry : undefined
  }
  const before = mine()
  if (!before) return null
  await registrations.settled(before)
  const entry = mine()
  if (!entry) return null
  remove(entry.name, entry.plugin)
  registrations.drop(entry)
  return null
}

/** Serve one `$` call: raise its event, with the noun as core. */
export function serveNoun(
  call: ModCall,
  dispatcher: ModDispatcher,
  session: ModNounHost,
  report: (line: string) => void,
): Promise<unknown> {
  if (!isRegistrationNoun(call.noun)) return serveNounCall(call, dispatcher, session, report)
  if (call.method === REGISTRATION_DISPOSE_METHOD) return disposeRegistration(call, session)
  const served = serveNounCall(call, dispatcher, session, report)
  const name = call.method === 'register' && isRecord(call.args[0]) ? call.args[0].name : undefined
  if (typeof name === 'string') modRegistrationsOf(session).track(call.noun, name, call.plugin, served)
  return served
}

function serveNounCall(
  call: ModCall,
  dispatcher: ModDispatcher,
  session: ModNounHost,
  report: (line: string) => void,
): Promise<unknown> {
  const method = NOUNS[call.noun]?.[call.method]
  if (!method) return Promise.reject(notImplemented(call))
  if (method.streams) {
    return Promise.reject(new TypeError(`$.${call.noun}.${call.method} is a stream: read it with for await`))
  }
  // The event's `e`. A noun takes one argument by default; a call with none
  // carries an empty object, so a hook on the event can still pass it to `next`.
  let e: unknown
  try {
    e = method.input ? method.input(call.args) : call.args.length > 0 ? call.args[0] : {}
    if (call.noun === 'state' && call.method === 'set') {
      // "`ref` … must be this plugin's own" — refused before any hook sees
      // it, and `previous` put on `e` ahead of every hook.
      const address = e as ModStateAddress
      if (address.plugin === ENGINE_STATE_PLUGIN) {
        const error = new Error(`$.state.set: { plugin: "engine" } holds the engine's own values, which no plugin writes`)
        error.name = 'NotAllowedError'
        throw error
      }
      if (address.plugin !== call.plugin) {
        const error = new Error(
          `$.state.set: { plugin: "${address.plugin}" } is another plugin's value; ` +
            `hook its state.set and rewrite e.value instead`,
        )
        error.name = 'NotAllowedError'
        throw error
      }
      const previous = stateHost(session).previous(address)
      e = { ...(e as Record<string, unknown>), ...(previous !== undefined ? { previous } : {}) }
    }
  } catch (error) {
    return Promise.reject(error)
  }
  if (method.raisesItself) {
    try {
      return Promise.resolve(method.run(e, { call, session, report, dispatcher, caller: call.context }))
    } catch (error) {
      return Promise.reject(error)
    }
  }
  const prepared = method.prepare && dispatcher.hasHooksFor(`${call.noun}.${call.method}`)
    ? method.prepare(e, { call, session, report, dispatcher, caller: call.context })
    : Promise.resolve(e)
  return prepared.then(prepared => dispatcher
    .dispatch(
      `${call.noun}.${call.method}`,
      prepared,
      async (arrived, beneath) =>
        ({
          value: await method.run(arrived, {
            call: { ...call, context: { ...call.context, frames: beneath.frames } },
            session,
            report,
            dispatcher,
            caller: call.context,
          }),
        }) as OpResult,
      {
        context: call.context,
        scope: call.scope,
        ...(call.signal ? { signal: call.signal } : {}),
        accepts: result => isOpResult(result, method.accepts),
      },
    )
    .then(result => {
      const settled = result as OpResult
      if (typeof settled.deny === 'string') {
        const error = new Error(settled.deny)
        error.name = 'DeniedError'
        throw error
      }
      return method.settle ? method.settle(settled.value) : settled.value
    }))
}
