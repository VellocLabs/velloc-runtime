/**
 * Contract: the account on this computer (F-48): signing in through the
 * browser, staying signed in, and what the signed-in person can change.
 *
 * - One way through the browser at a time; a new one takes the place of the
 *   last. It ends quietly after ten minutes.
 * - A code that does not fit leaves the attempt waiting; it is used up only by
 *   an answer of the service that settles it.
 * - Each account has a key of its own here (`accountKeys.ts`). Signing out, and a
 *   session that ends by itself, put the blank key in use, so what is shared
 *   pauses until the next sign-in to that account; it needs the person's yes
 *   when there is something to pause.
 * - A key that was ended from another computer, or with its account, is removed
 *   with what belongs to it. `renewKey`, which a window calls after the person
 *   agreed, does that to one that cannot be opened, and to no other.
 * - The Full name of the profile and the account's name follow each other;
 *   nothing else of the profile leaves the computer.
 * - No network, no service or a locked key store never signs anyone out.
 */
import { bytesToBase64, base64ToBytes } from '../bridge/nativePrimitives'
import { BLANK_SLOT, DeviceKeyError, type DeviceKey, type KeySlots } from '../deviceKey/deviceKey'
import { createAccountClient, AccountError, type AccountClientPorts, type AccountRequest, type TokenStore } from './accountClient'
import { UNDER_WAY_MS, createAccountKeys, type AccountKeysPorts, type Tidied } from './accountKeys'
import {
  accountName, isTypedCode, newVerifier, pictureType, readAccount, readDevices, readServicePage, readSession, readWho, type SessionAnswer,
} from './accountProtocol'
import {
  ACCOUNT_PROBLEMS, ATTEMPT_MS, PICTURE_FILE_MAX_BYTES, PICTURE_MAX_BYTES, isAccountProvider,
  type Account, type AccountAnswer, type AccountAttempt, type AccountDevice, type AccountNews, type AccountNotice, type AccountProblem,
  type AccountProvider, type AccountState, type LinkFailure, type PageToOpen, type PickedPicture,
} from './accountState'
import { jittered } from '../modelShare/dialBudget'
import { isOffline, onReturn } from '../modelShare/networkReturn'
import { isStatementLive } from '../modelShare/userStatement'
import type { ProfileNames, ProfileNamesPort } from './profileNames'
import { NO_NOTE, checkedPicture, type SavedAccount } from './savedAccount'

/**
 * How often this computer's own keys are looked at. The service is asked then only when models were shared or used
 * since the last answer: a key that was ended elsewhere must not serve anybody for longer.
 */
export const CHECK_EVERY_MS = 15 * 60_000
/** How often a signed-in computer asks whether it still is when nothing was shared. */
export const ASK_EVERY_MS = 60 * 60_000
/** Waits after the service was not reached, the last again and again. */
const RETRY_MS = [60_000, 2 * 60_000, 5 * 60_000, 15 * 60_000]
/** After the network is back. */
const RETURN_MS = 2_000
/** A renewal whose answer got lost can be asked for again only this long: until then no wait is longer than the second. */
const RENEWAL_OPEN_MS = 5 * 60_000
const RENEWAL_AGAIN_MS = 60_000
const RETURNS_APART_MS = 60_000
/** Any web page can open a link of ours: only so many are kept to be tried again. */
const CODES_KEPT = 4
/** How long signing out waits for the service. */
const SIGN_OUT_MS = 5_000
/** The most keys and answers that one code is tried with. */
const ENTER_TRIES = 3

export type AccountPorts = Omit<AccountKeysPorts, 'log'> & {
  origin: string
  slots: KeySlots
  tokens: TokenStore
  http: AccountClientPorts['http']
  openBrowser(url: string): Promise<boolean>
  takeLink(): Promise<string | null>
  onLink(listener: () => void): () => void
  /** Whether anything is shared by this person or with them now, also when sharing has not started yet. */
  hasShares(): Promise<boolean>
  /** When a shared model was last used, here or by somebody else on this computer's account; milliseconds. */
  sharingUsedAt?(): number
  /**
   * Calls back whenever one is, and is answered whether the sign-in still stands. `isAwaited`: something waits for that.
   * Returns how to stop it.
   */
  onSharingUsed?(listener: (isAwaited: boolean) => Promise<boolean>): () => void
  /** Calls back when an invite is accepted here and the statement of the user id has run out. Returns how to stop it. */
  onStatementRenewal?(renew: () => Promise<void>): () => void
  /** Lets the person choose a picture file on this computer; null when they choose none. */
  pickPicture(): Promise<{ size: number; read(): Promise<Uint8Array> } | null>
  profile: ProfileNamesPort
  /** This computer, as the other computers of the account show it. */
  device(): { name: string; os: string }
  now(): number
  log(message: string): void
}

/** What happens once the browser has brought the code. */
type Attempt = AccountAttempt & {
  verifier: string
  url: string
  /** Codes that arrived and could not be used yet. */
  codes: string[]
  /** The account it is about; for a sign-in, once the code told it. */
  account: string | null
  /** The request that waits for this confirmation. */
  then: (() => Promise<AccountAnswer>) | null
  /** The provider to connect, by this attempt or by what waits for it. */
  connects: AccountProvider | null
  /** When the service forgets it, milliseconds. */
  endsAt: number
  timer?: ReturnType<typeof setTimeout>
}

/** What acts on the attempt that waits. */
const OF_ATTEMPT: ReadonlySet<string> = new Set(['cancel', 'openAgain', 'enterCode', 'retry', 'renewKey'])

