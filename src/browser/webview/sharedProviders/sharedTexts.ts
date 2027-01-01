/**
 * Contract: what is said about a shared provider and about an invite (F-47).
 * Everything but `waiting` is what the last check found, so it is said with how
 * long ago that was. Times are unix seconds, but for the view's own `…At`.
 */
import { isKeyFailure, type AddOutcome, type InvitePreview, type InviteRefusal, type KeyFailure, type SharedProviderView } from '../../modelShare/consumer/sharedProvidersState'
import type { TranslateFn } from '../i18n/translate'
import { ago, day, exactMoney } from '../modelSharing/sharingFormat'

export type Words = { t: TranslateFn; locale: string; now: number }
export type SharedTone = 'good' | 'quiet' | 'warn'

const secondsOf = (at: number): number => Math.floor(at / 1000)

/** The right side of the provider's row. `hint`: what the few words leave out. */
export function rowStatus(view: SharedProviderView, { t, locale, now }: Words): { tone: SharedTone; text: string; hint?: string } {
  const quiet = (text: string) => ({ tone: 'quiet' as const, text })
  if (view.checking) return quiet(t('settings.models.shared.checkingShort'))
  if (view.status === 'waiting') return quiet(t('settings.models.shared.waiting', { name: view.sharerName }))
  if (view.billDispute) return { tone: 'warn', text: t('settings.models.shared.billShort') }
  if (view.checkedAt === null) return quiet(t('settings.models.shared.notChecked'))
  const when = ago(secondsOf(view.checkedAt), now, locale)
  switch (view.status) {
    case 'online':
    case 'allowance_used_up':
      return { tone: 'good', text: t('settings.models.shared.onlineChecked', { when }) }
    case 'paused':
      return quiet(t('settings.models.shared.pausedChecked', { when }))
    case 'offline':
      return quiet(t('settings.models.shared.offlineChecked', { when }))
    case 'relay_unreachable':
      return { ...quiet(t('settings.models.shared.relayChecked', { when })), hint: t('settings.models.shared.relayUnreachable') }
    case 'version_mismatch':
      return {
        tone: 'warn',
        text: t('settings.models.shared.versionChecked', { when }),
        hint: t('settings.models.shared.versionMismatch', { name: view.sharerName }),
      }
    case 'client_outdated':
    case 'key_locked':
    case 'key_unreadable':
      return { tone: 'warn', text: t('settings.models.shared.unusable'), hint: keyText(view.status, t) }
    default:
      return { tone: 'warn', text: t('settings.models.shared.ended') }
  }
}

/** Whether the models on offer still say something: not before the place is taken, nor once it is gone. */
export const showsModels = (view: SharedProviderView): boolean =>
  !['waiting', 'stopped', 'ended', 'invite_used', 'invite_invalid', 'invite_lapsed'].includes(view.status)

/** What this computer lacks to prove itself to anybody. */
function keyText(problem: KeyFailure, t: TranslateFn): string {
  switch (problem) {
    case 'client_outdated':
      return t('settings.models.shared.clientOutdated')
    case 'key_locked':
      return t('settings.models.shared.keyLocked')
    case 'key_unreadable':
      return t('settings.models.shared.keyUnreadable', { button: t('modelSharing.startOver.open') })
  }
}

/** What is left of today or of the budget, as far as the last check knows; null when it says nothing about now. */
export function rowAllowance(view: SharedProviderView, { t, now }: Words): string | null {
  if (!view.allowance || (!view.allowance.isBudget && view.allowance.resetsAt <= now)) return null
  const { isBudget } = view.allowance
  if (view.status === 'allowance_used_up') return t(isBudget ? 'settings.models.shared.budgetUsedUp' : 'settings.models.shared.usedUp')
  return view.status === 'online' ? t(isBudget ? 'settings.models.shared.budgetLeft' : 'settings.models.shared.leftToday', { pct: Math.floor(100 - view.allowance.usedPercent) }) : null
}

export type SharedCard = {
  tone: SharedTone
  text: string
  /** Only a new invite helps. */
  replace: boolean
}

/** The state card of the provider's own page. */
export function stateCard(view: SharedProviderView, { t, locale, now }: Words): SharedCard {
  const name = view.sharerName
  const quiet = (text: string): SharedCard => ({ tone: 'quiet', text, replace: false })
  const over = (text: string): SharedCard => ({ tone: 'warn', text, replace: true })
  const useBy = view.redeemBy === null ? '' : day(view.redeemBy, now, locale)
  switch (view.status) {
    case 'waiting':
      return quiet(t('settings.models.shared.statusWaiting', { name, date: useBy }))
    case 'online':
    case 'allowance_used_up':
      return { tone: 'good', text: t('settings.models.shared.statusOnline', { name }), replace: false }
    case 'paused':
      return quiet(t('settings.models.shared.statusPaused', { name }))
    case 'offline':
      return quiet(t('settings.models.shared.statusOffline', { name }))
    case 'version_mismatch':
      return quiet(t('settings.models.shared.versionMismatch', { name }))
    case 'relay_unreachable':
      return quiet(t('settings.models.shared.relayUnreachable'))
    case 'client_outdated':
    case 'key_locked':
    case 'key_unreadable':
      return { tone: 'warn', text: keyText(view.status, t), replace: false }
    case 'ended':
      return {
        tone: 'warn',
        text: view.allowance?.sharingEnds
          ? t('settings.models.shared.statusEnded', { name, date: day(view.allowance.sharingEnds, now, locale) })
          : t('settings.models.shared.statusEndedNoDate', { name }),
        replace: false,
      }
    case 'stopped':
      return over(t('settings.models.shared.statusStopped', { name }))
    case 'invite_used':
      return over(t(view.severalPlaces ? 'settings.models.shared.inviteNoPlaces' : 'settings.models.shared.inviteAlreadyUsed', { name }))
    case 'invite_invalid':
      return over(t('settings.models.shared.inviteNotValid', { name }))
    case 'invite_lapsed':
      return over(t('settings.models.shared.inviteNotUsedInTime', { name, date: useBy }))
  }
}

