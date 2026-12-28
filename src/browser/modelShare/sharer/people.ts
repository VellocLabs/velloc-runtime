/**
 * Contract: every change to who may use this sharer's models (F-47), as pure
 * functions from one state to the next. A refused change leaves the state as
 * it was. `now` is Unix seconds; `random(n)` gives n random bytes as base64url.
 *
 * The people limit counts credentials that have not ended or expired and the
 * unredeemed places of invites still open. A change is refused only when it
 * would raise that count above the limit.
 */
import { isDisplayText } from '../invite/inviteBody'
import { SHARE_NAME_MAX, type RedeemRequest, type ShareRefusal, type ShareTier } from '../wire'
import { DAILY_ALLOWANCE_MAX, INVITE_USE_BY_SECONDS, PEOPLE_LIMIT_MAX } from './limits'
import {
  type ShareCredential,
  type ShareInvite,
  type ShareState,
} from './shareState'

/** How long someone who was revoked or declined is still told so. */
export const ENDED_ANSWER_SECONDS = 24 * 3600
/** The relay takes at most this many knock values for one sharer. */
export const KNOCKS_MAX = 64

export type ShareContext = { now: number; random(byteLength: number): string }

export type ChangeRefusal = 'people_limit' | 'not_found' | 'bad_value' | 'wrong_state'
export type Change<T = null> =
  | { ok: true; state: ShareState; value: T }
  | { ok: false; reason: ChangeRefusal }

const refused = (reason: ChangeRefusal): { ok: false; reason: ChangeRefusal } => ({ ok: false, reason })
const done = (state: ShareState): Change => ({ ok: true, state, value: null })

export const hasEnded = (credential: ShareCredential): boolean =>
  credential.status !== 'active' && credential.status !== 'awaiting'

export const isExpired = (credential: ShareCredential, now: number): boolean =>
  credential.sharingEnds !== 0 && now > credential.sharingEnds

/** Whether the invite still answers: not cancelled and not past its use-by time, places left or not. */
export const isOpen = (invite: ShareInvite, now: number): boolean => !invite.cancelled && now <= invite.useBy

/** What a credential may do now. Ended comes before expired, and both before the two that keep a connection. */
export type Standing = 'usable' | Extract<ShareRefusal, 'paused' | 'awaiting_approval' | 'revoked' | 'expired'>

export function standingOf(credential: ShareCredential, now: number): Standing {
  if (hasEnded(credential)) return 'revoked'
  if (isExpired(credential, now)) return 'expired'
  if (credential.status === 'awaiting') return 'awaiting_approval'
  return credential.paused ? 'paused' : 'usable'
}

const counts = (credential: ShareCredential, now: number): boolean =>
  !hasEnded(credential) && !isExpired(credential, now)

export function peopleCount(state: ShareState, now: number): number {
  const counted = new Set(state.credentials.filter(credential => counts(credential, now)).map(({ id }) => id))
  let total = counted.size
  for (const invite of state.invites) {
    if (!isOpen(invite, now)) continue
    // A new invite for someone who is already counted takes no second count.
    if (invite.forCredential !== null && counted.has(invite.forCredential)) continue
    total += invite.places - invite.used
  }
  return total
}

function withinLimit(before: ShareState, after: ShareState, now: number): boolean {
  const count = peopleCount(after, now)
  return count <= after.peopleLimit || count <= peopleCount(before, now)
}

const credentialOf = (state: ShareState, id: string): ShareCredential | undefined =>
  state.credentials.find(credential => credential.id === id)

function withCredential(state: ShareState, id: string, patch: Partial<ShareCredential>): ShareState {
  return {
    ...state,
    credentials: state.credentials.map(credential => (credential.id === id ? { ...credential, ...patch } : credential)),
  }
}

function withInvite(state: ShareState, id: string, patch: Partial<ShareInvite>): ShareState {
  return { ...state, invites: state.invites.map(invite => (invite.id === id ? { ...invite, ...patch } : invite)) }
}

