/**
 * Contract: what the sharer's side keeps (F-47): this sharer's own identity,
 * the shares with their models and limits, the credentials and what was spent.
 * A share is an invite with rules of its own. Dates are Unix seconds.
 * `readShareState` turns what was read from disk into a state.
 *
 * Security: nothing on disk is trusted. A row that breaks any rule is dropped,
 * which takes access away and never gives it.
 */
import { isAccountId } from '../../account/accountProtocol'
import { isDisplayText, readAsks, SHARE_ASKS, type ShareAsk } from '../invite/inviteBody'
import { DAILY_ALLOWANCE_MAX, PEOPLE_LIMIT_MAX, WINDOW_LIMITS } from './limits'
import { NO_SHARE_INFO, SHARE_NAME_MAX, isDeviceKeyText, isFixedBytes, readShareInfo, type ShareInfo, type ShareTier } from '../wire'
import { BILLS_ENFORCED, readAll, readSlip, type Slip } from '../bill/bill'
import { readModelPrice, type ModelPrice } from '../bill/price'
import { readLedger, type ShareLedger } from './ledger'
import { readBudgets, type Budgets } from './budgets'
import { readSpeeds, type ReplySpeed } from './speeds'
import { NO_SPENDING, type Spending } from './spending'
import { isStart, readBalanceTerms, readSpaceTerms, type BalanceTerms, type SpaceTerms } from '../space/settings'

/** Models of one share. */
export const SHARED_MODELS_MAX = 200
/** Places one share can have: more than people, since who left or was stopped keeps theirs until they are taken off the list. */
export const PLACES_MAX = 64
/** Bills kept of the computers a person used before. */
export const CLOSED_BILLS_MAX = 20
const TIME_MAX = 2 ** 40
const COST_MAX = Number.MAX_SAFE_INTEGER / 1024

/** The last two have ended and never come back by themselves. */
export type CredentialStatus = 'active' | 'revoked' | 'left'

/** One computer of a person. What a person has of their own is the same in all of theirs. */
export type ShareCredential = {
  id: string
  /** The id of the first computer of the person this one belongs to, which can be this one. */
  person: string
  /** Which account the person's computer is signed in to, as the account service signed it; null: they have not shown it. */
  user: { id: string; checkedAt: number } | null
  /** How this person came; the only kind today. */
  kind: 'invite'
  /** The invite it was last redeemed from. */
  inviteId: string
  /** The knock value of the link they joined by; a link that was replaced has another. */
  joinedBy: string
  /** The knock value of the share's link when they were stopped and it stayed as it was, else null. */
  knownLink: string | null
  /** The knock value of the share's link when the computer before this one was replaced, else null. */
  replacedLink: string | null
  name: string
  /** The person typed the name themselves and the sharer has not changed it. */
  nameTyped: boolean
  /** What the person last called themselves when they took an invite; null when they did not say. */
  ownName: string | null
  /** What the share asked for when they joined, as they told it last; deleted when they ask, leave or are taken off the list, or it is asked for no more. */
  info: ShareInfo
  /** They had it deleted. */
  infoTakenBack: boolean
  /** Joined, and the sharer has not seen it yet. */
  isNew: boolean
  /** The share this person belongs to; a later invite of their own keeps it. */
  share: string
  tier: ShareTier
  /** What the share gives each of its people when a period of their balance begins, in hundredths of a US cent. */
  start: number
  /** This person's own in its place, which a change of the share leaves alone; null: they have the share's. */
  ownStart: number | null
  /** Added to their balance on top of either, for that one local day, `YYYY-MM-DD`. */
  added: { day: string; amount: number } | null
  /** Which of the `budgets` is theirs, when their balance never begins anew; else null. */
  budget: string | null
  /** With a budget only: the keys of the computers whose place this one took, which still have it. */
  pastKeys?: readonly string[]
  /** Millionths of a US dollar since they joined; null: not known, until it is read from the usage log. */
  total: number | null
  status: CredentialStatus
  /** The person is stopped. */
  paused: boolean
  /** Only this computer is, of a person with several. */
  computerPaused: boolean
  /** They joined while the share wanted the sharer's approval and do not have it yet; the same on all their computers. */
  awaiting?: boolean
  /** 0 means no end date. */
  sharingEnds: number
  joinedAt: number
  /** When the computer in use now redeemed its invite. */
  redeemedAt: number
  /** When their last reply ended; 0: they have had none. */
  lastUsedAt: number
  /** Taken off the sharer's list; the row stays, so an invite they once used does not let them in again. */
  hidden: boolean
  /** When `status` became one of the ended ones, else 0. */
  endedAt: number
  /** Null from the moment a new invite was made for this person until it is redeemed. */
  deviceKey: string | null
  knock: string | null
  /** How fast the last replies reached this computer, the oldest first; absent: none was timed. */
  speeds?: readonly ReplySpeed[]
  /** Their running bill; null before the first reply on the computer in use now. */
  ledger: ShareLedger | null
  /** The bill that was running with this person is not here any more: they are served nothing. */
  billLost: boolean
  /** The last slip they signed on each computer before this one, the oldest first. */
  closedBills: readonly Slip[]
}

