import { teammateSpawnTimeFromId } from '../../utils/sidechainStoragePaths'
import { implicitTeamIdFor } from '../../team/teamTypes'
import type { TeamCoordinatorHost } from './teamCoordinatorHost'
import type { TeammateEntry } from './teammateRecords'

/** A teammate that did not survive a browser restart (see `reconcileLost`). */
export type LostTeammate = {
  sessionId: string
  teamName: string
  name: string
  key: string
  lostAt: number
}

/** The member key inside a teammate id: `teammate-<team>-<key>-<ts>`
 *  (`TeamCoordinator.spawn`). Null when the id is not of that team. */
export function memberKeyFromTeammateId(
  sessionId: string,
  teamName: string,
): string | null {
  const prefix = `teammate-${teamName}-`
  if (!sessionId.startsWith(prefix)) return null
  const key = sessionId.slice(prefix.length).replace(/-\d+$/, '')
  return key || null
}

/**
 * Contract: the teammates a lead had on record that did not survive a restart: finding and
 * marking them, and the reason an address to one is refused. Owns nothing; writes `lost`.
 */
export class LostTeammates {
  constructor(
    private readonly host: TeamCoordinatorHost,
    private readonly teammates: ReadonlyMap<string, TeammateEntry>,
    private readonly lost: Map<string, LostTeammate[]>,
    private readonly releaseTasksOf: (tm: TeammateEntry | undefined) => Promise<void>,
  ) {}

  /**
   * A bound lead's teammates on record that are not running (lost to a restart): mark each shutdown with
   * `lostAt`, hand back its tasks and remember it for `AgentList` / `SendMessage` / `Shutdown`. A
   * `shutdown` child with `lostAt` is recovered again; one without was ended on purpose. Returns the
   * display names it settled.
   */
  async reconcileLost(
    headSessionId: string,
    children: ReadonlyArray<{
      sessionId: string
      teammateName?: string
      shutdown: boolean
      lostAt?: number
    }>,
  ): Promise<string[]> {
    const teamName = implicitTeamIdFor(headSessionId)
    const known = new Set((this.lost.get(headSessionId) ?? []).map(l => l.sessionId))
    // Names a RUNNING teammate of this lead answers to. A recovered marker is
    // historical: releasing "worker-a"'s tasks when a NEW worker-a already
    // holds them would take the work off a live teammate.
    const live = new Set<string>()
    for (const tm of this.teammates.values()) {
      if (tm.spawnerSessionId !== headSessionId) continue
      live.add(tm.name)
      live.add(tm.key)
    }
    // The newest spawn per member key among this lead's children: a marker
    // recovered from an earlier restart is superseded by any later namesake
    // (see `spawn`), whatever became of that one.
    const newestSpawn = new Map<string, number>()
    for (const child of children) {
      const key = memberKeyFromTeammateId(child.sessionId, teamName)
      const at = teammateSpawnTimeFromId(child.sessionId)
      if (key && at !== null && at > (newestSpawn.get(key) ?? -1)) newestSpawn.set(key, at)
    }
    /** Lost now — nothing on disk says so yet. */
    const found: LostTeammate[] = []
    /** Lost on an earlier restart; only the REASON has to come back. */
    const recovered: LostTeammate[] = []
    for (const child of children) {
      if (this.teammates.has(child.sessionId)) continue
      if (known.has(child.sessionId)) continue
      if (this.host.getSessionWorker(child.sessionId)) continue
      // Marked shutdown with no `lostAt` = its lead ended it on purpose.
      if (child.shutdown && typeof child.lostAt !== 'number') continue
      const key = memberKeyFromTeammateId(child.sessionId, teamName)
      if (!key) continue
      if (
        child.shutdown &&
        (newestSpawn.get(key) ?? -1) > (teammateSpawnTimeFromId(child.sessionId) ?? -1)
      ) {
        continue
      }
      const entry: LostTeammate = {
        sessionId: child.sessionId,
        teamName,
        name: child.teammateName || key,
        key,
        // Keep a recovered one's ORIGINAL loss time: the roster sorts by it,
        // and re-stamping it would reorder the strip on every restart.
        lostAt: child.lostAt ?? Date.now(),
      }
      if (child.shutdown) recovered.push(entry)
      else found.push(entry)
    }
    const settled = [...found, ...recovered]
    if (settled.length === 0) return []
    this.lost.set(headSessionId, [
      ...(this.lost.get(headSessionId) ?? []),
      ...settled,
    ])
    for (const gone of found) {
      try {
        if (
          await this.host.markSessionShutdown?.(gone.sessionId, gone.lostAt, {
            lost: true,
          })
        ) {
          this.host.notifySessionUpserted(gone.sessionId)
        }
      } catch (err) {
        this.host.tracer.event('nexus_teammate_shutdown_mark_failed', {
          attrs: {
            sessionId: gone.sessionId,
            error: err instanceof Error ? err.message : String(err),
          },
        })
      }
    }
    for (const gone of settled) {
      if (live.has(gone.name) || live.has(gone.key)) continue
      // Idempotent (a second pass finds no task under that owner), and it is
      // the ONLY release a teammate the per-tab gate marked ever gets: that
      // path writes the marker and disposes nothing, so its tasks would
      // otherwise sit `in_progress` under a dead owner for good.
      await this.releaseTasksOf({
        teamName: gone.teamName,
        name: gone.name,
        key: gone.key,
        spawnerSessionId: headSessionId,
        status: 'stopped',
        startedAt: gone.lostAt,
      })
    }
    this.host.tracer.event('nexus_teammates_lost_to_restart', {
      attrs: {
        headSessionId,
        count: found.length,
        recovered: recovered.length,
      },
    })
    return settled.map(g => g.name)
  }

  /** The reason to give for an address that names a lost teammate. */
  lostReason(team: string, memberName: string): string | null {
    for (const list of this.lost.values()) {
      const gone = list.find(
        l => l.teamName === team && (l.name === memberName || l.key === memberName),
      )
      if (gone) {
        return (
          `"${gone.name}" is no longer running: it was lost when the app restarted ` +
          `(teammates do not survive a restart — this is not a provider failure). ` +
          `Its transcript is kept read-only and its tasks were released; spawn a new teammate to continue.`
        )
      }
    }
    return null
  }
}
