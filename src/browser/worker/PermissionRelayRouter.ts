/**
 * Routes a sub-agent's or teammate's permission asks to the session that owns it, and an owner's
 * rule edits to its running descendants (F-13). The person's Deny on a background sub-agent's ask
 * stops that sub-agent. Owner: the outermost session that is neither a
 * sub-agent nor a teammate. Child sessions with their own thread are not relayed.
 */
import type { ApprovalRelay } from './AgentPermissionCoordinator'
import type { RuleEdit } from '../../permissions/ruleUpdates'
import type {
  ApprovalOrigin,
  PendingApproval,
  ToolUseConfirmOptions,
  ToolUseConfirmResolution,
} from '../../runtime/RuntimeTypes'
import { isSubAgentSessionId, isTeammateSessionId } from '../../utils/sidechainStoragePaths'
import { FORK_ROUTE_KIND } from '../../toolkit/builtin/subagentFork'

/** Bounds every walk up the spawn chain (sub-agent depth is capped well below this). */
const MAX_OWNER_LINKS = 16

/** The worker side the router calls into; a worker without these takes no relayed asks. */
export interface RelayTargetWorker {
  relayAskFromChild?(
    item: PendingApproval,
    origin: ApprovalOrigin,
    options: ToolUseConfirmOptions | undefined,
    signal: AbortSignal,
  ): Promise<ToolUseConfirmResolution>
  applySharedRuleEdits?(edits: readonly RuleEdit[]): void
}

export interface PermissionRelayRouterHost {
  /** The loaded session's worker, or undefined when it is not loaded. */
  workerOf(sessionId: string): RelayTargetWorker | undefined
  /** Every loaded session id. */
  sessionIds(): Iterable<string>
  /** Whether the session is a headless run (no one can answer its asks). */
  isHeadless(sessionId: string): boolean
  /** A sub-agent session's spawner and labels, while it runs or after it finished; `background`
   *  while a run started in the background is live. */
  subAgentOf(sessionId: string):
    | { spawnerSessionId: string; taskId: string; description?: string; agentType?: string; background?: boolean }
    | undefined
  /** Stop a live background sub-agent whose relayed ask the person denied; its parent is told. */
  stopForDeniedAsk?(sessionId: string): void
  /** A teammate session's lead and member name. */
  teammateOf(sessionId: string): { leadSessionId: string; name?: string } | undefined
}

/** The init fields that decide whether a session's asks are relayed. */
export type RelayInit = {
  sessionId?: string
  isSubAgent?: boolean
  isTeammate?: boolean
  isHeadless?: boolean
  routineOriginId?: string
  appAgentRun?: string
  /** A sub-agent's spawner. */
  modParentSessionId?: string
  /** A teammate's lead. */
  spawnerSessionId?: string
  teammateName?: string
}

export class PermissionRelayRouter {
  constructor(private readonly host: PermissionRelayRouterHost) {}

  /**
   * The relay for a starting session's asks, or undefined when they stay local (a top-level or
   * child session) or cannot be shown (a headless run, or an owner that is headless or gone).
   */
  relayFor(init: RelayInit): ApprovalRelay | undefined {
    const childId = init.sessionId
    if (!childId || init.isHeadless || init.routineOriginId || init.appAgentRun) return undefined
    const parent = init.isSubAgent ? init.modParentSessionId : init.isTeammate ? init.spawnerSessionId : undefined
    if (!parent) return undefined
    const owner = this.outermost(parent)
    if (!owner || this.host.isHeadless(owner)) return undefined
    return (item, options, signal) => {
      const target = this.host.workerOf(owner)
      if (!target?.relayAskFromChild || this.host.isHeadless(owner)) return null
      const answered = target.relayAskFromChild(item, this.originOf(childId, init), options, signal)
      if (!init.isSubAgent) return answered
      return answered.then(resolution => {
        // Keeping the browser tab is no refusal of the agent's work.
        if (item.permissionResult?.reason !== 'tabHandBack' && this.deniedByPerson(resolution) && this.host.subAgentOf(childId)?.background) {
          this.host.stopForDeniedAsk?.(childId)
        }
        return resolution
      })
    }
  }

  /** Whether the answer is the person's Deny: a hook's refusal or a withdrawal is not. */
  private deniedByPerson(resolution: ToolUseConfirmResolution): boolean {
    return resolution.behavior === 'reject' && resolution.decidedBy === undefined
  }

  /** Apply `edits` (already applied in `ownerSessionId`) to every loaded descendant of it. */
  shareRuleEdits(ownerSessionId: string, edits: readonly RuleEdit[]): void {
    if (edits.length === 0) return
    for (const sessionId of this.host.sessionIds()) {
      if (sessionId === ownerSessionId || !this.descendsFrom(sessionId, ownerSessionId)) continue
      this.host.workerOf(sessionId)?.applySharedRuleEdits?.(edits)
    }
  }

  /** The session one step up from `sessionId`, or undefined for a top-level or child session. */
  private parentOf(sessionId: string): string | undefined {
    if (isSubAgentSessionId(sessionId)) return this.host.subAgentOf(sessionId)?.spawnerSessionId
    if (isTeammateSessionId(sessionId)) return this.host.teammateOf(sessionId)?.leadSessionId
    return undefined
  }

  /** Walks up from `sessionId` to the first session that is neither a sub-agent nor a teammate. */
  outermost(sessionId: string): string | undefined {
    let current = sessionId
    for (let step = 0; step < MAX_OWNER_LINKS; step++) {
      if (!isSubAgentSessionId(current) && !isTeammateSessionId(current)) return current
      const parent = this.parentOf(current)
      if (!parent) return undefined
      current = parent
    }
    return undefined
  }

  private descendsFrom(sessionId: string, ancestor: string): boolean {
    let current: string | undefined = this.parentOf(sessionId)
    for (let step = 0; current && step < MAX_OWNER_LINKS; step++) {
      if (current === ancestor) return true
      current = this.parentOf(current)
    }
    return false
  }

  private originOf(childId: string, init: RelayInit): ApprovalOrigin {
    if (init.isTeammate) {
      const teammate = this.host.teammateOf(childId)
      const name = teammate?.name ?? init.teammateName ?? childId
      return { sessionId: childId, kind: 'teammate', name }
    }
    const run = this.host.subAgentOf(childId)
    return {
      sessionId: childId,
      ...(run?.taskId ? { taskId: run.taskId } : {}),
      kind: run?.agentType === FORK_ROUTE_KIND ? 'fork' : 'subagent',
      name: run?.description || run?.agentType || childId,
      ...(run?.agentType ? { agentType: run.agentType } : {}),
    }
  }
}