/** One model of a share. */
export type SharedModel = {
  /** What a consumer names it by. */
  row: string
  providerId: string
  modelId: string
  /** The highest thinking tier the sharer allows; null: what `effortCapped` says. */
  highestTier: string | null
  /** What it was counted at when it was put in the share, which stays; null: a router's, or put in before that was kept. */
  price: ModelPrice | null
}

/** What holds for everyone of one share together. */
export type ShareRules = {
  models: readonly SharedModel[]
  /** What everyone who joins has to tell. */
  asks: readonly ShareAsk[]
  /** Thinking effort goes no higher than each model's default tier. */
  effortCapped: boolean
  /** The largest context window its people are offered, one of `WINDOW_LIMITS`; 0: each model's own. */
  windowLimit: number
  /** For all its people and all days together, in hundredths of a US cent. */
  totalLimit: number
  /** People who may use it at the same time. */
  spotCount: number
  /** How the balance of each of its people is counted; what a period of it begins with is the share's `start`. */
  balance: BalanceTerms
  /** Who shares in it, who sees what of whom, and what lets somebody in. */
  space: SpaceTerms
  paused: boolean
  /** Millionths of a US dollar since `since`, which is 0 while nothing was counted. */
  spent: number
  since: number
}

export type ShareInvite = {
  id: string
  knock: string
  redeemCode: string
  /** The title of the share; for a person's next computer, their name. */
  label: string
  places: number
  /** Places redeemed. Taking somebody off the list gives theirs back. */
  used: number
  tier: ShareTier
  /** What each of its people has when a period of their balance begins, in hundredths of a US cent. */
  start: number
  createdAt: number
  useBy: number
  sharingEnds: number
  cancelled: boolean
  /** The existing person this invite is for, when it replaces their computer. */
  forCredential: string | null
  /** Null exactly when it is for an existing person, whose own share holds. */
  rules: ShareRules | null
}

export type ShareState = {
  /** 32 random bytes; their hash names this sharer's room at the relay. */
  hostToken: string
  /** Of this computer's key, which every invite and place here was made with; base64url. */
  keyFingerprint: string
  sharerName: string
  /** People's computers may connect to this one directly, where each sees the other's address. */
  direct: boolean
  /** Null when the record was lost: the day is then rebuilt from the usage log. */
  spending: Spending | null
  /** By the `budget` of the people who have one. */
  budgets: Budgets
  /** The shares whose models somebody uses, by `modelUsers`: what is left when the app ends decides what comes back with it. */
  inUse: readonly string[]
  /** The places of everybody taken off the list are free; false in a file of a version that kept them taken. */
  placesBack: boolean
  invites: readonly ShareInvite[]
  credentials: readonly ShareCredential[]
}

export type ShareIdentity = Pick<ShareState, 'hostToken' | 'keyFingerprint'>

export function emptyShareState(identity: ShareIdentity): ShareState {
  return {
    ...identity,
    sharerName: '',
    direct: true,
    spending: NO_SPENDING,
    budgets: {},
    inUse: [],
    placesBack: true,
    invites: [],
    credentials: [],
  }
}

/** The key a computer's usage rows are recorded under: a source and a number within it. */
export function identityOf(credential: Pick<ShareCredential, 'id' | 'kind'>): string {
  return `${credential.kind}:${credential.id}`
}
/** The key a person's limits and counters are recorded under, whichever of their computers asks. */
export function personKeyOf(credential: Pick<ShareCredential, 'person' | 'kind'>): string {
  return `${credential.kind}:${credential.person}`
}

// ---- reading back ------------------------------------------------------------

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
const isTime = (value: unknown): value is number => isInt(value, 0, TIME_MAX)
const isId = (value: unknown): value is string => isFixedBytes(value, 16)
const isTier = (value: unknown): value is ShareTier =>
  value === 'light' || value === 'regular' || value === 'generous' || value === 'custom'
const DAY = /^\d{4}-\d\d-\d\d$/
const STATUSES: readonly unknown[] = ['active', 'revoked', 'left']