/** The browser's page says these too, and can be used again: a later code of an attempt to connect still counts. */
const SEEN_IN_BROWSER: ReadonlySet<AccountProblem> = new Set<AccountProblem>(['denied', 'provider_failed', 'wrong_confirmation', 'identity_in_use', 'already_connected'])

const failure = (reason: AccountProblem): { ok: false; reason: AccountProblem } => ({ ok: false, reason })
const DONE: AccountAnswer = { ok: true }

/** The key can never be used again, by any account. */
const DEAD: ReadonlySet<string> = new Set(['device_revoked', 'account_closed'])

function problemOf(error: unknown): AccountProblem {
  if (error instanceof DeviceKeyError) return error.code === 'key_unavailable' ? 'failed' : error.code
  const code = error instanceof AccountError ? error.code : ''
  if (code === 'locked') return 'key_locked'
  if (DEAD.has(code)) return 'signed_out'
  return ACCOUNT_PROBLEMS.find(known => known === code) ?? 'failed'
}

/** The session is over, whoever ended it. One whose key cannot be opened again is too: the next sign-in asks for another key. */
const ENDS: ReadonlySet<string> = new Set([...DEAD, 'session_ended', 'signed_out', 'bad_proof', 'no_key'])
const isOver = (error: unknown): boolean =>
  error instanceof AccountError ? ENDS.has(error.code) : error instanceof DeviceKeyError && error.code === 'key_unreadable'

const firstPart = (name: string): string => name.trim().split(/\s+/u)[0]

/** Who opens the sign-in page: this computer's browser, or the one who asked, who gets its address in the answer. */
export type Opener = 'here' | 'asker'

export type AccountService = {
  state(): AccountState
  /** Another of this computer's keys may be in use. */
  keyChanged(): void
  act(action: string, payload: unknown, opener?: Opener): Promise<AccountAnswer>
  /** The profile's names were changed in a window. */
  profileChanged(names: ProfileNames): void
  dispose(): void
}