/** Invites made to give `credentialId` another computer stop answering. */
function withoutReplacements(state: ShareState, credentialId: string): ShareState {
  if (!state.invites.some(invite => invite.forCredential === credentialId && !invite.cancelled)) return state
  return {
    ...state,
    invites: state.invites.map(invite =>
      invite.forCredential === credentialId ? { ...invite, cancelled: true } : invite),
  }
}

// ---- invites -----------------------------------------------------------------

export type InviteDraft = {
  label: string
  places: number
  needsApproval: boolean
  tier: ShareTier
  dailyAllowance: number
  /** 0 means no end date. */
  sharingEnds: number
}

const isEndDate = (value: number, now: number): boolean =>
  value === 0 || (Number.isInteger(value) && value > now && value <= 2 ** 40)

/** An invite is never open for longer than what it invites to. */
const useByOf = (createdAt: number, sharingEnds: number): number => {
  const useBy = createdAt + INVITE_USE_BY_SECONDS
  return sharingEnds === 0 ? useBy : Math.min(useBy, sharingEnds)
}

function mintInvite(ctx: ShareContext, draft: InviteDraft, forCredential: string | null): ShareInvite {
  return {
    id: ctx.random(16),
    knock: ctx.random(16),
    redeemCode: ctx.random(16),
    label: draft.label,
    places: draft.places,
    used: 0,
    needsApproval: draft.places > 1 && draft.needsApproval,
    tier: draft.tier,
    dailyAllowance: draft.dailyAllowance,
    createdAt: ctx.now,
    useBy: useByOf(ctx.now, draft.sharingEnds),
    sharingEnds: draft.sharingEnds,
    cancelled: false,
    forCredential,
  }
}

export function createInvite(state: ShareState, ctx: ShareContext, draft: InviteDraft): Change<ShareInvite> {
  if (!isDisplayText(draft.label, SHARE_NAME_MAX)) return refused('bad_value')
  if (!Number.isInteger(draft.places) || draft.places < 1 || draft.places > PEOPLE_LIMIT_MAX) return refused('bad_value')
  if (!isAllowance(draft.dailyAllowance)) return refused('bad_value')
  if (!isEndDate(draft.sharingEnds, ctx.now)) return refused('bad_value')
  const invite = mintInvite(ctx, draft, null)
  const next = { ...state, invites: [...state.invites, invite] }
  if (!withinLimit(state, next, ctx.now)) return refused('people_limit')
  return { ok: true, state: next, value: invite }
}

/** The places nobody has taken lapse; people who already joined are not touched. */
export function cancelInvite(state: ShareState, inviteId: string): Change {
  const invite = state.invites.find(({ id }) => id === inviteId)
  if (!invite) return refused('not_found')
  return done(invite.cancelled ? state : withInvite(state, inviteId, { cancelled: true }))
}

export type InviteEdit = Partial<Pick<InviteDraft, 'label' | 'tier' | 'dailyAllowance' | 'sharingEnds'>>

/** Its label at any time; the rest while it is open, for those who have not joined yet. */
export function changeInvite(state: ShareState, now: number, inviteId: string, edit: InviteEdit): Change {
  const invite = state.invites.find(({ id }) => id === inviteId)
  if (!invite || invite.forCredential !== null) return refused('not_found')
  const { label, tier, dailyAllowance, sharingEnds } = edit
  if (label !== undefined && !isDisplayText(label, SHARE_NAME_MAX)) return refused('bad_value')
  if (dailyAllowance !== undefined && !isAllowance(dailyAllowance)) return refused('bad_value')
  if (sharingEnds !== undefined && !isEndDate(sharingEnds, now)) return refused('bad_value')
  const onlyLabel = tier === undefined && dailyAllowance === undefined && sharingEnds === undefined
  if (!onlyLabel && !isOpen(invite, now)) return refused('wrong_state')
  return done(withInvite(state, inviteId, {
    ...(label !== undefined ? { label } : {}),
    ...(tier !== undefined ? { tier } : {}),
    ...(dailyAllowance !== undefined ? { dailyAllowance } : {}),
    ...(sharingEnds !== undefined ? { sharingEnds, useBy: useByOf(invite.createdAt, sharingEnds) } : {}),
  }))
}

