/** Contract: amounts, dates and times of the sharing screens in the window's language (F-47). Times are unix seconds. */
import { DAILY_ALLOWANCE_MAX } from '../../modelShare/sharer/limits'
import { DEFAULT_PRICE, samePrice, type EffectivePrice, type ModelPrice } from '../../modelShare/bill/price'
import type { SharedUsageRow } from '../../modelShare/sharer/usageRows'
import type { TranslateFn } from '../i18n/translate'

/** Allowances and limits are hundredths of a US cent. */
export const UNITS_PER_DOLLAR = 10_000

const dollars = (value: number, locale: string, maximumFractionDigits = 2, minimumFractionDigits = 2): string =>
  new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits, maximumFractionDigits }).format(value)

export const money = (units: number, locale: string): string => dollars(units / UNITS_PER_DOLLAR, locale)

/** To the hundredth of a cent, for what a few requests came to. */
export const exactMoney = (units: number, locale: string): string => dollars(units / UNITS_PER_DOLLAR, locale, 4)

/** The same, with all four decimals, so that a column of them lines up. */
export const columnMoney = (units: number, locale: string): string => dollars(units / UNITS_PER_DOLLAR, locale, 4, 4)

/** Without cents where there are none. */
export const roundMoney = (units: number, locale: string): string =>
  new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', trailingZeroDisplay: 'stripIfInteger' })
    .format(units / UNITS_PER_DOLLAR)

/** An amount as a field holds it. */
export const typedAmount = (units: number): string => (units / UNITS_PER_DOLLAR).toFixed(2)

/**
 * The hundredths of a cent of an amount typed in dollars, or null when it is not above 0. A point or comma is taken
 * only before one or two decimals: "1,000" is a thousand to some and one to others.
 */
export function unitsOf(typed: string): number | null {
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(typed.trim())) return null
  const units = Math.round(Number(typed.trim().replace(',', '.')) * UNITS_PER_DOLLAR)
  return units > 0 && units <= DAILY_ALLOWANCE_MAX ? units : null
}

/** A price is US dollars per million tokens, often a fraction of a cent. */
export const pricePer = (value: number, locale: string): string => dollars(value, locale, 4)

const amounts = ({ input, output }: EffectivePrice, locale: string) => ({ input: pricePer(input, locale), output: pricePer(output, locale) })

/** What a model is counted at. The unit is said once for the whole list. */
export const priceLine = (price: ModelPrice, locale: string, t: TranslateFn): string => t('modelSharing.models.price', amounts(price, locale))

/** The price a line of usage was counted at, with those of the cache where it was used. */
export const countedAt = ({ rate, tokens }: Pick<SharedUsageRow, 'rate' | 'tokens'>, locale: string, t: TranslateFn): string | null =>
  rate && [
    t('modelSharing.models.price', amounts(rate, locale)),
    ...(tokens.cacheRead > 0 ? [t('modelSharing.usage.priceCacheRead', { price: pricePer(rate.cacheRead, locale) })] : []),
    ...(tokens.cacheWrite > 0 ? [t('modelSharing.usage.priceCacheWrite', { price: pricePer(rate.cacheWrite, locale) })] : []),
  ].join(' · ')

/** What else there is to say about it: that it is the lowest, and each length from which it is something else. */
export const priceNotes = (price: ModelPrice, locale: string, t: TranslateFn): string[] => [
  ...(samePrice(price, DEFAULT_PRICE) ? [t('modelSharing.models.priceLowest')] : []),
  ...(price.longer ?? []).map(({ above, ...rate }) =>
    t('modelSharing.models.priceLonger', { tokens: compact(above, locale), ...amounts(rate, locale) })),
]

export const clock = (at: number, locale: string): string =>
  new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(at * 1000)

export function day(at: number, now: number, locale: string): string {
  const date = new Date(at * 1000)
  const sameYear = date.getFullYear() === new Date(now * 1000).getFullYear()
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }).format(date)
}

/** The date, and the time to the minute in 24 hours, as in a table. */
export function dayAndClock(at: number, now: number, locale: string): string {
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at * 1000)
  return `${day(at, now, locale)} ${time}`
}

/** "2 hours ago"; the date once it is more than a week. */
export function ago(at: number, now: number, locale: string): string {
  const seconds = Math.max(0, now - at)
  if (seconds > 7 * 86_400) return day(at, now, locale)
  const words = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  if (seconds < 60) return words.format(0, 'second')
  if (seconds < 3_600) return words.format(-Math.floor(seconds / 60), 'minute')
  if (seconds < 86_400) return words.format(-Math.floor(seconds / 3_600), 'hour')
  return words.format(-Math.floor(seconds / 86_400), 'day')
}

/** A country or region by its two-letter code; the code itself when it has no name here. */
export function regionName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames(locale, { type: 'region' }).of(code) ?? code
  } catch {
    return code
  }
}

/** Names one after the other; no word for "and", so a count can follow. */
export const listed = (names: readonly string[], t: TranslateFn): string => names.join(t('modelSharing.listSeparator'))

export const compact = (value: number, locale: string): string =>
  new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value)
