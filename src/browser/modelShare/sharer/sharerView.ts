/**
 * Contract: what this person's own windows show about their sharing (F-47),
 * worked out from the stored state and what is happening now. Amounts are
 * hundredths of a US cent, times unix seconds.
 *
 * Security: no key, knock value, redeem code, device code or link is in it, and
 * nothing of what anyone sent.
 */
import type { ModelSpeed } from '../../../models/usage/modelSpeed'
import type { ShareInfo, ShareTier } from '../wire'
import { hasEnded, isAllPaused, isExpired, isOpen, linkKnownTo, openReplacement, peopleIn, shareOf, standingOf } from './people'
import { IN_USE_MS } from './limits'
import type { RelayLinkState } from './relayLink'
import type { LegWay, RefusingProvider, RunningReply } from './sharingHub'
import type { ModelChoice } from './sharedModels'
import { personKeyOf, type ShareCredential, type ShareInvite, type ShareRules, type ShareState } from './shareState'
import { speedOf } from './speeds'
import { MICROS_PER_UNIT, addedOn, limitReached, spentToday } from './spending'
import { hadOn, roomOf } from '../space/ofShare'
import type { BalanceTerms } from '../space/settings'
import { budgetOf } from './budgets'

/**
 * `invited`: a new invite of their own is waiting to be used; `lapsed`: it was
 * not used in time and their old computer is gone. The last three are over.
 */
export type PersonStanding = 'invited' | 'lapsed' | 'active' | 'expired' | 'revoked' | 'left'

/** One computer of a person. */
export type ComputerView = Pick<PersonView, 'info' | 'infoTakenBack' | 'standing' | 'using' | 'way' | 'lastUsedAt' | 'endedAt' | 'invite'> & {
  id: string
  /** This computer alone is stopped. */
  paused: boolean
  /** Since when it has the place it has now. */
  redeemedAt: number
  /** Of its key, base64url; null: it has none, or it is not worked out yet. */
  fingerprint: string | null
}

/** `info`, `ownName`, `standing` and `invite` are those of the computer that says most of them: one in use, the last used first. */
export type PersonView = {
  id: string
  /** Their id at the account service; null: they are not signed in, so far as this computer was shown. */
  user: string | null
  /** The last used first. Without those it is over for while there is another one. */
  computers: ComputerView[]
  name: string
  nameTyped: boolean
  /** What they call themselves, when that is not `name`. */
  ownName: string | null
  /** What they told when they joined, as far as it is asked for. */
  info: Omit<ShareInfo, 'device'>
  infoTakenBack: boolean
  /** The bill with them is not here any more: they are served nothing. */
  billLost: boolean
  /** Names of other people on the list whose computer gave the same device code. */
  sameComputer: string[]
  isNew: boolean
  /** The share they belong to. */
  share: string
  standing: PersonStanding
  paused: boolean
  /** They joined and wait for the sharer's approval. */
  awaiting: boolean
  /** A reply is in progress, or ended a moment ago and another one can follow. */
  using: boolean
  /** How their computer is connected to this one now; null: it is not. */
  way: LegWay | null
  /** Today's, with what was added for today; with a budget all they were given since they joined. */
  dailyAllowance: number
  /** Their own, whatever the share gives; null: they have the share's. */
  ownAllowance: number | null
  /** Added for today, gone at midnight. */
  extraToday: number
  usedToday: number
  /** What was added to their budget and what they used of it; null: their allowance is a daily one. */
  budget: { added: number; used: number } | null
  /** Since they joined; null: not known. */
  total: number | null
  /** How fast the last replies reached their computers; null: none was timed. */
  speed: ModelSpeed | null
  /** 0: never. */
  lastUsedAt: number
  joinedAt: number
  endedAt: number
  /** The invite that is waiting for them, with `invited`. */
  invite: { id: string; useBy: number } | null
}

/** `lapsed`: its link was not used in time; the next copy of it is a new one. `full`: every place is taken. */
export type LinkStanding = 'open' | 'lapsed' | 'full'

