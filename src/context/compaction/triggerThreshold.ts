// Auto-compact threshold math, split out of autoCompact.ts so the composer's
// context popover ("180k until auto-compact") can import it without pulling
// the compaction runtime into the UI bundle. Pure: depends only on the model
// catalog lookups in utils/context.
import {
  contextWindowOf,
  outputBudgetOf,
} from '../../engine/contextWindow.js'

// Reserve for the compact summary's own output.
export const SUMMARY_OUTPUT_RESERVE = 20_000

// Headroom kept below the effective window so the post-compact turn (boundary
// + summary + the model's reply) doesn't immediately re-overflow. The
// small-window 80% floor below keeps local models from compacting on every
// turn.
export const FOLD_HEADROOM_TOKENS = 13_000

// Context window minus the reserved summary output. `getMaxOutputTokensForModel` returns
// undefined for uncatalogued models, so reserve the full cap in that case.
export function usableWindowTokens(
  model: string | undefined,
  providerId?: string,
): number {
  const reserved = Math.min(
    outputBudgetOf(model, providerId) ?? SUMMARY_OUTPUT_RESERVE,
    SUMMARY_OUTPUT_RESERVE,
  )
  return contextWindowOf(model, providerId) - reserved
}

// The highest point compaction can fire at: effective window − buffer, floored
// at 80% of the effective window.
export function foldCeilingTokens(
  model: string | undefined,
  providerId?: string,
): number {
  const effectiveContextWindow = usableWindowTokens(model, providerId)
  return Math.max(
    effectiveContextWindow - FOLD_HEADROOM_TOKENS,
    Math.floor(effectiveContextWindow * 0.8),
  )
}

// A model whose context window is above this compacts by default at
// LARGE_WINDOW_DEFAULT_TRIGGER instead of near its full window.
export const LARGE_WINDOW_MIN_TOKENS = 500_000
export const LARGE_WINDOW_DEFAULT_TRIGGER = 400_000

// Token count at which autocompact fires: effective window − buffer, floored at
// 80% of the effective window (small windows would otherwise go negative and
// compact every turn); a window above LARGE_WINDOW_MIN_TOKENS defaults to
// LARGE_WINDOW_DEFAULT_TRIGGER. `windowTokens`, the user's auto-compact
// window, replaces that default, capped only by the model's own threshold.
export function foldTriggerTokens(
  model: string | undefined,
  providerId?: string,
  windowTokens?: number,
): number {
  const modelThreshold = foldCeilingTokens(model, providerId)
  if (windowTokens !== undefined) return Math.min(windowTokens, modelThreshold)
  return contextWindowOf(model, providerId) > LARGE_WINDOW_MIN_TOKENS
    ? Math.min(LARGE_WINDOW_DEFAULT_TRIGGER, modelThreshold)
    : modelThreshold
}
