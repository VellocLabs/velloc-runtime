/** Contract: the sub-agent coordinator's view of its session manager, and the snapshot / list shapes it answers with. (F-2) */
import type { AgentRuntimeWorkerHandle } from './AgentRuntimeWorkerHandle'
import type { AgentRuntimeWorkerInitPayload } from './workerProtocol'
import type { BrowserLlmSelection } from '../bridge/protocol/nexus_llm'
import type { BrowserConversationStorageBackend } from '../../sessions/sessionStore'
import type {
  FinishedSubAgentRecord,
  OwnerRuntimeGlobals,
  NexusTaskDeliveryResult,
  SubAgentReportSettlement,
} from './taskTypes'

// --- Types ---

export type SubAgentSnapshot = {
  sessionId: string
  status: 'running' | 'success' | 'error' | 'stopped'
  description: string
  taskType?: 'local_agent' | 'local_bash' | 'local_supershell' | 'local_plugin'
  output: string
  exitCode?: number | null
  startedAt: number
  updates?: number
  lastActivityAt?: number
  agentType?: string
  /** A running sub-agent between turns: its background shells still running. */
  awaitingShells?: number
}

export type SubAgentListEntry = {
  sessionId: string
  status: 'running' | 'success' | 'error' | 'stopped'
  description: string
  agentType?: string
  startedAt: number
  updates?: number
  loopId?: string
}

/**
 * The PARENT session's own project binding, read from its committed init
 * (not from `lastInitTemplate`, which is whichever UI session booted LAST).
 * `cwd` is set only when the parent's working dir has diverged from its
 * project root — i.e. the parent is itself worktree-isolated — so a nested
 * spawn stays in that worktree.
 */
export type ParentSessionBinding = {
  projectRoot?: string
  templateType?: string
  cwd?: string
  /** The session whose scratchpad the parent uses: the parent itself, or the one it shares. */
  scratchpadSessionId?: string
}

// --- Host interface ---

export interface SubAgentHost {
  getSnapshot(sessionId: string): SubAgentSnapshot | null
  stop(sessionId: string): void
  // --- Lifecycle capabilities ---
  /** The reusable UI init payload; null before any UI session booted. */
  getInitTemplate(): AgentRuntimeWorkerInitPayload | null
  /** The parent session's LIVE model selection (not the boot template's). */
  getParentModelSelection(spawnerSessionId: string): BrowserLlmSelection | null
  /**
   * The parent's own projectRoot / templateType / worktree cwd, or null when
   * the parent has no live entry. The init template is a per-realm
   * "most recent UI boot" snapshot, so a sub-agent that inherited its
   * projectRoot/templateType from it ran in whichever project the user
   * opened LAST — not the parent's. The parent's binding overrides those
   * fields on spawn and resume.
   */
  getParentSessionBinding(spawnerSessionId: string): ParentSessionBinding | null
  /** The parent's captured per-runtime globals (falling back to the parent
   *  worker's live report — never the shared process slot). */
  getOwnerGlobals(spawnerSessionId: string): OwnerRuntimeGlobals | undefined
  /** Route + stamp the run's per-session storage backend. */
  prepareWorkerStorage(
    sessionId: string,
    payload: AgentRuntimeWorkerInitPayload,
    spawnerSessionId?: string,
  ): BrowserConversationStorageBackend | null
  /** Allocate a worker via the SessionWorkerFactory recipe. */
  createWorker(
    sessionId: string,
    backend: BrowserConversationStorageBackend | null,
  ): { worker: AgentRuntimeWorkerHandle; instanceId: string }
  /** Register the background-run session entry (no ports). `binding` is the
   *  run's own projectRoot / templateType, so a sub-agent that spawns a
   *  sub-agent of its own is a parent `getParentSessionBinding` can answer for. */
  registerSessionEntry(
    sessionId: string,
    worker: AgentRuntimeWorkerHandle,
    instanceId: string,
    binding?: { projectRoot?: string; templateType?: string; scratchpadSessionId?: string },
  ): void
  getSessionWorker(sessionId: string): AgentRuntimeWorkerHandle | undefined
  /** Synchronous entry removal + delivery drop + async dispose. */
  reapSessionEntry(sessionId: string): void
  /** Unified disposal (fire C++ stop, clear ports, await dispose, delete). */
  disposeManagedSession(
    sessionId: string,
    opts: { fireStop: boolean },
  ): Promise<void>
  /** Queue a finished result for delivery into the parent turn. */
  deliverTaskResult(
    spawnerSessionId: string,
    result: NexusTaskDeliveryResult,
  ): void
  /** Route a live run's `worker.bridgeRequest` to the host bridge. */
  routeBridgeRequest(sessionId: string, payload: unknown): void
  scheduleSummary(): void
  /** Best-effort write of the sub-agent's on-disk `task.json` (see
   *  subAgentTaskFile.ts) — the restart-restore seed. Never awaited. */
  persistSubAgentTaskFile(
    spawnerSessionId: string,
    sessionId: string,
    json: string,
  ): void
  /**
   * A run reached its terminal record (finished, failed or stopped): ask the
   * owning session's hooks about its report. `parentAgentId` is the public id
   * of the sub-agent that launched it, absent for a session's own. Undefined
   * when nothing is to be asked; the promise never rejects. Optional.
   */
  reportSubAgent?(
    record: FinishedSubAgentRecord,
    parentAgentId: string | undefined,
  ): Promise<SubAgentReportSettlement> | undefined
  /** The file changes of a sub-agent owned by `ownerSessionId` changed. */
  agentChangesChanged?(ownerSessionId: string): void
  /** Running background shells the session owns. Absent = none are tracked. */
  runningShellCount?(sessionId: string): number
  /** Public task ids of the background shells the session owns that are
   *  still running. */
  runningShellTaskIds?(sessionId: string): string[]
  /** Whether a task result is queued for the session. */
  hasTaskNotifications?(sessionId: string): boolean
  /** Take every task result queued for the session as one notification
   *  prompt, or null when none is queued. */
  takeTaskNotifications?(sessionId: string): string | null
  /** Move every task result queued for `fromSessionId` to `toSessionId`'s queue. */
  handOverTaskResults?(fromSessionId: string, toSessionId: string): void
  /** Kill the background shells the session owns (a stopped run). */
  stopOwnedShells?(sessionId: string): void
  /** Poll the session's running shells at the normal cadence until the
   *  returned release is called. */
  holdShellPolling?(sessionId: string): () => void
}