/** `isBillKept`: false for a file written while bills counted for something else; the running bill then begins anew. */
export function readCredential(raw: unknown, isBillKept = true): ShareCredential | null {
  if (!isDict(raw) || raw.kind !== 'invite') return null
  const ledger = isBillKept ? readLedger(raw.ledger) : null
  const { id, inviteId, joinedBy, share, name, tier, start, status, paused, sharingEnds, joinedAt, endedAt, deviceKey, knock } = raw
  if (!isId(id) || !isId(inviteId) || !isId(joinedBy) || !isId(share) || !isDisplayText(name, SHARE_NAME_MAX) || !isTier(tier)) return null
  if (!isStart(start) || !STATUSES.includes(status) || typeof paused !== 'boolean') return null
  if (!isTime(sharingEnds) || !isTime(joinedAt) || !isTime(endedAt)) return null
  // Without it they would have the share's, which can be more than the sharer left them.
  const ownStart = raw.ownStart ?? null
  if (ownStart !== null && !isStart(ownStart)) return null
  if ((deviceKey === null) !== (knock === null)) return null
  if (deviceKey !== null && !isDeviceKeyText(deviceKey)) return null
  if (knock !== null && !isId(knock)) return null
  const pastKeys = raw.pastKeys ?? null
  if (pastKeys !== null && !(Array.isArray(pastKeys) && pastKeys.every(isDeviceKeyText))) return null
  // One of an earlier version is a person's only computer.
  const person = raw.person ?? id
  const user = readUser(raw.user)
  if (!isId(person) || (person !== id && !user)) return null
  const known = status as CredentialStatus
  const ended = known !== 'active'
  if (ended !== endedAt > 0) return null
  return {
    id, person, user, computerPaused: raw.computerPaused === true,
    // Who waits is written as paused too (`shareStore.ts`).
    kind: 'invite', inviteId, joinedBy, share, name, tier, start, ownStart, status: known, paused: paused && !raw.awaiting, sharingEnds, joinedAt, endedAt,
    knownLink: isId(raw.knownLink) ? raw.knownLink : null,
    replacedLink: isId(raw.replacedLink) ? raw.replacedLink : null,
    // What the list shows and no access depends on; absent in a file written before there was a list.
    nameTyped: raw.nameTyped === true,
    ownName: isDisplayText(raw.ownName, SHARE_NAME_MAX) ? raw.ownName : null,
    info: raw.hidden === true || !isDict(raw.info) ? NO_SHARE_INFO : readShareInfo(raw.info, SHARE_ASKS),
    infoTakenBack: raw.infoTakenBack === true,
    isNew: raw.isNew === true,
    redeemedAt: isTime(raw.redeemedAt) ? raw.redeemedAt : joinedAt,
    lastUsedAt: isTime(raw.lastUsedAt) ? raw.lastUsedAt : 0,
    added: readAdded(raw.added),
    budget: isId(raw.budget) ? raw.budget : null,
    ...(pastKeys ? { pastKeys } : {}),
    ...(raw.awaiting ? { awaiting: true } : {}),
    ...(Array.isArray(raw.speeds) ? { speeds: readSpeeds(raw.speeds) } : {}),
    total: isInt(raw.total, 0, COST_MAX) ? raw.total : null,
    hidden: raw.hidden === true && ended,
    deviceKey: deviceKey as string | null,
    knock,
    ledger,
    billLost: BILLS_ENFORCED && isBillKept && (raw.billLost === true || (!!raw.ledger && !ledger)),
    closedBills: readAll(raw.closedBills, CLOSED_BILLS_MAX, readSlip) ?? [],
  }
}

export function readInviteRow(raw: unknown): ShareInvite | null {
  if (!isDict(raw)) return null
  const { id, knock, redeemCode, label, places, used, tier, start, createdAt, useBy, sharingEnds, cancelled, forCredential } = raw
  if (!isId(id) || !isId(knock) || !isId(redeemCode) || !isDisplayText(label, SHARE_NAME_MAX)) return null
  if (!isInt(places, 1, PLACES_MAX) || !isInt(used, 0, places)) return null
  if (typeof cancelled !== 'boolean') return null
  if (!isTier(tier) || !isStart(start)) return null
  if (!isTime(createdAt) || !isInt(useBy, 1, TIME_MAX) || !isTime(sharingEnds)) return null
  if (sharingEnds !== 0 && sharingEnds < useBy) return null
  if (forCredential !== null && !(isId(forCredential) && places === 1)) return null
  const rules = forCredential === null ? readRules(raw.rules) : null
  if (forCredential === null && !rules) return null
  return {
    id, knock, redeemCode, label, places, used, tier, start, createdAt, useBy, sharingEnds, cancelled,
    forCredential, rules,
  }
}

/** One that cannot be read is none, which gives nobody more. */
function readUser(raw: unknown): ShareCredential['user'] {
  return isDict(raw) && isAccountId(raw.id) && isTime(raw.checkedAt) ? { id: raw.id, checkedAt: raw.checkedAt } : null
}

