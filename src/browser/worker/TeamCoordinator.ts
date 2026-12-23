/**
 * Contract: TeamCoordinator — teammate registry, mailbox, abort controllers, spawn / deliver / shutdown /
 * teardown and the lead inbox drain. Invariants:
 * - teammate shutdown/teardown is idempotent
 * - a failed turn does NOT kill the idle loop
 * - a lead drain never preempts an in-flight turn
 */
import type { SessionWorkerInboundMessage } from './sharedWorkerProtocol'
import { TeammateSessionLauncher } from './TeammateSessionLauncher'
import type { SpawnTeammateParams } from '../../team/teamTypes'
import type {
  DeliverResult,
  TeammateRosterEntry,
} from '../../team/teamMessenger'
import { getTeamRegistry } from '../../team/TeamRegistry'
import { TeamMailbox } from '../../team/TeamMailbox'
import type { MailboxEntry } from '../../team/TeamMailbox'
import type { AppendableFrame } from '../../team/TeamMailboxStore'
import type { TeamCoordinatorHost } from './teamCoordinatorHost'
import { TEAM_LEAD_MEMBER_KEY } from './teammateRecords'
import type { RetiredTeammate, TeammateEntry } from './teammateRecords'
import { TeamMemberDirectory } from './TeamMemberDirectory'
import { TeamMailboxRouter } from './TeamMailboxRouter'
import { TeammateReports } from './TeammateReports'
import { TeammateTeardown } from './TeammateTeardown'
import { LostTeammates } from './LostTeammates'
import type { LostTeammate } from './LostTeammates'

/** Cap on how long a lead's delete waits for its teammates' teardown to
 *  settle (`abortTeammatesOf`) before proceeding regardless. */
const TEAMMATE_TEARDOWN_WAIT_MS = 15_000

export class TeamCoordinator {
  // Spawned teammate sessions, keyed by sessionId.
  // Entries persist while the teammate runs; `teardown` removes them. Used
  // to attribute team identity + route messages.
  private readonly teammates = new Map<string, TeammateEntry>()
  // Inter-agent mailbox — drives the teammate idle loop.
  private readonly mailbox = new TeamMailbox()
  // Per-teammate abort controllers — aborting one breaks its
  // idle-wait and exits the loop into teardown.
  private readonly aborts = new Map<string, AbortController>()
  // Each running teammate's idle loop, settled once its `teardown` has run
  // to completion. `abortTeammatesOf` awaits these so a lead's delete does
  // not race the children's teardown (marker writes, disposal, retirement)
  // against its own storage sweep.
  private readonly loops = new Map<string, Promise<void>>()
  // Teammates this coordinator tore down, by session id, KEPT after the live
  // entry goes. Two readers: a teammate's last report is routinely read after
  // its teardown (Shutdown right after the report), and a sender the live map
  // no longer knew was rendered UNTRUSTED — a trusted teammate's report
  // arrived in the quarantine envelope; and the per-tab init gate asks it
  // whether an unmarked teammate id was ended on purpose or lost to a
  // restart. Keyed by SESSION id, never by member key: a key is reused by
  // the next teammate spawned under the same name.
  private readonly retired = new Map<string, RetiredTeammate>()
  // Leads whose inbox is still polled although they have no running teammate:
  // the last one just stopped, and its final frames may not have been read
  // yet. Value = when it was added; dropped after an empty pass once
  // `LEAD_DRAIN_GRACE_MS` has passed.
  private readonly drainingLeads = new Map<string, number>()
  // Teammates a lead had on record that were no longer running when it came
  // back — lost to a browser restart. Kept so the roster and every address
  // attempt can SAY so: without it a message to one came back "no member",
  // which a lead read as a provider outage and re-spawned around.
  private readonly lost = new Map<string, LostTeammate[]>()

  private readonly launcher: TeammateSessionLauncher

  private readonly members: TeamMemberDirectory
  private readonly router: TeamMailboxRouter
  private readonly reports: TeammateReports
  private readonly teardownSteps: TeammateTeardown
  private readonly lostTeammates: LostTeammates

