/**
 * Contract: pairs the items of two lists, given as JSON text, in order (F-47).
 * Equal items are paired with each other even when others were added, removed
 * or changed before them; a changed item is paired with the one it most looks
 * like. A stretch with too many changed items to compare stays unpaired, and
 * so does every one after `budget` is used up.
 */

/** Pairs compared one by one in a stretch, at most. */
const COMPARED_MAX = 40_000
/** Pairs compared one by one in a whole request, at most. */
const COMPARED_TOTAL = 200_000
export type CompareBudget = { left: number }
export const compareBudget = (): CompareBudget => ({ left: COMPARED_TOTAL })
/** Characters looked at from each end to see how alike two items are. */
const LOOK_MAX = 512
/** Below this, two items share no more than their JSON frame. */
const ALIKE_MIN = 16

type Pair = readonly [number, number]
type Ends = [number, number]

/** How many characters two strings share at the start and, after those, at the end. */
export function sharedEnds(a: string, b: string, most = Infinity): Ends {
  const shorter = Math.min(a.length, b.length)
  let start = 0
  while (start < Math.min(shorter, most) && a.charCodeAt(start) === b.charCodeAt(start)) start += 1
  let end = 0
  const left = Math.min(shorter - start, most)
  while (end < left && a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end)) end += 1
  return [start, end]
}

/** The longest run of `pairs` whose second numbers rise; the first ones already do. */
function rising(pairs: Pair[]): Pair[] {
  const tails: number[] = []
  const previous: number[] = []
  pairs.forEach(([, to], index) => {
    let [low, high] = [0, tails.length]
    while (low < high) {
      const middle = (low + high) >> 1
      if (pairs[tails[middle]!]![1] < to) low = middle + 1
      else high = middle
    }
    previous[index] = low > 0 ? tails[low - 1]! : -1
    tails[low] = index
  })
  const run: Pair[] = []
  for (let index = tails.at(-1) ?? -1; index >= 0; index = previous[index]!) run.push(pairs[index]!)
  return run.reverse()
}

export function alignItems(a: readonly string[], b: readonly string[], budget = compareBudget()): Pair[] {
  const pairs: Pair[] = []

  /** Items that occur once on each side. */
  const landmarks = (fromA: number, toA: number, fromB: number, toB: number): Pair[] => {
    const places = (items: readonly string[], from: number, to: number): Map<string, number> => {
      const found = new Map<string, number>()
      for (let i = from; i < to; i += 1) found.set(items[i]!, found.has(items[i]!) ? -1 : i)
      return found
    }
    const inB = places(b, fromB, toB)
    const both: Pair[] = []
    for (const [item, i] of places(a, fromA, toA)) {
      const j = inB.get(item) ?? -1
      if (i >= 0 && j >= 0) both.push([i, j])
    }
    return rising(both)
  }

  /** The best pairing in order: equal items count most, alike ones by what they share. */
  const compare = (fromA: number, toA: number, fromB: number, toB: number): void => {
    const [rows, columns] = [toA - fromA, toB - fromB]
    if (rows * columns > Math.min(COMPARED_MAX, budget.left)) return
    budget.left -= rows * columns
    const width = columns + 1
    const best = new Float64Array((rows + 1) * width)
    const worth = new Float64Array(rows * columns)
    for (let i = rows - 1; i >= 0; i -= 1) {
      for (let j = columns - 1; j >= 0; j -= 1) {
        const [one, other] = [a[fromA + i]!, b[fromB + j]!]
        const [start, end] = one === other ? [2 * LOOK_MAX, one.length] : sharedEnds(one, other, LOOK_MAX)
        const value = start + end > ALIKE_MIN ? start + end : 0
        worth[i * columns + j] = value
        best[i * width + j] = Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!, value && value + best[(i + 1) * width + j + 1]!)
      }
    }
    for (let i = 0, j = 0; i < rows && j < columns; ) {
      const value = worth[i * columns + j]!
      const here = best[i * width + j]!
      if (value > 0 && here === value + best[(i + 1) * width + j + 1]!) pairs.push([fromA + i++, fromB + j++])
      else if (here === best[(i + 1) * width + j]!) i += 1
      else j += 1
    }
  }

  const align = (fromA: number, toA: number, fromB: number, toB: number): void => {
    while (fromA < toA && fromB < toB && a[fromA] === b[fromB]) pairs.push([fromA++, fromB++])
    let same = 0
    while (fromA < toA - same && fromB < toB - same && a[toA - 1 - same] === b[toB - 1 - same]) same += 1
    const [endA, endB] = [toA - same, toB - same]
    if (fromA < endA && fromB < endB) {
      const marks = landmarks(fromA, endA, fromB, endB)
      if (marks.length === 0) compare(fromA, endA, fromB, endB)
      else {
        for (const [i, j] of marks) {
          align(fromA, i, fromB, j)
          pairs.push([i, j])
          fromA = i + 1
          fromB = j + 1
        }
        align(fromA, endA, fromB, endB)
      }
    }
    for (let i = 0; i < same; i += 1) pairs.push([endA + i, endB + i])
  }
  align(0, a.length, 0, b.length)
  return pairs
}
