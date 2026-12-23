/** Typed letters within this gap extend the type-ahead prefix. */
export const TYPE_AHEAD_RESET_MS = 700

/**
 * The next row from `from` whose name starts with `prefix` (case-insensitive),
 * wrapping around; a null name is a row type-ahead skips. A prefix of one
 * repeated letter cycles past the current row; a longer prefix may stay on it.
 * -1 where no row matches.
 */
export function typeAheadMatch(names: readonly (string | null)[], from: number, prefix: string): number {
  const needle = prefix.toLowerCase()
  const cycling = needle.length > 1 && [...needle].every(ch => ch === needle[0])
  const wanted = cycling ? needle[0]! : needle
  const start = needle.length === 1 || cycling ? from + 1 : from
  for (let step = 0; step < names.length; step++) {
    const i = (((start + step) % names.length) + names.length) % names.length
    const name = names[i]
    if (name != null && name.toLowerCase().startsWith(wanted)) return i
  }
  return -1
}

/**
 * The prefix typed so far: `key` added to the last one when it came within
 * `TYPE_AHEAD_RESET_MS`, else `key` alone.
 */
export function createTypeAheadBuffer(now: () => number = () => Date.now()): (key: string) => string {
  let text = ''
  let at = Number.NEGATIVE_INFINITY
  return key => {
    const time = now()
    text = time - at > TYPE_AHEAD_RESET_MS ? key : text + key
    at = time
    return text
  }
}
