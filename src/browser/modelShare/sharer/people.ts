/**
 * Contract: every change to who may use this sharer's models (F-47), as pure
 * functions from one state to the next. A refused change leaves the state as
 * it was. `now` is Unix seconds; `random(n)` gives n random bytes as base64url.
 *
 * There can be `SHARES_MAX` shares, with `PEOPLE_LIMIT_MAX` people in each:
 * credentials that have not ended and the free places. A change is refused
 * only when it would raise that count above the limit.
 */
import { isDisplayText, readAsks } from '../invite/inviteBody'
import { isComplete, NO_SHARE_INFO, readShareInfo, SHARE_NAME_MAX, type RedeemRequest, type ShareRefusal, type ShareTier } from '../wire'
import { DAILY_ALLOWANCE_MAX, INVITE_USE_BY_SECONDS, PEOPLE_LIMIT_MAX, SHARES_MAX, WINDOW_LIMITS } from './limits'
import { countedDay, dayEndOf, extraOn } from './spending'
import { CLOSED_BILLS_MAX, PLACES_MAX, type SharedModel, type ShareCredential, type ShareInvite, type ShareRules, type ShareState } from './shareState'

/** How long someone who was revoked is still told so. */
export const ENDED_ANSWER_SECONDS = 24 * 3600
/** The relay takes at most this many knock values for one sharer. */
export const KNOCKS_MAX = 64

export type ShareContext = { now: number; random(byteLength: number): string }

export type ChangeRefusal = 'share_limit' | 'people_limit' | 'not_found' | 'bad_value' | 'wrong_state' | 'no_prices'
export type Change<T = null> =
  | { ok: true; state: ShareState; value: T }
  | { ok: false; reason: ChangeRefusal }

const refused = (reason: ChangeRefusal): { ok: false; reason: ChangeRefusal } => ({ ok: false, reason })
const done = (state: ShareState): Change => ({ ok: true, state, value: null })

export const hasEnded = (credential: ShareCredential): boolean => credential.status !== 'active'

export const isExpired = (credential: ShareCredential, now: number): boolean =>
  credential.sharingEnds !== 0 && now > credential.sharingEnds

/** Whether the invite still answers: not cancelled and not past its use-by time, places left or not. */
export const isOpen = (invite: ShareInvite, now: number): boolean => !invite.cancelled && now <= invite.useBy

/** The rules of the share with this id, or null. */
export const shareOf = (state: ShareState, id: string): ShareRules | null =>
  state.invites.find(invite => invite.id === id)?.rules ?? null

/** What a credential may do now. Ended comes before expired, and both before the two that keep a connection. */
export type Standing = 'usable' | Extract<ShareRefusal, 'paused' | 'revoked' | 'expired'>

/** Paused in person or with the whole share. */
const isHeld = (state: ShareState, credential: ShareCredential): boolean =>
  credential.paused || credential.billLost || shareOf(state, credential.share)?.paused !== false

export function standingOf(state: ShareState, credential: ShareCredential, now: number): Standing {
  if (hasEnded(credential)) return 'revoked'
  if (isExpired(credential, now)) return 'expired'
  return isHeld(state, credential) ? 'paused' : 'usable'
}

const counts = (credential: ShareCredential, now: number): boolean =>
  !hasEnded(credential) && !isExpired(credential, now)

const isLive = (invite: ShareInvite): boolean => invite.rules !== null && !invite.cancelled

/**
 * Who is in a share or can still join it. A passed date takes nobody out: a
 * later one brings all of them back, and a copied link is open again.
 */
export function peopleIn(state: ShareState, shareId: string, now: number): number {
  const share = state.invites.find(invite => invite.id === shareId)
  if (!share || !isLive(share)) return 0
  const mine = state.credentials.filter(credential => credential.share === shareId)
  // Someone who ended counts again from the moment they are invited back.
  const counted = mine.filter(credential => !hasEnded(credential) || openReplacement(state, credential.id, now) !== undefined)
  return counted.length + share.places - share.used
}

