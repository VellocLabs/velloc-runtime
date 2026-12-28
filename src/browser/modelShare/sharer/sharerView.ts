/**
 * Contract: what this person's own windows show about their sharing (F-47),
 * worked out from the stored state and what is happening now. Amounts are
 * hundredths of a US cent, times unix seconds.
 *
 * Security: no key, knock value, redeem code, device code or link is in it, and
 * nothing of what anyone sent.
 */
import type { ShareInfo, ShareTier } from '../wire'
import { hasEnded, isExpired, isOpen, openReplacement, peopleCount } from './people'
import type { RelayLinkState } from './relayLink'
import type { RefusingProvider, RunningReply } from './sharingHub'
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
  /** Names of others on the list whose computer gave the same device code. */
  sameComputer: string[]
  isNew: boolean
  /** The share they belong to. */
  share: string
  standing: PersonStanding
  paused: boolean
  /** A reply is in progress. */
  using: boolean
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
  Pick<ShareRules, 'asks' | 'effortCapped' | 'totalLimit' | 'spotCount' | 'paused'> & {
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
  using: { people: number; only: { name: string; modelName: string } | null }
  /** Most pressing first. Empty while sharing is off. */
  attention: SharerAttention[]
  /** What the people see; empty before the first share. */
  sharerName: string
  /** Everyone and every free place that counts towards the people limit. */
  people: number
  /** This version can connect two computers without the relay. */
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
  refusing: readonly RefusingProvider[]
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

export function sharerView(input: SharerViewInput): SharerView {
  const { state, nowMs, running } = input
  const now = Math.floor(nowMs / 1000)
  const today = spentToday(state, nowMs)
  const busy = new Set(running.map(reply => reply.credentialId))
  const listed = state.credentials.filter(credential => !credential.hidden)

  const roster = listed.map((credential): PersonView => {
    const waiting = openReplacement(state, credential.id, now)
    const { id, name, nameTyped, infoTakenBack, isNew, share, paused, dailyAllowance, lastUsedAt, joinedAt, redeemedAt, endedAt } = credential
    const { device, ...info } = credential.info
    return {
      id, name, nameTyped, info, infoTakenBack, isNew, share, paused, dailyAllowance, lastUsedAt, joinedAt, redeemedAt, endedAt,
      ownName: credential.ownName === name ? null : credential.ownName,
      sameComputer: device === null
        ? []
        : listed.filter(other => other.id !== id && other.info.device?.code === device.code).map(other => other.name),
      standing: standingFor(credential, waiting, now),
      using: busy.has(id),
      usedToday: units(today(identityOf(credential))),
      invite: waiting ? { id: waiting.id, useBy: waiting.useBy } : null,
    }
  })
  const shares = state.invites.flatMap((invite): ShareView[] => {
    const { rules } = invite
    if (!rules || invite.cancelled) return []
    const { id, label, places, used, needsApproval, tier, dailyAllowance, sharingEnds, useBy } = invite
    const { asks, effortCapped, totalLimit, spotCount, paused, spent, since } = rules
    return [{
      id, label, places, used, needsApproval, tier, dailyAllowance, sharingEnds, useBy, asks, effortCapped, totalLimit, spotCount, paused,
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

  const only = busy.size === 1 ? running[running.length - 1]! : null
  const onlyName = only && state.credentials.find(credential => credential.id === only.credentialId)?.name
  return {
    relay: input.relay,
    using: { people: busy.size, only: only && onlyName ? { name: onlyName, modelName: only.modelName } : null },
    attention,
    sharerName: state.sharerName,
    people: peopleCount(state, now),
    direct: false,
    roster,
    shares,
  }
}
