import { describe, expect, it } from 'vitest'

import {
  endReply,
  fitSpots,
  mergeSpots,
  releaseSpots,
  takeSpot,
  type SpotRules,
  type SpotTable,
} from '../../../browser/modelShare/sharer/spots'

const HOLD = 1000
const rules = (now: number, count = 2): SpotRules => ({ now, count, holdMs: HOLD })
const names = (table: SpotTable | null): string[] | null => table && table.map(spot => spot.identity)

/** `who` took a spot and finished its reply at `idleSince`. */
const idle = (who: string, idleSince: number) => ({ identity: who, replies: [], idleSince })
const busy = (who: string, ...replies: string[]) => ({ identity: who, replies, idleSince: 0 })

describe('taking a spot', () => {
  it('takes a free one, and the same one again for a second reply', () => {
    const first = takeSpot([], rules(0), 'a', 'r1')!
    const second = takeSpot(first, rules(0), 'a', 'r2')!
    expect(second).toEqual([{ identity: 'a', replies: ['r1', 'r2'], idleSince: 0 }])
  })

  it('is refused while everyone replies or is within the hold time', () => {
    expect(takeSpot([busy('a', 'r'), idle('b', 100)], rules(100 + HOLD - 1), 'c', 'r')).toBeNull()
  })

  it('takes the one idle longest past the hold time', () => {
    const table = [idle('a', 200), idle('b', 100)]
    expect(names(takeSpot(table, rules(200 + HOLD), 'c', 'r'))).toEqual(['a', 'c'])
  })

  it('never takes from someone whose reply is in progress, however long', () => {
    expect(takeSpot([busy('a', 'r'), busy('b', 'r')], rules(1_000_000), 'c', 'r')).toBeNull()
  })

  it('leaves an idle spot with its owner while nobody asks', () => {
    const table = [idle('a', 0), idle('b', 0)]
    expect(names(takeSpot(table, rules(50 * HOLD), 'a', 'r'))).toEqual(['a', 'b'])
  })
})

describe('after the count was lowered', () => {
  it('drops spots past their hold time, longest idle first, until the rest fit', () => {
    const table = [idle('a', 300), idle('b', 100), idle('c', 200)]
    expect(names(fitSpots(table, rules(300 + HOLD, 1)))).toEqual(['a'])
    expect(names(fitSpots(table, rules(200 + HOLD, 1)))).toEqual(['a'])
    expect(names(fitSpots(table, rules(HOLD, 1)))).toEqual(['a', 'b', 'c'])
  })

  it('refuses newcomers until the holders fit, and still serves the holders', () => {
    const table = [busy('a', 'r'), busy('b', 'r')]
    expect(takeSpot(table, rules(0, 1), 'c', 'r')).toBeNull()
    expect(names(takeSpot(table, rules(0, 1), 'b', 'r2'))).toEqual(['a', 'b'])
  })
})

describe('two that turn out to be one person', () => {
  const table: SpotTable = [busy('a', 'r1'), idle('b', 700), idle('c', 300)]

  it('have one spot with the replies of both, which leaves one free', () => {
    const merged = mergeSpots(table, name => (name === 'a' ? 'b' : name))
    expect(merged).toEqual([{ identity: 'b', replies: ['r1'], idleSince: 700 }, idle('c', 300)])
    expect(names(takeSpot(merged, rules(400, 3), 'd', 'r2'))).toEqual(['b', 'c', 'd'])
    expect(endReply(merged, 900, 'b', 'r1')[0]).toEqual(idle('b', 900))
  })

  it('leave the table as it is while nobody is somebody else', () => {
    expect(mergeSpots(table, name => name)).toBe(table)
  })
})

describe('giving a spot up', () => {
  it('starts the hold time when the last reply ends', () => {
    const table = endReply(endReply([busy('a', 'r1', 'r2')], 10, 'a', 'r1'), 20, 'a', 'r2')
    expect(table).toEqual([idle('a', 20)])
    expect(takeSpot(table, rules(20 + HOLD - 1, 1), 'b', 'r')).toBeNull()
    expect(names(takeSpot(table, rules(20 + HOLD, 1), 'b', 'r'))).toEqual(['b'])
  })

  it('ignores the end of a reply whose spot was released and taken again', () => {
    const released = releaseSpots([busy('a', 'old')], () => false)
    const again = takeSpot(released, rules(5), 'a', 'new')!
    expect(endReply(again, 6, 'a', 'old')).toEqual(again)
  })
})