  constructor(private readonly host: TeamCoordinatorHost) {
    this.members = new TeamMemberDirectory(host, this.teammates, this.retired)
    this.router = new TeamMailboxRouter(
      host,
      this.teammates,
      this.mailbox,
      this.drainingLeads,
      (frame, headSessionId) => this.members.senderTrust(frame, headSessionId),
      (memberName, headSessionId) =>
        this.members.sessionIdForMemberOfLead(memberName, headSessionId),
    )
    this.reports = new TeammateReports(
      host,
      this.teammates,
      () => this.router.ensureStore(),
      (leadDir, store, frame, fallbackSessionId) =>
        this.router.appendFrame(leadDir, store, frame, fallbackSessionId),
      sessionId => this.members.trustOf(sessionId),
      () => this.router.poller,
    )
    this.teardownSteps = new TeammateTeardown(
      host,
      this.teammates,
      this.retired,
      this.aborts,
      this.mailbox,
      this.drainingLeads,
      (tm, sessionId, unread) => this.reports.reportUndelivered(tm, sessionId, unread),
    )
    this.lostTeammates = new LostTeammates(
      host,
      this.teammates,
      this.lost,
      tm => this.teardownSteps.releaseTasksOf(tm),
    )
    this.launcher = new TeammateSessionLauncher({
      host,
      teammates: this.teammates,
      lost: this.lost,
      aborts: this.aborts,
      loops: this.loops,
      mailbox: this.mailbox,
      retireStaleInbox: sessionId => this.reports.retireStaleInbox(sessionId),
      markStatus: (sessionId, status) => this.markStatus(sessionId, status),
      reportTurnEnd: (sessionId, interrupted) => this.reports.reportTurnEnd(sessionId, interrupted),
      teardown: sessionId => this.teardown(sessionId),
    })
  }

  /** Spawns a teammate session; see `TeammateSessionLauncher.spawn`. */
  spawn(params: SpawnTeammateParams): string | null {
    return this.launcher.spawn(params)
  }

  private markStatus(sessionId: string, status: 'active' | 'idle'): void {
    const tm = this.teammates.get(sessionId)
    if (tm && tm.status !== 'stopped') {
      tm.status = status
    }
  }

  /** TeamMessenger.deliver impl: enqueue a message as the recipient's next turn. */
  deliver(args: {
    team: string
    to: string
    from: string
    body: string
    withOtherTools?: boolean
  }): DeliverResult {
    const sid = this.members.resolveMemberSessionId(args.team, args.to)
    if (!sid) {
      return {
        ok: false,
        reason:
          this.lostTeammates.lostReason(args.team, args.to) ??
          `no member "${args.to}" in team "${args.team}"`,
      }
    }
    if (!this.host.getSessionWorker(sid)) {
      return { ok: false, reason: `member "${args.to}" is not currently running` }
    }
    const fromSessionId = this.members.resolveMemberSessionId(args.team, args.from)
    // Frames are addressed by member KEY: the recipient's inbox path is
    // `to.name`, and a lead resolved through any of its aliases ('lead', its
    // member name) must still land in the ONE inbox the poller reads.
    const toEntry = this.teammates.get(sid)
    const fromEntry = fromSessionId ? this.teammates.get(fromSessionId) : undefined
    const frame: AppendableFrame = {
      from: {
        ...(fromEntry
          ? { name: fromEntry.key, role: 'member' as const, display: fromEntry.name }
          : {
              name: args.from,
              role: args.from === TEAM_LEAD_MEMBER_KEY ? ('lead' as const) : ('member' as const),
            }),
        // The sender's SESSION, for the reader's trust decision (see
        // `senderTrust`); absent when the sender could not be resolved.
        ...(fromSessionId ? { sessionId: fromSessionId } : {}),
      },
      to: toEntry
        ? { name: toEntry.key, display: toEntry.name }
        : { name: TEAM_LEAD_MEMBER_KEY },
      kind: 'message',
      // Unknown sender reads as untrusted: the strict answer is the safe one,
      // and the reader re-derives this anyway.
      trust: fromSessionId ? this.members.trustOf(fromSessionId) : 'untrusted',
      body: args.body,
    }
    const leadDir = this.members.leadDirFor(args.team)
    const store = this.router.ensureStore()
    if (!leadDir || !store) {
      // No transport (or an unrouted lead): keep the in-memory
      // delivery rather than dropping the message — through the SAME
      // envelope as the stored path. A bare `[message from X]: body` here
      // let an untrusted sender skip its quarantine whenever the port was
      // late, and named it by display name where every other frame carries
      // its key.
      this.mailbox.enqueue(sid, this.router.renderUnstored(frame))
    } else {
      this.router.appendFrame(leadDir, store, frame, sid)
    }
    if (fromEntry && !toEntry) {
      // A message written alongside other tool calls cannot carry their
      // results, so it never stands in for the turn-end report.
      fromEntry.leadMessageAt = args.withOtherTools
        ? undefined
        : {
            turnSeq: fromEntry.turnSeq ?? 0,
            toolSeq: fromEntry.toolSeq ?? 0,
          }
    }
    return { ok: true }
  }

