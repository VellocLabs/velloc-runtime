/**
 * Contract: which account has which key of this computer (F-48). A key belongs
 * to one account at most, for good: signing in gives the blank key to an
 * account that has none here, and signing out puts the blank one in use again.
 * The slot in use is the one truth about who is signed in.
 *
 * Everything that belongs to a key is in its own folder. `entering` in the note
 * there names the account that a sign-in is about to give the key to, so that
 * `tidy` can finish or undo a sign-in that was cut off anywhere. That of another
 * profile of this computer counts as cut off only after `UNDER_WAY_MS`.
 */
import { BLANK_SLOT, type KeySlot, type KeySlots } from '../deviceKey/deviceKey'
import type { StateFiles } from '../modelShare/stateFiles'
import type { HttpAnswer, TokenStore } from './accountClient'
import { isRevokedKey } from './accountProtocol'
import { NO_NOTE, readNote, writeNote, type AccountNote, type SavedAccount } from './savedAccount'

export type AccountKeysPorts = {
  slots: KeySlots
  tokens: TokenStore
  fetchPublic(path: string): Promise<HttpAnswer>
  /** The files of one key. */
  files(keyId: string): { account: StateFiles; picture: StateFiles }
  /** Deletes the folder of a key that is gone, and the settings entries of what was shared with it. */
  dropFiles(keyId: string): Promise<void>
  now(): number
  log(message: string): void
}

const SWITCH_TRIES = 3
/** Longer than a sign-in takes from its note to the switch. */
export const UNDER_WAY_MS = 60_000
/** The slots of keys that some other account has, which is not known here, begin with this. */
const ASIDE = 'aside-'

/**
 * `waits`: a sign-in is still open: `unreachable`, it was cut off and the service could not be asked how it ended;
 * `busy`, it may be under way in another profile. `isOut`: nobody is signed in and
 * nothing was under way, so no token is of use; `left` is the account whose sign-out was not finished.
 */
export type Tidied = { waits: 'unreachable' | 'busy' | null; isOut: boolean; left: SavedAccount | null }

export type AccountKeys = {
  note(keyId: string): Promise<AccountNote>
  write(keyId: string, note: AccountNote): Promise<void>
  /** Notes that the key is about to be `account`'s. False when anybody is signed in, or another sign-in has the key. */
  enter(keyId: string, account: string, isNew: boolean): Promise<boolean>
  /** Takes back the note of `enter`, if it still is that one. */
  undo(keyId: string, isNew: boolean): Promise<void>
  /** Nobody is signed in, and no sign-in is under way: no stored token is of use. */
  isIdle(): Promise<boolean>
  hasTokens(): Promise<boolean>
  /** Puts the key `keyId` in use as that of `account`. False when another account is in use, or the key is not there. */
  switchTo(account: string, keyId: string): Promise<boolean>
  /** Destroys the key `keyId`, which no account can use again, with what belongs to it. */
  forget(slot: string, keyId: string | null): Promise<void>
  /** Takes a key out of `slot` that is another account's. It and its files stay for that account. */
  setAside(slot: string, keyId: string): Promise<void>
  tidy(): Promise<Tidied>
}

