/**
 * How old a message is, as a bucket the view words from its catalog: under a
 * minute, whole minutes under an hour, whole hours within the same calendar
 * day, yesterday, the day before, then calendar days.
 *
 * Days follow the local calendar. A timestamp ahead of the clock (skew between
 * devices) reads as "now".
 */
export type MessageAge =
  | { kind: 'now' }
  | { kind: 'minutes'; n: number }
  | { kind: 'hours'; n: number }
  | { kind: 'yesterday' }
  | { kind: 'dayBeforeYesterday' }
  | { kind: 'days'; n: number }

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** Number of the local calendar day `at` falls on. */
function calendarDay(at: Date): number {
  return Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) / (24 * HOUR)
}

/** The date and minute a message was sent, worded for `locale`. */
export function messageTimeText(at: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(at)
}

export function messageAge(at: Date, now: Date = new Date()): MessageAge {
  const elapsed = now.getTime() - at.getTime()
  if (elapsed < MINUTE) return { kind: 'now' }
  if (elapsed < HOUR) return { kind: 'minutes', n: Math.floor(elapsed / MINUTE) }
  const days = calendarDay(now) - calendarDay(at)
  if (days === 0) return { kind: 'hours', n: Math.floor(elapsed / HOUR) }
  if (days === 1) return { kind: 'yesterday' }
  if (days === 2) return { kind: 'dayBeforeYesterday' }
  return { kind: 'days', n: days }
}