/** Without the computers that say they are a person's and have another share or account than that person's first here. */
function readPeople(credentials: readonly ShareCredential[]): ShareCredential[] {
  const firsts = new Map<string, ShareCredential>()
  for (const credential of credentials) if (!firsts.has(credential.person)) firsts.set(credential.person, credential)
  return credentials.filter(({ person, share, user }) => {
    const first = firsts.get(person)!
    return first.share === share && first.user?.id === user?.id
  })
}

/** One that cannot be read is none, which gives nobody more. */
function readAdded(raw: unknown): ShareCredential['added'] {
  if (!isDict(raw) || typeof raw.day !== 'string' || !DAY.test(raw.day) || !isInt(raw.amount, 1, DAILY_ALLOWANCE_MAX)) return null
  return { day: raw.day, amount: raw.amount }
}

const isName = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 300

/** A model whose tier cannot be read is dropped whole: guessing it could cost the sharer more. */
export function readSharedModel(raw: unknown): SharedModel | null {
  if (!isDict(raw)) return null
  const { row, providerId, modelId, highestTier } = raw
  if (!isId(row) || !isName(providerId) || !isName(modelId)) return null
  const price = raw.price ? readModelPrice(raw.price) : null
  if (raw.price && !price) return null
  if (highestTier !== null && !isName(highestTier)) return null
  return { row, providerId, modelId, highestTier, price }
}

/** Rules with a limit that cannot be read are none: the share is dropped with its people. */
function readRules(raw: unknown): ShareRules | null {
  if (!isDict(raw)) return null
  const { effortCapped, totalLimit, spotCount, paused, spent, since, windowLimit } = raw
  if (typeof effortCapped !== 'boolean' || typeof paused !== 'boolean') return null
  if (!isInt(totalLimit, 0, DAILY_ALLOWANCE_MAX) || !isInt(spotCount, 1, PEOPLE_LIMIT_MAX)) return null
  if (typeof windowLimit !== 'number' || !WINDOW_LIMITS.includes(windowLimit)) return null
  if (!isInt(spent, 0, COST_MAX) || !isTime(since)) return null
  const balance = readBalanceTerms(raw.balance)
  const space = readSpaceTerms(raw.space)
  if (!balance || !space) return null
  const asks = readAsks(raw.asks) ?? []
  const models = readRows(raw.models, model => model.row, readSharedModel)
  return { models, asks, effortCapped, windowLimit, totalLimit, spotCount, balance, space, paused, spent, since }
}

function readSpending(raw: unknown): Spending | null {
  if (!isDict(raw) || !isDict(raw.people)) return null
  if (typeof raw.day !== 'string' || (raw.day !== '' && !DAY.test(raw.day))) return null
  const people = Object.entries(raw.people)
  if (!people.every(([, cost]) => isInt(cost, 0, COST_MAX))) return null
  return { day: raw.day, people: Object.fromEntries(people) as Record<string, number>, ...(raw.partial === true ? { partial: true } : {}) }
}

function readRows<T>(raw: unknown, idOf: (row: T) => string, readOne: (row: unknown) => T | null): T[] {
  const rows = new Map<string, T>()
  const repeated = new Set<string>()
  for (const item of Array.isArray(raw) ? raw : []) {
    const row = readOne(item)
    if (!row) continue
    const id = idOf(row)
    if (rows.has(id)) repeated.add(id)
    rows.set(id, row)
  }
  // Two rows with one id leave no way to tell which is meant.
  for (const id of repeated) rows.delete(id)
  return [...rows.values()]
}

/** The state in `raw`, or null when this sharer's own identity cannot be read from it. */
export function readShareState(raw: unknown): ShareState | null {
  if (!isDict(raw)) return null
  const { hostToken, keyFingerprint } = raw
  if (!isFixedBytes(keyFingerprint, 32) || !isFixedBytes(hostToken, 32)) return null
  const invites = readRows(raw.invites, invite => invite.id, readInviteRow)
  const shares = new Set(invites.flatMap(invite => (invite.rules ? [invite.id] : [])))
  const isBillKept = (raw.billsEnforced === true) === BILLS_ENFORCED
  const stored = readRows<ShareCredential>(raw.credentials, ({ id }) => id, row => readCredential(row, isBillKept))
  const joined = stored.filter(({ share }) => shares.has(share))
  const credentials = readPeople(joined)
  const isRowLost = !Array.isArray(raw.credentials) || raw.credentials.length !== stored.length || joined.length !== credentials.length
  return {
    hostToken,
    keyFingerprint,
    sharerName: isDisplayText(raw.sharerName, SHARE_NAME_MAX) ? raw.sharerName : '',
    direct: raw.direct !== false,
    spending: readSpending(raw.spending),
    inUse: Array.isArray(raw.inUse) ? raw.inUse.filter(isId) : [],
    // With a row lost, a place without anybody may be that person's.
    placesBack: raw.placesBack === true || isRowLost,
    ...readBudgets(raw.budgets, invites, credentials, isRowLost),
  }
}
