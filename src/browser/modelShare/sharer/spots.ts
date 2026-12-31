/**
 * Contract: who may use the shared models at the same time (F-47), as pure
 * functions over a table that lives in memory only. A spot belongs to a
 * person, not to a connection. It is theirs while a reply is in progress and
 * until `holdMs` after the last one ended; after that it is theirs until
 * someone else needs it. Times are milliseconds.
 */

export type Spot = {
  identity: string
  /** The replies in progress, by the caller's own ids. */
  replies: readonly string[]
  /** When the last reply ended; means nothing while one is in progress. */
  idleSince: number
}
export type SpotTable = readonly Spot[]
export type SpotRules = { count: number; holdMs: number; now: number }

const isHeld = (spot: Spot, { holdMs, now }: SpotRules): boolean =>
  spot.replies.length > 0 || now - spot.idleSince < holdMs

/** The one idle longest among those past their hold time, or null. */
function yieldable(table: SpotTable, rules: SpotRules): Spot | null {
  let found: Spot | null = null
  for (const spot of table) {
    if (!isHeld(spot, rules) && (found === null || spot.idleSince < found.idleSince)) found = spot
  }
  return found
}

/** After the count was lowered: spots past their hold time go until the rest fit. */
export function fitSpots(table: SpotTable, rules: SpotRules): SpotTable {
  let fitted = table
  while (fitted.length > rules.count) {
    const gone = yieldable(fitted, rules)
    if (!gone) break
    fitted = fitted.filter(spot => spot !== gone)
  }
  return fitted
}

/** A spot for one more reply of `identity`, or null when everyone is busy. Refusing changes nothing for others. */
export function takeSpot(table: SpotTable, rules: SpotRules, identity: string, reply: string): SpotTable | null {
  if (table.some(spot => spot.identity === identity)) {
    return table.map(spot =>
      spot.identity === identity && !spot.replies.includes(reply) ? { ...spot, replies: [...spot.replies, reply] } : spot)
  }
  let others = fitSpots(table, rules)
  if (others.length > rules.count) return null
  if (others.length === rules.count) {
    const gone = yieldable(others, rules)
    if (!gone) return null
    others = others.filter(spot => spot !== gone)
  }
  return [...others, { identity, replies: [reply], idleSince: rules.now }]
}

/** A reply ended. One whose spot was released meanwhile changes nothing. */
export function endReply(table: SpotTable, now: number, identity: string, reply: string): SpotTable {
  return table.map(spot =>
    spot.identity === identity && spot.replies.includes(reply)
      ? { ...spot, replies: spot.replies.filter(id => id !== reply), idleSince: now }
      : spot)
}

/** `nameOf`: who each spot belongs to by now. Two that turn out to be one person's become one. */
export function mergeSpots(table: SpotTable, nameOf: (identity: string) => string): SpotTable {
  if (table.every(({ identity }) => nameOf(identity) === identity)) return table
  const merged = new Map<string, Spot>()
  for (const spot of table) {
    const identity = nameOf(spot.identity)
    const same = merged.get(identity)
    merged.set(identity, {
      identity,
      replies: [...same?.replies ?? [], ...spot.replies],
      idleSince: Math.max(same?.idleSince ?? -Infinity, spot.idleSince),
    })
  }
  return [...merged.values()]
}

/** Gives up at once the spots of everyone `keeps` refuses. */
export function releaseSpots(table: SpotTable, keeps: (identity: string) => boolean): SpotTable {
  return table.every(spot => keeps(spot.identity)) ? table : table.filter(spot => keeps(spot.identity))
}
