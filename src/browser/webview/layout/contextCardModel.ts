/**
 * The rail's Context card model (F-9): the auto-compact threshold choices and
 * how the window's categories map to the bar and the rows. Pure.
 */
import { MAX_AUTO_COMPACT_WINDOW, MIN_AUTO_COMPACT_WINDOW } from '../../../settings/modelSettings'
import type { ContextPanelCategory, ContextPanelFigures } from '../../../engine/contextPanel'
import {
  LARGE_WINDOW_DEFAULT_TRIGGER,
  LARGE_WINDOW_MIN_TOKENS,
} from '../../../context/compaction/triggerThreshold'

/** Fixed thresholds offered under "Auto", widest first. */
const FIXED_THRESHOLDS = [1_000_000, 500_000, 400_000, 300_000, 200_000, 100_000] as const

/** The figure "Auto" names: the 400K default on a window above 500K,
 *  else the model's window. */
export function autoThresholdFigure(modelWindow: number): number {
  return modelWindow > LARGE_WINDOW_MIN_TOKENS ? LARGE_WINDOW_DEFAULT_TRIGGER : modelWindow
}

/** The fixed thresholds a model with `modelWindow` tokens can use. */
export function contextThresholdOptions(modelWindow: number): number[] {
  const widest = Math.min(modelWindow, MAX_AUTO_COMPACT_WINDOW)
  return FIXED_THRESHOLDS.filter(value => value <= widest && value >= MIN_AUTO_COMPACT_WINDOW)
}

/** The bar's swatches: `c1` is Messages, `c2`–`c4` the three largest other categories, the rest grey. */
export type ContextSwatch = 'c1' | 'c2' | 'c3' | 'c4' | 'other' | 'buffer' | 'free'

export type ContextRowView = {
  key: ContextPanelCategory | 'buffer' | 'free'
  swatch: ContextSwatch
  tokens: number
  /** 0–100 of the window. */
  percent: number
}

const RANKED: ContextSwatch[] = ['c2', 'c3', 'c4']

export function contextRowViews(figures: ContextPanelFigures): { used: ContextRowView[]; reserve: ContextRowView[] } {
  const window = figures.windowTokens
  const percentOf = (tokens: number) => (window > 0 ? (tokens / window) * 100 : 0)
  let rank = 0
  const used = figures.rows.map(row => ({
    key: row.category,
    swatch: row.category === 'messages' ? 'c1' : (RANKED[rank++] ?? 'other'),
    tokens: row.tokens,
    percent: percentOf(row.tokens),
  }))
  const reserve: ContextRowView[] = []
  if (figures.bufferTokens > 0) {
    reserve.push({ key: 'buffer', swatch: 'buffer', tokens: figures.bufferTokens, percent: percentOf(figures.bufferTokens) })
  }
  reserve.push({ key: 'free', swatch: 'free', tokens: figures.freeTokens, percent: percentOf(figures.freeTokens) })
  return { used, reserve }
}

export type ContextFill = 'normal' | 'high' | 'critical'

/** The summary bar's level, judged on the whole percent the label shows: high from 60, critical from 80. */
export function contextFill(percent: number): ContextFill {
  const shown = Math.round(percent)
  if (shown >= 80) return 'critical'
  return shown >= 60 ? 'high' : 'normal'
}

/** One decimal, `<0.1%` kept from reading as zero. */
export function formatPercent(percent: number): string {
  if (percent > 0 && percent < 0.1) return '<0.1%'
  return `${percent.toFixed(1)}%`
}

/** A token count in the locale's compact form (`22K`, `2.2万`). */
export function formatTokens(tokens: number, locale: string): string {
  return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(tokens)
}
