/**
 * Contract: what this person's own windows show about their sharing (F-47),
 * worked out from the stored state and what is happening now. Amounts are
 * hundredths of a US cent, times unix seconds.
 *
 * Security: no key, knock value, redeem code or link is in it, and nothing of
 * what anyone sent.
 */
import type { ShareSystem, ShareTier } from '../wire'
import { hasEnded, isExpired, isOpen, openReplacement, peopleCount } from './people'
import type { RelayLinkState } from './relayLink'
import type { RefusingProvider, RunningReply } from './sharingHub'
import { identityOf, type ShareCredential, type ShareInvite, type ShareState } from './shareState'
import { MICROS_PER_UNIT, NO_SPENDING, cumulativeReached, dailyTotalReached, dayEndOf, spentToday } from './spending'

/**
 * `invited`: a new invite of their own is waiting to be used; `lapsed`: it was
 * not used in time and their old computer is gone. The last four are over.
 */
export type PersonStanding = 'awaiting' | 'invited' | 'lapsed' | 'active' | 'expired' | 'revoked' | 'declined' | 'left'

export type PersonView = {
  id: string
  name: string
  nameTyped: boolean
  /** What they call themselves, when that is not `name`. */
  ownName: string | null
  system: ShareSystem | null
  isNew: boolean
  /** The invite with several places they came by. */
  group: string | null
  standing: PersonStanding
  paused: boolean
  /** A reply is in progress. */
  using: boolean
  tier: ShareTier
  dailyAllowance: number
  usedToday: number
  /** 0: never. */
  lastUsedAt: number
  joinedAt: number
  redeemedAt: number
  sharingEnds: number
  endedAt: number
  /** The invite that is waiting for them, with `invited`. */
  invite: { id: string; useBy: number } | null
}

/** An invite that is not for an existing person: one place nobody used, or several with people or places left. */
export type InviteView = {
  id: string
  label: string
  places: number
  used: number
  useBy: number
  /** Someone can still join by it. */
  open: boolean
  tier: ShareTier
  dailyAllowance: number
  sharingEnds: number
}

/** `relay`: nobody can connect. `limits`: one or both totals are reached. */
export type SharerAttention =
  | { kind: 'relay' }
  | { kind: 'awaiting'; id: string; name: string }
  | { kind: 'limits'; cumulative: boolean; daily: boolean }
  | { kind: 'provider'; id: string; label: string }

export type SharerView = {
  relay: RelayLinkState
  using: { people: number; only: { name: string; modelName: string } | null }
  /** Most pressing first. Empty while sharing is off. */
  attention: SharerAttention[]
  rules: Pick<ShareState, 'sharerName' | 'effortCapped' | 'totalDailyLimit' | 'cumulativeLimit' | 'peopleLimit' | 'spotCount'>
  today: { used: number; resetsAt: number }
  /** `since` is 0 while nothing was counted. */
  cumulative: { used: number; since: number }
  /** Models a person can use now. */
  models: number
  /** Everyone and every place that counts towards the people limit, and how many of them are places. */
  people: { count: number; unusedPlaces: number }
  spotsInUse: number
  /** This version can connect two computers without the relay. */
  direct: boolean
  roster: PersonView[]
  invites: InviteView[]
}

export type SharerViewInput = {
  state: ShareState
  nowMs: number
  /** Sharing is on. */
  serving: boolean
  relay: RelayLinkState
  running: readonly RunningReply[]
  refusing: readonly RefusingProvider[]
  offered: number
  spotsInUse: number
}

const units = (micros: number): number => Math.floor(micros / MICROS_PER_UNIT)
const RELAY_DOWN: readonly RelayLinkState[] = ['unreachable', 'replaced', 'refused']

function standingFor(credential: ShareCredential, waiting: ShareInvite | undefined, now: number): PersonStanding {
  if (waiting) return 'invited'
  if (hasEnded(credential)) return credential.status
  if (isExpired(credential, now)) return 'expired'
  if (credential.deviceKey === null) return 'lapsed'
  return credential.status
}

export function sharerView(input: SharerViewInput): SharerView {
  const { state, nowMs, running } = input
  const now = Math.floor(nowMs / 1000)
  const today = spentToday(state, nowMs)
  const { cumulative, since } = state.spending ?? NO_SPENDING
  const busy = new Set(running.map(reply => reply.credentialId))
  const listed = state.credentials.filter(credential => !credential.hidden)

  const roster = listed.map((credential): PersonView => {
    const waiting = openReplacement(state, credential.id, now)
    const { id, name, nameTyped, system, isNew, group, paused, tier, dailyAllowance, lastUsedAt, joinedAt, redeemedAt, sharingEnds, endedAt } = credential
    return {
      id, name, nameTyped, system, isNew, group, paused, tier, dailyAllowance, lastUsedAt, joinedAt, redeemedAt, sharingEnds, endedAt,
      ownName: credential.ownName === name ? null : credential.ownName,
      standing: standingFor(credential, waiting, now),
      using: busy.has(id),
      usedToday: units(today.of(identityOf(credential))),
      invite: waiting ? { id: waiting.id, useBy: waiting.useBy } : null,
    }
  })
  const over: readonly PersonStanding[] = ['expired', 'revoked', 'declined', 'left']
  const groupsWithPeople = new Set(roster.filter(person => !over.includes(person.standing)).map(person => person.group))

  const invites = state.invites.flatMap((invite): InviteView[] => {
    if (invite.forCredential !== null) return []
    const { id, label, places, used, useBy, tier, dailyAllowance, sharingEnds, cancelled } = invite
    const open = isOpen(invite, now) && used < places
    // A one-place invite stays until it is used, renewed or cancelled: that it lapsed is worth knowing.
    const shown = places === 1 ? used === 0 && !cancelled : open || groupsWithPeople.has(id)
    return shown ? [{ id, label, places, used, useBy, open, tier, dailyAllowance, sharingEnds }] : []
  })

  const attention: SharerAttention[] = []
  if (input.serving) {
    if (RELAY_DOWN.includes(input.relay)) attention.push({ kind: 'relay' })
    for (const { id, name, standing } of roster) if (standing === 'awaiting') attention.push({ kind: 'awaiting', id, name })
    const reached = { cumulative: cumulativeReached(state), daily: dailyTotalReached(state, nowMs) }
    if (reached.cumulative || reached.daily) attention.push({ kind: 'limits', ...reached })
    for (const provider of input.refusing) attention.push({ kind: 'provider', ...provider })
  }

  const only = busy.size === 1 ? running[running.length - 1]! : null
  const onlyName = only && state.credentials.find(credential => credential.id === only.credentialId)?.name
  const count = peopleCount(state, now)
  const { sharerName, effortCapped, totalDailyLimit, cumulativeLimit, peopleLimit, spotCount } = state
  return {
    relay: input.relay,
    using: { people: busy.size, only: only && onlyName ? { name: onlyName, modelName: only.modelName } : null },
    attention,
    rules: { sharerName, effortCapped, totalDailyLimit, cumulativeLimit, peopleLimit, spotCount },
    today: { used: units(today.total), resetsAt: Math.floor(dayEndOf(nowMs) / 1000) },
    cumulative: { used: units(cumulative), since },
    models: input.offered,
    people: { count, unusedPlaces: count - peopleCount({ ...state, invites: [] }, now) },
    spotsInUse: input.spotsInUse,
    direct: false,
    roster,
    invites,
  }
}
