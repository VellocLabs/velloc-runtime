/**
 * The composer context popover's breakdown model (F-3): how the window's
 * categories map to the bar and the rows. Pure.
 */
import type { ContextPanelCategory, ContextPanelFigures } from '../../../engine/contextPanel'

/** The bar's swatches: `c1` is Messages, `c2`–`c4` the three largest other categories, the rest grey. */
export type ContextSwatch = 'c1' | 'c2' | 'c3' | 'c4' | 'other' | 'free'

export type ContextRowView = {
  key: ContextPanelCategory | 'free'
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
  const reserve: ContextRowView[] = [
    { key: 'free', swatch: 'free', tokens: figures.freeTokens, percent: percentOf(figures.freeTokens) },
  ]
  return { used, reserve }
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