  /** Whether team frames are queued for `sessionId`'s next boundary: they go
   *  first, so a child-report continuation (F-36) waits behind them. */
  hasQueuedFrames(sessionId: string): boolean {
    return this.mailbox.hasPending(sessionId)
  }

  /** A tool started in `sessionId` (every tool — see `TeammateReports.reportTurnEnd`). */
  noteToolStart(sessionId: string): void {
    const tm = this.teammates.get(sessionId)
    if (tm) tm.toolSeq = (tm.toolSeq ?? 0) + 1
  }

  /**
   * Mid-turn delivery: every frame queued for `sessionId`, taken (and acked)
   * between two tool rounds of its RUNNING turn, so the running turn sees it
   * now rather than at a boundary it may not reach for hours — a teammate
   * that waits inside one long turn got the lead's 21:39 message at 00:26.
   * The runtime asks for these after every tool round. Nothing while the session is under a
   * Stop: that hold is lifted by the user's next submit, not by a turn.
   */
  takeMidTurnMessages(sessionId: string): MailboxEntry[] {
    if (this.host.isDeliverySuppressed(sessionId)) return []
    return this.mailbox.takeAll(sessionId)
  }

  /** TeamMessenger.shutdownMember impl: forcefully stop a running teammate. */
  shutdownMember(args: { team: string; name: string }): DeliverResult {
    const sid = this.members.resolveMemberSessionId(args.team, args.name)
    if (!sid) {
      return {
        ok: false,
        reason:
          this.lostTeammates.lostReason(args.team, args.name) ??
          `no member "${args.name}" in team "${args.team}"`,
      }
    }
    const abort = this.aborts.get(sid)
    if (!abort) {
      return { ok: false, reason: `"${args.name}" is not a running teammate` }
    }
    abort.abort()
    // If mid-turn, interrupt so the in-flight model call unwinds; the
    // idle-loop wait (if idle) is already resolved by the abort.
    const worker = this.host.getSessionWorker(sid)
    if (worker) {
      void worker.receiveFrame({
        type: 'worker.interrupt',
        sessionId: sid,
        payload: {},
      } as SessionWorkerInboundMessage)
    }
    return { ok: true }
  }

  /** Tears a teammate session down; see `TeammateTeardown.teardown`. */
  teardown(sessionId: string): Promise<void> {
    return this.teardownSteps.teardown(sessionId)
  }

  /**
   * Whether this coordinator ended `sessionId` itself — as opposed to a
   * teammate that simply is not here, which after a restart is every one
   * the lead had. The per-tab init gate asks before it writes `lost` onto an
   * unmarked teammate: a deliberate teardown whose marker write failed was
   * otherwise re-marked as lost, and its lead told it was lost to a restart.
   */
  wasTornDown(sessionId: string): boolean {
    return this.retired.has(sessionId)
  }

  /**
   * Drop everything remembered about a lead that is being DELETED: its drain
   * entry, its lost teammates, and the trust of the teammates it retired.
   * None of it is reachable once the session is gone — `reconcileLost` runs
   * for a lead that binds, and a deleted one never does — and none of it was
   * ever pruned, so it grew per lead for the realm's life.
   */
  forgetLead(headSessionId: string): void {
    this.drainingLeads.delete(headSessionId)
    this.lost.delete(headSessionId)
    for (const [sid, gone] of this.retired) {
      if (gone.headSessionId === headSessionId) this.retired.delete(sid)
    }
  }

