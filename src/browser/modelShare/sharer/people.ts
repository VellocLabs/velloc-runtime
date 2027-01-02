/**
 * Contract: every change to who may use this sharer's models (F-47), as pure
 * functions from one state to the next. A refused change leaves the state as
 * it was. `now` is Unix seconds; `random(n)` gives n random bytes as base64url.
 *
 * There can be `SHARES_MAX` shares, with `PEOPLE_LIMIT_MAX` people in each:
 * those with a credential that has not ended, and the free places. A change is
 * refused only when it would raise that count above the limit.
 *
 * A credential is one computer. The computers of a share whose account is the
 * same are one person's: they take one place and have one allowance.
 *
 * Security: an account id gets here only after `readUserStatement` found it
 * signed for the key that the connection proved.
 */
import { isDisplayText, readAsks } from '../invite/inviteBody'
import { isComplete, NO_SHARE_INFO, readShareInfo, RENEWED_ASKS, SHARE_NAME_MAX, toldOf, type RedeemRequest, type ShareRefusal, type ShareTier } from '../wire'
import { COMPUTERS_KEPT_MAX, COMPUTERS_MAX, DAILY_ALLOWANCE_MAX, FURTHER_COMPUTERS_MAX, INVITE_USE_BY_SECONDS, PEOPLE_LIMIT_MAX, SHARES_MAX, WINDOW_LIMITS } from './limits'
import { addedOn, countedDay, dayEndOf, spentToday } from './spending'
import { budgetOf, withAdded, withNewBudget, withOneBudget, withPastKey } from './budgets'
import { CLOSED_BILLS_MAX, personKeyOf, PLACES_MAX, type SharedModel, type ShareCredential, type ShareInvite, type ShareRules, type ShareState } from './shareState'
import { startOf } from '../space/ofShare'
import { inviteTerms, termsFor, type BalanceTerms } from '../space/settings'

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

/** Paused by itself, with its person or with the whole share, or not approved yet. */
export const isHeld = (state: ShareState, credential: ShareCredential): boolean =>
  credential.awaiting === true || credential.paused || credential.computerPaused || credential.billLost || shareOf(state, credential.share)?.paused !== false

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
  return peopleOf(counted) + share.places - share.used
}

const peopleOf = (credentials: readonly ShareCredential[]): number => new Set(credentials.map(({ person }) => person)).size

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

/** What is left of a row once it is on no list. */
const OFF_LIST: Partial<ShareCredential> = { hidden: true, isNew: false, info: NO_SHARE_INFO, speeds: [] }

/** What a person has of their own is written to all their computers alike. */
function withPerson(state: ShareState, person: string, patch: Partial<Pick<ShareCredential, 'name' | 'nameTyped' | 'ownStart' | 'added' | 'paused' | 'awaiting'>>): ShareState {
  return { ...state, credentials: state.credentials.map(credential => (credential.person === person ? { ...credential, ...patch } : credential)) }
}

const computersOf = (state: ShareState, person: string): ShareCredential[] => state.credentials.filter(credential => credential.person === person)
const otherComputersOf = (state: ShareState, { id, person }: ShareCredential): ShareCredential[] =>
  computersOf(state, person).filter(credential => credential.id !== id)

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
  /** What the balance of each of its people begins with: every day, or once with `period` `none`. */
  dailyAllowance: number
  /** 0 means no end date. */
  sharingEnds: number
  /** Whoever joins from now on waits for the sharer's approval; absent: nobody does. */
  approval?: boolean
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
  /** `period`: absent, the balance begins anew each day. Only said here: it stays what it is. */
  draft: ShareDraft & { period?: BalanceTerms['period'] },
  models: readonly SharedModel[],
): Change<ShareInvite> {
  if (!isDraft(draft, ctx.now) || draft.places > PEOPLE_LIMIT_MAX) return refused('bad_value')
  if (state.invites.filter(isLive).length >= SHARES_MAX) return refused('share_limit')
  const { asks, effortCapped, windowLimit, totalLimit, spotCount, places, label, tier, dailyAllowance: start, sharingEnds } = draft
  const share: ShareInvite = {
    label, tier, start, sharingEnds,
    ...freshLink(ctx, sharingEnds),
    id: ctx.random(16),
    places,
    used: 0,
    cancelled: false,
    forCredential: null,
    rules: { models, asks, effortCapped, windowLimit, totalLimit, spotCount, balance: termsFor(draft.period ?? 'day'), space: { ...inviteTerms(), approval: draft.approval === true }, paused: false, spent: 0, since: 0 },
  }
  return { ok: true, state: { ...state, invites: [...state.invites, share] }, value: share }
}

