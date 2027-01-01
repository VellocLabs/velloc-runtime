/**
 * Contract: how a failed request to a shared model reads (F-47): what the
 * retry loop makes of it, and the catalog texts and the action of its card.
 * Shared by the worker and the webview.
 */
import type { MessageKey } from '../browser/webview/i18n/messages/en'
import type { ProviderConnectivityIssue, ProviderConnectivityIssueKind } from './providerConnectivity'
import { kindDefaultFields } from './providerVerdict'
import type { SharedFailureKind, SharedProviderFailure } from './sharedProviderFailure'

const ISSUE_KIND: Record<SharedFailureKind, ProviderConnectivityIssueKind> = {
  sharer_offline: 'network',
  relay_unreachable: 'network',
  version_mismatch: 'configuration',
  client_outdated: 'configuration',
  key_unusable: 'configuration',
  stopped: 'configuration',
  ended: 'configuration',
  too_large: 'configuration',
  allowance_used_up: 'quota',
  paused: 'quota',
  model_withdrawn: 'model_unavailable',
  busy: 'rate_limit',
  bill_disputed: 'configuration',
  sharer_provider: 'provider_policy',
  sharer_provider_failed: 'service',
}
/** What the sharer's side recovers from within a retry; nothing else changes by asking again. */
const RETRIED: readonly SharedFailureKind[] = ['busy', 'sharer_provider_failed']
/** These are about the one request or model; every other one holds for the whole provider. */
const SCOPES: Partial<Record<SharedFailureKind, ProviderConnectivityIssue['scope']>> = {
  too_large: 'request',
  sharer_provider: 'request',
  model_withdrawn: 'model',
}

export function sharedFailureIssue(failure: SharedProviderFailure): Omit<ProviderConnectivityIssue, 'detail'> {
  const { kind, at } = failure
  const { title, summary } = sharedFailureCard(failure)
  return {
    ...kindDefaultFields(ISSUE_KIND[kind]),
    titleKey: title,
    summaryKey: summary,
    retryable: RETRIED.includes(kind),
    settingsRecommended: kind === 'stopped' || kind === 'bill_disputed' || kind === 'key_unusable',
    scope: SCOPES[kind] ?? 'provider',
    ...(kind === 'allowance_used_up' && at !== undefined ? { resetsAt: at } : {}),
  }
}

/** Whether `titleKey` is that of a failure of a shared model. */
export const isSharedFailureTitle = (titleKey: string | undefined): boolean => titleKey?.startsWith('providerIssue.shared.') === true

export type SharedCardAction = 'retry' | 'choose_model' | 'open_settings'
export type SharedCardText = { title: MessageKey; summary: MessageKey; action: SharedCardAction }

/** The card of a failure; a fact its sentence needs and the failure lacks gets the sentence without it. */
export function sharedFailureCard({ kind, at, model, isBudget }: SharedProviderFailure): SharedCardText {
  const card = (name: string, action: SharedCardAction, variant = 'summary'): SharedCardText => ({
    title: `providerIssue.shared.${name}.title` as MessageKey,
    summary: `providerIssue.shared.${name}.${variant}` as MessageKey,
    action,
  })
  switch (kind) {
    case 'sharer_offline':
      return card('sharerOffline', 'retry')
    case 'version_mismatch':
      return card('versionMismatch', 'retry')
    case 'client_outdated':
      return card('clientOutdated', 'choose_model')
    case 'key_unusable':
      return card('keyUnusable', 'open_settings')
    case 'allowance_used_up':
      if (isBudget) return card('budgetUsedUp', 'choose_model')
      return card('allowanceUsedUp', 'choose_model', at === undefined ? 'summaryNoTime' : 'summary')
    case 'paused':
      return card('paused', 'choose_model')
    case 'stopped':
      return card('stopped', 'open_settings')
    case 'bill_disputed':
      return card('billDisputed', 'open_settings')
    case 'ended':
      return card('ended', 'choose_model', at === undefined ? 'summaryNoDate' : 'summary')
    case 'model_withdrawn':
      return card('modelWithdrawn', 'choose_model', model === undefined ? 'summaryNoModel' : 'summary')
    case 'busy':
      return card('busy', 'retry')
    case 'sharer_provider':
    case 'sharer_provider_failed':
      return card('sharerProvider', 'retry')
    case 'too_large':
      return card('tooLarge', 'retry')
    case 'relay_unreachable':
      return card('relayUnreachable', 'retry')
  }
}
