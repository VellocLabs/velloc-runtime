/**
 * Contract: the one sentence that says how sharing stands, most pressing first
 * (F-47). The screen's status line and the top bar's button both show it.
 */
import type { ModelSharingState } from '../../modelShare/modelSharingState'
import type { SharerAttention } from '../../modelShare/sharer/sharerView'
import type { TranslateFn } from '../i18n/translate'
import { clock } from './sharingFormat'

export type SharingStatusKind =
  | 'off' | 'failed' | 'starting' | 'relay' | 'awaiting' | 'totalReached' | 'dailyReached' | 'provider' | 'serving' | 'noModels' | 'noPeople' | 'idle'

export type SharingStatus = {
  kind: SharingStatusKind
  tone: 'on' | 'quiet' | 'warning' | 'error'
  text: string
  /** A change of it is worth reading out; the same person's next request is not. */
  spoken: string
}

const TONES: Record<SharingStatusKind, SharingStatus['tone']> = {
  off: 'quiet', failed: 'error', starting: 'quiet', relay: 'error', awaiting: 'warning', totalReached: 'warning', dailyReached: 'warning',
  provider: 'on', serving: 'on', noModels: 'on', noPeople: 'on', idle: 'on',
}

export function sharingStatus(state: ModelSharingState, t: TranslateFn, locale: string): SharingStatus {
  const said = (kind: SharingStatusKind, text: string, about = ''): SharingStatus => ({ kind, tone: TONES[kind], text, spoken: `${kind}:${about}` })
  const { sharing } = state
  if (!state.on) return said('off', t('modelSharing.statusOffKept'))
  if (state.phase === 'failed') return said('failed', t('modelSharing.statusFailed'))
  if (state.phase !== 'running' || !sharing) return said('starting', t('modelSharing.statusStarting'))

  const of = <K extends SharerAttention['kind']>(kind: K): Extract<SharerAttention, { kind: K }>[] =>
    sharing.attention.filter((item): item is Extract<SharerAttention, { kind: K }> => item.kind === kind)
  if (of('relay').length > 0) {
    const trying = sharing.relay === 'unreachable'
    return said('relay', t(trying ? 'modelSharing.statusRelayUnreachable' : 'modelSharing.statusRelayStopped'))
  }
  const awaiting = of('awaiting')
  if (awaiting.length > 0) {
    const text = awaiting.length === 1
      ? t('modelSharing.waitingOne', { name: awaiting[0]!.name })
      : t('modelSharing.waiting', { count: awaiting.length })
    return said('awaiting', text, awaiting.map(({ id }) => id).join())
  }
  const [limits] = of('limits')
  if (limits?.cumulative) return said('totalReached', t('modelSharing.totalReached'))
  if (limits) return said('dailyReached', t('modelSharing.capReached', { time: clock(sharing.today.resetsAt, locale) }))
  const [provider] = of('provider')
  if (provider) return said('provider', t('modelSharing.upstreamProblem', { name: provider.label }), provider.id)
  if (sharing.relay === 'connecting' || sharing.relay === 'off') return said('starting', t('modelSharing.statusStarting'))
  const { people, only } = sharing.using
  if (only) return said('serving', t('modelSharing.servingOne', { name: only.name, model: only.modelName }), only.name)
  if (people > 0) return said('serving', t('modelSharing.servingMany', { count: people }), String(people))
  if (sharing.models === 0) return said('noModels', t('modelSharing.noModels'))
  if (sharing.people.count === 0) return said('noPeople', t('modelSharing.noPeople'))
  return said('idle', t('modelSharing.idle'))
}

/** What the top bar's button shows; null while there is none. */
export type SharingButtonLook = { text: string; badge: number; busy: boolean }

export function sharingButtonLook(
  state: ModelSharingState | null,
  screenShown: boolean,
  t: TranslateFn,
  locale: string,
): SharingButtonLook | null {
  if (!state || (!state.on && !screenShown)) return null
  if (!state.on) return { text: t('topbar.modelSharing.off'), badge: 0, busy: false }
  const badge = state.sharing?.attention.length ?? 0
  return {
    text: badge > 1 ? t('topbar.modelSharing.attention', { count: badge }) : sharingStatus(state, t, locale).text,
    badge,
    busy: (state.sharing?.using.people ?? 0) > 0,
  }
}