const liveShare = (state: ShareState, id: string): (ShareInvite & { rules: ShareRules }) | null => {
  const share = state.invites.find(invite => invite.id === id)
  return share?.rules && !share.cancelled ? { ...share, rules: share.rules } : null
}

/**
 * Someone stopped or taken off the list, or with a computer that was replaced,
 * who may know the link of `share` as it is now, or null: they joined by it, or
 * were in the share while it was that one, when it may have been sent to them
 * as well.
 */
export const linkKnownTo = (state: ShareState, share: Pick<ShareInvite, 'id' | 'knock'>): ShareCredential | null =>
  state.credentials.find(credential =>
    credential.share === share.id &&
    (isStoppedWith(credential, share.knock) || credential.replacedLink === share.knock)) ?? null

export type ShareEdit = Partial<ShareDraft> & { models?: readonly SharedModel[] }

/**
 * Holds for everyone of the share from their next request, and brings back
 * those whose end date had passed when the new one is later. What is asked for
 * holds for who joins from now on; what is asked for no more is deleted.
 * Approval too is for who joins from now on: who is in stays in, and who waits goes on waiting.
 *
 * Security: places added while somebody may still know the link who is not to
 * come back by it (`linkKnownTo`) come with a new one.
 */
export function changeShare(state: ShareState, ctx: ShareContext, id: string, edit: ShareEdit): Change {
  const share = liveShare(state, id)
  if (!share) return refused('not_found')
  const { models = share.rules.models, ...changed } = edit
  const before = { ...share, ...share.rules, dailyAllowance: share.start }
  const { label, places, tier, dailyAllowance: start, asks, effortCapped, windowLimit, totalLimit, spotCount } = { ...before, ...changed }
  const { sharingEnds } = edit
  const ends = sharingEnds ?? share.sharingEnds
  // The date in force may have passed; only a new one has to be ahead.
  if (!isDraft({ ...before, ...changed, sharingEnds: sharingEnds ?? 0 }, ctx.now) || places < share.used) return refused('bad_value')
  const mine = state.credentials.filter(credential => credential.share === id)
  const relink = places > share.places && linkKnownTo(state, share) !== null
  const next: ShareState = {
    ...state,
    invites: state.invites.map(invite => {
      if (invite.id === id) {
        return {
          ...share,
          ...(relink ? freshLink(ctx, ends) : { useBy: sharingEnds === undefined ? share.useBy : useByOf(share.createdAt, ends) }),
          label, places, tier, start, sharingEnds: ends,
          rules: { ...share.rules, models, asks, effortCapped, windowLimit, totalLimit, spotCount, space: { ...share.rules.space, approval: edit.approval ?? share.rules.space.approval } },
        }
      }
      if (!mine.some(credential => credential.id === invite.forCredential)) return invite
      return {
        ...invite, tier, start,
        ...(sharingEnds === undefined || !isOpen(invite, ctx.now) ? {} : { sharingEnds, useBy: useByOf(invite.createdAt, sharingEnds) }),
      }
    }),
    credentials: state.credentials.map(credential =>
      credential.share === id ? { ...credential, tier, start, sharingEnds: ends, info: readShareInfo(credential.info, asks) } : credential),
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
    next = withCredential(next, credential.id, OFF_LIST)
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
 * A new one-place invite that redeems onto an existing person, ended or not,
 * in the place of the computer `credentialId`. Name, allowance and usage stay;
 * someone who was stopped can use the models again with it. The old computer's
 * key and knock value are gone from this moment, whether or not the invite is
 * ever redeemed, and the share's link as it is now adds no computer to the person.
 */
export function replaceDevice(state: ShareState, ctx: ShareContext, credentialId: string): Change<ShareInvite> {
  const credential = credentialOf(state, credentialId)
  const share = credential && liveShare(state, credential.share)
  // Who was taken off the list gave their place back: they join like anybody else.
  if (!credential || credential.hidden || !share) return refused('not_found')
  const { sharingEnds, tier, start } = share
  if (sharingEnds !== 0 && sharingEnds <= ctx.now) return refused('wrong_state')
  if (isSomebodyElse(state, credential)) return refused('wrong_state')
  const invite: ShareInvite = {
    ...freshLink(ctx, sharingEnds),
    id: ctx.random(16),
    label: credential.name,
    places: 1,
    used: 0,
    tier,
    start,
    sharingEnds,
    cancelled: false,
    forCredential: credentialId,
    rules: null,
  }
  const cleared = withPerson(
    withCredential(withoutReplacements(state, credentialId), credentialId, {
      deviceKey: null, knock: null, computerPaused: false, ...withoutBill(credential), ...withPastKey(credential), replacedLink: share.knock,
    }),
    credential.person,
    // Of a person with others in use, a new link for one says nothing about their pause or approval.
    otherComputersOf(state, credential).some(other => isCurrent(state, other, ctx.now)) ? {} : { paused: false, awaiting: undefined },
  )
  const next = { ...cleared, invites: [...cleared.invites, invite] }
  const isOneMore = !isCurrent(state, credential, ctx.now) && !hasRoomForComputer(state, otherComputersOf(state, credential), ctx.now)
  if (isOneMore || !withinLimit(state, next, share.id, ctx.now)) return refused('people_limit')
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

// ---- one person's computers ------------------------------------------------------

/** Stopped for good by the sharer; who only left can come back. */
const isBanned = ({ status, hidden }: ShareCredential): boolean => status === 'revoked' || (status === 'left' && hidden)

/** The computers in the share that are signed in to this account and may be joined by another one. */
const computersWith = (state: ShareState, share: string, userId: string): ShareCredential[] =>
  state.credentials.filter(credential => credential.share === share && credential.user?.id === userId && !isBanned(credential))

/** Stopped or taken off the list, they may know the link with this knock value. */
const isStoppedWith = (credential: ShareCredential, knock: string): boolean =>
  (isBanned(credential) || credential.paused || credential.computerPaused) && (credential.joinedBy === knock || credential.knownLink === knock)

/**
 * Security: whether a computer of this account was replaced while the share had
 * the link with this knock value. It knows the link, which adds no computer to
 * the person from then on, whatever key and statement come with it.
 */
const isLinkOfReplaced = (state: ShareState, { share, user }: ShareCredential, knock: string): boolean =>
  state.credentials.some(other => other.share === share && other.user?.id === user?.id && other.replacedLink === knock)

/** The account of this ended row belongs to another person of the share by now. */
const isSomebodyElse = (state: ShareState, { share, person, user }: ShareCredential): boolean =>
  user !== null && computersWith(state, share, user.id).some(other => other.person !== person)

/** A person's, and one that is to come back by an open invite. */
const isCurrent = (state: ShareState, credential: ShareCredential, now: number): boolean =>
  !hasEnded(credential) || openReplacement(state, credential.id, now) !== undefined

/** Whether the person with these computers can have one more. The first one always has room: people are limited apart. */
function hasRoomForComputer(state: ShareState, computers: readonly ShareCredential[], now: number): boolean {
  const current = computers.filter(credential => isCurrent(state, credential, now)).length
  if (current === 0 || current >= COMPUTERS_MAX) return current === 0
  const all = state.credentials.filter(credential => isCurrent(state, credential, now))
  return all.length - peopleOf(all) < FURTHER_COMPUTERS_MAX
}

/** Whether one more computer, which came by the link with this knock value, can belong to the person with these. */
const canBeOfPerson = (state: ShareState, theirs: readonly ShareCredential[], knock: string, now: number): boolean =>
  computersOf(state, theirs[0]!.person).length < COMPUTERS_KEPT_MAX &&
  hasRoomForComputer(state, theirs, now) &&
  !isLinkOfReplaced(state, theirs[0]!, knock)

/** The same for one that has no place. Security: a link known to a stopped computer of theirs brings none in that way. */
const canJoin = (state: ShareState, theirs: readonly ShareCredential[], knock: string, now: number): boolean =>
  canBeOfPerson(state, theirs, knock, now) &&
  !state.credentials.some(other => other.share === theirs[0]!.share && other.user?.id === theirs[0]!.user!.id && isStoppedWith(other, knock))

/** With a place that is free again, nobody who was stopped and no computer that was replaced may take it by the link they still know. */
function withFreedPlace(state: ShareState, ctx: ShareContext, shareId: string): ShareState {
  const share = state.invites.find(({ id }) => id === shareId)
  if (!share || share.used === 0) return state
  const next = withInvite(state, shareId, { used: share.used - 1 })
  return linkKnownTo(next, share) !== null ? withInvite(next, shareId, freshSecrets(ctx)) : next
}

/**
 * For somebody taken off the list: the place they had is free again, and the
 * link they may know is another one (`withFreedPlace`). Where that would make
 * room for more people than a share can have, as after places were added for
 * those who had ended, it has as many places fewer.
 */
function withPlaceBack(state: ShareState, ctx: ShareContext, shareId: string): ShareState {
  const share = liveShare(state, shareId)
  if (!share) return state
  const listed = peopleOf(state.credentials.filter(credential => credential.share === shareId && !credential.hidden))
  // Each one who is listed still has theirs.
  if (share.used <= listed) return state
  const freed = withFreedPlace(state, ctx, shareId)
  const over = peopleIn(freed, shareId, ctx.now) - Math.max(PEOPLE_LIMIT_MAX, peopleIn(state, shareId, ctx.now))
  return over > 0 ? withInvite(freed, shareId, { places: Math.max(1, share.used - 1, share.places - over) }) : freed
}

/** Once, for a state of a version that gave no place back: those of everybody who was taken off the list are free. */
export function withPlacesBack(state: ShareState, ctx: ShareContext): ShareState {
  if (state.placesBack) return state
  let next = state
  for (const { id } of state.invites) {
    const mine = state.credentials.filter(({ share }) => share === id)
    const gone = peopleOf(mine) - peopleOf(mine.filter(({ hidden }) => !hidden))
    // No more than that: another place without anybody can be that of a lost row (`readBudgets`).
    for (let count = 0; count < gone; count += 1) next = withPlaceBack(next, ctx, id)
  }
  return { ...next, placesBack: true }
}

/**
 * The computer is signed in to the account `userId`. One whose account is known
 * already keeps it. Is the account somebody's of the same share, the two become
 * one person: the name of who joined first stays, what was used and what was
 * added add up, the lower allowance of their own holds, a pause of
 * either holds for both, and a place is free again if the share has room for
 * somebody new. With too many computers, or joined by a link that adds none to
 * them, they stay two, and this one stays without an account; a budget they share even then.
 *
 * `before`: what the share's room is measured by, when the computer has only just come back in `state`.
 */
export function identify(state: ShareState, ctx: ShareContext, credentialId: string, userId: string, before: ShareState = state): ShareState {
  return withOneBudget(identified(state, ctx, credentialId, userId, before), credentialId, userId)
}

function identified(state: ShareState, ctx: ShareContext, credentialId: string, userId: string, before: ShareState): ShareState {
  const credential = credentialOf(state, credentialId)
  if (!credential || credential.user || hasEnded(credential)) return state
  const user = { id: userId, checkedAt: ctx.now }
  const others = computersWith(state, credential.share, userId)
  if (others.length === 0) return withCredential(state, credentialId, { user })
  if (!canBeOfPerson(state, others, credential.joinedBy, ctx.now)) return state

  const { person } = others[0]!
  const nowMs = ctx.now * 1000
  const first = [credential, ...others].reduce((one, other) => (other.joinedAt < one.joinedAt ? other : one))
  const own = [credential, others[0]!].flatMap(({ ownStart }) => (ownStart === null ? [] : [ownStart]))
  const added = Math.min(DAILY_ALLOWANCE_MAX, addedOn(credential, nowMs) + addedOn(others[0]!, nowMs))
  const joined = withPerson(withCredential(state, credentialId, { user, person }), person, {
    name: first.name,
    nameTyped: first.nameTyped,
    ownStart: own.length === 0 ? null : Math.min(...own),
    added: added === 0 ? null : { day: countedDay(state, nowMs), amount: added },
    paused: credential.paused || others[0]!.paused || isAllPaused(others),
    // The account is proven, so an approval of either is one of this person.
    awaiting: (credential.awaiting && !others.some(other => !hasEnded(other) && !other.awaiting)) || undefined,
  })
  const merged = withMergedDay(joined, personKeyOf(credential), personKeyOf(others[0]!))
  const freed = withFreedPlace(merged, ctx, credential.share)
  return withinLimit(before, freed, credential.share, ctx.now) ? freed : merged
}

/** What `from` used on the day that is kept is `to`'s. */
function withMergedDay(state: ShareState, from: string, to: string): ShareState {
  const { spending } = state
  if (!spending || !Object.hasOwn(spending.people, from)) return state
  const { [from]: cost = 0, ...people } = spending.people
  return { ...state, spending: { ...spending, people: { ...people, [to]: (Object.hasOwn(people, to) ? people[to]! : 0) + cost } } }
}

/** Whether who joins the share with `rules` has to wait for approval. `theirs`: the computers they have or had in it. */
function hasToWait(rules: ShareRules | null, theirs: readonly ShareCredential[]): boolean {
  const current = theirs.find(credential => !hasEnded(credential))
  return current ? current.awaiting === true : rules?.space.approval === true || theirs.some(({ awaiting }) => awaiting)
}

/**
 * Contract: redeems one place for the computer that proved to have `deviceKey`. The same
 * computer redeeming the same invite again gets its own credential back and
 * takes no further place, also when none is left. Who left is let in again
 * that way, with the bill and the allowance they had. Who was revoked, or left
 * and was taken off the list, is not let in by the link they knew; with one
 * made since, they join like anybody else.
 *
 * `userId`: the account that computer is signed in to, or null. A further
 * computer of somebody who is in the share joins them and needs no free place;
 * one that cannot join them (`canJoin`) is refused, also with places left.
 * Who comes by an invite for one person's computer is that person, whatever
 * account they show, if theirs is known.
 *
 * Security: where the share wants approval, somebody new, or who had left,
 * takes a place and may use nothing until they have it. A further computer of
 * somebody who is in the share is as they are.
 */
export function redeemPlace(
  state: ShareState,
  ctx: ShareContext,
  inviteId: string,
  deviceKey: string,
  request: Omit<RedeemRequest, 'user'>,
  userId: string | null = null,
): { state: ShareState; value: Redeemed } {
  const refuse = (refusal: ShareRefusal) => ({ state, value: { ok: false as const, refusal } })
  /** Answers the computer as it is with its account, when that was not known yet. */
  const taken = (next: ShareState, id: string) => {
    const known = userId === null ? withOneBudget(next, id) : identify(next, ctx, id, userId, state)
    return { state: known, value: { ok: true as const, credential: credentialOf(known, id)! } }
  }
  const invite = state.invites.find(({ id }) => id === inviteId)
  if (!invite || !isOpen(invite, ctx.now)) return refuse('invite_invalid')

  const asks = rulesOf(state, invite)?.asks ?? []
  const info = readShareInfo(request, asks)
  const mine = state.credentials.filter(credential => credential.inviteId === inviteId && credential.deviceKey === deviceKey)
  const own = mine.find(credential => !hasEnded(credential))
    ?? mine.find(({ status, hidden }) => status === 'left' && !hidden)
    ?? mine.find(({ joinedBy }) => joinedBy === invite.knock)
  const isBack = own?.status === 'left' && !own.hidden
  if (own && !isBack) return hasEnded(own) ? refuse('revoked') : taken(state, own.id)
  const account = userId === null || own || invite.forCredential !== null ? [] : computersWith(state, inviteId, userId)
  if (account[0]?.paused || isAllPaused(account)) return refuse('paused')
  if (account.length > 0 && !canJoin(state, account, invite.knock, ctx.now)) return refuse('no_places_left')
  if (!own && account.length === 0 && invite.used >= invite.places) return refuse('no_places_left')
  if (rulesOf(state, invite)?.paused !== false) return refuse('paused')

  // Also for an invite given out before the share asked for this: it does not say so.
  if (!isComplete(info, asks)) return refuse('info_needed')

  const device = {
    deviceKey, knock: ctx.random(16), inviteId, joinedBy: invite.knock, knownLink: null, redeemedAt: ctx.now, info, infoTakenBack: false,
  }
  if (own) {
    if (!hasRoomForComputer(state, otherComputersOf(state, own), ctx.now)) return refuse('no_places_left')
    const next = withCredential(state, own.id, { ...device, ownName: request.name ?? own.ownName, status: 'active', endedAt: 0, isNew: true, awaiting: hasToWait(rulesOf(state, invite), computersOf(state, own.person)) || undefined })
    const back = taken(next, own.id)
    // The share may be full without them by now, unless they are somebody who is in it.
    return withinLimit(state, back.state, own.share, ctx.now) ? back : refuse('no_places_left')
  }
  const counted = account.length > 0 ? state : withInvite(state, inviteId, { used: invite.used + 1 })

  if (invite.forCredential !== null) {
    const person = credentialOf(state, invite.forCredential)
    if (!person || isSomebodyElse(state, person)) return refuse('invite_invalid')
    return taken(withCredential(counted, person.id, {
      ...device,
      ...withoutBill(person),
      ownName: request.name ?? person.ownName,
      status: 'active',
      endedAt: 0,
      hidden: false,
      sharingEnds: invite.sharingEnds,
      speeds: [],
    }), person.id)
  }

  const several = invite.places > 1
  const asked = request.name ?? (several ? undefined : invite.label)
  if (asked === undefined) return refuse('name_needed')
  const id = ctx.random(16)
  const [first] = account
  const credential: ShareCredential = {
    id,
    person: first?.person ?? id,
    user: userId === null ? null : { id: userId, checkedAt: ctx.now },
    kind: 'invite',
    name: first?.name ?? freeName(state, asked),
    nameTyped: first?.nameTyped ?? request.name !== undefined,
    ownName: request.name ?? null,
    isNew: true,
    share: inviteId,
    tier: invite.tier,
    start: invite.start,
    ownStart: first?.ownStart ?? null,
    added: first?.added ?? null,
    budget: rulesOf(state, invite)?.balance.period === 'none' ? id : null,
    total: 0,
    status: 'active',
    paused: false,
    computerPaused: false,
    ...(hasToWait(rulesOf(state, invite), account) ? { awaiting: true } : {}),
    sharingEnds: invite.sharingEnds,
    joinedAt: ctx.now,
    lastUsedAt: 0,
    hidden: false,
    endedAt: 0,
    ledger: null,
    billLost: false,
    closedBills: [],
    replacedLink: null,
    ...device,
  }
  const added = { ...counted, credentials: [...counted.credentials, credential] }
  // Who was here before goes on with what was left of their budget.
  const next = credential.budget === null ? added : withOneBudget(withNewBudget(added, id), id, userId)
  // Who left and comes back with another computer counts again.
  return withinLimit(state, next, inviteId, ctx.now) ? { state: next, value: { ok: true, credential: credentialOf(next, id)! } } : refuse('no_places_left')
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
const withoutLinkOf = (state: ShareState, ctx: ShareContext, computers: readonly ShareCredential[]): ShareState =>
  computers.reduce((next, computer) => withoutKnownLink(next, ctx, computer), state)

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

/**
 * What the person tells about themselves now, in place of what they told before.
 * Security: only what is held already is replaced, so that nothing comes in that the share did not ask them for,
 * asks for no more, or that they had deleted.
 */
export function renewInfo(state: ShareState, credentialId: string, told: Record<string, unknown>): ShareState {
  const credential = credentialOf(state, credentialId)
  if (!credential || hasEnded(credential) || credential.infoTakenBack) return state
  const held = RENEWED_ASKS.filter(ask => credential.info[ask] !== null)
  const info = { ...credential.info, ...toldOf(readShareInfo(told, held)) }
  return JSON.stringify(info) === JSON.stringify(credential.info) ? state : withCredential(state, credentialId, { info })
}

/** What the sharer can change about one person; what is absent stays. */
export type PersonEdit = {
  name?: string
  /** Null: the share's again. */
  allowance?: number | null
  /** All that is added for today, in place of what was; 0: nothing. */
  extraToday?: number
  /** All that is added to their budget, in place of what was; only for somebody who has one. */
  added?: number
  /** Stopped, they are refused until they are let back in; their place stays theirs, and the link they know changes. */
  paused?: boolean
  /** Only true: who waits may use the models from now on, paused before or not. To turn somebody down is to remove them. */
  approved?: boolean
}

/** `person`: the id their computers name them by. All of it or nothing. Holds from their next request, on every computer. */
export function changePerson(state: ShareState, ctx: ShareContext, person: string, edit: PersonEdit): Change {
  const listed = computersOf(state, person).filter(({ hidden }) => !hidden)
  const [credential] = listed
  if (!credential) return refused('not_found')
  const { name, allowance, extraToday, added, approved, paused = approved ? false : undefined } = edit
  if (approved === false) return refused('bad_value')
  if (listed.every(hasEnded) && (allowance !== undefined || added !== undefined || extraToday !== undefined || paused !== undefined || approved)) return refused('wrong_state')
  if (name !== undefined && !isDisplayText(name, SHARE_NAME_MAX)) return refused('bad_value')
  if (allowance !== undefined && allowance !== null && !isAllowance(allowance)) return refused('bad_value')
  if (extraToday !== undefined && !isAllowance(extraToday)) return refused('bad_value')
  // Each kind of balance has its own way to be added to.
  if (budgetOf(state, credential) ? extraToday !== undefined : added !== undefined) return refused('wrong_state')
  if (added !== undefined && (!isAllowance(added) || startOf(credential) + added > DAILY_ALLOWANCE_MAX)) return refused('bad_value')
  // The sharer is the creator of their share's space, and its only admin.
  if (((extraToday ?? 0) > 0 || (added ?? 0) > 0) && shareOf(state, credential.share)?.balance.adders === 'none') return refused('wrong_state')
  let next = paused === true && !credential.paused ? withoutLinkOf(state, ctx, listed) : state
  // With each of them stopped by itself the person is shown as stopped, and goes on with all of them.
  if (paused === false && isAllPaused(listed)) for (const { id } of listed) next = withCredential(next, id, { computerPaused: false })
  if (added !== undefined) next = withAdded(next, credential.id, added)
  return done(withPerson(next, person, {
    ...(name !== undefined && name !== credential.name ? { name, nameTyped: false } : {}),
    ...(allowance !== undefined ? { ownStart: allowance } : {}),
    ...(extraToday !== undefined ? { added: extraToday === 0 ? null : { day: countedDay(state, ctx.now * 1000), amount: extraToday } } : {}),
    ...(paused !== undefined ? { paused } : {}),
    ...(approved ? { awaiting: undefined } : {}),
  }))
}

/** Whether every computer the person still has is stopped by itself. */
export function isAllPaused(computers: readonly ShareCredential[]): boolean {
  const current = computers.filter(computer => !hasEnded(computer))
  return current.length > 0 && current.every(({ computerPaused }) => computerPaused)
}

/** Stops one computer of a person, or lets it go on; the others are not touched. */
export function pauseComputer(state: ShareState, ctx: ShareContext, credentialId: string, paused: boolean): Change {
  const credential = credentialOf(state, credentialId)
  if (!credential || credential.hidden) return refused('not_found')
  if (hasEnded(credential)) return refused('wrong_state')
  const next = paused && !credential.computerPaused ? withoutKnownLink(state, ctx, credential) : state
  return done(withCredential(next, credentialId, { computerPaused: paused }))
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

/** The same for every computer of a person. */
export function removePerson(state: ShareState, ctx: ShareContext, person: string): Change {
  const computers = computersOf(state, person)
  if (computers.length === 0) return refused('not_found')
  let next = state
  for (const { id } of computers.filter(({ hidden }) => !hidden)) {
    const removed = removeComputer(next, ctx, id)
    if (!removed.ok) return removed
    next = removed.state
  }
  return done(next)
}

/**
 * Ends what a computer may use, for good, and takes it off the list. The row stays for what the usage log says of it.
 * With a person's last one their place is free again.
 */
export function removeComputer(state: ShareState, ctx: ShareContext, credentialId: string): Change {
  const before = credentialOf(state, credentialId)
  const ended = revoke(state, ctx, credentialId)
  if (!before || !ended.ok) return ended
  const next = withCredential(ended.state, credentialId, OFF_LIST)
  const isGone = !before.hidden && computersOf(next, before.person).every(({ hidden }) => hidden)
  return done(isGone ? withPlaceBack(next, ctx, before.share) : next)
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
    ...(state.credentials.some(credential => addedOn(credential, now * 1000) > 0) ? [Math.floor(dayEndOf(now * 1000) / 1000) - 1] : []),
  ].filter(moment => moment >= now && moment > 0)
  // Each of these still holds during its last second.
  return moments.length === 0 ? null : Math.min(...moments) + 1
}
