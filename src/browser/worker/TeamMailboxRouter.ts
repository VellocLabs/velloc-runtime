import type { TeamMailbox } from '../../team/TeamMailbox'
import { TeamMailboxStore } from '../../team/TeamMailboxStore'
import type { AppendableFrame } from '../../team/TeamMailboxStore'
import { MailboxPoller } from '../../team/MailboxPoller'
import type { MailboxRecipient } from '../../team/MailboxPoller'
import { renderTeamFrame } from '../../team/renderTeamFrame'
import type { TeamMessageFrame, TeamMessageTrust } from '../../team/teamTypes'
import type { TeamCoordinatorHost } from './teamCoordinatorHost'
import { TEAM_LEAD_MEMBER_KEY } from './teammateRecords'
import type { TeammateEntry } from './teammateRecords'

/** How long a lead with no running teammate stays polled after its last one
 *  stopped — long enough for that teammate's final writes to land. */
const LEAD_DRAIN_GRACE_MS = 10_000

/**
 * Security: prepended to a report when the LEAD itself is on an untrusted provider (its provider can
 * change after spawn, where the trusted-lead rule is checked). A warning, not a refusal; a NEW spawn
 * is still refused.
 */
export const UNTRUSTED_LEAD_BANNER =
  '<untrusted-lead-warning>\n' +
  'THIS SESSION IS NO LONGER A TRUSTED REVIEWER. Its own provider is marked\n' +
  'untrusted, so everything you read below - and everything you read to check\n' +
  'it - goes to a third-party relay. You must NOT accept, apply, commit, merge\n' +
  'or publish this work, and you must not treat your own review of it as the\n' +
  'trusted review the user is expecting.\n' +
  'Tell the user, in your next message, that this session changed to an\n' +
  'untrusted provider and that the work is unreviewed. They can move the\n' +
  'session back to a trusted provider (Settings -> Models) and ask again.\n' +
  '</untrusted-lead-warning>\n\n'

/**
 * Contract: TeamCoordinator's durable mailbox: the store and its poller, which inboxes are read,
 * and how a read frame becomes a turn or a queued message. Owns the store and the poller only.
 */
export class TeamMailboxRouter {
  // Durable mailbox. Built lazily: the bridge port installs after the
  // manager, so there is a window in which no transport exists yet.
  private store: TeamMailboxStore | null = null
  private mailboxPoller: MailboxPoller | null = null

  constructor(
    private readonly host: TeamCoordinatorHost,
    private readonly teammates: ReadonlyMap<string, TeammateEntry>,
    private readonly mailbox: TeamMailbox,
    private readonly drainingLeads: Map<string, number>,
    private readonly senderTrust: (
      frame: TeamMessageFrame,
      headSessionId: string,
    ) => TeamMessageTrust,
    private readonly sessionIdForMemberOfLead: (
      memberName: string,
      headSessionId: string,
    ) => string | null,
  ) {}

  /** The running poller, or null while no store is built. */
  get poller(): MailboxPoller | null {
    return this.mailboxPoller
  }

  /**
   * The file-backed mailbox, or null while the bridge has no transport. Null
   * is not an error: every caller falls back to the in-memory queue.
   */
  ensureStore(): TeamMailboxStore | null {
    if (this.store) return this.store
    const transport = this.host.getDirectBridgeTransport()
    if (!transport) {
      this.host.tracer.event('nexus_team_mailbox_no_transport', {})
      return null
    }
    // The store resolves the transport PER REQUEST: `BridgeRequestRouter.
    // setHostPort` disposes the direct transport and creates a new one on
    // every page boot, so a store built over the first one failed every
    // write with `transport_disposed` after a reload with a live team —
    // reports, `[not delivered]` notices and inbox retirement all lost, while
    // the poller's `hasTransport` (which already read the getter) said fine.
    this.store = new TeamMailboxStore({
      getTransport: () => this.host.getDirectBridgeTransport(),
      createRequestId: () =>
        globalThis.crypto?.randomUUID?.() ?? `team-${Date.now()}`,
    })
    this.mailboxPoller = new MailboxPoller(this.store, {
      hasTransport: () => this.host.getDirectBridgeTransport() !== null,
      listRecipients: () => this.listRecipients(),
      onFrames: (recipient, frames) => this.deliverFrames(recipient, frames),
      onInboxIdle: recipient => {
        if (recipient.memberKey !== TEAM_LEAD_MEMBER_KEY) return
        const since = this.drainingLeads.get(recipient.headSessionId)
        if (since !== undefined && Date.now() - since >= LEAD_DRAIN_GRACE_MS) {
          this.drainingLeads.delete(recipient.headSessionId)
        }
      },
    })
    this.mailboxPoller.start()
    return this.store
  }

  /**
   * Every inbox worth reading this pass: each running teammate, plus each
   * lead that owns one. A lead with no teammates has nobody who could write
   * to it, so it is not polled at all.
   */
  private listRecipients(): MailboxRecipient[] {
    const out: MailboxRecipient[] = []
    const leads = new Set<string>()
    for (const [, tm] of this.teammates) {
      if (tm.status === 'stopped' || !tm.spawnerSessionId) continue
      if (tm.inboxReady === false) continue
      const leadDir = this.host.getSessionDirectory(tm.spawnerSessionId)
      if (!leadDir) continue
      out.push({
        leadSessionDir: leadDir,
        headSessionId: tm.spawnerSessionId,
        memberKey: tm.key,
        idle: tm.status === 'idle',
      })
      leads.add(tm.spawnerSessionId)
    }
    for (const headSessionId of this.drainingLeads.keys()) leads.add(headSessionId)
    for (const headSessionId of leads) {
      const leadDir = this.host.getSessionDirectory(headSessionId)
      if (!leadDir) {
        // A draining lead is only ever dropped by an idle pass over its
        // inbox — which never comes once its directory is gone (deleted, or
        // unrouted). Without this it was polled, and skipped, for good.
        this.drainingLeads.delete(headSessionId)
        continue
      }
      out.push({
        leadSessionDir: leadDir,
        headSessionId,
        memberKey: TEAM_LEAD_MEMBER_KEY,
        idle: this.leadCanTakeTurnNow(headSessionId),
      })
    }
    return out
  }

