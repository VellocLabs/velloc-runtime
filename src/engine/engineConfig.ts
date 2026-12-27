/**
 * What a conversation engine is built from, and the small option shapes its
 * public calls take. Types only, plus the step ceiling a main session runs
 * under.
 */
import type { ConversationStore } from '../runtime/interfaces/ConversationStore'
import type { PluginInitSummary, SystemInitEmitter } from '../runtime/interfaces/SystemInitEmitter'
import type { PromptContextProvider } from '../runtime/interfaces/PromptContextProvider'
import type { QueryRuntimeDeps } from '../runtime/interfaces/QueryRuntimeDeps'
import type { RuntimeConfig } from '../runtime/interfaces/RuntimeConfig'
import type { FileSnapshotRecorder } from '../sessions/fileSnapshots/snapshotRecorder'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import type { SidechainTranscriptStore } from '../utils/sidechainTranscripts'
import type { PlatformCapabilities } from '../runtime/interfaces/PlatformCapabilities'
import type { UserInputPipeline } from '../runtime/interfaces/UserInputPipeline'
import type {
  AgentProfile,
  WorkingState,
  ReadFileLedger,
  JsonSchema,
  ServerLink,
  Message,
  StrayApproval,
  RuntimeCommandList,
  SDKStatus,
  ReasoningBudget,
  UserRow,
} from '../runtime/RuntimeTypes'
import type { PermissionDecider } from '../toolkit/permissionVerdict'
import type { ModRegisteredTool } from '../mods/modRegisteredTools'
import type { SessionMcpScope } from '../mcp/sessionMcpScope'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import type { ToolContractList } from '../toolkit/toolContract'
import type { ResolvedMemorySettings } from '../memory/memoryPaths'
import type { TurnExtensions } from './extensionSeam'
import type { PluginPromptTurn } from '../mods/promptNouns'
import type { AgentLoopSettings } from '../config/agentLoopConfig'
import type { TitleServices } from './autoTitle'

/** The step ceiling of a main (user-facing) session: high enough never to
 *  be reached in practice. Sub-agents keep the ceiling they were given. */
export const MAIN_SESSION_STEP_CEILING = 10000

/** The extension-runtime calls the engine makes. Every one but `ready` and
 *  `promptSubmit` is optional: a host wires only what it supports. */
export type EngineExtensions = Pick<TurnExtensions, 'ready' | 'promptSubmit'> &
  Partial<
    Pick<
      TurnExtensions,
      | 'hasToolCallHooks'
      | 'toolCall'
      | 'hasTurnStepHooks'
      | 'turnStep'
      | 'hasTurnRequestHooks'
      | 'turnRequest'
      | 'hasTurnRecoverHooks'
      | 'turnRecover'
      | 'hasTurnContinueHooks'
      | 'turnContinue'
      | 'hasIdsNextHooks'
      | 'idsNext'
      | 'hasToolCheckHooks'
      | 'toolCheck'
      | 'hasToolRunHooks'
      | 'toolRun'
      | 'whileAskingPerson'
      | 'report'
      | 'turnStart'
      | 'turnComplete'
      | 'sessionMeasure'
      | 'afterTurn'
      | 'keptStateRows'
      | 'keptStateReset'
      | 'reloadPluginIfChanged'
      | 'hasPromptHooks'
      | 'promptSections'
      | 'promptCompose'
      | 'promptContext'
      | 'hasSessionAppendHooks'
      | 'sessionAppend'
      | 'appendNote'
      | 'sessionCompact'
      | 'sessionLoad'
      | 'hasSessionReceiveHooks'
      | 'sessionReceive'
      | 'hasPromptMentionHooks'
      | 'promptMention'
      | 'hasCommandDescribeHooks'
      | 'commandDescriptions'
      | 'sessionEnd'
      | 'commandRun'
      | 'hasCommandRunHooks'
      | 'registeredCommand'
      | 'isImmediateCommand'
      | 'commandRunImmediate'
      | 'listRegisteredCommands'
      | 'reload'
    >
  > & {
    /** Present when the loop runs under a parent session's slot. */
    agentId?: string
  }

