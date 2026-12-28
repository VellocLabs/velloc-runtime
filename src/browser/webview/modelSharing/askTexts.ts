/** Contract: what a sharer can ask each person for, in words (F-47). */
import type { ShareAsk } from '../../modelShare/invite/inviteBody'
import type { MessageKey } from '../i18n/messages/en'
import type { TranslateFn } from '../i18n/translate'
import { listed } from './sharingFormat'

export const ASK_TEXTS: Record<ShareAsk, { name: MessageKey; hint: MessageKey }> = {
  system: { name: 'modelSharing.asks.system', hint: 'modelSharing.asks.systemHint' },
  device: { name: 'modelSharing.asks.device', hint: 'modelSharing.asks.deviceHint' },
  country: { name: 'modelSharing.asks.country', hint: 'modelSharing.asks.countryHint' },
  ip: { name: 'modelSharing.asks.ip', hint: 'modelSharing.asks.ipHint' },
}

export const askNames = (asks: readonly ShareAsk[], t: TranslateFn, locale: string): string =>
  listed(asks.map(ask => t(ASK_TEXTS[ask].name)), locale)