/** A new invite in place of a one-place invite nobody has used, lapsed or not. The old one stops answering. */
export function renewInvite(state: ShareState, ctx: ShareContext, inviteId: string, sharingEnds?: number): Change<ShareInvite> {
  const old = state.invites.find(({ id }) => id === inviteId)
  if (!old || old.forCredential !== null) return refused('not_found')
  if (old.places > 1 || old.used > 0 || old.cancelled) return refused('wrong_state')
  const ends = sharingEnds ?? old.sharingEnds
  if (!isEndDate(ends, ctx.now)) return refused('bad_value')
  const invite = mintInvite(ctx, { ...old, sharingEnds: ends }, null)
  const next = { ...state, invites: [...state.invites.filter(({ id }) => id !== inviteId), invite] }
  if (!withinLimit(state, next, ctx.now)) return refused('people_limit')
  return { ok: true, state: next, value: invite }
}

/**
 * A new one-place invite that redeems onto an existing person, ended or not.
 * Name, allowance and usage stay. The old computer's key and knock value are
 * gone from this moment, whether or not the invite is ever redeemed.
 */
export function replaceDevice(
  state: ShareState,
  ctx: ShareContext,
  credentialId: string,
  sharingEnds?: number,
): Change<ShareInvite> {
  const credential = credentialOf(state, credentialId)
  if (!credential) return refused('not_found')
  const ends = sharingEnds ?? credential.sharingEnds
  if (!isEndDate(ends, ctx.now)) return refused('bad_value')
  const invite = mintInvite(
    ctx,
    {
      label: credential.name,
      places: 1,
      needsApproval: false,
      tier: credential.tier,
      dailyAllowance: credential.dailyAllowance,
      sharingEnds: ends,
    },
    credentialId,
  )
  const cleared = withCredential(withoutReplacements(state, credentialId), credentialId, { deviceKey: null, knock: null })
  const next = { ...cleared, invites: [...cleared.invites, invite] }
  if (!withinLimit(state, next, ctx.now)) return refused('people_limit')
  return { ok: true, state: next, value: invite }
}

export type Redeemed = { ok: true; credential: ShareCredential } | { ok: false; refusal: ShareRefusal }

/** `name`, with a number after it when someone on the list already has it. */
function freeName(state: ShareState, name: string): string {
  const taken = new Set(state.credentials.filter(credential => !credential.hidden).map(credential => credential.name))
  for (let count = 1; ; count += 1) {
    const suffix = count === 1 ? '' : ` ${count}`
    const candidate = Array.from(name).slice(0, SHARE_NAME_MAX - suffix.length).join('') + suffix
    if (!taken.has(candidate)) return candidate
  }
}

/**
 * Redeems one place. The same computer redeeming the same invite again gets
 * its own credential back and takes no further place, also when none is left.
 */
export function redeemPlace(
  state: ShareState,
  ctx: ShareContext,
  inviteId: string,
  request: RedeemRequest,
): { state: ShareState; value: Redeemed } {
  const refuse = (refusal: ShareRefusal) => ({ state, value: { ok: false as const, refusal } })
  const invite = state.invites.find(({ id }) => id === inviteId)
  if (!invite || !isOpen(invite, ctx.now)) return refuse('invite_invalid')

  const own = state.credentials.find(
    credential => credential.inviteId === inviteId && credential.deviceKey === request.deviceKey,
  )
  if (own) return hasEnded(own) ? refuse('revoked') : { state, value: { ok: true, credential: own } }
  if (invite.used >= invite.places) return refuse('no_places_left')

  const device = {
    deviceKey: request.deviceKey, knock: ctx.random(16), inviteId, redeemedAt: ctx.now, system: request.system ?? null,
  }
  const taken = withInvite(state, inviteId, { used: invite.used + 1 })

  if (invite.forCredential !== null) {
    const person = credentialOf(state, invite.forCredential)
    if (!person) return refuse('invite_invalid')
    const credential: ShareCredential = {
      ...person,
      ...device,
      ownName: request.name ?? person.ownName,
      status: hasEnded(person) ? 'active' : person.status,
      endedAt: 0,
      hidden: false,
      sharingEnds: invite.sharingEnds,
    }
    return { state: withCredential(taken, person.id, credential), value: { ok: true, credential } }
  }

  const several = invite.places > 1
  const name = several ? request.name && freeName(state, request.name) : invite.label
  if (name === undefined) return refuse('name_needed')
  const credential: ShareCredential = {
    id: ctx.random(16),
    kind: 'invite',
    name,
    nameTyped: several,
    ownName: request.name ?? null,
    isNew: several && !invite.needsApproval,
    group: several ? inviteId : null,
    tier: invite.tier,
    dailyAllowance: invite.dailyAllowance,
    status: invite.needsApproval ? 'awaiting' : 'active',
    paused: false,
    sharingEnds: invite.sharingEnds,
    joinedAt: ctx.now,
    lastUsedAt: 0,
    hidden: false,
    endedAt: 0,
    ...device,
  }
  return {
    state: { ...taken, credentials: [...taken.credentials, credential] },
    value: { ok: true, credential },
  }
}

