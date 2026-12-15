import type { HookNotification } from '../../lifecycleHooks/sessionLifecycleHooks'
import type {
  AgentRuntimeInitResult,
  AgentRuntimeWorkerInitPayload,
  AgentRuntimeWorkerSnapshot,
  AgentWorkerInboundMessage,
} from './workerProtocol'
import type {
  AgentSessionPhase,
  AgentSessionToolInfo,
  AgentToolKind,
} from './AgentTurnState'
import type { AgentToolEndTransition } from './AgentTurnController'
import type { OwnerRuntimeGlobals } from './taskTypes'
import type {
  ApprovalOrigin,
  Message,
  PendingApproval,
  ToolUseConfirmOptions,
  ToolUseConfirmResolution,
} from '../../runtime/RuntimeTypes'
import type { RuleEdit } from '../../permissions/ruleUpdates'

/**
 * Manager-facing runtime worker contract. Kept separate from both concrete
 * worker and manager so orchestration modules depend on one narrow seam.
 */
export interface AgentRuntimeWorkerHandle {
  receiveFrame(message: AgentWorkerInboundMessage): Promise<void>
  /** A descendant's ask, shown in this session's queue (F-13). */
  relayAskFromChild?(
    item: PendingApproval,
    origin: ApprovalOrigin,
    options: ToolUseConfirmOptions | undefined,
    signal: AbortSignal,
  ): Promise<ToolUseConfirmResolution>
  /** Rule edits the owner applied, taken into this session's live rule set (F-13). */
  applySharedRuleEdits?(edits: readonly RuleEdit[]): void
  reinitialize(
    payload: AgentRuntimeWorkerInitPayload,
  ): Promise<AgentRuntimeInitResult>
  /** Resolves once no init is running, whether the last one succeeded or not; until
   *  then the snapshot may be provisional and the session's store unbound. */
  waitForInit?(): Promise<void>
  getSnapshot(): AgentRuntimeWorkerSnapshot
  /** The snapshot's `currentPermissionMode` without building the snapshot. */
  getPermissionMode?(): string | undefined
  applyDiagnosticGates?(payload: AgentRuntimeWorkerInitPayload): void
  /** Follow the published trace gates for the gates the last init left unstated. */
  refreshDiagnosticGates?(): void
  fireSessionDeletedStop?(): Promise<void>
  /** The session's `Notification` hooks, for a notification about it. */
  fireNotificationHooks?(notification: HookNotification): Promise<void>
  /** `origin` marks a runtime-made automatic continuation (F-36); a
   *  client's submit never reaches this path. */
  enqueueSubmit(message: AgentWorkerInboundMessage, priority: number, origin?: 'auto_continuation'): void
  consumePendingAsNextSubmit(): void
  pumpSubmits(): void
  isBusy(): boolean
  isStopping(): boolean
  /** Whether the turn has ended halted on the person (an open question or a
   *  staged plan approval); the answer to it continues that turn. */
  isHaltedOnUser(): boolean
  getPhase(): AgentSessionPhase
  markStreamStart(): void
  markStreamEnd(): void
  markStreamEndWithBoundary?(): boolean
  markToolStart(name: string, kind: AgentToolKind, actionType?: string): void
  markToolEnd(): AgentSessionToolInfo | undefined
  markToolEndWithBoundary?(): AgentToolEndTransition
  submitAndWait?(
    message: Extract<
      AgentWorkerInboundMessage,
      { type: 'worker.submitMessage' }
    >,
    source: 'user' | 'mailbox' | 'task_delivery',
  ): Promise<
    | { status: 'completed' }
    | { status: 'aborted'; reason: string }
    | { status: 'failed'; code: string; message: string }
  >
  dispose?(): Promise<void>
  getRuntimeGlobals?(): OwnerRuntimeGlobals | undefined
  /** The last assistant text in this session's transcript, or '' when
   *  there is none. The teammate turn-end report reads it: a locked-down
   *  child has no SendMessage, so this is its only upward channel. */
  getFinalAssistantText?(): string
  /** Whether the message `getFinalAssistantText` reads is a model error. */
  finalAssistantIsError?(): boolean
  /** How many replies with text the session's transcript holds: assistant
   *  rows with a non-empty text block. Goes down when the transcript is
   *  cleared. */
  getReplyCount?(): number
  /** The uuid of the message `getFinalAssistantText` reads, or undefined
   *  when there is none (or it carries no uuid). The turn-end report keys
   *  its dedup on this, so a new turn with the same words still reports. */
  getFinalAssistantMessageUuid?(): string | undefined
  /**
   * UI-ready split: the provisional boot feed (snapshot + sanitized
   * transcript) while the runtime build is still in flight, so a port that
   * attaches mid-build can be replayed the `worker.uiReady` +
   * `worker.messages` pair it missed. Null before the transcript read and
   * once the runtime is installed.
   */
  getProvisionalBootFeed?(): {
    snapshot: AgentRuntimeWorkerSnapshot
    messages: Message[]
  } | null
}
