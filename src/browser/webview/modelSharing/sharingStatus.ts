/**
 * Contract: the one sentence that says how sharing stands, most pressing first
 * (F-47). The screen's status line and the top bar's button both show it.
 */
import type { ModelSharingState, SharingProblem } from '../../modelShare/modelSharingState'
import type { SharerAttention } from '../../modelShare/sharer/sharerView'
import type { MessageKey } from '../i18n/messages/en'
import type { TranslateFn } from '../i18n/translate'

export type SharingStatusKind =
  | 'problem' | 'off' | 'failed' | 'starting' | 'relay' | 'limit' | 'provider' | 'waiting' | 'serving' | 'noShares' | 'allPaused' | 'idle'

export type SharingStatus = {
  kind: SharingStatusKind
  tone: 'on' | 'quiet' | 'warning' | 'error'
  text: string
  /** A change of it is worth reading out; the same person's next request is not. */
  spoken: string
  /** The share it is about, with `limit`. */
  share?: string
}

const TONES: Record<SharingStatusKind, SharingStatus['tone']> = {
  problem: 'error', off: 'quiet', failed: 'error', starting: 'quiet', relay: 'error', limit: 'warning',
  provider: 'on', waiting: 'warning', serving: 'on', noShares: 'on', allPaused: 'quiet', idle: 'on',
}

const PROBLEM_TEXTS: Record<SharingProblem, MessageKey> = {
  state_unreadable: 'modelSharing.statusUnreadable',
  key_unreadable: 'modelSharing.statusKeyUnreadable',
  key_locked: 'modelSharing.statusKeyLocked',
  client_outdated: 'modelSharing.statusClientOutdated',
}

export function sharingStatus(state: ModelSharingState, t: TranslateFn): SharingStatus {
  const said = (kind: SharingStatusKind, text: string, about = ''): SharingStatus => ({ kind, tone: TONES[kind], text, spoken: `${kind}:${about}` })
  const { sharing } = state
  if (!state.on) return said('off', t('modelSharing.statusOffKept'))
  if (state.problem) return said('problem', t(PROBLEM_TEXTS[state.problem]), state.problem)
  if (state.phase === 'failed') return said('failed', t('modelSharing.statusFailed'))
  if (state.phase !== 'running' || !sharing) return said('starting', t('modelSharing.statusStarting'))

  const of = <K extends SharerAttention['kind']>(kind: K): Extract<SharerAttention, { kind: K }>[] =>
    sharing.attention.filter((item): item is Extract<SharerAttention, { kind: K }> => item.kind === kind)
  if (of('relay').length > 0) {
    const trying = sharing.relay === 'unreachable'
    return said('relay', t(trying ? 'modelSharing.statusRelayUnreachable' : 'modelSharing.statusRelayStopped'))
  }
  const [limit] = of('limit')
  if (limit) return { ...said('limit', t('modelSharing.shares.limitReached', { name: limit.label }), limit.id), share: limit.id }
  const [provider] = of('provider')
  if (provider) return said('provider', t('modelSharing.upstreamProblem', { name: provider.label }), provider.id)
  const [waiting] = of('waiting')
  if (waiting) {
    const { people: count, name } = waiting
    return said('waiting', count === 1 ? t('modelSharing.approval.waitingOne', { name }) : t('modelSharing.approval.waitingMany', { count }), count === 1 ? name : String(count))
  }
  if (sharing.relay === 'connecting' || sharing.relay === 'off') return said('starting', t('modelSharing.statusStarting'))
  const { people, only } = sharing.using
  if (only) {
    const { name, modelName: model } = only
    return said('serving', model === null ? t('modelSharing.servingOneAny', { name }) : t('modelSharing.servingOne', { name, model }), name)
  }
  if (people > 0) return said('serving', t('modelSharing.servingMany', { count: people }), String(people))
  if (sharing.shares.length === 0) return said('noShares', t('modelSharing.shares.none'))
  if (sharing.shares.every(share => share.paused)) return said('allPaused', t('modelSharing.shares.allPaused'))
  return said('idle', t('modelSharing.idle'))
}

/** What the top bar's button shows; null while there is none. */
export type SharingButtonLook = {
  text: string
  /** `attention`: how many things need the person. `using`: how many people use the models now. Null: nothing to count. */
  badge: { kind: 'attention' | 'using'; count: number } | null
}

export function sharingButtonLook(state: ModelSharingState | null, t: TranslateFn): SharingButtonLook | null {
  if (!state?.on) return null
  const items = state.sharing?.attention ?? []
  const attention = items.reduce((sum, item) => sum + (item.kind === 'waiting' ? item.people : 1), 0)
  const people = state.sharing?.using.people ?? 0
  return {
    text: items.length > 1 ? t('topbar.modelSharing.attention', { count: attention }) : sharingStatus(state, t).text,
    badge: attention > 0 ? { kind: 'attention', count: attention } : people > 0 ? { kind: 'using', count: people } : null,
  }
}