// ---- people ------------------------------------------------------------------

export function approve(state: ShareState, credentialId: string): Change {
  const credential = credentialOf(state, credentialId)
  if (!credential) return refused('not_found')
  if (credential.status !== 'awaiting') return refused('wrong_state')
  return done(withCredential(state, credentialId, { status: 'active' }))
}

function end(state: ShareState, now: number, credentialId: string, status: 'revoked' | 'declined' | 'left'): ShareState {
  return withCredential(withoutReplacements(state, credentialId), credentialId, { status, endedAt: now })
}

export function decline(state: ShareState, now: number, credentialId: string): Change {
  const credential = credentialOf(state, credentialId)
  if (!credential) return refused('not_found')
  if (credential.status !== 'awaiting') return refused('wrong_state')
  return done(end(state, now, credentialId, 'declined'))
}

/** Revoking someone who has ended only withdraws an invite made to bring them back. */
export function revoke(state: ShareState, now: number, credentialId: string): Change {
  const credential = credentialOf(state, credentialId)
  if (!credential) return refused('not_found')
  if (hasEnded(credential)) return done(withoutReplacements(state, credentialId))
  return done(end(state, now, credentialId, 'revoked'))
}

/** The person removed the shared provider on their own side. */
export function leave(state: ShareState, now: number, credentialId: string): ShareState {
  const credential = credentialOf(state, credentialId)
  return credential && !hasEnded(credential) ? end(state, now, credentialId, 'left') : state
}

export function setPaused(state: ShareState, credentialId: string, paused: boolean): Change {
  const credential = credentialOf(state, credentialId)
  if (!credential) return refused('not_found')
  if (hasEnded(credential)) return refused('wrong_state')
  return done(credential.paused === paused ? state : withCredential(state, credentialId, { paused }))
}

export function rename(state: ShareState, credentialId: string, name: string): Change {
  if (!credentialOf(state, credentialId)) return refused('not_found')
  if (!isDisplayText(name, SHARE_NAME_MAX)) return refused('bad_value')
  return done(withCredential(state, credentialId, { name, nameTyped: false }))
}

const isAllowance = (value: number): boolean => Number.isInteger(value) && value >= 0 && value <= DAILY_ALLOWANCE_MAX

export const openReplacement = (state: ShareState, credentialId: string, now: number): ShareInvite | undefined =>
  state.invites.find(invite => invite.forCredential === credentialId && invite.used === 0 && isOpen(invite, now))

/** Holds from the person's next request. An open invite for their next computer says the same amount. */
export function setAllowance(state: ShareState, credentialId: string, tier: ShareTier, dailyAllowance: number): Change {
  if (!credentialOf(state, credentialId)) return refused('not_found')
  if (!isAllowance(dailyAllowance)) return refused('bad_value')
  const next = withCredential(state, credentialId, { tier, dailyAllowance })
  return done({
    ...next,
    invites: next.invites.map(invite => (invite.forCredential === credentialId ? { ...invite, tier, dailyAllowance } : invite)),
  })
}

/** Their last reply ended at `now`. */
export const markUsed = (state: ShareState, now: number, credentialId: string): ShareState =>
  withCredential(state, credentialId, { lastUsedAt: now })