function withinLimit(before: ShareState, after: ShareState, shareId: string, now: number): boolean {
  const count = peopleIn(after, shareId, now)
  return count <= PEOPLE_LIMIT_MAX || count <= peopleIn(before, shareId, now)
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

/** Invites made to give `credentialId` another computer stop answering; with `keepUsed` only those nobody redeemed. */
function withoutReplacements(state: ShareState, credentialId: string, keepUsed = false): ShareState {
  const isOver = (invite: ShareInvite): boolean =>
    invite.forCredential === credentialId && !invite.cancelled && !(keepUsed && invite.used > 0)
  if (!state.invites.some(isOver)) return state
  return { ...state, invites: state.invites.map(invite => (isOver(invite) ? { ...invite, cancelled: true } : invite)) }
}

// ---- shares and their links ----------------------------------------------------

export type ShareDraft = {
  /** Its title. */
  label: string
  places: number
  tier: ShareTier
  dailyAllowance: number
  /** 0 means no end date. */
  sharingEnds: number
} & Pick<ShareRules, 'asks' | 'effortCapped' | 'windowLimit' | 'totalLimit' | 'spotCount'>

const isEndDate = (value: number, now: number): boolean =>
  value === 0 || (Number.isInteger(value) && value > now && value <= 2 ** 40)

/** An invite is never open for longer than what it invites to. */
const useByOf = (createdAt: number, sharingEnds: number): number => {
  const useBy = createdAt + INVITE_USE_BY_SECONDS
  return sharingEnds === 0 ? useBy : Math.min(useBy, sharingEnds)
}

/** What makes a link work. With new ones, every link given out before stops working. */
const freshSecrets = (ctx: ShareContext): Pick<ShareInvite, 'knock' | 'redeemCode'> => ({ knock: ctx.random(16), redeemCode: ctx.random(16) })

const freshLink = (ctx: ShareContext, sharingEnds: number): Pick<ShareInvite, 'knock' | 'redeemCode' | 'createdAt' | 'useBy'> => ({
  ...freshSecrets(ctx),
  createdAt: ctx.now,
  useBy: useByOf(ctx.now, sharingEnds),
})

const isDraft = (draft: ShareDraft, now: number): boolean =>
  isDisplayText(draft.label, SHARE_NAME_MAX) &&
  Number.isInteger(draft.places) && draft.places >= 1 && draft.places <= PLACES_MAX &&
  isAllowance(draft.dailyAllowance) && isAllowance(draft.totalLimit) && WINDOW_LIMITS.includes(draft.windowLimit) &&
  Number.isInteger(draft.spotCount) && draft.spotCount >= 1 && draft.spotCount <= PEOPLE_LIMIT_MAX &&
  readAsks(draft.asks) !== null &&
  isEndDate(draft.sharingEnds, now)

export function createShare(
  state: ShareState,
  ctx: ShareContext,
  draft: ShareDraft,
  models: readonly SharedModel[],
): Change<ShareInvite> {
  if (!isDraft(draft, ctx.now) || draft.places > PEOPLE_LIMIT_MAX) return refused('bad_value')
  if (state.invites.filter(isLive).length >= SHARES_MAX) return refused('share_limit')
  const { asks, effortCapped, windowLimit, totalLimit, spotCount, places, ...invite } = draft
  const share: ShareInvite = {
    ...invite,
    ...freshLink(ctx, draft.sharingEnds),
    id: ctx.random(16),
    places,
    used: 0,
    cancelled: false,
    forCredential: null,
    rules: { models, asks, effortCapped, windowLimit, totalLimit, spotCount, paused: false, spent: 0, since: 0 },
  }
  return { ok: true, state: { ...state, invites: [...state.invites, share] }, value: share }
}

const liveShare = (state: ShareState, id: string): (ShareInvite & { rules: ShareRules }) | null => {
  const share = state.invites.find(invite => invite.id === id)
  return share?.rules && !share.cancelled ? { ...share, rules: share.rules } : null
}

/**
 * Someone stopped or taken off the list who may know the link of `share` as it
 * is now, or null: they joined by it, or were in the share while it was that
 * one, when it may have been sent to them as well.
 */
export const linkKnownTo = (state: ShareState, share: Pick<ShareInvite, 'id' | 'knock'>): ShareCredential | null =>
  state.credentials.find(credential =>
    credential.share === share.id &&
    (credential.status === 'revoked' || credential.paused || (credential.status === 'left' && credential.hidden)) &&
    (credential.joinedBy === share.knock || credential.knownLink === share.knock)) ?? null

export type ShareEdit = Partial<ShareDraft> & { models?: readonly SharedModel[] }

/**
 * Holds for everyone of the share from their next request, and brings back
 * those whose end date had passed when the new one is later. What is asked for
 * holds for who joins from now on; what is asked for no more is deleted.
 *
 * Security: places added while somebody may still know the link who is not to
 * come back by it (`linkKnownTo`) come with a new one.
 */
export function changeShare(state: ShareState, ctx: ShareContext, id: string, edit: ShareEdit): Change {
  const share = liveShare(state, id)
  if (!share) return refused('not_found')
  const { models = share.rules.models, ...changed } = edit
  const { label, places, tier, dailyAllowance, asks, effortCapped, windowLimit, totalLimit, spotCount } =
    { ...share, ...share.rules, ...changed }
  const { sharingEnds } = edit
  const ends = sharingEnds ?? share.sharingEnds
  // The date in force may have passed; only a new one has to be ahead.
  if (!isDraft({ ...share, ...share.rules, ...changed, sharingEnds: sharingEnds ?? 0 }, ctx.now) || places < share.used) return refused('bad_value')
  const mine = state.credentials.filter(credential => credential.share === id)
  const relink = places > share.places && linkKnownTo(state, share) !== null
  const next: ShareState = {
    ...state,
    invites: state.invites.map(invite => {
      if (invite.id === id) {
        return {
          ...share,
          ...(relink ? freshLink(ctx, ends) : { useBy: sharingEnds === undefined ? share.useBy : useByOf(share.createdAt, ends) }),
          label, places, tier, dailyAllowance, sharingEnds: ends,
          rules: { ...share.rules, models, asks, effortCapped, windowLimit, totalLimit, spotCount },
        }
      }
      if (!mine.some(credential => credential.id === invite.forCredential)) return invite
      return {
        ...invite, tier, dailyAllowance,
        ...(sharingEnds === undefined || !isOpen(invite, ctx.now) ? {} : { sharingEnds, useBy: useByOf(invite.createdAt, sharingEnds) }),
      }
    }),
    credentials: state.credentials.map(credential =>
      credential.share === id ? { ...credential, tier, dailyAllowance, sharingEnds: ends, info: readShareInfo(credential.info, asks) } : credential),
  }
  return withinLimit(state, next, id, ctx.now) ? done(next) : refused('people_limit')
}

const withRules = (state: ShareState, share: ShareInvite & { rules: ShareRules }, patch: Partial<ShareRules>): Change =>
  done(withInvite(state, share.id, { rules: { ...share.rules, ...patch } }))

/** Paused, nobody of the share can use it or join it; everything about it is kept. */
export function pauseShare(state: ShareState, id: string, paused: boolean): Change {
  const share = liveShare(state, id)
  if (!share) return refused('not_found')
  return share.rules.paused === paused ? done(state) : withRules(state, share, { paused })
}

/** Counts towards the total limit from nothing again. */
export function restartShare(state: ShareState, now: number, id: string): Change {
  const share = liveShare(state, id)
  return share ? withRules(state, share, { spent: 0, since: now }) : refused('not_found')
}

/** Ends it for everyone who joined, and its link. The rows stay for what the usage log says of them. */
export function deleteShare(state: ShareState, now: number, id: string): Change {
  if (!liveShare(state, id)) return refused('not_found')
  let next = withInvite(state, id, { cancelled: true })
  for (const credential of state.credentials.filter(({ share }) => share === id)) {
    next = hasEnded(credential) ? withoutReplacements(next, credential.id) : end(next, now, credential.id, 'revoked')
    next = withCredential(next, credential.id, { hidden: true, isNew: false, info: NO_SHARE_INFO })
  }
  return done(next)
}

/** The invite with this id, to give out its link, also with every place taken: a share whose link was not used in time gets a new one. */
export function invitedBy(state: ShareState, ctx: ShareContext, id: string): Change<ShareInvite> {
  const invite = state.invites.find(row => row.id === id)
  if (!invite || invite.cancelled) return refused('not_found')
  if (isOpen(invite, ctx.now)) return { ok: true, state, value: invite }
  if (!invite.rules || (invite.sharingEnds !== 0 && invite.sharingEnds <= ctx.now)) return refused('wrong_state')
  const value = { ...invite, ...freshLink(ctx, invite.sharingEnds) }
  return { ok: true, state: withInvite(state, id, value), value }
}

/**
 * A new one-place invite that redeems onto an existing person, ended or not.
 * Name, allowance and usage stay; someone who was stopped can use the models again with it. The old computer's key and knock value are
 * gone from this moment, whether or not the invite is ever redeemed.
 */
export function replaceDevice(state: ShareState, ctx: ShareContext, credentialId: string): Change<ShareInvite> {
  const credential = credentialOf(state, credentialId)
  const share = credential && liveShare(state, credential.share)
  if (!credential || !share) return refused('not_found')
  const { sharingEnds, tier, dailyAllowance } = share
  if (sharingEnds !== 0 && sharingEnds <= ctx.now) return refused('wrong_state')
  const invite: ShareInvite = {
    ...freshLink(ctx, sharingEnds),
    id: ctx.random(16),
    label: credential.name,
    places: 1,
    used: 0,
    tier,
    dailyAllowance,
    sharingEnds,
    cancelled: false,
    forCredential: credentialId,
    rules: null,
  }
  const cleared = withCredential(withoutReplacements(state, credentialId), credentialId, { deviceKey: null, knock: null, paused: false, ...withoutBill(credential) })
  const next = { ...cleared, invites: [...cleared.invites, invite] }
  if (!withinLimit(state, next, share.id, ctx.now)) return refused('people_limit')
  return { ok: true, state: next, value: invite }
}

/** The next computer begins a bill of its own; what was signed on this one is kept. */
const withoutBill = ({ ledger, closedBills }: ShareCredential): Pick<ShareCredential, 'ledger' | 'billLost' | 'closedBills'> => ({
  ledger: null,
  billLost: false,
  closedBills: ledger?.signed ? [...closedBills, ledger.signed].slice(-CLOSED_BILLS_MAX) : closedBills,
})

/** The share an invite lets someone into; the person's own for one that replaces their computer. */
const rulesOf = (state: ShareState, invite: ShareInvite): ShareRules | null => {
  const person = invite.forCredential === null ? null : credentialOf(state, invite.forCredential)
  return invite.rules ?? (person ? shareOf(state, person.share) : null)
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
 * Redeems one place for the computer that proved to have `deviceKey`. The same
 * computer redeeming the same invite again gets its own credential back and
 * takes no further place, also when none is left. Who left is let in again
 * that way, with the bill and the allowance they had. Who was revoked, or left
 * and was taken off the list, is not let in by the link they knew; with one
 * made since, they join like anybody else.
 */
export function redeemPlace(
  state: ShareState,
  ctx: ShareContext,
  inviteId: string,
  deviceKey: string,
  request: RedeemRequest,
): { state: ShareState; value: Redeemed } {
  const refuse = (refusal: ShareRefusal) => ({ state, value: { ok: false as const, refusal } })
  const invite = state.invites.find(({ id }) => id === inviteId)
  if (!invite || !isOpen(invite, ctx.now)) return refuse('invite_invalid')

  const asks = rulesOf(state, invite)?.asks ?? []
  const info = readShareInfo(request, asks)
  const mine = state.credentials.filter(credential => credential.inviteId === inviteId && credential.deviceKey === deviceKey)
  const own = mine.find(credential => !hasEnded(credential))
    ?? mine.find(({ status, hidden }) => status === 'left' && !hidden)
    ?? mine.find(({ joinedBy }) => joinedBy === invite.knock)
  const isBack = own?.status === 'left' && !own.hidden
  if (own && !isBack) return hasEnded(own) ? refuse('revoked') : { state, value: { ok: true, credential: own } }
  if (!own && invite.used >= invite.places) return refuse('no_places_left')
  if (rulesOf(state, invite)?.paused !== false) return refuse('paused')

  // Also for an invite given out before the share asked for this: it does not say so.
  if (!isComplete(info, asks)) return refuse('info_needed')

  const device = {
    deviceKey, knock: ctx.random(16), inviteId, joinedBy: invite.knock, knownLink: null, redeemedAt: ctx.now, info, infoTakenBack: false,
  }
  if (own) {
    const credential: ShareCredential = { ...own, ...device, ownName: request.name ?? own.ownName, status: 'active', endedAt: 0, isNew: true }
    const next = withCredential(state, own.id, credential)
    // The share may be full without them by now.
    return withinLimit(state, next, own.share, ctx.now) ? { state: next, value: { ok: true, credential } } : refuse('no_places_left')
  }
  const taken = withInvite(state, inviteId, { used: invite.used + 1 })

  if (invite.forCredential !== null) {
    const person = credentialOf(state, invite.forCredential)
    if (!person) return refuse('invite_invalid')
    const credential: ShareCredential = {
      ...person,
      ...device,
      ...withoutBill(person),
      ownName: request.name ?? person.ownName,
      status: 'active',
      endedAt: 0,
      hidden: false,
      sharingEnds: invite.sharingEnds,
    }
    return { state: withCredential(taken, person.id, credential), value: { ok: true, credential } }
  }

  const several = invite.places > 1
  const asked = request.name ?? (several ? undefined : invite.label)
  if (asked === undefined) return refuse('name_needed')
  const credential: ShareCredential = {
    id: ctx.random(16),
    kind: 'invite',
    name: freeName(state, asked),
    nameTyped: request.name !== undefined,
    ownName: request.name ?? null,
    isNew: true,
    share: inviteId,
    tier: invite.tier,
    dailyAllowance: invite.dailyAllowance,
    ownAllowance: null,
    extra: null,
    total: 0,
    status: 'active',
    paused: false,
    sharingEnds: invite.sharingEnds,
    joinedAt: ctx.now,
    lastUsedAt: 0,
    hidden: false,
    endedAt: 0,
    ledger: null,
    billLost: false,
    closedBills: [],
    ...device,
  }
  return {
    state: { ...taken, credentials: [...taken.credentials, credential] },
    value: { ok: true, credential },
  }
}

// ---- people ------------------------------------------------------------------

function end(state: ShareState, now: number, credentialId: string, status: 'revoked' | 'left'): ShareState {
  return withCredential(withoutReplacements(state, credentialId, status === 'left'), credentialId, { status, endedAt: now })
}

/**
 * Security: with a place left, the link this person came by would let them in
 * again under another device key. It stops working, and the link made in its
 * place can be used for as long as that one. Also past its use-by time, which
 * a later end date can move. With none left it stays, and is kept as known to
 * them for when places are added.
 */
function withoutKnownLink(state: ShareState, ctx: ShareContext, { id, share }: ShareCredential): ShareState {
  const invite = liveShare(state, share)
  if (!invite) return state
  return invite.used < invite.places
    ? withCredential(withInvite(state, share, freshSecrets(ctx)), id, { knownLink: null })
    : withCredential(state, id, { knownLink: invite.knock })
}

/** Someone who left still knows the link. Otherwise, revoking who has ended only withdraws an invite made to bring them back. */
export function revoke(state: ShareState, ctx: ShareContext, credentialId: string): Change {
  const credential = credentialOf(state, credentialId)
  if (!credential) return refused('not_found')
  if (hasEnded(credential)) {
    const next = withoutReplacements(state, credentialId)
    return done(credential.status === 'left' && !credential.hidden ? withoutKnownLink(next, ctx, credential) : next)
  }
  return done(withoutKnownLink(end(state, ctx.now, credentialId, 'revoked'), ctx, credential))
}

/** The person removed the shared provider on their own side. */
export function leave(state: ShareState, now: number, credentialId: string): ShareState {
  const credential = credentialOf(state, credentialId)
  if (!credential) return state
  return withCredential(hasEnded(credential) ? state : end(state, now, credentialId, 'left'), credentialId, { info: NO_SHARE_INFO })
}

/** The person had what they told about themselves deleted. */
export const forgetInfo = (state: ShareState, credentialId: string): ShareState =>
  withCredential(state, credentialId, { info: NO_SHARE_INFO, infoTakenBack: true })

/** What the sharer can change about one person; what is absent stays. */
export type PersonEdit = {
  name?: string
  /** Null: the share's again. */
  allowance?: number | null
  /** All that is added for today, in place of what was; 0: nothing. */
  extraToday?: number
  /** Stopped, they are refused until they are let back in; their place stays theirs, and the link they know changes. */
  paused?: boolean
}

/** All of it or nothing. Holds from their next request. */
export function changePerson(state: ShareState, ctx: ShareContext, credentialId: string, edit: PersonEdit): Change {
  const credential = credentialOf(state, credentialId)
  if (!credential || credential.hidden) return refused('not_found')
  const { name, allowance, extraToday, paused } = edit
  if (hasEnded(credential) && (allowance !== undefined || extraToday !== undefined || paused !== undefined)) return refused('wrong_state')
  if (name !== undefined && !isDisplayText(name, SHARE_NAME_MAX)) return refused('bad_value')
  if (allowance !== undefined && allowance !== null && !isAllowance(allowance)) return refused('bad_value')
  if (extraToday !== undefined && !isAllowance(extraToday)) return refused('bad_value')
  const known = paused === true && !credential.paused ? withoutKnownLink(state, ctx, credential) : state
  return done(withCredential(known, credentialId, {
    ...(name !== undefined && name !== credential.name ? { name, nameTyped: false } : {}),
    ...(allowance !== undefined ? { ownAllowance: allowance } : {}),
    ...(extraToday !== undefined ? { extra: extraToday === 0 ? null : { day: countedDay(state, ctx.now * 1000), amount: extraToday } } : {}),
    ...(paused !== undefined ? { paused } : {}),
  }))
}

const isAllowance = (value: number): boolean => Number.isInteger(value) && value >= 0 && value <= DAILY_ALLOWANCE_MAX

export const openReplacement = (state: ShareState, credentialId: string, now: number): ShareInvite | undefined =>
  state.invites.find(invite => invite.forCredential === credentialId && invite.used === 0 && isOpen(invite, now))

/** Their last reply ended at `now`. */
export const markUsed = (state: ShareState, now: number, credentialId: string): ShareState =>
  withCredential(state, credentialId, { lastUsedAt: now })

/** How old the kept time of the last traffic may get while a reply is in progress, in seconds. */
export const REPLY_KEPT_SECONDS = 5 * 60

/** Keeps that somebody has a reply in progress, for when it is cut, as when the runtime ends. */
export const markReplying = (state: ShareState, now: number, replying: ReadonlySet<string>): ShareState =>
  state.credentials
    .filter(({ id, lastUsedAt }) => replying.has(id) && (now - lastUsedAt >= REPLY_KEPT_SECONDS || lastUsedAt > now))
    .reduce((next, { id }) => markUsed(next, now, id), state)

/** The sharer has seen everyone who joined so far. */
export const markSeen = (state: ShareState): ShareState =>
  state.credentials.some(credential => credential.isNew)
    ? { ...state, credentials: state.credentials.map(credential => (credential.isNew ? { ...credential, isNew: false } : credential)) }
    : state

/** Ends what they may use, for good, and takes them off the list. The row stays for what the usage log says of them. */
export function removePerson(state: ShareState, ctx: ShareContext, credentialId: string): Change {
  const ended = revoke(state, ctx, credentialId)
  return ended.ok ? done(withCredential(ended.state, credentialId, { hidden: true, isNew: false, info: NO_SHARE_INFO })) : ended
}

// ---- what follows from a state -------------------------------------------------

const isStillTold = (credential: ShareCredential, now: number): boolean =>
  credential.status !== 'left' && now <= credential.endedAt + ENDED_ANSWER_SECONDS

/** Whether a connection proving this credential is answered at all, if only to be told why not. */
export const isAnswered = (credential: ShareCredential, now: number): boolean =>
  credential.deviceKey !== null && (!hasEnded(credential) || isStillTold(credential, now))

/** Knock values for the relay: those to let in, and those to turn away as paused. No value is in both. */
export type Knocks = { admit: string[]; paused: string[] }

/**
 * Over the relay's limit, those who would only be told that their time has
 * ended give way first.
 */
export function knocksOf(state: ShareState, now: number): Knocks {
  const invites = state.invites.filter(invite => isOpen(invite, now))
    .map(invite => ({ knock: invite.knock, paused: rulesOf(state, invite)?.paused !== false }))
  const answered = state.credentials.filter(credential => credential.knock !== null && isAnswered(credential, now))
    .map(credential => {
      const over = !counts(credential, now)
      return { knock: credential.knock!, paused: !over && isHeld(state, credential), over }
    })
  const told = [...answered.filter(({ over }) => !over), ...invites, ...answered.filter(({ over }) => over)].slice(0, KNOCKS_MAX)
  const of = (paused: boolean): string[] => told.filter(entry => entry.paused === paused).map(({ knock }) => knock)
  return { admit: of(false), paused: of(true) }
}

/** The next moment at which time alone changes something above, or null. */
export function nextDeadline(state: ShareState, now: number): number | null {
  const moments = [
    ...state.invites.filter(invite => !invite.cancelled).map(invite => invite.useBy),
    ...state.credentials.map(credential =>
      hasEnded(credential) ? credential.endedAt + ENDED_ANSWER_SECONDS : credential.sharingEnds),
    // Midnight takes what was added for the day.
    ...(state.credentials.some(credential => extraOn(credential, now * 1000) > 0) ? [Math.floor(dayEndOf(now * 1000) / 1000) - 1] : []),
  ].filter(moment => moment >= now && moment > 0)
  // Each of these still holds during its last second.
  return moments.length === 0 ? null : Math.min(...moments) + 1
}
