/** Contract: the named daily allowances of model sharing (F-47), in hundredths of a US cent. */
import type { ShareTier } from '../../modelShare/wire'
import type { MessageKey } from '../i18n/messages/en'
import { UNITS_PER_DOLLAR } from './sharingFormat'

export const TIER_AMOUNTS = {
  light: 1 * UNITS_PER_DOLLAR,
  regular: 3 * UNITS_PER_DOLLAR,
  generous: 10 * UNITS_PER_DOLLAR,
} as const satisfies Partial<Record<ShareTier, number>>

export const TIER_LABELS: Record<ShareTier, MessageKey> = {
  light: 'modelSharing.allowance.light',
  regular: 'modelSharing.allowance.regular',
  generous: 'modelSharing.allowance.generous',
  custom: 'modelSharing.limits.custom',
}

/** The name an amount goes by, or null for one of the sharer's own. */
export function allowanceNameKey(units: number): MessageKey | null {
  for (const tier of ['light', 'regular', 'generous'] as const) if (TIER_AMOUNTS[tier] === units) return TIER_LABELS[tier]
  return null
}