  /**
   * Cascade a lead's deletion: abort every teammate and interrupt its worker, resolving once every
   * affected teammate's TEARDOWN has settled (not when the aborts fired).
   */
  async abortTeammatesOf(spawnerSessionId: string): Promise<void> {
    const settling: Promise<void>[] = []
    for (const [tid, tm] of [...this.teammates]) {
      if (tm.spawnerSessionId === spawnerSessionId) {
        this.aborts.get(tid)?.abort()
        const worker = this.host.getSessionWorker(tid)
        if (worker) {
          void worker.receiveFrame({
            type: 'worker.interrupt',
            sessionId: tid,
            payload: {},
          } as SessionWorkerInboundMessage)
        }
        const loop = this.loops.get(tid)
        if (loop) settling.push(loop)
      }
    }
    if (settling.length === 0) return
    // Bounded: a child whose worker never settles its interrupted turn must
    // not pin the lead's delete forever — past the cap the delete proceeds
    // as it always did (best-effort), instead of hanging the UI.
    let timer: ReturnType<typeof setTimeout> | undefined
    const capped = new Promise<void>(resolve => {
      timer = setTimeout(resolve, TEAMMATE_TEARDOWN_WAIT_MS)
    })
    try {
      await Promise.race([Promise.all(settling).then(() => undefined), capped])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  /**
   * Cascade a Stop on the lead: interrupt every in-flight teammate turn WITHOUT shutting teammates down;
   * the abort controller is left alone, so each parks on its mailbox.
   */
  interruptTeammatesOf(spawnerSessionId: string): void {
    for (const [tid, tm] of [...this.teammates]) {
      if (tm.spawnerSessionId !== spawnerSessionId || tm.status !== 'active') {
        continue
      }
      tm.interruptRequested = true
      const worker = this.host.getSessionWorker(tid)
      if (worker) {
        void worker.receiveFrame({
          type: 'worker.interrupt',
          sessionId: tid,
          payload: {},
        } as SessionWorkerInboundMessage)
      }
    }
  }

  /** Status of every teammate on record, any lead (restart readiness). */
  teammateStatuses(): Array<TeammateEntry['status']> {
    return [...this.teammates.values()].map(tm => tm.status)
  }

  /**
   * The roster a lead's `AgentList` shows: every teammate it spawned and has
   * not torn down, newest last. `stopped` entries are gone from the map by
   * then (`teardown` deletes them), so the statuses seen here are `active`
   * and `idle`.
   */
  listTeammatesOf(spawnerSessionId: string): TeammateRosterEntry[] {
    const out: TeammateRosterEntry[] = []
    for (const [sid, tm] of this.teammates) {
      if (tm.spawnerSessionId !== spawnerSessionId) continue
      out.push({
        sessionId: sid,
        name: tm.name,
        status: tm.status,
        startedAt: tm.startedAt,
      })
    }
    for (const gone of this.lost.get(spawnerSessionId) ?? []) {
      out.push({
        sessionId: gone.sessionId,
        name: gone.name,
        status: 'lost',
        startedAt: gone.lostAt,
      })
    }
    return out.sort((a, b) => a.startedAt - b.startedAt)
  }

  /** Settles a bound lead's teammates lost to a restart; see `LostTeammates.reconcileLost`. */
  reconcileLost(
    headSessionId: string,
    children: Parameters<LostTeammates['reconcileLost']>[1],
  ): Promise<string[]> {
    return this.lostTeammates.reconcileLost(headSessionId, children)
  }

  /**
   * Drain one queued teammate→lead message at the lead's turn boundary.
   * Only fires for an actual team lead (a team's `headSessionId`), and only
   * when the session isn't mid-stream (user/agent wins an in-flight turn;
   * the message stays queued for the next boundary). A drained message
   * reaches the lead as a new conversation turn.
   */
  maybeDrainLeadInbox(sessionId: string): void {
    if (!this.mailbox.hasPending(sessionId)) return
    // The idle transition that FOLLOWS a Stop is still part of the stop: it
    // must not flush a queued report into a new turn (see `TeamMailboxRouter.deliverFrames`).
    if (this.host.isDeliverySuppressed(sessionId)) return
    // A question parked on the user is not a boundary to deliver at.
    if (this.host.sessionNeedsAnswer?.(sessionId)) return
    const reg = getTeamRegistry()
    const isLead =
      reg?.listTeams().some((t) => t.headSessionId === sessionId) ?? false
    if (!isLead) return
    const worker = this.host.getSessionWorker(sessionId)
    if (!worker || worker.isBusy()) return
    const prompt = this.mailbox.takePending(sessionId)
    if (prompt === null) return
    // Through the submit queue (mailbox priority) so it serializes with user
    // input + sub-agent deliveries rather than racing them for the worker.
    this.host.enqueueMailboxTurn(sessionId, prompt)
  }

  // --- Lifecycle ---

  dispose(): void {
    this.router.dispose()
    for (const abort of this.aborts.values()) {
      abort.abort()
    }
    this.aborts.clear()
    this.loops.clear()
    this.teammates.clear()
  }
}
