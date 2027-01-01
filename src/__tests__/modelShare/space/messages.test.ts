/** What members say to each other, as it is on the way. */
import { describe, expect, it } from 'vitest'

import { base64UrlEncode } from '../../../browser/modelShare/base64url'
import { packMessage, readBatch, type SpaceMessage } from '../../../browser/modelShare/space/messages'
import { seeded } from './net'

const text = (length: number, fill: number): string => base64UrlEncode(new Uint8Array(length).fill(fill))
const space = text(16, 1)
const [a, c] = [text(32, 2), text(32, 3)]
const via = { t: 'via', space, from: a, to: c, id: text(8, 4), isOpening: true, data: new Uint8Array([1, 2]), isMore: true, end: null } as const
const messages: SpaceMessage[] = [
  { t: 'have', space, streams: [{ by: a, peer: null, n: 7 }] },
  { t: 'prune', space },
  { t: 'graft', space },
  { t: 'peers', space, n: 5, peers: [{ member: a, isDirect: true }, { member: c, isDirect: false }] },
  { t: 'peers', space, n: 5, peers: [] },
  via,
  { ...via, isOpening: false, data: new Uint8Array(0), isMore: false, end: 1006 },
]

describe('a message of a space', () => {
  it('is read as it was written', () => {
    expect(readBatch(JSON.parse(JSON.stringify(messages.map(packMessage))))).toEqual(messages)
  })

  it('is as versions after this read it', () => {
    expect(packMessage(via)).toEqual({ t: 'via', space, from: a, to: c, id: 'BAQEBAQEBAQ', data: 'AQI', open: 1, more: 1 })
    expect(packMessage(messages[6]!)).toEqual({ t: 'via', space, from: a, to: c, id: 'BAQEBAQEBAQ', end: 1006 })
    expect(packMessage(messages[3]!)).toEqual({ t: 'peers', space, n: 5, peers: [[a, 1], [c, 0]] })
    expect(packMessage(messages[1]!)).toEqual({ t: 'prune', space })
  })

  it.each([
    ['somebody who is none', { from: 'x' }],
    ['a number of a connection that is none', { id: text(9, 4) }],
    ['more in one part than goes into one', { data: 'A'.repeat(45 * 1024) }],
    ['data that is no text', { data: 5 }],
    ['data that is not written so', { data: '%%' }],
    ['a code that closes nothing', { end: 7 }],
  ] as [string, object][])('is not read with %s', (_, patch) => {
    expect(readBatch([{ ...packMessage(via), ...patch }])).toBeNull()
  })

  it('names no more members than there can be', () => {
    const named = (count: number): unknown => ({ t: 'peers', space, n: 5, peers: Array.from({ length: count }, () => [a, 1]) })
    expect(readBatch([named(64)])).toHaveLength(1)
    expect(readBatch([named(65)])).toBeNull()
  })

  it('is read or refused, and never breaks anything, whatever was made of it', () => {
    const random = seeded(7)
    const odd: unknown[] = [null, -1, 2 ** 40, '', 'x', [], {}, [[]], [null], true, text(32, 9)]
    for (let round = 0; round < 5_000; round += 1) {
      const packed = JSON.parse(JSON.stringify(packMessage(messages[Math.floor(random() * messages.length)]!))) as Record<string, unknown>
      const keys = Object.keys(packed)
      for (let change = 0; change < 1 + random() * 2; change += 1) packed[keys[Math.floor(random() * keys.length)]!] = odd[Math.floor(random() * odd.length)]
      const read = readBatch([packed])
      expect(read === null || Array.isArray(read)).toBe(true)
    }
  })
})
