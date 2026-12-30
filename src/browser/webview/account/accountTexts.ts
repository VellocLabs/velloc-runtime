/** Contract: what the account's states and refusals are called (F-48). */
import type { AccountIdentity, AccountNotice, AccountProblem, AccountProvider, AccountState } from '../../account/accountState'
import type { TranslateFn } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'

const PROVIDER_NAMES: Record<AccountProvider, MessageKey> = {
  google: 'account.provider.google',
  github: 'account.provider.github',
}
export const providerName = (provider: AccountProvider, t: TranslateFn): string => t(PROVIDER_NAMES[provider])

const PROBLEMS: Record<AccountProblem, MessageKey> = {
  unreachable: 'account.problem.unreachable',
  browser_failed: 'account.problem.browser',
  confirming: 'account.confirming',
  bad_code: 'account.problem.code',
  bad_name: 'account.problem.failed',
  bad_picture: 'account.picture.rule',
  too_many_devices: 'account.problem.tooManyDevices',
  slow_down: 'account.problem.slowDown',
  busy: 'account.problem.busy',
  other_account: 'account.problem.otherAccount',
  identity_in_use: 'account.problem.identityInUse',
  already_connected: 'account.problem.alreadyConnected',
  last_identity: 'account.methods.needOne',
  provider_unavailable: 'account.problem.providerPicture',
  wrong_confirmation: 'account.problem.wrongConfirmation',
  denied: 'account.problem.denied',
  provider_failed: 'account.problem.providerFailed',
  client_outdated: 'account.problem.outdated',
  key_locked: 'account.problem.locked',
  key_unreadable: 'account.problem.keyUnreadable',
  signed_out: 'account.notice.ended',
  shares_pause: 'account.pause.body',
  failed: 'account.problem.failed',
}
export const problemText = (problem: AccountProblem, t: TranslateFn, provider: AccountProvider = 'google'): string =>
  t(PROBLEMS[problem], { service: providerName(provider, t) })

export function noticeText(notice: AccountNotice, t: TranslateFn): string {
  switch (notice.kind) {
    case 'signedIn': return t('account.notice.signedIn', { name: notice.name })
    case 'joined': return t('account.notice.joined', { service: providerName(notice.provider, t) })
    case 'linked': return t('account.notice.linked', { service: providerName(notice.provider, t) })
    case 'revokedHere': return t('account.notice.signedOutHere')
    case 'ended': return t(notice.paused ? 'account.notice.endedPaused' : 'account.notice.ended')
    case 'deleted': return t('account.notice.deleted')
    case 'refused': return problemText(notice.problem, t, notice.provider)
  }
}

/** The identity of the last sign-in here. */
export const currentIdentity = ({ account, via }: Pick<AccountState, 'account' | 'via'>): AccountIdentity | null =>
  account?.identities.find(({ provider }) => provider === via) ?? account?.identities[0] ?? null

/** `@mira` for GitHub; what stands before the `@` of the address for Google. */
export const handleOf = ({ login, email }: AccountIdentity): string => (login ? `@${login}` : email?.split('@')[0] ?? '')

/** `mira@example.com · Signed in with Google`. */
export const signedInText = (identity: AccountIdentity, t: TranslateFn): string =>
  [identity.email, t('account.signedInWith', { service: providerName(identity.provider, t) })].filter(Boolean).join(' · ')

/** The name shown for the person: the Full name, else the account's. */
export const shownName = ({ account, fullName }: Pick<AccountState, 'account' | 'fullName'>): string => fullName.trim() || (account?.name ?? '')

/** What the browser is open for. */
export const waitingText = (attempt: NonNullable<AccountState['attempt']>, t: TranslateFn): string => {
  if (attempt.finishing) return t('account.finishing')
  if (attempt.purpose === 'link') return t('account.waitingLink', { service: providerName(attempt.provider, t) })
  return t(attempt.purpose === 'confirm' ? 'account.confirming' : 'account.waiting')
}

/** `3 days ago`; within the last day, `today`. */
export function lastUsedText(at: number, now: number, locale: string): string {
  const days = Math.max(0, Math.floor((now - at) / 86_400_000))
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  return days < 60 ? format.format(-days, 'day') : format.format(-Math.floor(days / 30), 'month')
}
