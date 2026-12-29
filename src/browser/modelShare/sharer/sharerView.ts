/**
 * Contract: what this person's own windows show about their sharing (F-47),
 * worked out from the stored state and what is happening now. Amounts are
 * hundredths of a US cent, times unix seconds.
 *
 * Security: no key, knock value, redeem code, device code or link is in it, and
 * nothing of what anyone sent.
 */
import type { ShareInfo, ShareTier } from '../wire'
import { hasEnded, isExpired, isOpen, openReplacement, peopleCount, shareOf, standingOf } from './people'
import { IN_USE_MS } from './limits'
import type { RelayLinkState } from './relayLink'
import type { LegWay, RefusingProvider, RunningReply } from './sharingHub'
import type { ModelChoice } from './sharedModels'
import { identityOf, type ShareCredential, type ShareInvite, type ShareRules, type ShareState } from './shareState'
import { MICROS_PER_UNIT, limitReached, spentToday } from './spending'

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
  /** What they told when they joined, as far as it is asked for. */
  info: Omit<ShareInfo, 'device'>
  infoTakenBack: boolean
  /** Their computer did not accept what a reply was billed at, and sends no more requests until they do. */
  billRefused: boolean
  /** The bill with them is not here any more: they are served nothing. */
  billLost: boolean
  /** Names of others on the list whose computer gave the same device code. */
  sameComputer: string[]
  isNew: boolean
  /** The share they belong to. */
  share: string
  standing: PersonStanding
  paused: boolean
  /** A reply is in progress, or ended a moment ago and another one can follow. */
  using: boolean
  /** How their computer is connected to this one now; null: it is not. */
  way: LegWay | null
  dailyAllowance: number
  usedToday: number
  /** 0: never. */
  lastUsedAt: number
  joinedAt: number
  redeemedAt: number
  endedAt: number
  /** The invite that is waiting for them, with `invited`. */
  invite: { id: string; useBy: number } | null
}

/** `lapsed`: its link was not used in time; the next copy of it is a new one. `full`: every place is taken. */
export type LinkStanding = 'open' | 'lapsed' | 'full'

/** One share: its link, its models and its limits. */
export type ShareView = Pick<ShareInvite, 'id' | 'label' | 'places' | 'used' | 'needsApproval' | 'tier' | 'dailyAllowance' | 'sharingEnds' | 'useBy'> &
  Pick<ShareRules, 'asks' | 'effortCapped' | 'windowLimit' | 'totalLimit' | 'spotCount' | 'paused'> & {
    link: LinkStanding
    /** Its end date has passed. */
    ended: boolean
    limitReached: boolean
    /** `since` is 0 while nothing was counted. */
    spent: { used: number; since: number }
    models: ModelChoice[]
    /** How many of them its people can use now. */
    usable: number
  }

/** `relay`: nobody can connect. `limit`: a share that is neither paused nor over reached its total limit. */
export type SharerAttention =
  | { kind: 'relay' }
  | { kind: 'awaiting'; id: string; name: string }
  | { kind: 'limit'; id: string; label: string }
  | { kind: 'provider'; id: string; label: string }

export type SharerView = {
  relay: RelayLinkState
  /** `replying`: those of `people` with a reply in progress. `only`: the one person, and their latest model when it is known. */
  using: { people: number; replying: number; only: { name: string; modelName: string | null } | null }
  /** Most pressing first. Empty while sharing is off. */
  attention: SharerAttention[]
  /** What the people see; empty before the first share. */
  sharerName: string
  /** Everyone and every free place that counts towards the people limit. */
  people: number
  /** People's computers may connect to this one without the relay. */
  direct: boolean
  roster: PersonView[]
  /** Newest first. */
  shares: ShareView[]
}