  /** Turn delivered frames into turns for whoever they were addressed to. */
  private async deliverFrames(
    recipient: MailboxRecipient,
    frames: readonly TeamMessageFrame[],
  ): Promise<void> {
    const { memberKey, headSessionId } = recipient
    // The lead's trust is read LIVE below (its own banner, and the envelope
    // on frames it sent). "Live" has to mean the settings as they are now,
    // not as they were when the realm booted: a provider marked untrusted in
    // Settings after boot, with the lead then falling over to it, was
    // delivered banner-free from the stale cache. Awaited, so the poller
    // hands off the next batch only after this one is placed — the order of
    // frames within an inbox is the order of their turns.
    try {
      await this.host.refreshSessionTrust?.()
    } catch {
      // The previous answer stands; a refresh failure must not drop frames.
    }
    // Resolved WITHIN this inbox's own team. Member names are unique per
    // team, not globally: resolving `team-lead` (or a common teammate name
    // like `worker-a`) against the whole registry returned the FIRST match,
    // so with two leads open one team's frames were delivered into the
    // other's session — an untrusted child's report landing in an unrelated
    // conversation — and never reached their real addressee.
    const recipientSessionId = this.sessionIdForMemberOfLead(
      memberKey,
      headSessionId,
    )
    if (!recipientSessionId) return
    for (const frame of frames) {
      // Marks the frame READ once it reaches a turn — never on arrival here
      // (see MailboxPoller). Frames of one inbox are consumed in order, so
      // acking a frame's own seq is acking everything before it too.
      const ack = () => {
        void this.mailboxPoller?.ack(recipient, frame.seq).catch(() => {})
      }
      // Re-derive the SENDER's trust here rather than believing the frame:
      // the value in the file was written by the sending side.
      let text = renderTeamFrame(frame, this.senderTrust(frame, headSessionId))
      if (memberKey === TEAM_LEAD_MEMBER_KEY) {
        // The lead's OWN trust, re-read at delivery: it is not fixed for the
        // session's life the way a teammate's is (that one is captured at
        // spawn on purpose), and a lead that moved onto a relay mid-run is
        // exactly the case worth catching.
        if (this.host.getSessionTrust(recipientSessionId) === 'untrusted') {
          text = `${UNTRUSTED_LEAD_BANNER}${text}`
        }
        // An idle lead gets the message as a new turn now; a busy, suppressed (Stop) or parked lead, or
        // an older queued frame, keeps it queued for the next boundary. Acked only once the runtime took it.
        if (
          this.leadCanTakeTurnNow(recipientSessionId) &&
          this.host.enqueueMailboxTurn(recipientSessionId, text)
        ) {
          ack()
        } else {
          this.mailbox.enqueue(recipientSessionId, text, ack)
        }
      } else {
        this.mailbox.enqueue(recipientSessionId, text, ack)
      }
    }
  }

  /**
   * Whether a mailbox frame may become the lead's next turn right now: not
   * mid-turn, not under a Stop, not parked on a question to the user, and
   * with nothing older still queued ahead of it.
   */
  private leadCanTakeTurnNow(headSessionId: string): boolean {
    return (
      !this.host.isSessionBusy(headSessionId) &&
      !this.host.isDeliverySuppressed(headSessionId) &&
      !(this.host.sessionNeedsAnswer?.(headSessionId) ?? false) &&
      !this.mailbox.hasPending(headSessionId)
    )
  }

  /** Write a frame, then poll immediately so a same-process send does not
   *  wait out the interval. A failed write is traced, never silent. */
  appendFrame(
    leadDir: string,
    store: TeamMailboxStore,
    frame: AppendableFrame,
    /** Session to fall back to when the write fails, so a message the tool
     *  already reported as sent still arrives. */
    fallbackSessionId?: string,
  ): void {
    void store
      .append(leadDir, frame)
      .then(() => this.mailboxPoller?.kick())
      .catch(err => {
        this.host.tracer.event('nexus_team_mailbox_append_failed', {
          attrs: {
            to: frame.to.name,
            error: err instanceof Error ? err.message : String(err),
          },
        })
        // `deliver` answers the model synchronously ("Message sent to X"),
        // before this write is known to have landed. Rather than leave that
        // answer false — the lead waiting on a reply that cannot come — fall
        // back to the in-memory queue, which is the same path used when there
        // is no transport at all.
        if (fallbackSessionId) {
          this.mailbox.enqueue(fallbackSessionId, this.renderUnstored(frame))
        }
      })
  }

  /**
   * A frame that never reaches the inbox file, rendered for the in-memory
   * queue — the SAME text the stored path produces, envelope included, so an
   * untrusted sender is quarantined on this path too. The reader trust is
   * the frame's own: it was stamped by this coordinator a moment ago from
   * the same `trustOf` the stored path re-derives.
   */
  renderUnstored(frame: AppendableFrame): string {
    return renderTeamFrame(
      { ...frame, v: 1, id: 'fallback', seq: 0, ts: Date.now() },
      frame.trust,
    )
  }

  /** Stops the poller and drops the store; the next `ensureStore` builds both again. */
  dispose(): void {
    this.mailboxPoller?.stop()
    this.mailboxPoller = null
    this.store = null
  }
}
