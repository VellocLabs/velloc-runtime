// The auto-compact window choices the composer context popover offers
// (pure, UI-safe): `auto` (the model's own threshold) and fixed windows.
import { contextWindowOf } from '../../engine/contextWindow.js'
import {
  MAX_AUTO_COMPACT_WINDOW,
  MIN_AUTO_COMPACT_WINDOW,
} from '../../settings/modelSettings.js'
import { foldTriggerTokens } from './triggerThreshold.js'

export type WindowChoice = number | 'auto'

/** Fixed windows offered under `auto`, widest first. */
const FIXED_WINDOWS = [1_000_000, 500_000, 400_000, 300_000, 200_000, 100_000] as const

/** The threshold a choice compacts at (`auto` = the model's own). */
export function thresholdForChoice(
  choice: WindowChoice,
  model: string | undefined,
  providerId?: string,
): number {
  return foldTriggerTokens(model, providerId, choice === 'auto' ? undefined : choice)
}

/** The fixed windows the model's context window holds, widest first; empty
 *  when the model is too small to choose one. */
export function fixedWindowOptions(model: string | undefined, providerId?: string): number[] {
  const widest = Math.min(contextWindowOf(model, providerId), MAX_AUTO_COMPACT_WINDOW)
  return FIXED_WINDOWS.filter(value => value <= widest && value >= MIN_AUTO_COMPACT_WINDOW)
}
