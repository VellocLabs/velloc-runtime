import type { MailboxEntry } from '../../team/TeamMailbox'
import type { TeamMailboxStore, AppendableFrame } from '../../team/TeamMailboxStore'
import type { MailboxPoller } from '../../team/MailboxPoller'
import { parseTeamMessageEnvelope } from '../../team/parseTeamFrame'
import type { TeamMessageTrust } from '../../team/teamTypes'
import type { TeamCoordinatorHost } from './teamCoordinatorHost'
import { TEAM_LEAD_MEMBER_KEY } from './teammateRecords'
import type { TeammateEntry } from './teammateRecords'

/** Prefix on a report whose turn was cut short by a Stop on the lead. The
 *  text after it is a fragment, not an answer, and the lead must not treat
 *  it as finished work. */
export const TURN_INTERRUPTED_PREFIX =
  '[turn interrupted — the work below is unfinished] '

/**
 * Contract: the frames a teammate's lead gets about it: its turn-end report and the
 * `[not delivered]` notices for messages it never read. Writes through the mailbox router.
 */
export class TeammateReports {
  constructor(
    private readonly host: TeamCoordinatorHost,
    private readonly teammates: ReadonlyMap<string, TeammateEntry>,
    private readonly ensureStore: () => TeamMailboxStore | null,
    private readonly appendFrame: (
      leadDir: string,
      store: TeamMailboxStore,
      frame: AppendableFrame,
      fallbackSessionId?: string,
    ) => void,
    private readonly trustOf: (sessionId: string) => TeamMessageTrust,
    private readonly getPoller: () => MailboxPoller | null,
  ) {}

  private get poller(): MailboxPoller | null {
    return this.getPoller()
  }

  /**
   * Append a `turn_end` frame to the lead's inbox with the teammate's final
   * assistant text. Silent when the teammate has no lead directory or the
   * turn produced no text — an empty report is noise, not information.
   */
  reportTurnEnd(sessionId: string, interrupted = false): void {
    const tm = this.teammates.get(sessionId)
    if (!tm?.spawnerSessionId) return
    const leadDir = this.host.getSessionDirectory(tm.spawnerSessionId)
    const store = this.ensureStore()
    if (!leadDir || !store) return
    // The teammate already reported with `SendMessage`, and that was the
    // LAST thing it did this turn: the final text is a restatement of it.
    // Sending it too cost the lead a whole turn per report ("same content,
    // nothing new") — every SendMessage-capable teammate of one run did
    // it. A SendMessage followed by more work still reports: the
    // final text then carries what came after.
    if (
      !interrupted &&
      tm.leadMessageAt !== undefined &&
      tm.leadMessageAt.turnSeq === tm.turnSeq &&
      tm.leadMessageAt.toolSeq === (tm.toolSeq ?? 0)
    ) {
      this.host.tracer.event('nexus_teammate_report_already_sent', {
        attrs: { sessionId },
      })
      return
    }
    const text = this.host.getFinalAssistantText(sessionId)
    if (!text) return
    // Do not re-report an earlier turn's text as a new completion: compare by message uuid when the
    // host names it (else the raw text).
    const uuid = this.host.getFinalAssistantMessageUuid?.(sessionId)
    const sameAsReported =
      uuid !== undefined
        ? uuid === tm.lastReportedUuid
        : text === tm.lastReportedText
    if (sameAsReported) return
    tm.lastReportedText = text
    tm.lastReportedUuid = uuid
    const body = interrupted ? `${TURN_INTERRUPTED_PREFIX}${text}` : text

    this.appendFrame(leadDir, store, {
      from: { name: tm.key, role: 'member', display: tm.name, sessionId },
      to: { name: TEAM_LEAD_MEMBER_KEY },
      kind: 'turn_end',
      trust: this.trustOf(sessionId),
      body,
      meta: { childSessionId: sessionId },
    })
  }

  /**
   * Tell the lead which messages a stopping teammate never read, then mark
   * them read so they cannot surface later under the same member key. Before
   * this they vanished silently: the lead believed a rebase request had
   * arrived, waited on it, and did the rebase itself 80 minutes later.
   * Senders only — the bodies may be a peer's untrusted text.
   */
  reportUndelivered(
    tm: TeammateEntry,
    sessionId: string,
    unread: readonly MailboxEntry[],
  ): void {
    if (unread.length === 0) return
    for (const entry of unread) {
      try {
        entry.ack?.()
      } catch {
        // cursor only
      }
    }
    this.noticeUndelivered(
      tm,
      sessionId,
      unread.map(e => parseTeamMessageEnvelope(e.prompt)?.fromDisplay ?? 'unknown'),
      `were still unread when it stopped. It never saw them`,
    )
  }

  /**
   * Frames left unread under this member key BEFORE the teammate was spawned belonged to an earlier
   * teammate: mark them read and tell the lead before the poller serves the inbox. Later frames are kept.
   */
  async retireStaleInbox(sessionId: string): Promise<void> {
    const tm = this.teammates.get(sessionId)
    if (!tm) return
    try {
      const leadDir = tm.spawnerSessionId
        ? this.host.getSessionDirectory(tm.spawnerSessionId)
        : null
      const store = this.ensureStore()
      if (!leadDir || !store || !this.poller) return
      const cursor = await store.readCursor(leadDir, tm.key)
      const stale = (await store.readAfter(leadDir, tm.key, cursor.deliveredSeq))
        .filter(frame => frame.ts < tm.startedAt)
      if (stale.length === 0) return
      await this.poller.ack(
        { leadSessionDir: leadDir, memberKey: tm.key },
        stale[stale.length - 1]!.seq,
      )
      this.noticeUndelivered(
        tm,
        sessionId,
        stale.map(frame => frame.from.display ?? frame.from.name),
        `were addressed to an EARLIER teammate named ${tm.name} and never read. The new ${tm.name} will not see them`,
      )
    } catch (err) {
      this.host.tracer.event('nexus_teammate_inbox_retire_failed', {
        attrs: {
          sessionId,
          error: err instanceof Error ? err.message : String(err),
        },
      })
    } finally {
      tm.inboxReady = true
      this.poller?.kick()
    }
  }

  /** One `[not delivered]` notice to a teammate's lead: how many frames,
   *  from whom (never their bodies — a body may be a peer's untrusted text),
   *  and what became of them. */
  private noticeUndelivered(
    tm: TeammateEntry,
    sessionId: string,
    senders: readonly string[],
    fate: string,
  ): void {
    const leadDir = tm.spawnerSessionId
      ? this.host.getSessionDirectory(tm.spawnerSessionId)
      : null
    const store = this.ensureStore()
    if (!leadDir || !store) return
    this.appendFrame(leadDir, store, {
      from: { name: tm.key, role: 'member', display: tm.name, sessionId },
      to: { name: TEAM_LEAD_MEMBER_KEY },
      kind: 'system',
      trust: this.trustOf(sessionId),
      body:
        `[not delivered] ${senders.length} message(s) sent to ${tm.name} ${fate} ` +
        `(from: ${[...new Set(senders)].join(', ')}). Send again whatever still matters — to another teammate, or handle it yourself.`,
      meta: { childSessionId: sessionId, undelivered: senders.length },
    })
  }
}