/** What the sharer stated for the disputed reply, and why this side does not accept it. */
export function disputeText(view: SharedProviderView, { t, locale }: Words): { stated: string; why: string } | null {
  const { billDispute: dispute, sharerName: name } = view
  if (!dispute) return null
  const count = (tokens: number): string => tokens.toLocaleString(locale)
  const { reason, modelName, stated, most } = dispute
  const figures = { name, input: count(stated.input), output: count(stated.output), amount: exactMoney(stated.cost, locale) }
  return {
    stated: modelName === null
      ? t('settings.models.shared.billStatedNoModel', figures)
      : t('settings.models.shared.billStated', { ...figures, model: modelName }),
    why: reason === 'price'
      ? t('settings.models.shared.billPrice', { name })
      : reason === 'sum'
        ? t('settings.models.shared.billSum')
        : reason === 'record'
          ? t('settings.models.shared.billRecord')
          : most
          ? t('settings.models.shared.billMost', { input: count(most.input), output: count(most.output) })
          : t('settings.models.shared.billUnknown'),
  }
}

/** The line under the state: when it was found, and when the sharer was last there. */
export function checkedLine(view: SharedProviderView, { t, locale, now }: Words): string | null {
  if (view.checking) return t('settings.models.shared.checkingShort')
  if (view.checkedAt === null) return null
  const checked = t('settings.models.shared.checked', { when: ago(secondsOf(view.checkedAt), now, locale) })
  if (view.status !== 'offline' || view.onlineAt === null) return checked
  return `${checked} ${t('settings.models.shared.lastOnline', { when: ago(secondsOf(view.onlineAt), now, locale) })}`
}

/** Sharing that ends within a week says so; null otherwise. */
export function endsSoon(view: SharedProviderView, { t, now }: Words): string | null {
  const ends = view.allowance?.sharingEnds ?? 0
  if (ends <= now || view.status === 'ended') return null
  const midnight = (at: number): number => new Date(at * 1000).setHours(0, 0, 0, 0)
  // Rounded: a day on which the clocks change has 23 or 25 hours.
  const days = Math.round((midnight(ends) - midnight(now)) / 86_400_000)
  if (days > 7) return null
  if (days === 0) return t('settings.models.shared.endsSoonToday', { name: view.sharerName })
  return days === 1
    ? t('settings.models.shared.endsSoonOne', { name: view.sharerName })
    : t('settings.models.shared.endsSoon', { name: view.sharerName, count: days })
}

// ---- invites -----------------------------------------------------------------

/** Why the pasted text cannot be used, as this device alone can tell. `label`: how the provider that has it is called. */
export function inviteProblem(
  preview: Extract<InvitePreview, { ok: false }>,
  label: string | undefined,
  { t, locale, now }: Words,
): string {
  const { problem, sharerName: name = '', useBy } = preview
  if (isKeyFailure(problem)) return keyText(problem, t)
  switch (problem) {
    case 'incomplete':
      return t('settings.models.shared.inviteIncomplete')
    case 'newerVersion':
      return t('settings.models.shared.inviteNewer')
    case 'already_added':
      return t('settings.models.shared.inviteDuplicate', { name: label ?? name })
    case 'own_invite':
      return t('settings.models.shared.inviteOwn')
    case 'past_deadline':
      return t('settings.models.shared.inviteNotUsedInTime', { name, date: day(useBy ?? now, now, locale) })
    default:
      return t('settings.models.shared.inviteNotRecognized')
  }
}

/** What the sharer, or the way there, answered to an invite that read well. */
export function refusalText(
  { refusal }: Extract<AddOutcome, { ok: false }>,
  { name, severalPlaces }: { name: string; severalPlaces: boolean },
  { t }: Words,
): string {
  if (isKeyFailure(refusal)) return keyText(refusal, t)
  switch (refusal) {
    case 'no_places_left':
      return t(severalPlaces ? 'settings.models.shared.inviteNoPlaces' : 'settings.models.shared.inviteAlreadyUsed', { name })
    case 'version_mismatch':
      return t('settings.models.shared.versionMismatch', { name })
    case 'relay_unreachable':
      return t('settings.models.shared.relayUnreachable')
    case 'sharer_offline':
      return t('settings.models.shared.replaceOffline', { name })
    case 'paused':
      return t('settings.models.shared.invitePaused', { name })
    case 'other_sharer':
      return t('settings.models.shared.replaceMismatch')
    case 'info_needed':
      return t('settings.models.shared.infoNeeded', { name })
    case 'name_needed':
      return t('settings.models.shared.yourNameRequired')
    default:
      return t('settings.models.shared.inviteNotValid', { name })
  }
}

/** Whether the same invite may work later: the way to the sharer failed, the sharer is away, paused or yet to update, or this computer's key cannot be used yet. */
export const mayWorkLater = (refusal: InviteRefusal): boolean =>
  refusal === 'relay_unreachable' || refusal === 'sharer_offline' || refusal === 'paused' || refusal === 'name_needed' ||
  refusal === 'version_mismatch' || refusal === 'client_outdated' || refusal === 'key_locked'