export function createAccountKeys({ slots, tokens, fetchPublic, files, dropFiles, now, log }: AccountKeysPorts): AccountKeys {
  const note = (keyId: string): Promise<AccountNote> => readNote(files(keyId).account)
  const write = (keyId: string, next: AccountNote): Promise<void> => writeNote(files(keyId).account, next)
  const hasTokens = async (): Promise<boolean> => (await tokens.stateOf('refresh')) !== 'none'
  const me = crypto.randomUUID()

  const enter = async (keyId: string, account: string, isNew: boolean): Promise<boolean> => {
    const { entering } = await note(keyId)
    if ((await slots.inUse()).slot !== BLANK_SLOT) return false
    if (entering && entering.by !== me && entering.account !== account) return false
    await write(keyId, { entering: { account, by: me, at: now() }, isNew, saved: null })
    return true
  }
  const undo = async (keyId: string, isNew: boolean): Promise<void> => {
    if ((await note(keyId)).entering?.by === me) await write(keyId, { ...NO_NOTE, isNew })
  }
  const isIdle = async (): Promise<boolean> => {
    if ((await slots.inUse()).slot !== BLANK_SLOT) return false
    const kept = (await slots.list()).flatMap(({ keyId }) => keyId ?? [])
    return (await Promise.all(kept.map(note))).every(({ entering }) => entering === null)
  }

  const switchTo = async (account: string, keyId: string): Promise<boolean> => {
    for (let tries = 0; tries < SWITCH_TRIES; tries += 1) {
      const inUse = await slots.inUse()
      if (inUse.slot === account) return inUse.keyId === keyId
      if (inUse.slot !== BLANK_SLOT) return false
      // Another profile may have set the key aside meanwhile.
      const from = (await slots.list()).find(one => one.keyId === keyId)?.slot
      if (from !== account && from !== BLANK_SLOT && !from?.startsWith(ASIDE)) return false
      if (from === account) await slots.use(account, inUse.keyId)
      else if (!(await slots.rename(from, account, keyId)) && from !== BLANK_SLOT) return false
    }
    return (await slots.inUse()).slot === account
  }

  const forget = async (slot: string, keyId: string | null): Promise<void> => {
    if (!(await slots.remove(slot, keyId)) || !keyId) return
    // It takes a while, which nothing has to wait for.
    void dropFiles(keyId).catch(error => log(`[account] deleting the files of a key failed: ${String(error)}`))
  }

  const setAside = async (slot: string, keyId: string): Promise<void> => {
    const aside = `${ASIDE}${keyId}`
    // The slot in use goes with its key.
    if ((await slots.rename(slot, aside, keyId)) && (await slots.inUse()).slot === aside) await slots.use(BLANK_SLOT, keyId)
  }

  /** What became of a sign-in whose answer never came. False: not known now. */
  const settleBlank = async (keyId: string, account: string, isNew: boolean): Promise<boolean> => {
    const { status, body } = await fetchPublic(`/v1/keys/${keyId}`).catch(() => ({ status: 503, body: new Uint8Array() }))
    if (status !== 200 && status !== 404) return false
    if (status === 200 && isRevokedKey(body)) {
      await forget(BLANK_SLOT, keyId)
      return true
    }
    // The service took it: it is that account's from now on, whose tokens never arrived.
    if (status === 200 && (await slots.rename(BLANK_SLOT, account, keyId))) await slots.use(BLANK_SLOT, keyId)
    await write(keyId, status === 200 ? { ...NO_NOTE, isNew } : NO_NOTE)
    return true
  }

  const tidy = async (): Promise<Tidied> => {
    const inUse = (await slots.inUse()).slot
    const kept = (await slots.list()).filter((one): one is KeySlot & { keyId: string } => one.keyId !== null)
    const notes = await Promise.all(kept.map(async one => ({ ...one, ...(await note(one.keyId)) })))
    let waits: Tidied['waits'] = null
    let underWay = false
    for (const { slot, keyId, entering, isNew, saved } of notes) {
      if (entering === null) continue
      underWay = true
      const { account, by, at } = entering
      if (by !== me && Math.abs(now() - at) < UNDER_WAY_MS) {
        if (inUse === BLANK_SLOT) waits ??= 'busy'
        continue
      }
      if (slot === inUse && slot === account) {
        await write(keyId, { ...NO_NOTE, saved })
        continue
      }
      // Another profile of this computer signed in meanwhile.
      if (inUse !== BLANK_SLOT) continue
      if (saved?.account.id === account && (await hasTokens())) {
        if (await switchTo(account, keyId)) await write(keyId, { ...NO_NOTE, saved })
        return { waits: null, isOut: false, left: null }
      }
      if (slot !== BLANK_SLOT) await write(keyId, { ...NO_NOTE, isNew })
      else if (!(await settleBlank(keyId, account, isNew))) waits = 'unreachable'
    }
    const isOut = inUse === BLANK_SLOT && !underWay
    return { waits, isOut, left: (isOut && notes.find(({ slot, saved }) => saved?.account.id === slot)?.saved) || null }
  }

  return { note, write, enter, undo, isIdle, hasTokens, switchTo, forget, setAside, tidy }
}