/** The sharer has seen everyone who joined so far. */
export const markSeen = (state: ShareState): ShareState =>
  state.credentials.some(credential => credential.isNew)
    ? { ...state, credentials: state.credentials.map(credential => (credential.isNew ? { ...credential, isNew: false } : credential)) }
    : state

/** Takes someone whose access is over off the list. An expired person can then no longer be brought back by a new end date. */
export function hide(state: ShareState, now: number, credentialId: string): Change {
  const credential = credentialOf(state, credentialId)
  if (!credential) return refused('not_found')
  if (counts(credential, now) || openReplacement(state, credentialId, now)) return refused('wrong_state')
  const ended = hasEnded(credential) ? withoutReplacements(state, credentialId) : end(state, now, credentialId, 'revoked')
  return done(withCredential(ended, credentialId, { hidden: true, isNew: false }))
}

/**
 * Also brings back someone whose end date has passed, when there is room. An
 * open invite for this person's next computer gets the same date.
 */
export function setSharingEnds(state: ShareState, now: number, credentialId: string, sharingEnds: number): Change {
  const credential = credentialOf(state, credentialId)
  if (!credential) return refused('not_found')
  if (hasEnded(credential) && !openReplacement(state, credentialId, now)) return refused('wrong_state')
  if (!isEndDate(sharingEnds, now)) return refused('bad_value')
  const dated = withCredential(state, credentialId, { sharingEnds })
  const next = {
    ...dated,
    invites: dated.invites.map(invite =>
      invite.forCredential === credentialId && isOpen(invite, now)
        ? { ...invite, sharingEnds, useBy: useByOf(invite.createdAt, sharingEnds) }
        : invite),
  }
  return withinLimit(state, next, now) ? done(next) : refused('people_limit')
}

// ---- counts ------------------------------------------------------------------

/** Lowering it removes nobody. The spot count follows while the two are equal and is never above it. */
export function setPeopleLimit(state: ShareState, limit: number): Change {
  if (!Number.isInteger(limit) || limit < 1 || limit > PEOPLE_LIMIT_MAX) return refused('bad_value')
  const spotCount = state.spotCount === state.peopleLimit ? limit : Math.min(state.spotCount, limit)
  return done({ ...state, peopleLimit: limit, spotCount })
}

export function setSpotCount(state: ShareState, spotCount: number): Change {
  if (!Number.isInteger(spotCount) || spotCount < 1 || spotCount > state.peopleLimit) return refused('bad_value')
  return done({ ...state, spotCount })
}

// ---- what follows from a state -------------------------------------------------

const isStillTold = (credential: ShareCredential, now: number): boolean =>
  credential.status !== 'left' && now <= credential.endedAt + ENDED_ANSWER_SECONDS

/** Whether a connection proving this credential is answered at all, if only to be told why not. */
export const isAnswered = (credential: ShareCredential, now: number): boolean =>
  credential.deviceKey !== null && (!hasEnded(credential) || isStillTold(credential, now))

/**
 * The knock values the relay should let in. Over the relay's limit, those who
 * would only be told that their time has ended give way first.
 */
export function admittedKnocks(state: ShareState, now: number): string[] {
  const invites = state.invites.filter(invite => isOpen(invite, now)).map(invite => invite.knock)
  const answered = state.credentials.filter(credential => credential.knock !== null && isAnswered(credential, now))
  const usable = answered.filter(credential => counts(credential, now))
  const others = answered.filter(credential => !counts(credential, now))
  return [...usable.map(({ knock }) => knock!), ...invites, ...others.map(({ knock }) => knock!)].slice(0, KNOCKS_MAX)
}

/** The next moment at which time alone changes something above, or null. */
export function nextDeadline(state: ShareState, now: number): number | null {
  const moments = [
    ...state.invites.filter(invite => !invite.cancelled).map(invite => invite.useBy),
    ...state.credentials.map(credential =>
      hasEnded(credential) ? credential.endedAt + ENDED_ANSWER_SECONDS : credential.sharingEnds),
  ].filter(moment => moment >= now && moment > 0)
  // Each of these still holds during its last second.
  return moments.length === 0 ? null : Math.min(...moments) + 1
}
