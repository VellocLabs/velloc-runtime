/**
 * Contract: the recent model requests both sides keep, so that the next one
 * can be sent as a change of one of them (F-47). Few, limited in size, and
 * gone after a while. Of one person's, which one goes first depends only on
 * the order they were kept in, so that both sides, which keep the same ones,
 * drop the same ones. When all together are too many, the person with the most
 * bytes gives way, so that nobody loses theirs to somebody who keeps more.
 *
 * Security: in memory only. A request is found only under the person it was
 * kept for.
 */
export type RequestBase = {
  /** `requestHash` of the whole request. */
  hash: string
  /** The UTF-8 of its JSON. Parsed, it could take many times the memory that the limits count. */
  encoded: Uint8Array
}

export type RequestBasesLimits = { perPerson: number; personBytes: number; totalBytes: number; idleMs: number }

export const REQUEST_BASES_LIMITS: RequestBasesLimits = {
  perPerson: 8,
  personBytes: 32 * 1024 * 1024,
  totalBytes: 64 * 1024 * 1024,
  idleMs: 10 * 60_000,
}

export type RequestBases = {
  of(person: string): RequestBase[]
  find(person: string, hash: string): RequestBase | undefined
  keep(person: string, base: RequestBase): void
  drop(person: string, hash: string): void
  /** Drops what is kept for everyone `stays` does not name. */
  retain(stays: (person: string) => boolean): void
  clear(): void
}

export function createRequestBases(limits: RequestBasesLimits = REQUEST_BASES_LIMITS): RequestBases {
  type Kept = { person: string; base: RequestBase; timer: ReturnType<typeof setTimeout> }
  /** The one kept last comes last. */
  let kept: Kept[] = []

  const remove = (gone: (one: Kept) => boolean): void => {
    kept = kept.filter(one => {
      if (!gone(one)) return true
      clearTimeout(one.timer)
      return false
    })
  }
  const is = (person: string, hash: string) => (one: Kept): boolean => one.person === person && one.base.hash === hash
  const bytesOf = (some: Kept[]): number => some.reduce((sum, { base }) => sum + base.encoded.byteLength, 0)

  const largest = (): string => {
    const bytes = new Map<string, number>()
    for (const { person, base } of kept) bytes.set(person, (bytes.get(person) ?? 0) + base.encoded.byteLength)
    return Array.from(bytes).reduce((most, one) => (one[1] > most[1] ? one : most))[0]
  }

  const keep = (person: string, base: RequestBase): void => {
    remove(is(person, base.hash))
    const own = (): Kept[] => kept.filter(one => one.person === person)
    const entry: Kept = { person, base, timer: setTimeout(() => remove(one => one === entry), limits.idleMs) }
    kept.push(entry)
    while (own().length > limits.perPerson || bytesOf(own()) > limits.personBytes) {
      const [oldest] = own()
      remove(one => one === oldest)
    }
    while (bytesOf(kept) > limits.totalBytes) {
      const most = largest()
      const oldest = kept.find(one => one.person === most)
      remove(one => one === oldest)
    }
  }

  return {
    of: person => kept.filter(one => one.person === person).map(({ base }) => base),
    find: (person, hash) => kept.find(is(person, hash))?.base,
    keep,
    drop: (person, hash) => remove(is(person, hash)),
    retain: stays => remove(one => !stays(one.person)),
    clear: () => remove(() => true),
  }
}
