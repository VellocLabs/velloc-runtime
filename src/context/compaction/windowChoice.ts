// The auto-compact window choices the composer context popover offers
// (pure, UI-safe): `auto` (the model's own threshold) and fixed windows.
import { contextWindowOf } from '../../engine/contextWindow.js'
import {
  MAX_AUTO_COMPACT_WINDOW,
  MIN_AUTO_COMPACT_WINDOW,
} from '../../settings/modelSettings.js'
import { foldTriggerTokens } from './triggerThreshold.js'

export type WindowChoice = number | 'auto'

/** The window the picker recommends when the model holds it. */
const RECOMMENDED_WINDOW = 400_000

/** Fixed windows the picker offers, widest first. */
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

/** The window the picker marks as recommended and checks while no window is
 *  saved: 400K when the model holds it, else the widest it holds. */
export function recommendedWindow(model: string | undefined, providerId?: string): number | undefined {
  const options = fixedWindowOptions(model, providerId)
  return options.includes(RECOMMENDED_WINDOW) ? RECOMMENDED_WINDOW : options[0]
}

/** The choice the picker names and checks. With no saved window (`auto`) it
 *  is the recommended window when that compacts at the model's own threshold,
 *  else `auto`. */
export function shownChoice(
  value: WindowChoice,
  model: string | undefined,
  providerId?: string,
): WindowChoice {
  if (value !== 'auto') return value
  const recommended = recommendedWindow(model, providerId)
  return recommended !== undefined
    && thresholdForChoice(recommended, model, providerId) === thresholdForChoice('auto', model, providerId)
    ? recommended
    : 'auto'
}
