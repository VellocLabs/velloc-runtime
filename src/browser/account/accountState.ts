/**
 * Contract: names and shapes of the `account` capability (F-48), shared by the
 * runtime and the windows. Holds nothing of the service's half, so a window
 * that shows the state loads none of it.
 */

export const ACCOUNT_CAPABILITY = 'account'
export const ACCOUNT_TOPIC = 'account/state'
export const ACCOUNT_EVENT = 'state'

export const ACCOUNT_PROVIDERS = ['google', 'github'] as const
export type AccountProvider = (typeof ACCOUNT_PROVIDERS)[number]

export const isAccountProvider = (value: unknown): value is AccountProvider =>
  ACCOUNT_PROVIDERS.includes(value as AccountProvider)

/** How long a sign-in in the browser may take. */
export const ATTEMPT_MS = 10 * 60_000
/** The longest name an account may have, in characters. */
export const ACCOUNT_NAME_MAX = 40
/** The width and height of the picture that is sent, and the most bytes it may have. */
export const PICTURE_SIDE = 256
export const PICTURE_MAX_BYTES = 2 * 1024 * 1024
/** The most bytes of the file a picture is made from. It stays on this computer. */
export const PICTURE_FILE_MAX_BYTES = 20 * 1024 * 1024

export type AccountIdentity = {
  provider: AccountProvider
  email: string | null
  /** The GitHub user name; null for Google. */
  login: string | null
}

export type Account = {
  id: string
  name: string
  /** `id` changes with every picture. */
  picture: { id: string; sha256: string } | null
  identities: AccountIdentity[]
}

export type AccountDevice = {
  id: string
  name: string
  os: string
  /** SHA-256 of the computer's public key, base64url. */
  fingerprint: string
  /** Milliseconds. */
  lastUsedAt: number
  signedIn: boolean
  /** This computer. */
  current: boolean
}

/**
 * Why something could not be done. `unreachable`: no answer, or none that can
 * be used. `browser_failed`: the browser was not opened. `confirming`: the
 * person has to sign in once more first; it is done after that. `failed`:
 * anything that has no text of its own. `busy`: another profile of this
 * computer may be signing in. `shares_pause`: the person has to agree
 * first that what they share, and what is shared with them, pauses.
 * `wrong_confirmation`: the person proved to be somebody else than the one who
 * is signed in. `denied`: they did not agree at the provider.
 */
export const ACCOUNT_PROBLEMS = [
  'unreachable', 'browser_failed', 'confirming', 'bad_code', 'bad_name', 'bad_picture', 'too_many_devices', 'slow_down', 'busy',
  'other_account', 'identity_in_use', 'already_connected', 'last_identity', 'provider_unavailable',
  'wrong_confirmation', 'denied', 'provider_failed',
  'client_outdated', 'key_locked', 'key_unreadable', 'signed_out', 'shares_pause', 'failed',
] as const
export type AccountProblem = (typeof ACCOUNT_PROBLEMS)[number]

/** Only another key for this computer ends this. */
export const needsNewKey = (problem: AccountProblem | null): boolean =>
  problem === 'key_unreadable'

/** One way through the browser. `confirm`: the signed-in person proves that it is them; `link`: a second provider is connected. */
export type AccountAttempt = {
  id: number
  purpose: 'signIn' | 'confirm' | 'link'
  provider: AccountProvider
  /** When the browser was asked to open, milliseconds. */
  openedAt: number
  /** The code arrived and is being used. */
  finishing: boolean
  /** Why it did not end yet, though the code arrived. */
  problem: AccountProblem | null
}

/** What a window tells the person once. */
export type AccountNews =
  | { kind: 'signedIn'; name: string }
  | { kind: 'joined'; provider: AccountProvider }
  | { kind: 'linked'; provider: AccountProvider }
  /** Signed out from another computer, which ends the account's key here. */
  | { kind: 'revokedHere' }
  /** `paused`: something was shared, and waits for the next sign-in. */
  | { kind: 'ended'; paused: boolean }
  | { kind: 'deleted' }
  | { kind: 'refused'; problem: AccountProblem; provider: AccountProvider }
export type AccountNotice = AccountNews & { id: number }

/** Why the last try to connect `provider` did not work. `at`: the provider where it ended, another one for a confirmation. */
export type LinkFailure = { id: number; provider: AccountProvider; at: AccountProvider; problem: AccountProblem }

/** What `account/state` carries. */
export type AccountState = {
  /** Null: not signed in. */
  account: Account | null
  /** The provider of the last sign-in on this computer. */
  via: AccountProvider | null
  attempt: AccountAttempt | null
  /** The Full name of the profile. */
  fullName: string
  notice: AccountNotice | null
  /** Kept until the next try, or until a window says with `noticeSeen` that the person left it. */
  linkFailure: LinkFailure | null
}

/** What every action answers. */
export type AccountAnswer<T extends object = object> = ({ ok: true } & T) | { ok: false; reason: AccountProblem }

export const ACCOUNT_ACTIONS = [
  'signIn', 'cancel', 'openAgain', 'enterCode', 'retry', 'renewKey', 'signOut', 'refresh', 'noticeSeen',
  'devices', 'revokeDevice', 'picture', 'pickPicture', 'setPicture', 'providerPicture', 'removePicture', 'link', 'unlink', 'deleteAccount',
] as const
export type AccountAction = (typeof ACCOUNT_ACTIONS)[number]

/**
 * Security: what a trusted device of this person (`manager`) may do too: sign this computer in and out, and show who
 * is signed in. The rest changes the account itself and is `full`.
 */
export const DEVICE_ACTIONS: ReadonlySet<AccountAction> = new Set([
  'signIn', 'cancel', 'openAgain', 'enterCode', 'retry', 'renewKey', 'signOut', 'refresh', 'noticeSeen', 'picture',
])

/** What `pickPicture` answers besides: the file the person chose, as base64. Nothing when they chose none. */
export type PickedPicture = { type?: 'image/jpeg' | 'image/png'; data?: string }

/** What an answer has besides for a device that opens the sign-in page itself. */
export type PageToOpen = { page?: string }
