/**
 * Contract: what this computer remembers of the account that one of its keys
 * belongs to (F-48): who is signed in, so that it can be shown without the
 * service, and a sign-in that is under way. No token and no key is ever in it.
 */
import { utf8 } from '../modelShare/bytes'
import type { StateFiles } from '../modelShare/stateFiles'
import { isAccountId, pictureType, readAccount, readStatement, sha256Text } from './accountProtocol'
import { isAccountProvider, type Account, type AccountProvider } from './accountState'

export const ACCOUNT_FILE = 'account.json'
/** What the name of a kept file that could not be read begins with. */
export const ACCOUNT_UNREADABLE_FILE = 'account-unreadable'
export const ACCOUNT_PICTURE_FILE = 'account-picture'
const VERSION = 2

export type SavedAccount = {
  /** Tells one sign-in from the next, also to the same account. */
  session: string
  account: Account
  /** This computer in the account. */
  deviceId: string
  /** The key the sign-in was made with. */
  fingerprint: string
  via: AccountProvider
  /**
   * The name the account and the profile last agreed on; the side that differs from it was changed since. Null: they
   * never did, and the account's counts.
   */
  syncedName: string | null
  /** The service's signed word on which user id this key has, for those who share models with the person; null: none was given. */
  userStatement: string | null
}

/** A sign-in that is about to give the key to an account. */
export type Entering = {
  account: string
  /** The runtime that signs in, and since when, epoch ms. */
  by: string
  at: number
}

export type AccountNote = {
  entering: Entering | null
  /** The account was made by a sign-in whose end this computer has not seen: it has no name of the person's own yet. */
  isNew: boolean
  saved: SavedAccount | null
}
export const NO_NOTE: AccountNote = { entering: null, isNew: false, saved: null }

const isText = (value: unknown): value is string => typeof value === 'string'

function readSaved(raw: unknown): SavedAccount | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { session, deviceId, fingerprint, syncedName, userStatement, via, account: stored } = raw as Record<string, unknown>
  const account = readAccount(stored)
  if (!account || !isAccountProvider(via) || !isText(session) || !isText(deviceId) || !isText(fingerprint)) return null
  if (syncedName !== null && !isText(syncedName)) return null
  return { session, account, deviceId, fingerprint, via, syncedName, userStatement: readStatement(userStatement) }
}

function readEntering(raw: unknown): Entering | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { account, by, at } = raw as Record<string, unknown>
  return isAccountId(account) && isText(by) && typeof at === 'number' ? { account, by, at } : null
}

/** Says nothing for no file, and for one that cannot be understood: the person signs in again. */
export async function readNote(files: Pick<StateFiles, 'read'>): Promise<AccountNote> {
  const bytes = await files.read()
  try {
    const raw = JSON.parse(new TextDecoder().decode(bytes ?? new Uint8Array())) as Record<string, unknown> | null
    if (raw?.version !== VERSION) return NO_NOTE
    return { entering: readEntering(raw.entering), isNew: raw.isNew === true, saved: readSaved(raw.saved) }
  } catch {
    return NO_NOTE
  }
}

export const writeNote = (files: Pick<StateFiles, 'write'>, { entering, isNew, saved }: AccountNote): Promise<void> =>
  files.write(utf8(JSON.stringify({ version: VERSION, ...(entering ? { entering } : {}), ...(isNew ? { isNew } : {}), ...(saved ? { saved } : {}) })))

/** The bytes only when they are the picture `of` names. */
export async function checkedPicture(of: Account['picture'], bytes: Uint8Array | null): Promise<{ type: string; bytes: Uint8Array } | null> {
  if (!of || !bytes) return null
  const type = pictureType(bytes)
  return type && (await sha256Text(bytes)) === of.sha256 ? { type, bytes } : null
}
