/** The rail's Memory dialog model (F-9). Pure. */

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600_000],
  ['month', 30 * 24 * 3600_000],
  ['week', 7 * 24 * 3600_000],
  ['day', 24 * 3600_000],
  ['hour', 3600_000],
  ['minute', 60_000],
]

/** How long ago `thenMs` was, in the locale's words (`4 days ago`, `4天前`). */
export function relativeAge(thenMs: number, nowMs: number, locale: string): string {
  const elapsed = Math.max(0, nowMs - thenMs)
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  for (const [unit, size] of UNITS) {
    if (elapsed >= size) return format.format(-Math.floor(elapsed / size), unit)
  }
  return format.format(0, 'minute')
}
