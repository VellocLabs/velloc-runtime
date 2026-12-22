/**
 * Contract: the records TeamCoordinator keeps per teammate (the live entry, the retired one) and
 * the member key a lead's own inbox is filed under. (F-20)
 */
import type { OwnerRuntimeGlobals } from './taskTypes'
import type { TeamMessageTrust } from '../../team/teamTypes'

/** In-memory record of a spawned teammate, keyed by its sessionId. */
export type TeammateEntry = {
  teamName: string
  /** Display name — what the lead typed and the user sees; any language. */
  name: string
  /** Member key (`memberKey.ts`): session id, mailbox dir, frame address.
   *  Unique among this lead's running teammates. */
  key: string
  spawnerSessionId?: string
  status: 'active' | 'idle' | 'stopped'
  startedAt: number
  /** Trust of the provider this teammate was spawned onto, captured AT SPAWN
   *  so a later settings flip cannot retroactively re-label a session that is
   *  already running (and has already read files) under the old answer. */
  trust?: TeamMessageTrust
  /** Release the teammate's isolated worktree, if it got one. Run at
   *  teardown. */
  onCleanup?: () => void | Promise<void>
  /** The RAW final text (no interrupted prefix) of the last `turn_end`
   *  reported for this teammate, and the uuid of the assistant message it
   *  came from when the host can name one — see `reportTurnEnd`. */
  lastReportedText?: string
  lastReportedUuid?: string
  /**
   * Set when a Stop on the lead interrupted this teammate's CURRENT turn
   * (`interruptTeammatesOf`). The turn does not always resolve `aborted` — an
   * interrupt that lands between two steps lets it settle `completed` — so
   * the loop reads this flag as well as the status before it reports. Reset
   * at the start of every turn.
   */
  interruptRequested?: boolean
  /** Counts turns and tool starts, so `reportTurnEnd` can tell whether this
   *  turn's last tool call was the `SendMessage` that already reported to
   *  the lead (see there). */
  turnSeq?: number
  toolSeq?: number
  /** `turnSeq` / `toolSeq` at this teammate's latest `SendMessage` to the
   *  lead. */
  leadMessageAt?: { turnSeq: number; toolSeq: number }
  /** False from spawn until `retireStaleInbox` has cleared frames left for an
   *  EARLIER teammate under the same member key; the poller skips it until
   *  then. Absent = ready. */
  inboxReady?: boolean
  /**
   * The LEAD's process-global runtime singletons, snapshotted at spawn and
   * reinstalled at `teardown` — see `restoreLeadGlobals`.
   */
  leadGlobals?: OwnerRuntimeGlobals
}

/** The member name a lead's own inbox is filed under. */
export const TEAM_LEAD_MEMBER_KEY = 'team-lead'

/**
 * A teammate this coordinator ended ITSELF (`teardown`), kept after its live
 * entry is deleted. Per realm, like `lost`: a browser restart forgets it,
 * which is exactly what "lost to a restart" means.
 */
export type RetiredTeammate = {
  headSessionId?: string
  /** Trust captured at spawn — see `TeammateEntry.trust`. */
  trust: TeamMessageTrust
}