export async function startAccountService(ports: AccountPorts, onState: () => void): Promise<AccountService> {
  const { log } = ports
  const keys = createAccountKeys(ports)
  /** Who is signed in. It is always the account whose key is in use. */
  let saved: SavedAccount | null = null
  let names: ProfileNames = await ports.profile.read().catch(() => ({ fullName: '', callName: '' }))
  let attempt: Attempt | null = null
  /** The last attempt to connect when it was refused in the browser, where the person may try again. No window shows it. */
  let refused: Attempt | null = null
  let notice: AccountNotice | null = null
  let linkFailure: LinkFailure | null = null
  let count = 0
  let disposed = false
  let checking: ReturnType<typeof setTimeout> | undefined
  /** When the service last answered for this session, and how often it was not reached since. */
  let answeredAt = -Infinity
  let unreached = 0
  /** Between answers when nothing is shared: not the same for every computer. */
  let askEveryMs = jittered(ASK_EVERY_MS)
  let returnedAt = -Infinity
  /** The question that the return of the network led to, still to come. */
  let returning: ReturnType<typeof setTimeout> | undefined
  /** When it was last asked, reached or not. */
  let triedAt = -Infinity
  /** The look at the keys, and the question if it is time for one, under way. */
  let asking: Promise<void> | null = null
  /** The session that the service ended, also while signing out here has not worked. */
  let overSession: string | null = null
  /** The file does not say what `saved` does. */
  let unsaved = false
  /** Answers that changed the account: one that was asked for before the last of them is old. */
  let changes = 0
  /** The confirmation whose code is being used. */
  let confirming: Promise<unknown> | null = null
  let picture: { id: string; type: string; data: string } | null = null
  /** Writes of the files, one after the other. */
  let writes: Promise<unknown> = Promise.resolve()
  /** Whatever looks at the key in use or changes it, one after the other. */
  let turns: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(step: () => Promise<T>): Promise<T> => {
    const done = turns.then(step)
    turns = done.catch(() => undefined)
    return done
  }

  const client = createAccountClient(ports, () => saved, (userStatement, from) => {
    if (saved?.account.id !== from.account.id || saved.fingerprint !== from.fingerprint) return
    saved = { ...saved, userStatement }
    void save()
  })

  const tell = (): void => { if (!disposed) onState() }
  const say = (news: AccountNews): void => {
    count += 1
    notice = { id: count, ...news }
    tell()
  }
  const write = (step: () => Promise<void>): Promise<void> => {
    const done = writes.then(step)
    writes = done.catch(error => log(`[account] saving failed: ${String(error)}`))
    return done
  }
  const save = (): Promise<void> => {
    const now = saved
    if (!now) return Promise.resolve()
    unsaved = true
    return write(() => keys.write(now.fingerprint, { ...NO_NOTE, saved: now })).then(() => { unsaved = saved !== now }, () => undefined)
  }

  /** Takes `next` for who is signed in, and says so. */
  const show = (next: SavedAccount | null): void => {
    const isOther = next?.session !== saved?.session
    saved = next
    if (isOther) {
      picture = null
      linkFailure = null
    }
    // What waited was asked for in the sign-in before.
    if (isOther && !attempt?.finishing) drop()
    tell()
  }

  /** Tells the service, which forgets the session by itself if it cannot be told now. True when the key turns out to be dead. */
  const signOutThere = async (was: SavedAccount): Promise<boolean> => {
    const told = client.ask({ method: 'POST', path: '/v1/sign-out' }, was)
      .then(() => false, (error: unknown) => error instanceof AccountError && DEAD.has(error.code))
    return Promise.race([told, new Promise<false>(resolve => setTimeout(() => resolve(false), SIGN_OUT_MS))])
  }
  /** The tokens may be those of another profile's new sign-in by now, which then keeps them. */
  const clean = async (was: SavedAccount | null): Promise<void> => {
    await keys.isIdle()
      .then(isIdle => (isIdle ? ports.tokens.clear() : undefined))
      .catch(error => log(`[account] deleting the tokens failed: ${String(error)}`))
    if (!was) return
    await write(() => keys.write(was.fingerprint, NO_NOTE)).catch(() => undefined)
    await write(() => ports.files(was.fingerprint).picture.write(new Uint8Array())).catch(() => undefined)
  }

  /** The key goes first: what is left of a sign-out that is cut off here still tells that it has to. */
  const cleanAfter = async (was: SavedAccount, isDead: boolean): Promise<void> => {
    try {
      if (isDead) await keys.forget(was.account.id, was.fingerprint)
    } finally {
      await clean(isDead ? null : was)
    }
  }

  /**
   * Puts the blank key in use, which is what signs out; the rest only tidies. `dead`: no account can use the key again.
   * False when another profile of this computer was first. In turn.
   */
  const leave = async (was: SavedAccount, how: 'told' | 'over' | 'dead'): Promise<boolean> => {
    if (!(await ports.slots.use(BLANK_SLOT, was.fingerprint))) return false
    if (saved?.session === was.session) show(null)
    checkLater()
    await cleanAfter(was, how === 'dead' || (how === 'told' && (await signOutThere(was))))
    return true
  }

  /** Who is signed in as this computer's keys say it: another profile may have signed in or out since. In turn. */
  const look = async (): Promise<void> => {
    const { slot, keyId } = await ports.slots.inUse()
    if (slot === BLANK_SLOT) {
      if (saved) show(null)
      return
    }
    const hasTokens = await keys.hasTokens()
    if (hasTokens && unsaved && saved?.account.id === slot && saved.fingerprint === keyId) return
    const stored = keyId === null ? null : (await keys.note(keyId)).saved
    if (hasTokens && stored?.account.id === slot && stored.fingerprint === keyId) {
      if (JSON.stringify(stored) !== JSON.stringify(saved)) show(stored)
      return
    }
    // The account's key without a session of it: that is over, or another profile is putting the key elsewhere.
    const hadSession = saved !== null || stored !== null || hasTokens
    const paused = await ports.hasShares()
    if (!(await ports.slots.use(BLANK_SLOT, keyId))) return
    if (saved) show(null)
    await clean(stored)
    if (hadSession) say({ kind: 'ended', paused })
  }
  const lookNow = (): Promise<void> => inTurn(look)

  /** Finishes or undoes what was cut off, and tells why a sign-in is still open. In turn. */
  const tidy = async (): Promise<Tidied['waits']> => {
    const { waits, isOut, left } = await keys.tidy()
    if (left) await cleanAfter(left, await signOutThere(left))
    else if (isOut && (await keys.hasTokens())) await clean(null)
    return waits
  }

  /** False when the settings could not be written; the names are what they were then. */
  const setProfile = async (patch: Partial<ProfileNames>): Promise<boolean> => {
    try {
      await ports.profile.write(patch)
    } catch (error) {
      log(`[account] writing the profile failed: ${String(error)}`)
      return false
    }
    names = { ...names, ...patch }
    tell()
    return true
  }

  /** Another profile of this computer has the same names, and may have changed them. False: they are not known now. */
  const rereadNames = async (): Promise<boolean> => {
    const now = await ports.profile.read().catch(() => null)
    if (!now) return false
    if (now.fullName !== names.fullName || now.callName !== names.callName) {
      names = now
      tell()
    }
    return true
  }

  /** The names agree again: the side that was changed since they last did wins, and the profile when both were. */
  const alignNames = (): Promise<void> => {
    const done = aligned.then(align)
    aligned = done.catch(() => undefined)
    return done
  }
  /** One after the other: a name that is being written here is not one that the person changed. */
  let aligned: Promise<void> = Promise.resolve()
  const align = async (): Promise<void> => {
    if (!(await rereadNames()) || !saved) return
    const here = accountName(names.fullName)
    const there = saved.account.name
    if (here === there) {
      if (saved.syncedName === there) return
      saved = { ...saved, syncedName: there }
      return save()
    }
    if (here !== '' && saved.syncedName !== null && here !== saved.syncedName) {
      const account = readAccount(await ask({ method: 'PUT', path: '/v1/account/name', json: { name: here } }))
      changes += 1
      if (!account || saved?.account.id !== account.id) return
      saved = { ...saved, account, syncedName: account.name }
      tell()
      return save()
    }
    if ((here !== '' || saved.syncedName === null) && there !== saved.syncedName) {
      const { session } = saved
      const { fullName, callName } = names
      // The name to be called by that was only a part of the last account's goes with it.
      const isPart = saved.syncedName === null && (callName.trim() === '' || callName.trim() === firstPart(fullName))
      if (!(await setProfile({ fullName: there, ...(isPart ? { callName: firstPart(there) } : {}) })) || saved?.session !== session) return
      saved = { ...saved, syncedName: there }
      return save()
    }
  }
  const alignQuietly = (): void => {
    void alignNames().catch(error => { if (!isOver(error)) log(`[account] the name was not sent: ${problemOf(error)}`) })
  }

  /** What the service says the account is now. */
  async function adopt(account: Account): Promise<void> {
    if (!saved || account.id !== saved.account.id) return
    const via = account.identities.some(({ provider }) => provider === saved?.via) ? saved.via : account.identities[0].provider
    saved = { ...saved, account, via }
    if (account.identities.some(({ provider }) => provider === linkFailure?.provider)) linkFailure = null
    tell()
    await save()
  }

  /** Signs out here when `error` says that the session is over. */
  async function ended(error: unknown, session: string): Promise<void> {
    if (!isOver(error)) return
    // A confirmation puts a new session in the place of this one.
    await confirming?.catch(() => undefined)
    await inTurn(async () => {
      // The tokens may be those of a newer sign-in by now: they are not this one's to delete.
      await look()
      if (saved?.session !== session) return
      const { code } = error as AccountError
      const paused = await ports.hasShares()
      if (!(await leave(saved, DEAD.has(code) ? 'dead' : 'over'))) return look()
      if (code === 'account_closed') return say({ kind: 'deleted' })
      say(code === 'device_revoked' ? { kind: 'revokedHere' } : { kind: 'ended', paused })
    })
  }

  const ask = async (request: AccountRequest, renews = false): Promise<unknown> => {
    const mine = saved?.account.id
    /** What was asked for was meant for the account that the person saw. */
    const sessionNow = async (): Promise<string> => {
      await lookNow()
      if (!mine || !saved) throw new AccountError('signed_out')
      if (saved.account.id !== mine) throw new AccountError('other_account')
      return saved.session
    }
    let session = await sessionNow()
    try {
      try {
        return await client.ask(request, undefined, renews)
      } catch (error) {
        if (!(error instanceof AccountError && error.code === 'superseded')) throw error
        session = await sessionNow()
        return await client.ask(request)
      }
    } catch (error) {
      if (isOver(error)) overSession = session
      await ended(error, session)
      if (isRenewalOpen()) checkLater()
      throw error
    }
  }
  /** A request whose answer is the account as it is now. */
  const change = async (request: AccountRequest): Promise<AccountAnswer> => {
    const account = readAccount(await ask(request))
    changes += 1
    if (!account) return failure('unreachable')
    await adopt(account)
    return DONE
  }

  function isRenewalOpen(): boolean {
    const since = client.renewalOpenSince()
    const openMs = since === null ? Infinity : ports.now() - since
    return openMs >= 0 && openMs < RENEWAL_OPEN_MS
  }
  function checkLater(ms = CHECK_EVERY_MS): void {
    clearTimeout(checking)
    if (!disposed) checking = setTimeout(() => void check(), isRenewalOpen() ? Math.min(ms, RENEWAL_AGAIN_MS) : ms)
  }

  const isDue = (): boolean => {
    const quietMs = ports.now() - answeredAt
    return quietMs < 0 || quietMs >= askEveryMs || (ports.sharingUsedAt?.() ?? -Infinity) > answeredAt
  }
  const retryLater = (): void => {
    checkLater(jittered(RETRY_MS[Math.min(unreached, RETRY_MS.length - 1)]!))
    unreached += 1
  }

  /** `asks`: also when the service answered a while ago. */
  const check = (asks = false): Promise<void> => {
    const mine: Promise<void> = checked(asks).finally(() => { if (asking === mine) asking = null })
    return (asking = mine)
  }
  const checked = async (asks: boolean): Promise<void> => {
    checkLater()
    await inTurn(async () => {
      const waits = await tidy()
      await look()
      if (waits) checkLater(UNDER_WAY_MS)
    }).catch(error => log(`[account] asking for this computer's key failed: ${problemOf(error)}`))
    if (!saved || disposed || !(asks || unreached > 0 || isRenewalOpen() || isDue())) return
    checkLater()
    if (isOffline() && !asks) return retryLater()
    const before = changes
    triedAt = ports.now()
    try {
      const account = readAccount(await ask({ method: 'GET', path: '/v1/account' }))
      answeredAt = ports.now()
      overSession = null
      askEveryMs = jittered(ASK_EVERY_MS)
      unreached = 0
      if (before !== changes) return
      if (account) await adopt(account)
    } catch (error) {
      if (isOver(error)) return
      log(`[account] asking for the account failed: ${problemOf(error)}`)
      return retryLater()
    }
    try {
      await alignNames()
    } catch (error) {
      if (isOver(error)) return
      log(`[account] the name was not sent: ${problemOf(error)}`)
      // One that is refused goes with the next regular question, not sooner.
      if (problemOf(error) === 'unreachable') retryLater()
    }
  }
  /** Somebody uses a shared model after a while in which the service was not asked. */
  const used = async (isAwaited: boolean): Promise<boolean> => {
    if (!saved || disposed) return true
    const { account: { id }, fingerprint } = saved
    const isWithin = (at: number, ms: number): boolean => ports.now() >= at && ports.now() - at < ms
    while (isAwaited && asking) await asking.catch(() => undefined)
    // After a failure it is asked again by itself, sooner only for somebody who waits for the answer.
    const isStale = unreached > 0 ? isAwaited && !isWithin(triedAt, RETURNS_APART_MS) : !isWithin(answeredAt, CHECK_EVERY_MS)
    if (isStale && !asking) await check(true).catch(() => undefined)
    // Another profile may have confirmed the sign-in, which makes a new session of the same key.
    return saved?.account.id === id && saved.fingerprint === fingerprint && saved.session !== overSession
  }
  const stopUse = ports.onSharingUsed?.(used)
  /** When a renewal brought no statement: this service makes none. */
  let noneAt = -Infinity
  const hasStatement = (): boolean => !!saved?.userStatement && isStatementLive(saved.userStatement, ports.now() / 1000)
  const stopStatements = ports.onStatementRenewal?.(async () => {
    // One that is under way brings it too.
    while (asking) await asking.catch(() => undefined)
    if (!saved || disposed) return
    if (hasStatement()) return unsaved ? save() : undefined
    const sinceMs = ports.now() - noneAt
    if (sinceMs >= 0 && sinceMs < CHECK_EVERY_MS) return
    const before = changes
    try {
      const account = readAccount(await ask({ method: 'GET', path: '/v1/account' }, true))
      if (!hasStatement()) noneAt = ports.now()
      if (account && before === changes) await adopt(account)
    } finally {
      // Whoever asked reads it from the file.
      if (hasStatement()) await save()
    }
  })
  const stopReturns = onReturn(() => {
    // Awake, but not on a network yet: that tells of itself.
    if (unreached === 0 || returning !== undefined || isOffline()) return
    const sinceMs = ports.now() - returnedAt
    const restMs = sinceMs >= 0 && sinceMs < RETURNS_APART_MS ? RETURNS_APART_MS - sinceMs : 0
    returning = setTimeout(() => {
      returning = undefined
      returnedAt = ports.now()
      if (unreached > 0) void check()
    }, restMs + jittered(RETURN_MS))
  })

  /** Ends the attempt without a word. */
  function drop(): void {
    clearTimeout(refused?.timer)
    refused = null
    if (!attempt) return
    clearTimeout(attempt.timer)
    attempt = null
    tell()
  }

  const arm = (waiting: Attempt): void => {
    clearTimeout(waiting.timer)
    waiting.timer = setTimeout(() => { if (attempt === waiting || refused === waiting) drop() }, Math.max(0, waiting.endsAt - ports.now()))
  }

  const begin = async (
    purpose: AccountAttempt['purpose'], provider: AccountProvider, then: Attempt['then'],
    connects: Attempt['connects'], pageOf: (challenge: string) => Promise<string>, opener: Opener = 'here',
  ): Promise<AccountAnswer> => {
    const about = saved?.account.id ?? null
    const { verifier, challenge } = await newVerifier()
    const url = await pageOf(challenge)
    // One that was opened before this attempt belongs to none.
    await ports.takeLink().catch(() => null)
    if (disposed) return failure('failed')
    if ((saved?.account.id ?? null) !== about) return failure('other_account')
    drop()
    count += 1
    // It waits before the browser opens, which can bring the code back at once.
    const made: Attempt = attempt = {
      id: count, purpose, provider, openedAt: ports.now(), finishing: false, problem: null, verifier, url, codes: [], then, connects,
      account: purpose === 'signIn' ? null : about, endsAt: ports.now() + ATTEMPT_MS,
    }
    arm(made)
    tell()
    return open(made, opener)
  }

  /** Opens the page or names it; that the browser did not open is said at the attempt, which can try again. */
  const open = async (waiting: Attempt, opener: Opener): Promise<AccountAnswer<PageToOpen>> => {
    const isOpen = opener === 'asker' || (await ports.openBrowser(waiting.url))
    if (attempt === waiting && !waiting.finishing && waiting.codes.length === 0) {
      waiting.problem = isOpen ? null : 'browser_failed'
      tell()
    }
    return opener === 'asker' ? { ok: true, page: waiting.url } : DONE
  }

  /** Asked before the browser opens, where the person would only see its own error page, or sign in for nothing. */
  const signInPage = (provider: AccountProvider) => async (challenge: string): Promise<string> => {
    // A sign-in that was cut off may have given the blank key away.
    const waits = await inTurn(tidy)
    if (waits) throw new AccountError(waits)
    const key = await ports.slots.obtain(BLANK_SLOT)
    const { status } = await ports.fetchPublic(`/v1/keys/${key.fingerprint}`).catch(() => ({ status: 503 }))
    if (status >= 500) throw new AccountError('unreachable')
    return `${ports.origin}/signin?challenge=${challenge}&provider=${provider}`
  }

  const signIn = (provider: AccountProvider, opener: Opener): Promise<AccountAnswer> =>
    begin('signIn', provider, null, null, signInPage(provider), opener)

  /** A page about the account that is signed in, which the service makes for it. */
  const accountPage = (path: '/v1/links' | '/v1/confirmations', provider: AccountProvider) => async (challenge: string): Promise<string> => {
    const page = readServicePage(await ask({ method: 'POST', path, json: { provider, challenge } }), ports.origin)
    if (!page) throw new AccountError('unreachable')
    return page
  }

  const link = (provider: AccountProvider): Promise<AccountAnswer> =>
    begin('link', provider, null, provider, accountPage('/v1/links', provider))

  /** `step`, and once more after the person proved that it is them if the service asks for that. `connects`: what `step` connects. */
  const confirmed = async (step: () => Promise<AccountAnswer>, connects: Attempt['connects'] = null): Promise<AccountAnswer> => {
    const about = saved?.account.id
    try {
      return await step()
    } catch (error) {
      if (!(error instanceof AccountError && error.code === 'sign_in_first') || !saved) throw error
      if (saved.account.id !== about) return failure('other_account')
      const begun = await begin('confirm', saved.via, step, connects, accountPage('/v1/confirmations', saved.via))
      return begun.ok ? failure('confirming') : begun
    }
  }

  const savedOf = ({ account, deviceId, userStatement }: SessionAnswer, key: DeviceKey, via: AccountProvider, syncedName: string | null): SavedAccount =>
    ({ session: crypto.randomUUID(), account, deviceId, fingerprint: key.fingerprint, via, syncedName, userStatement })

  const session = async (current: Attempt, code: string, account: string, key: DeviceKey): Promise<SessionAnswer> => {
    const answer = readSession(await client.open({
      method: 'POST', path: '/v1/session',
      json: { verifier: current.verifier, code, account, device: { publicKey: key.publicText, ...ports.device() } },
    }, key))
    if (!answer || answer.account.id !== account) throw new AccountError('unreachable')
    return answer
  }

  /**
   * Signs in to the account that the code is for, with its own key when it has one here, else with the blank one, which
   * becomes its own. A key that turns out to be of no use to it gives way to a new one. False when the person did not
   * wait for it. In turn.
   */
  const enter = async (current: Attempt, code: string): Promise<boolean> => {
    const waits = await tidy()
    if (waits) throw new AccountError(waits)
    for (let tries = 1; ; tries += 1) {
      const blank = await ports.slots.obtain(BLANK_SLOT)
      const who = readWho(await client.open({
        method: 'POST', path: '/v1/session/account', json: { verifier: current.verifier, code, publicKey: blank.publicText },
      }, blank))
      if (!who) throw new AccountError('unreachable')
      current.account = who.account
      const own = await ports.slots.key(who.account)
      const key = own ?? blank
      // The account may have been made by a sign-in from here whose answer was lost.
      const wasNew = own !== null && (await keys.note(key.fingerprint)).isNew
      const isNew = who.isNew || wasNew
      if (!(await keys.enter(key.fingerprint, who.account, isNew))) throw new AccountError('failed')
      let answer: SessionAnswer
      try {
        answer = await session(current, code, who.account, key)
      } catch (error) {
        const refusal = error instanceof AccountError ? error.code : ''
        // Without an answer the service may have taken the key.
        if (refusal !== 'unreachable') await keys.undo(key.fingerprint, wasNew)
        if (tries === ENTER_TRIES) throw error
        const slot = own ? who.account : BLANK_SLOT
        if (refusal === 'key_revoked') await keys.forget(slot, key.fingerprint)
        else if (refusal === 'key_in_use') await keys.setAside(slot, key.fingerprint)
        // `other_account`: what the code is for changed since it was asked.
        else if (refusal !== 'other_account') throw error
        continue
      }
      // The person began anew. The note stays, and tells later whose the key is now.
      if (disposed || attempt !== current) return false
      const known = await rereadNames()
      // Another profile was faster: its tokens are the ones that count.
      if ((await ports.slots.inUse()).slot !== BLANK_SLOT) throw new AccountError('failed')
      const next = savedOf(answer, key, current.provider, isNew ? answer.account.name : null)
      await client.keep(answer.tokens)
      await keys.write(key.fingerprint, { ...(await keys.note(key.fingerprint)), saved: next })
      if (!(await keys.switchTo(who.account, key.fingerprint))) throw new AccountError('failed')
      saved = next
      picture = null
      await save()
      // An account that is new takes the name that is already here; any other one brings its own.
      const fullName = (isNew && names.fullName.trim()) || answer.account.name
      if (isNew && known) {
        const patch: Partial<ProfileNames> = {
          ...(names.fullName.trim() === '' ? { fullName } : {}),
          ...(names.callName.trim() === '' ? { callName: firstPart(fullName) } : {}),
        }
        if (Object.keys(patch).length > 0) await setProfile(patch)
      }
      say(answer.outcome === 'joined' ? { kind: 'joined', provider: current.provider } : { kind: 'signedIn', name: fullName })
      return true
    }
  }

  /** The signed-in person signed in once more. False when they are not signed in to that account any more. */
  const confirm = async (current: Attempt, code: string): Promise<boolean> => {
    const before = saved
    const key = before && before.account.id === current.account ? await ports.slots.key(before.account.id) : null
    if (!before || !key) return false
    let answer: SessionAnswer
    try {
      answer = await session(current, code, before.account.id, key)
    } catch (error) {
      if (!(error instanceof AccountError && error.code === 'key_revoked')) throw error
      return inTurn(async () => {
        await look()
        if (saved?.session === before.session && (await leave(saved, 'dead'))) say({ kind: 'revokedHere' })
        return false
      })
    }
    return inTurn(async () => {
      await look()
      if (disposed || saved?.account.id !== before.account.id) return false
      await client.keep(answer.tokens)
      saved = savedOf(answer, key, current.provider, saved.syncedName)
      await save()
      return true
    })
  }

  const settleOn = (current: Attempt, problem: AccountProblem | null): void => {
    if (attempt !== current) return
    current.finishing = false
    current.problem = problem
    tell()
  }

  /** Keeps why `provider` was not connected to `account`, unless another account or another try took its place. */
  const keepLinkFailure = (account: string | null, provider: AccountProvider, problem: AccountProblem, at = provider): void => {
    if (!saved || saved.account.id !== account || attempt) return
    count += 1
    linkFailure = { id: count, provider, at, problem }
    tell()
  }

  /** Says why what the person wanted was not done; `at`: the provider where it ended. */
  const sayRefused = ({ connects, account }: Attempt, problem: AccountProblem, at: AccountProvider): void => {
    if (connects) keepLinkFailure(account, connects, problem, at)
    say({ kind: 'refused', problem, provider: at })
  }

  const connect = async (provider: AccountProvider): Promise<AccountAnswer> => {
    const about = saved?.account.id ?? null
    linkFailure = null
    tell()
    try {
      const answer = await confirmed(() => link(provider), provider)
      if (!answer.ok && answer.reason !== 'confirming') keepLinkFailure(about, provider, answer.reason)
      return answer
    } catch (error) {
      keepLinkFailure(about, provider, problemOf(error))
      throw error
    }
  }

  /** Ends the attempt and says why. */
  const refuse = (current: Attempt, problem: AccountProblem): AccountAnswer => {
    if (attempt === current) {
      drop()
      // Nothing else is done after a refusal: a deletion that nobody sees waiting would come as a surprise.
      if (current.connects && SEEN_IN_BROWSER.has(problem)) {
        current.finishing = false
        refused = current
        arm(current)
      }
    }
    sayRefused(current, problem, current.provider)
    return failure(problem)
  }

  /** One code after the other: a link that some web page opened must not cost the person the one they type. */
  let codes: Promise<unknown> = Promise.resolve()
  const finish = (current: Attempt, code: string): Promise<AccountAnswer> => {
    const done = codes.then(() => {
      if (attempt === current || refused === current) return use(current, code)
      return saved ? DONE : failure('failed')
    })
    codes = done.catch(() => undefined)
    return done
  }

  /** Tries the codes again that could not be used. */
  const again = async (current: Attempt): Promise<AccountAnswer> => {
    let answer: AccountAnswer = failure('failed')
    for (const code of [...current.codes]) {
      answer = await finish(current, code)
      if (answer.ok || answer.reason !== 'bad_code') break
    }
    return answer
  }

  /** Uses `code` for the attempt that waits. */
  const use = async (current: Attempt, code: string): Promise<AccountAnswer> => {
    const { problem: before } = current
    const wasRefused = refused === current
    if (wasRefused) {
      refused = null
      attempt = current
    }
    current.finishing = true
    current.problem = null
    clearTimeout(current.timer)
    tell()
    try {
      if (current.purpose === 'link') {
        const answer = await change({ method: 'POST', path: '/v1/links/complete', json: { verifier: current.verifier, code } })
        if (!answer.ok) throw new AccountError('unreachable')
        drop()
        say({ kind: 'linked', provider: current.provider })
        return DONE
      }
      const entered = current.purpose === 'confirm' ? (confirming = confirm(current, code)) : inTurn(() => enter(current, code))
      if (!(await entered)) {
        if (attempt === current) drop()
        return failure('failed')
      }
      alignQuietly()
      checkLater()
      const goesOn = attempt === current
      if (goesOn) drop()
      if (current.connects) linkFailure = null
      if (goesOn && current.then) {
        const at = current.connects ?? current.provider
        try {
          const done = await current.then()
          if (!done.ok) sayRefused(current, done.reason, at)
        } catch (error) {
          if (!isOver(error)) sayRefused(current, problemOf(error), at)
        }
      }
      return DONE
    } catch (error) {
      const known = problemOf(error)
      const problem = current.purpose === 'confirm' && known === 'other_account' ? 'wrong_confirmation' : known
      if (problem === 'bad_code') {
        // Not ours, or used up: the right one may still come.
        current.codes = current.codes.filter(kept => kept !== code)
        arm(current)
        settleOn(current, current.codes.length > 0 ? before : null)
        if (wasRefused && attempt === current) {
          attempt = null
          refused = current
          tell()
        }
        return failure(problem)
      }
      if (current.purpose === 'link' && isOver(error)) {
        if (attempt === current) drop()
        return failure(problem)
      }
      const canGoOn = problem === 'unreachable' || problem === 'busy' || problem === 'slow_down' || problem.startsWith('key_') || problem === 'too_many_devices'
      if (!canGoOn || attempt !== current) return refuse(current, problem)
      if (!current.codes.includes(code) && current.codes.length < CODES_KEPT) current.codes.push(code)
      arm(current)
      if (current.connects) linkFailure = null
      settleOn(current, problem)
      return failure(problem)
    }
  }

  const linkArrived = async (): Promise<void> => {
    const waiting = attempt ?? refused
    if (!waiting) return
    const code = await ports.takeLink().catch(() => null)
    if (code !== null && (attempt ?? refused) === waiting) await finish(waiting, code)
  }
  const unlisten = ports.onLink(() => { void linkArrived() })

  const readPicture = async (id: unknown): Promise<AccountAnswer> => {
    const wanted = saved?.account.picture
    if (!saved || !wanted || wanted.id !== id) return failure('failed')
    const { fingerprint } = saved
    if (picture?.id !== wanted.id) {
      let found = await checkedPicture(wanted, await ports.files(fingerprint).picture.read().catch(() => null))
      if (!found) {
        const { status, body } = await ports.fetchPublic(`/v1/pictures/${wanted.id}`).catch(() => ({ status: 0, body: new Uint8Array() }))
        found = status === 200 ? await checkedPicture(wanted, body) : null
        if (!found) return failure('unreachable')
        const { bytes } = found
        void write(() => ports.files(fingerprint).picture.write(bytes)).catch(() => undefined)
      }
      picture = { id: wanted.id, type: found.type, data: bytesToBase64(found.bytes) }
    }
    return { ok: true, type: picture.type, data: picture.data } as AccountAnswer
  }

  /** The file as it is: the window makes of it what `setPicture` takes. */
  const pickPicture = async (): Promise<AccountAnswer<PickedPicture>> => {
    const mine = saved?.account.id
    const file = await ports.pickPicture()
    if (!file) return DONE
    // The dialog can be open for long: the picture is for the account that the person saw.
    if (saved?.account.id !== mine) return failure('other_account')
    if (file.size > PICTURE_FILE_MAX_BYTES) return failure('bad_picture')
    const bytes = await file.read()
    const type = pictureType(bytes)
    return type ? { ok: true, type, data: bytesToBase64(bytes) } : failure('bad_picture')
  }

  const setPicture = async (data: unknown): Promise<AccountAnswer> => {
    if (typeof data !== 'string' || data.length > PICTURE_MAX_BYTES * 1.4) return failure('bad_picture')
    const bytes = base64ToBytes(data)
    const type = pictureType(bytes)
    if (!type || bytes.byteLength > PICTURE_MAX_BYTES) return failure('bad_picture')
    return change({ method: 'PUT', path: '/v1/account/picture', bytes, type })
  }

  const signOut = async (agreed: boolean): Promise<AccountAnswer> => {
    const mine = saved?.account.id
    await lookNow()
    if (!saved) return DONE
    if (saved.account.id !== mine) return failure('other_account')
    if (!agreed && (await ports.hasShares())) return failure('shares_pause')
    // What waits for a confirmation is not wanted any more, also when its code is being used.
    drop()
    await Promise.race([codes, new Promise(resolve => setTimeout(resolve, SIGN_OUT_MS))])
    return inTurn(async () => {
      await look()
      if (!saved) return DONE
      if (saved.account.id !== mine) return failure('other_account')
      if (!(await leave(saved, 'told'))) await look()
      return DONE
    })
  }

  /**
   * After the person agreed: another key in the place of each that the sign-in needs and that cannot be opened. The blank
   * one goes first: a damaged file of all keys is given up with it alone.
   */
  const renewKey = (): Promise<void> => inTurn(async () => {
    for (const slot of new Set([BLANK_SLOT, attempt?.account ?? BLANK_SLOT])) {
      const isLost = await ports.slots.key(slot).then(() => false, (error: unknown) => {
        if (error instanceof DeviceKeyError && error.code === 'key_unreadable') return true
        throw error
      })
      if (isLost) await keys.forget(slot, (await ports.slots.list()).find(one => one.slot === slot)?.keyId ?? null)
    }
    await ports.slots.obtain(BLANK_SLOT)
  })

  const run = async (action: string, payload: Record<string, unknown>, opener: Opener): Promise<AccountAnswer> => {
    const { provider, id } = payload
    // Security: a confirmation and a second provider change the account itself, so only this computer goes on with one.
    if (opener === 'asker' && attempt && attempt.purpose !== 'signIn' && OF_ATTEMPT.has(action)) return failure('failed')
    switch (action) {
      case 'signIn': return isAccountProvider(provider) && !saved ? signIn(provider, opener) : failure('failed')
      case 'link': return isAccountProvider(provider) ? connect(provider) : failure('failed')
      case 'unlink':
        if (!isAccountProvider(provider)) return failure('failed')
        return confirmed(() => change({ method: 'DELETE', path: `/v1/links/${provider}` }))
      case 'cancel':
        if (!attempt?.finishing) drop()
        return DONE
      case 'openAgain':
        return attempt ? open(attempt, opener) : failure('failed')
      case 'enterCode': {
        const { code } = payload
        if (!attempt) return failure('failed')
        return typeof code === 'string' && isTypedCode(code) ? finish(attempt, code) : failure('bad_code')
      }
      case 'retry':
        if (!attempt) return failure('failed')
        return attempt.codes.length > 0 ? again(attempt) : open(attempt, opener)
      case 'renewKey':
        await renewKey()
        return attempt && attempt.codes.length > 0 ? again(attempt) : DONE
      case 'signOut': return signOut(payload.agreed === true)
      case 'refresh':
        await check(true)
        return DONE
      case 'noticeSeen':
        if (notice && notice.id === id) {
          notice = null
          tell()
        }
        if (linkFailure && linkFailure.id === id) {
          linkFailure = null
          tell()
        }
        return DONE
      case 'devices': {
        const devices: AccountDevice[] | null = readDevices(await ask({ method: 'GET', path: '/v1/devices' }))
        return devices ? ({ ok: true, devices } as AccountAnswer) : failure('unreachable')
      }
      case 'revokeDevice':
        if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id) || id === saved?.deviceId) return failure('failed')
        await ask({ method: 'POST', path: `/v1/devices/${id}/revoke` })
        return DONE
      case 'picture': return readPicture(id)
      case 'pickPicture': return pickPicture()
      case 'setPicture': return setPicture(payload.data)
      case 'providerPicture':
        if (!isAccountProvider(provider)) return failure('failed')
        return change({ method: 'POST', path: '/v1/account/picture/provider', json: { provider } })
      case 'removePicture': return change({ method: 'DELETE', path: '/v1/account/picture' })
      case 'deleteAccount':
        return confirmed(async () => {
          const mine = saved
          await ask({ method: 'DELETE', path: '/v1/account' })
          await inTurn(async () => {
            await look()
            if (saved && saved.account.id === mine?.account.id && (await leave(saved, 'dead'))) return
            // Another profile left the account meanwhile.
            if (mine) await keys.forget(mine.account.id, mine.fingerprint)
          })
          say({ kind: 'deleted' })
          return DONE
        })
      default: return failure('failed')
    }
  }

  await lookNow().catch(error => log(`[account] asking for this computer's key failed: ${problemOf(error)}`))
  void check(true)
  return {
    state: () => ({
      account: saved?.account ?? null,
      via: saved?.via ?? null,
      attempt: attempt && {
        id: attempt.id, purpose: attempt.purpose, provider: attempt.provider, openedAt: attempt.openedAt, finishing: attempt.finishing, problem: attempt.problem,
      },
      fullName: names.fullName,
      notice,
      linkFailure,
    }),
    keyChanged() { void lookNow().catch(error => log(`[account] asking for this computer's key failed: ${problemOf(error)}`)) },
    async act(action, payload, opener = 'here') {
      try {
        return await run(action, typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {}, opener)
      } catch (error) {
        const problem = problemOf(error)
        if (problem === 'failed') log(`[account] ${action} failed: ${String(error)}`)
        return failure(problem)
      }
    },
    profileChanged(next) {
      if (next.fullName === names.fullName && next.callName === names.callName) return
      names = next
      tell()
      if (saved) alignQuietly()
    },
    dispose() {
      disposed = true
      unlisten()
      stopUse?.()
      stopStatements?.()
      stopReturns()
      clearTimeout(checking)
      clearTimeout(returning)
      clearTimeout(refused?.timer)
      if (attempt) clearTimeout(attempt.timer)
      attempt = null
      refused = null
    },
  }
}