/** One share: its link, its models and its limits. */
export type ShareView = Pick<ShareInvite, 'id' | 'label' | 'places' | 'used' | 'tier' | 'sharingEnds' | 'useBy'> &
  Pick<ShareRules, 'asks' | 'effortCapped' | 'windowLimit' | 'totalLimit' | 'spotCount' | 'paused'> & {
    /** What each of its people has for a day, or to begin with when `period` is `none`. */
    dailyAllowance: number
    period: BalanceTerms['period']
    /** Whoever joins waits for the sharer's approval. */
    approval: boolean
    link: LinkStanding
    /** The name of someone stopped or removed who may know the link, which is why more places give it a new one; null: there is none. */
    linkKnownTo: string | null
    /** Everyone in it and every free place: what counts towards the people limit. */
    people: number
    /** Its end date has passed. */
    ended: boolean
    limitReached: boolean
    /** `since` is 0 while nothing was counted. */
    spent: { used: number; since: number }
    /** What everyone who was ever in it used, those taken off the list too. */
    total: number
    models: ModelChoice[]
    /** How many of them its people can use now. */
    usable: number
  }

/** `relay`: nobody can connect. `limit`: a share that is neither paused nor over reached its total limit. */
export type SharerAttention =
  | { kind: 'relay' }
  | { kind: 'limit'; id: string; label: string }
  | { kind: 'provider'; id: string; label: string }
  /** People who wait for approval; `name`: the first of them. */
  | { kind: 'waiting'; people: number; name: string }

/** The person's Full name in the profile, which is the name invites say. */
export type ProfileName = { read(): Promise<string>; write(fullName: string): Promise<void> }

export type SharerView = {
  relay: RelayLinkState
  /** `replying`: those of `people` with a reply in progress. `only`: the one person, and their latest model when it is known. */
  using: { people: number; replying: number; only: { name: string; modelName: string | null } | null }
  /** Most pressing first. Empty while sharing is off. */
  attention: SharerAttention[]
  /** What the people see; empty before the first share. */
  sharerName: string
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
  fingerprintOf?(deviceKey: string): string | null
  /** How many models of a share its people can use now. */
  offered(share: string): number
}

