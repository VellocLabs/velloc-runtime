import { setConversationStore } from '../../sessions/sessionStore'
import { installProcessFs } from '../../utils/fs/runtimeFs'
import { setActiveSidechainStore } from '../../utils/sidechainTranscripts'
import { getTeamRegistry } from '../../team/TeamRegistry'
import type { TeamMailbox, MailboxEntry } from '../../team/TeamMailbox'
import type { TeamCoordinatorHost } from './teamCoordinatorHost'
import type { RetiredTeammate, TeammateEntry } from './teammateRecords'

/**
 * Contract: ending one teammate session for TeamCoordinator: retire its record, mark it
 * read-only, dispose it, restore the lead's globals and hand back its tasks. Idempotent.
 */
export class TeammateTeardown {
  constructor(
    private readonly host: TeamCoordinatorHost,
    private readonly teammates: Map<string, TeammateEntry>,
    private readonly retired: Map<string, RetiredTeammate>,
    private readonly aborts: Map<string, AbortController>,
    private readonly mailbox: TeamMailbox,
    private readonly drainingLeads: Map<string, number>,
    private readonly reportUndelivered: (
      tm: TeammateEntry,
      sessionId: string,
      unread: readonly MailboxEntry[],
    ) => void,
  ) {}

  /**
   * Tear down a teammate session: release its actor task + tagged tabs via
   * `fireSessionDeletedStop` (the same 'session_deleted' cascade the UI
   * delete uses), drop the worker, and notify list subscribers. The
   * teammate's transcript stays on disk (a record of what it did).
   */
  async teardown(sessionId: string): Promise<void> {
    const tm = this.teammates.get(sessionId)
    if (tm) {
      tm.status = 'stopped'
      // Recorded FIRST, before anything below can fail: from here on this id
      // was ended on purpose, whatever becomes of the marker write.
      this.retired.set(sessionId, {
        headSessionId: tm.spawnerSessionId,
        trust: tm.trust ?? 'untrusted',
      })
    }
    if (tm?.onCleanup) {
      try {
        await tm.onCleanup()
      } catch (err) {
        // A leaked worktree is recoverable; a teardown that throws here
        // would leave the session entry behind, which is not.
        this.host.tracer.event('nexus_teammate_cleanup_failed', {
          attrs: {
            sessionId,
            error: err instanceof Error ? err.message : String(err),
          },
        })
      }
    }
    this.aborts.delete(sessionId)
    const unread = this.mailbox.clear(sessionId)
    if (tm?.spawnerSessionId) {
      // Its final frames (a report, the notice below) are written after this
      // point, and may be the last traffic the lead's inbox ever gets: keep
      // it polled until they are read.
      this.drainingLeads.set(tm.spawnerSessionId, Date.now())
      this.reportUndelivered(tm, sessionId, unread)
    }
    // The marker is what keeps the tab a READ-ONLY transcript instead of a
    // session `worker.init` would boot afresh. Guarded: a storage failure here
    // must not skip the disposal below (a leaked worker, a stale teammate
    // entry, unrestored lead globals, unreleased tasks).
    let marked = false
    try {
      marked = (await this.host.markSessionShutdown?.(sessionId, Date.now())) === true
    } catch (err) {
      this.host.tracer.event('nexus_teammate_shutdown_mark_failed', {
        attrs: {
          sessionId,
          error: err instanceof Error ? err.message : String(err),
        },
      })
    }
    // Unified disposal (fire C++ stop, clear ports, await dispose, delete).
    await this.host.disposeManagedSession(sessionId, { fireStop: true })
    // Re-asserted AFTER disposal: a late meta write from the live runtime could erase the first
    // marker; after `disposeManagedSession` nothing of the runtime can write again.
    if (marked) {
      try {
        marked = (await this.host.markSessionShutdown?.(sessionId, Date.now())) === true
      } catch (err) {
        this.host.tracer.event('nexus_teammate_shutdown_mark_failed', {
          attrs: {
            sessionId,
            error: err instanceof Error ? err.message : String(err),
          },
        })
      }
    }
    // AFTER disposal, BEFORE anything else touches the filesystem: the slot
    // this teammate installed now points at a transport that rejects.
    this.restoreLeadGlobals(tm)
    // Ordered after the restore on purpose — this writes through the fs.
    //
    // Not when a NAMESAKE is already running: `spawn` admits a new teammate
    // under this one's display name as soon as its status is `stopped` (set
    // at the top of this method), and a lead can Shutdown("Ada") then
    // SpawnTeammate("Ada") in the same turn. Tasks are owned by NAME, so the
    // release here would take the new Ada's claims off a live teammate — the
    // guard `reconcileLost` already applies to a recovered marker.
    if (!this.hasLiveNamesake(tm)) await this.releaseTasksOf(tm)
    this.teammates.delete(sessionId)
    // Marked → the persisted session stays listed as a read-only tab. Not
    // marked (no meta yet, or the write failed) → there is nothing durable
    // that says "do not boot this", so remove the tab rather than leave one
    // whose click would start a fresh, uncoordinated runtime.
    if (marked) this.host.notifySessionUpserted(sessionId)
    else this.host.broadcastSessionRemoved(sessionId)
  }

  /**
   * Reinstall the LEAD's process-global runtime singletons (its own captured snapshot) after a
   * teammate in the same realm is disposed. Security: this cannot widen a surviving untrusted teammate's
   * boundary; that check reads the teammate's own session options, and the fs can only add a denial.
   */
  private restoreLeadGlobals(tm: TeammateEntry | undefined): void {
    const lead = tm?.leadGlobals
    if (!lead) return
    installProcessFs(lead.fs)
    if (lead.conversationStore) setConversationStore(lead.conversationStore)
    setActiveSidechainStore(lead.sidechainStore)
  }

  /**
   * Return a departing teammate's unfinished claimed tasks to `pending` with the owner cleared to `''`
   * (not `undefined`, which JSON drops). Completed rows and others' claims are untouched.
   */
  async releaseTasksOf(tm: TeammateEntry | undefined): Promise<void> {
    if (!tm) return
    const registry = getTeamRegistry()
    if (!registry || !registry.getTeam(tm.teamName)) return
    // Both spellings: the lead assigns by DISPLAY name, and a name with no
    // ASCII of its own claims under its derived member key.
    const mine = new Set([tm.name, tm.key].filter(Boolean))
    for (const task of registry.listTasks(tm.teamName)) {
      if (!task.owner || !mine.has(task.owner)) continue
      if (task.status === 'completed') continue
      try {
        await registry.updateTask(tm.teamName, task.id, {
          owner: '',
          status: 'pending',
        })
      } catch (err) {
        // A stale row is a worse outcome than a noisy log, but not worth
        // failing a teardown over.
        this.host.tracer.event('nexus_teammate_task_release_failed', {
          attrs: {
            sessionId: tm.key,
            task: task.id,
            error: err instanceof Error ? err.message : String(err),
          },
        })
      }
    }
  }

  /**
   * Whether another RUNNING teammate of the same lead answers to this one's
   * display name or member key — the successor spawned under its name while
   * its teardown was still in flight (see `teardown`).
   */
  private hasLiveNamesake(tm: TeammateEntry | undefined): boolean {
    if (!tm) return false
    for (const other of this.teammates.values()) {
      if (other === tm || other.status === 'stopped') continue
      if (other.spawnerSessionId !== tm.spawnerSessionId) continue
      if (other.name === tm.name || other.key === tm.key) return true
    }
    return false
  }
}