export type SharerViewInput = {
  state: ShareState
  nowMs: number
  /** Sharing is on. */
  serving: boolean
  relay: RelayLinkState
  running: readonly RunningReply[]
  lastModel(credentialId: string): string | null
  refusing: readonly RefusingProvider[]
  wayOf?(id: string): LegWay | null
  /** How many models of a share its people can use now. */
  offered(share: string): number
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

/** The next moment at which someone stops counting as using the models with nothing happening, or null. */
export function nextQuiet(state: ShareState, nowMs: number): number | null {
  const moments = state.credentials.map(({ lastUsedAt }) => lastUsedAt * 1000 + IN_USE_MS).filter(moment => moment > nowMs)
  return moments.length === 0 ? null : Math.min(...moments)
}

export function sharerView(input: SharerViewInput): SharerView {
  const { state, nowMs, running } = input
  const now = Math.floor(nowMs / 1000)
  const today = spentToday(state, nowMs)
  const replying = new Set(running.map(reply => reply.credentialId))
  /** Used it a moment ago, and nothing keeps them from going on. */
  const isRecent = (credential: ShareCredential): boolean => {
    if (nowMs - credential.lastUsedAt * 1000 >= IN_USE_MS || standingOf(state, credential, now) !== 'usable') return false
    const rules = shareOf(state, credential.share)
    return rules !== null && !limitReached(rules) && units(today(identityOf(credential))) < credential.dailyAllowance
  }
  const busy = input.serving
    ? new Set([...replying, ...state.credentials.filter(isRecent).map(({ id }) => id)])
    : replying
  const listed = state.credentials.filter(credential => !credential.hidden)

  const roster = listed.map((credential): PersonView => {
    const waiting = openReplacement(state, credential.id, now)
    const { id, name, nameTyped, infoTakenBack, isNew, share, paused, dailyAllowance, lastUsedAt, joinedAt, redeemedAt, endedAt } = credential
    const { device, ...info } = credential.info
    return {
      id, name, nameTyped, info, infoTakenBack, isNew, share, paused, dailyAllowance, lastUsedAt, joinedAt, redeemedAt, endedAt,
      ownName: credential.ownName === name ? null : credential.ownName,
      billLost: credential.billLost && !hasEnded(credential),
      billRefused: credential.ledger?.refused === true && !hasEnded(credential),
      sameComputer: device === null
        ? []
        : listed.filter(other => other.id !== id && other.info.device?.code === device.code).map(other => other.name),
      standing: standingFor(credential, waiting, now),
      using: busy.has(id),
      way: input.wayOf?.(id) ?? null,
      usedToday: units(today(identityOf(credential))),
      invite: waiting ? { id: waiting.id, useBy: waiting.useBy } : null,
    }
  })
  const shares = state.invites.flatMap((invite): ShareView[] => {
    const { rules } = invite
    if (!rules || invite.cancelled) return []
    const { id, label, places, used, needsApproval, tier, dailyAllowance, sharingEnds, useBy } = invite
    const { asks, effortCapped, windowLimit, totalLimit, spotCount, paused, spent, since } = rules
    return [{
      id, label, places, used, needsApproval, tier, dailyAllowance, sharingEnds, useBy, asks, effortCapped, windowLimit, totalLimit, spotCount,
      paused,
      link: used >= places ? 'full' : isOpen(invite, now) ? 'open' : 'lapsed',
      ended: sharingEnds !== 0 && now > sharingEnds,
      limitReached: limitReached(rules),
      spent: { used: units(spent), since },
      models: rules.models.map(({ providerId, modelId, highestTier }) => ({ providerId, modelId, highestTier })),
      usable: input.offered(id),
    }]
  }).reverse()

  const attention: SharerAttention[] = []
  if (input.serving) {
    if (RELAY_DOWN.includes(input.relay)) attention.push({ kind: 'relay' })
    for (const { id, name, standing } of roster) if (standing === 'awaiting') attention.push({ kind: 'awaiting', id, name })
    for (const { id, label, paused, ended, limitReached: reached } of shares) {
      if (reached && !paused && !ended) attention.push({ kind: 'limit', id, label })
    }
    for (const provider of input.refusing) attention.push({ kind: 'provider', ...provider })
  }

  const only = busy.size === 1 ? state.credentials.find(({ id }) => busy.has(id)) : undefined
  return {
    relay: input.relay,
    using: { people: busy.size, replying: replying.size, only: only ? { name: only.name, modelName: input.lastModel(only.id) } : null },
    attention,
    sharerName: state.sharerName,
    people: peopleCount(state, now),
    direct: state.direct,
    roster,
    shares,
  }
}