const OVER = { expired: true, revoked: true, left: true }
const STANDINGS: readonly PersonStanding[] = ['active', 'invited', 'lapsed', 'expired', 'left', 'revoked']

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
    return rules !== null && !limitReached(rules) && roomOf(state, credential, nowMs) > 0
  }
  const busy = input.serving
    ? new Set([...replying, ...state.credentials.filter(isRecent).map(({ id }) => id)])
    : replying
  const listed = state.credentials.filter(credential => !credential.hidden)

  const computerOf = (credential: ShareCredential): ComputerView => {
    const waiting = openReplacement(state, credential.id, now)
    const { id, deviceKey, computerPaused, infoTakenBack, lastUsedAt, redeemedAt, endedAt } = credential
    const { device: _device, ...info } = credential.info
    return {
      id, info, infoTakenBack, lastUsedAt, redeemedAt, endedAt,
      paused: computerPaused,
      standing: standingFor(credential, waiting, now),
      using: busy.has(id),
      way: input.wayOf?.(id) ?? null,
      fingerprint: deviceKey === null ? null : (input.fingerprintOf?.(deviceKey) ?? null),
      invite: waiting ? { id: waiting.id, useBy: waiting.useBy } : null,
    }
  }
  const roster = [...new Set(listed.map(({ person }) => person))].map((person): PersonView => {
    const rows = listed.filter(credential => credential.person === person)
    const all = rows.map(computerOf)
    const current = all.filter(({ standing }) => !(standing in OVER))
    const computers = (current.length > 0 ? current : all)
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt || b.redeemedAt - a.redeemedAt)
    const lead = [...computers].sort((a, b) => STANDINGS.indexOf(a.standing) - STANDINGS.indexOf(b.standing))[0]!
    const leading = rows.find(({ id }) => id === lead.id)!
    const { name, nameTyped, share, paused, ownStart, ownName, user } = leading
    const ways = computers.map(({ way }) => way)
    const codes = new Set(rows.flatMap(({ info }) => (info.device ? [info.device.code] : [])))
    // Those taken off the list count too: it was this person who used them.
    const totals = state.credentials.filter(credential => credential.person === person).map(({ total }) => total)
    const budget = budgetOf(state, leading)
    return {
      id: person, name, nameTyped, share, ownAllowance: ownStart, computers,
      user: user?.id ?? null,
      info: lead.info,
      infoTakenBack: lead.infoTakenBack,
      standing: lead.standing,
      endedAt: lead.endedAt,
      invite: lead.invite,
      ownName: ownName === name ? null : ownName,
      isNew: rows.some(({ isNew }) => isNew),
      paused: paused || isAllPaused(rows),
      awaiting: leading.awaiting === true && !(lead.standing in OVER),
      dailyAllowance: hadOn(state, leading, nowMs),
      extraToday: addedOn(leading, nowMs),
      usedToday: units(today(personKeyOf(leading))),
      budget: budget && { added: budget.added, used: units(budget.spent) },
      total: totals.includes(null) ? null : units(totals.reduce<number>((sum, total) => sum + total!, 0)),
      speed: speedOf(rows.flatMap(({ speeds }) => speeds ?? [])),
      lastUsedAt: Math.max(...rows.map(({ lastUsedAt }) => lastUsedAt)),
      joinedAt: Math.min(...rows.map(({ joinedAt }) => joinedAt)),
      billLost: rows.some(credential => credential.billLost && !hasEnded(credential)),
      sameComputer: [...new Map(listed
        .filter(other => other.person !== person && other.info.device && codes.has(other.info.device.code))
        .map(other => [other.person, other.name])).values()],
      using: computers.some(({ using }) => using),
      way: ways.includes('direct') ? 'direct' : ways.includes('relay') ? 'relay' : null,
    }
  })
  const shares = state.invites.flatMap((invite): ShareView[] => {
    const { rules } = invite
    if (!rules || invite.cancelled) return []
    const { id, label, places, used, tier, start, sharingEnds, useBy } = invite
    const { asks, effortCapped, windowLimit, totalLimit, spotCount, paused, spent, since } = rules
    return [{
      id, label, places, used, tier, dailyAllowance: start, period: rules.balance.period, sharingEnds, useBy, asks, effortCapped, windowLimit, totalLimit, spotCount,
      paused,
      approval: rules.space.approval,
      people: peopleIn(state, id, now),
      link: used >= places ? 'full' : isOpen(invite, now) ? 'open' : 'lapsed',
      linkKnownTo: linkKnownTo(state, invite)?.name ?? null,
      ended: sharingEnds !== 0 && now > sharingEnds,
      limitReached: limitReached(rules),
      spent: { used: units(spent), since },
      total: units(state.credentials.reduce((sum, credential) => (credential.share === id ? sum + (credential.total ?? 0) : sum), 0)),
      models: rules.models.map(({ providerId, modelId, highestTier }) => ({ providerId, modelId, highestTier })),
      usable: input.offered(id),
    }]
  }).reverse()

  const attention: SharerAttention[] = []
  if (input.serving) {
    if (RELAY_DOWN.includes(input.relay)) attention.push({ kind: 'relay' })
    for (const { id, label, paused, ended, limitReached: reached } of shares) {
      if (reached && !paused && !ended) attention.push({ kind: 'limit', id, label })
    }
    for (const provider of input.refusing) attention.push({ kind: 'provider', ...provider })
    const waiting = roster.filter(({ awaiting }) => awaiting)
    if (waiting.length > 0) attention.push({ kind: 'waiting', people: waiting.length, name: waiting[0]!.name })
  }

  const busyComputers = state.credentials.filter(({ id }) => busy.has(id))
  const busyPeople = new Set(busyComputers.map(({ person }) => person))
  const replyingPeople = new Set(busyComputers.filter(({ id }) => replying.has(id)).map(({ person }) => person))
  const only = busyPeople.size === 1 ? busyComputers.reduce((last, one) => (one.lastUsedAt > last.lastUsedAt ? one : last)) : undefined
  return {
    relay: input.relay,
    using: { people: busyPeople.size, replying: replyingPeople.size, only: only ? { name: only.name, modelName: input.lastModel(only.id) } : null },
    attention,
    sharerName: state.sharerName,
    direct: state.direct,
    roster,
    shares,
  }
}
