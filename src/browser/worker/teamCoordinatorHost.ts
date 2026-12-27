/** Contract: what TeamCoordinator needs from the session manager that owns it. (F-20) */
import type { AgentRuntimeWorkerHandle } from './AgentRuntimeWorkerHandle'
import type { AgentRuntimeWorkerInitPayload } from './workerProtocol'
import type { BrowserConversationStorageBackend } from '../../sessions/sessionStore'
import type { OwnerRuntimeGlobals } from './taskTypes'
import type { BrowserBridgeTransport } from '../bridge/protocol/core'
import type { TeamMessageTrust } from '../../team/teamTypes'
import type { installSessionTracer } from '../../utils/sessionTrace'

type SessionTracer = ReturnType<typeof installSessionTracer>

export interface TeamCoordinatorHost {
  /** The reusable UI init payload; null before any UI session booted. */
  getInitTemplate(): AgentRuntimeWorkerInitPayload | null
  /** Route + stamp the teammate's per-session storage backend. The lead id
   *  is what nests the teammate's directory under it (`teammates/`), so the
   *  lead's delete sweeps its children's files. */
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
  /**
   * Register the teammate's session entry (no ports). `identity` is required: sidebar and tab strip
   * place the child by `spawnerSessionId` from the live entry.
   */
  registerSessionEntry(
    sessionId: string,
    worker: AgentRuntimeWorkerHandle,
    instanceId: string,
    identity: {
      spawnerSessionId?: string
      teammateName: string
      templateType?: string
      /** The folder the teammate BOOTS on (its init payload's), so it can
       *  answer `getParentSessionBinding` for a sub-agent IT spawns. */
      projectRoot?: string
      scratchpadSessionId?: string
    },
  ): void
  getSessionWorker(sessionId: string): AgentRuntimeWorkerHandle | undefined
  /** Unified disposal (fire C++ stop, clear ports, await dispose, delete). */
  disposeManagedSession(
    sessionId: string,
    opts: { fireStop: boolean },
  ): Promise<void>
  /** Announce the new teammate session to list subscribers. */
  notifySessionUpserted(sessionId: string): void
  /** Persist the durable read-only shutdown marker before disposal. `lost`
   *  records that the teammate did not survive a restart, as opposed to being
   *  shut down on purpose — see `BrowserSessionMetadata.lostAt`. */
  markSessionShutdown?: (
    sessionId: string,
    shutdownAt: number,
    opts?: { lost?: boolean },
  ) => Promise<boolean>
  /** Broadcast `session.removed` to the torn-down teammate's subscribers. */
  broadcastSessionRemoved(sessionId: string): void
  /** Enqueue a drained lead-inbox message through the submit queue at
   *  mailbox priority (serializes with user input + task deliveries).
   *  False when the session has no live runtime to take it — the caller
   *  keeps the message rather than counting it delivered. */
  enqueueMailboxTurn(sessionId: string, prompt: string): boolean
  /** The direct bridge transport, or null before the port is installed.
   *  Null means the mailbox degrades to its in-memory path. */
  getDirectBridgeTransport(): BrowserBridgeTransport | null
  /** The session's own storage directory, or null when it is not routed. */
  getSessionDirectory(sessionId: string): string | null
  /** Whether a session's worker is mid-turn. */
  isSessionBusy(sessionId: string): boolean
  /**
   * Whether delivery INTO this session is suppressed because the user hit
   * Stop (`TaskDeliveryQueue.isSuppressed`, lifted by the next genuine user
   * submit). A halted conversation must not be revived by work that settles
   * moments later — the rule background sub-agent results already follow.
   */
  isDeliverySuppressed(sessionId: string): boolean
  /**
   * Whether the session is parked on a question to the user (a pending
   * `AskUserQuestion` or permission ask). A lead in that state is NOT free for
   * a mailbox turn: the turn would run over the question — two
   * of a lead's questions were buried this way and never answered, and the
   * lead concluded the tool was broken. Optional: absent reads as "no".
   */
  sessionNeedsAnswer?(sessionId: string): boolean
  /**
   * The LEAD session's OWN per-runtime snapshot of the process-global
   * singletons (`SessionEntry.runtimeGlobals`, captured at its
   * `worker.ready`) — never the shared slot, which a sibling teammate's boot
   * may already have clobbered. See `restoreLeadGlobals`.
   */
  getOwnerGlobals(spawnerSessionId: string): OwnerRuntimeGlobals | undefined
  /** Trust class of a session's provider, from settings (never the model). */
  getSessionTrust(sessionId: string): TeamMessageTrust
  /**
   * Re-read the settings behind `getSessionTrust`. Awaited before a frame is
   * delivered to a LEAD: its trust is read live on purpose (a lead that moved
   * onto a relay mid-run is the case the banner exists for), and a cache
   * loaded once at boot answered from the old settings for the realm's life.
   * Optional: absent means the host's answer is already live.
   */
  refreshSessionTrust?(): Promise<void>
  /** The session's last assistant text, for the turn-end report. */
  getFinalAssistantText(sessionId: string): string
  /**
   * The uuid of the assistant message `getFinalAssistantText` reads, so the
   * turn-end report can tell "this turn produced no text" (the same MESSAGE
   * again) from a new turn whose answer merely reads the same. Optional: a
   * host without it falls back to comparing the text.
   */
  getFinalAssistantMessageUuid?(sessionId: string): string | undefined
  /**
   * The LEAD's own project binding — the seed for the child's `projectRoot`
   * / `templateType`. The init template is the most recent UI `worker.init`
   * of ANY session, so without this a teammate spawned from a lead in
   * project A booted in whatever project the user opened last. Null for an
   * unknown session (the template's fields then stand, as before). Same seam
   * as `SubAgentHost.getParentSessionBinding`.
   */
  getParentSessionBinding?(
    spawnerSessionId: string,
  ): { projectRoot?: string; templateType?: string; cwd?: string; scratchpadSessionId?: string } | null
  tracer: SessionTracer
}
