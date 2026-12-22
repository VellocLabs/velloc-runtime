import { getTeamRegistry } from '../../team/TeamRegistry'
import type { TeamMessageFrame, TeamMessageTrust } from '../../team/teamTypes'
import type { TeamCoordinatorHost } from './teamCoordinatorHost'
import { TEAM_LEAD_MEMBER_KEY } from './teammateRecords'
import type { RetiredTeammate, TeammateEntry } from './teammateRecords'

/**
 * Contract: who a member name or a frame's sender is within TeamCoordinator's teams: the running
 * session it resolves to, and the trust a reader gives it. Reads the coordinator's maps; owns none.
 */
export class TeamMemberDirectory {
  constructor(
    private readonly host: TeamCoordinatorHost,
    private readonly teammates: ReadonlyMap<string, TeammateEntry>,
    private readonly retired: ReadonlyMap<string, RetiredTeammate>,
  ) {}

  /**
   * A session's trust class. A teammate's answer is the one CAPTURED at
   * spawn, not a fresh read: the child is already running under the rules
   * that answer produced, so re-deriving it mid-flight could label a
   * locked-down session trusted because the user flipped a setting after it
   * started. Anything else (the lead) falls through to the live settings.
   */
  trustOf(sessionId: string): TeamMessageTrust {
    return (
      this.teammates.get(sessionId)?.trust ??
      this.retired.get(sessionId)?.trust ??
      this.host.getSessionTrust(sessionId)
    )
  }

  /**
   * Security: the trust a reader gives a frame's sender, from the stamped SESSION id, never the reusable
   * member key. The lead is read live; a teammate's is captured at spawn. No sender session → untrusted.
   */
  senderTrust(
    frame: TeamMessageFrame,
    headSessionId: string,
  ): TeamMessageTrust {
    const sender = frame.from.sessionId
    if (!sender) return 'untrusted'
    if (sender === headSessionId) return this.host.getSessionTrust(sender)
    return (
      this.teammates.get(sender)?.trust ??
      this.retired.get(sender)?.trust ??
      'untrusted'
    )
  }

  /**
   * Member NAME to running sessionId WITHIN one lead's team. `team-lead` (or
   * the lead's own member name) is the lead itself; anything else is one of
   * that lead's teammates.
   *
   * Scoped by lead on purpose — see `deliverFrames`.
   */
  sessionIdForMemberOfLead(
    memberName: string,
    headSessionId: string,
  ): string | null {
    if (
      memberName === TEAM_LEAD_MEMBER_KEY ||
      memberName === 'lead' ||
      memberName ===
        getTeamRegistry()
          ?.listTeams()
          .find(t => t.headSessionId === headSessionId)
          ?.members.find(m => m.isLead)?.name
    ) {
      return headSessionId
    }
    for (const [sid, tm] of this.teammates) {
      if (
        this.isAddressedAs(tm, memberName) &&
        tm.spawnerSessionId === headSessionId &&
        tm.status !== 'stopped'
      ) {
        return sid
      }
    }
    return null
  }

  /** A teammate answers to its member KEY (what frames carry) and to its
   *  DISPLAY name (what the model and the user call it). */
  private isAddressedAs(tm: TeammateEntry, memberName: string): boolean {
    return tm.key === memberName || tm.name === memberName
  }

  /** Member NAME to running sessionId; 'team-lead' resolves to the lead.
   *  Team-scoped by the TEAM id (the `deliver` path, which knows one). */
  private sessionIdForMember(memberName: string): string | null {
    for (const [sid, tm] of this.teammates) {
      if (this.isAddressedAs(tm, memberName) && tm.status !== 'stopped') return sid
    }
    const reg = getTeamRegistry()
    for (const team of reg?.listTeams() ?? []) {
      const lead = team.members.find(m => m.isLead)
      if (
        lead &&
        (memberName === lead.name ||
          memberName === TEAM_LEAD_MEMBER_KEY ||
          memberName === 'lead')
      ) {
        return team.headSessionId ?? null
      }
    }
    return null
  }

  /** The lead session directory that owns a team's mailbox tree. */
  leadDirFor(team: string): string | null {
    const headSessionId = getTeamRegistry()?.getTeam(team)?.headSessionId
    return headSessionId ? this.host.getSessionDirectory(headSessionId) : null
  }

  /**
   * Resolve a `(team, memberName)` to a running session id. Teammates are
   * found in the `teammates` map; the lead resolves to the team record's
   * `headSessionId` (member name matches the lead, or the literal
   * "team-lead" / "lead").
   */
  resolveMemberSessionId(
    team: string,
    memberName: string,
  ): string | null {
    for (const [sid, tm] of this.teammates) {
      if (
        tm.teamName === team &&
        this.isAddressedAs(tm, memberName) &&
        tm.status !== 'stopped'
      ) {
        return sid
      }
    }
    const reg = getTeamRegistry()
    const t = reg?.getTeam(team)
    if (t) {
      const lead = t.members.find((m) => m.isLead)
      if (
        lead &&
        (memberName === lead.name ||
          memberName === 'team-lead' ||
          memberName === 'lead')
      ) {
        return t.headSessionId ?? null
      }
    }
    return null
  }
}