/** What a plugin reload hands back: the sets the engine swaps in. */
export type ReloadedPluginSet = {
  commands: RuntimeCommandList
  /** Skill names the session type's allow-list now denies. Absent: none. */
  deniedSkillNames?: readonly string[]
  agents: AgentProfile[]
  plugins: PluginInitSummary[]
}
export type ConversationEngineConfig = {
  cwd: string
  /** The session's project directory. Memory and instruction files are
   *  anchored here, and it does not move for the life of the engine. */
  projectRoot: string
  /** The user's home directory as the host resolved it (the worker has no
   *  environment to read it from). */
  homeDir?: string
  /** The memory settings in force. The on/off switches can change while the
   *  session runs (`applyMemorySettings`); the directory cannot. */
  memorySettings?: ResolvedMemorySettings
  tools: ToolContractList
  commands: RuntimeCommandList
  mcpClients: ServerLink[]
  /** The connected MCP servers' initialize instructions, read at every
   *  prompt render so a server that connects later shows up (F-10). */
  mcpServerInstructions?: () => ReadonlyArray<{ name: string; instructions: string }>
  /** The MCP servers that failed to connect, each with a masked one-line
   *  error; read at every prompt render, so a reconnect drops it (F-10). */
  mcpServerFailures?: () => ReadonlyArray<{ name: string; reason: string }>
  agents: AgentProfile[]
  /** The agent names the session type's `agents:` list offers as sub-agent
   *  types; absent ⇒ the whole roster. Applied where the call context lists
   *  `enabledAgents` (`agentRosterOf`), so every Agent-tool read agrees. */
  agentAllowlist?: readonly string[]
  /** Loaded plugins, listed in the session-init row. */
  plugins?: PluginInitSummary[]
  /** Re-runs plugin discovery for the given allow-list (none: read it again
   *  from disk). Resolves null when discovery failed. */
  onReloadPlugins?: (activePluginSet?: string[]) => Promise<ReloadedPluginSet | null>
  /** Opens a section of the host's settings page. May reject on hosts that
   *  have no settings page. */
  onOpenSettings?: (section: string) => void | Promise<void>
  /** The session's extension runtime, when an enabled plugin carries one. */
  mods?: EngineExtensions
  /** Upkeep at the end of each turn of this loop, before the extension
   *  runtime polls its modules; the next turn waits for it. Never rejects. */
  afterTurnUpkeep?: () => Promise<void>
  /** Told the tools the session's extensions registered (`$.tool.register`),
   *  at each change, for the loops under it to list. */
  onModToolsChanged?: (tools: readonly ModRegisteredTool[]) => void
  /** Security: which plugins' registered tools the session lists (F-25).
   *  Absent reads as every plugin's. */
  modToolScope?: SessionMcpScope
  decidePermission: PermissionDecider
  readAppState: () => WorkingState
  writeAppState: (f: (prev: WorkingState) => WorkingState) => void
  watchAppState?: (listener: () => void) => () => void
  seedTranscript?: Message[]
  fileReadSeed: ReadFileLedger
  recentReadPaths?: Set<string>
  promptOverride?: string
  promptSuffix?: string
  /** The session type, which picks the prompt skeleton and tool set. */
  templateType?: string
  /** The type whose tool and skill config the session runs on, when not its own (an app's session, F-40). */
  toolTemplateType?: string
  /** Skills this session type withholds, so a call to one reads "denied
   *  here" rather than "unknown". */
  deniedSkillNames?: readonly string[]
  userSpecifiedProviderId?: string
  /** The read boundary of a child running on an untrusted provider. */
  untrustedReadRoot?: string
  teamName?: string
  peerName?: string
  spawnerSessionId?: string
  sessionStoragePath?: string
  sessionStorageBase?: string
  /** This session's scratchpad directory, resolved at boot. */
  sessionScratchpadDir?: string
  pickedModel?: string
  /** The reasoning tier picked for the model; read at every request. */
  userSpecifiedThinkingTier?: string
  /** Selects the shorter prompt variant; read at every turn. */
  flashMode?: boolean
  backupModel?: string
  reasoningSettings?: ReasoningBudget
  maxTurns?: number
  spendCapUsd?: number
  taskBudget?: { total: number }
  jsonSchema?: JsonSchema
  verbose?: boolean
  echoUserRows?: boolean
  answerElicitation?: ToolCallContext['answerElicitation']
  requestToolUseConfirm?: ToolCallContext['requestToolUseConfirm']
  streamPartialRows?: boolean
  reportHostStatus?: (status: SDKStatus) => void
  cancelSource?: AbortController
  strandedAsk?: StrayApproval
  platformCapabilities: PlatformCapabilities
  queryRuntimeDeps?: QueryRuntimeDeps
  /** Agent-loop tunables; defaults apply to anything left out. */
  agentLoopSettings?: Partial<AgentLoopSettings>
  snipReplay?: (
    yieldedSystemMsg: Message,
    store: Message[],
  ) => { messages: Message[]; executed: boolean } | undefined
  reviewRuntime?: import('../codeReview/runtime').ReviewRuntimeDependencies
  promptContextProvider: PromptContextProvider
  conversationStore: ConversationStore
  userInputPipeline: UserInputPipeline
  systemInitEmitter: SystemInitEmitter
  runtimeConfig: RuntimeConfig
  isSubAgent?: boolean
  /** This session's file-snapshot recorder, for types that keep snapshots. */
  fileSnapshotRecorder?: FileSnapshotRecorder
  /** This session's own file system; never a sibling runtime's. */
  fsOperations?: RuntimeFs
  /** This session's side-transcript store (null: nothing is stored). */
  sidechainStore?: SidechainTranscriptStore | null
  /** Aborts when the owning runtime scope goes away. */
  runtimeScopeSignal?: AbortSignal
  /** Whether user input is parked for the running turn. */
  hasPendingInjectMessages?: () => boolean
  /** Replaces the services the session-title writer uses (tests). */
  titleServices?: Partial<TitleServices>
}

/** Options of one `submitTurn`. */
export type SubmitTurnOptions = {
  uuid?: string
  isMeta?: boolean
  origin?: UserRow['origin']
  /** A turn delivered from the worker's own queue: a team message or a
   *  background task's notice. Never set from a client payload. */
  delivery?: 'peer' | 'task-notification'
  /** A turn a plugin submitted; its text already passed the submit hooks. */
  plugin?: PluginPromptTurn
}

/** The provider, model and reasoning tier a session runs on. A selection
 *  without a tier clears the stored one. */
export type ModelSelection = {
  providerId?: string
  model: string
  thinkingTier?: string
}
