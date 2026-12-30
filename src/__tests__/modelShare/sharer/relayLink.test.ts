import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createRelayLink, type RelayLink } from '../../../browser/modelShare/sharer/relayLink'
import type { SocketSurface } from '../../../browser/runtimeTransport'
import { mint } from './fixtures'

class Dialled {
  readyState = 0
  sent: unknown[] = []
  closedWith: number | null = null
  private listeners: Array<[string, (event: object) => void]> = []
  constructor(readonly url: string) {}
  send(data: unknown) { this.sent.push(data) }
  close(code: number) { this.closedWith = code; this.readyState = 3 }
  addEventListener(type: string, listener: (event: object) => void) { this.listeners.push([type, listener]) }
  removeEventListener(type: string, listener: (event: object) => void) {
    this.listeners = this.listeners.filter(([kind, one]) => kind !== type || one !== listener)
  }
  fire(type: string, event: object = {}) {
    for (const [kind, listener] of [...this.listeners]) if (kind === type) listener(event)
  }
  open() { this.readyState = 1; this.fire('open') }
  say(message: unknown) { this.fire('message', { data: typeof message === 'string' ? message : JSON.stringify(message) }) }
  end(code: number, reason = '') { this.readyState = 3; this.fire('close', { code, reason }) }
}

const TOKEN = mint(32)
const LEG = 'ab'.repeat(16)
let dialled: Dialled[]
let accepted: SocketSurface[]
let link: RelayLink

beforeEach(async () => {
  vi.useFakeTimers()
  dialled = []
  accepted = []
  link = createRelayLink({
    base: 'ws://relay', hostToken: TOKEN, random: () => 0.5,
    createSocket: url => {
      const socket = new Dialled(url)
      dialled.push(socket)
      return socket as unknown as SocketSurface
    },
    acceptLeg: socket => accepted.push(socket),
  })
  link.setKnocks({ admit: ['k1'], paused: [] })
  await link.start()
})
afterEach(() => {
  link.stop()
  vi.useRealTimers()
})
const online = (socket = dialled[0]!): void => {
  socket.open()
  socket.say({ t: 'ready' })
}

describe('the control connection', () => {
  it('proves itself in its first message, never in the address, then names who may knock', () => {
    expect(dialled[0]!.url).toMatch(/^ws:\/\/relay\/r\/[0-9a-f]{64}\/host\/control$/)
    online()
    link.setKnocks({ admit: ['k1', 'k2'], paused: [] })
    expect(dialled[0]!.sent.map(message => JSON.parse(message as string))).toEqual([
      { t: 'auth', token: TOKEN }, { t: 'knocks', set: ['k1'] }, { t: 'knocks', set: ['k1', 'k2'] },
    ])
    expect(dialled[0]!.url).not.toContain(TOKEN)
    expect(link.state).toBe('online')
  })

  it('names who is paused only when someone is, which an older relay does not know', () => {
    online()
    link.setKnocks({ admit: [], paused: ['k1'] })
    link.setKnocks({ admit: ['k1'], paused: [] })
    expect(dialled[0]!.sent.slice(2).map(message => JSON.parse(message as string))).toEqual([
      { t: 'knocks', set: [], paused: ['k1'] }, { t: 'knocks', set: ['k1'] },
    ])
  })

  it('is dialled again, waiting longer each time, and at once named again who may knock', () => {
    online()
    dialled[0]!.end(1006)
    expect(link.state).toBe('unreachable')
    vi.advanceTimersByTime(1000)
    dialled[1]!.end(1006)
    vi.advanceTimersByTime(1000)
    expect(dialled).toHaveLength(2)
    vi.advanceTimersByTime(1000)
    online(dialled[2])
    expect(dialled[2]!.sent.at(-1)).toBe(JSON.stringify({ t: 'knocks', set: ['k1'] }))
  })

  it('notices a connection that died without a word', () => {
    online()
    vi.advanceTimersByTime(45_000)
    dialled[0]!.say('pong')
    vi.advanceTimersByTime(45_000)
    expect(link.state).toBe('online')
    vi.advanceTimersByTime(45_000)
    expect(link.state).toBe('unreachable')
  })

  it('stays down when another copy replaced it', () => {
    online()
    dialled[0]!.end(4409)
    vi.advanceTimersByTime(600_000)
    expect([link.state, dialled.length]).toEqual(['replaced', 1])
  })

  it('gives up after being refused three times in a row', () => {
    for (let i = 0; i < 3; i += 1) {
      dialled[i]!.end(4401)
      vi.advanceTimersByTime(5_000)
    }
    vi.advanceTimersByTime(600_000)
    expect([link.state, dialled.length]).toEqual(['refused', 3])
    // Asked by hand, it is tried once more, and one more refusal is enough.
    link.retry()
    expect([link.state, dialled.length]).toEqual(['connecting', 4])
    dialled[3]!.end(4401)
    vi.advanceTimersByTime(600_000)
    expect([link.state, dialled.length]).toEqual(['refused', 4])
  })

  it('is dialled at once when asked, also after it was given up, and only while there is none', () => {
    online()
    link.retry()
    expect(dialled).toHaveLength(1)
    dialled[0]!.end(1006)
    link.retry()
    expect([link.state, dialled.length]).toEqual(['connecting', 2])
    link.retry()
    vi.advanceTimersByTime(5_000)
    expect(dialled).toHaveLength(2)
    online(dialled[1])
    dialled[1]!.end(4409)
    link.retry()
    online(dialled[2])
    expect(link.state).toBe('online')
    link.stop()
    link.retry()
    expect(dialled).toHaveLength(3)
  })

  it('stays down once stopped', () => {
    online()
    dialled[0]!.end(1006)
    link.stop()
    vi.advanceTimersByTime(600_000)
    expect([link.state, dialled.length]).toEqual(['off', 1])
  })
})

describe('a leg', () => {
  it('is dialled when a consumer knocks and handed over once it is paired', () => {
    online()
    dialled[0]!.say({ t: 'open', leg: LEG, knock: 'k1' })
    const leg = dialled[1]!
    expect(leg.url).toMatch(new RegExp(`/host/leg/${LEG}$`))
    leg.open()
    expect(leg.sent).toEqual([JSON.stringify({ t: 'auth', token: TOKEN })])
    expect(accepted).toEqual([])
    leg.say({ t: 'paired' })
    expect(accepted).toHaveLength(1)
    // Still there when the control connection is not.
    link.stop()
    expect(leg.closedWith).toBeNull()
  })

  it('is given up when it is never paired', () => {
    online()
    dialled[0]!.say({ t: 'open', leg: LEG, knock: 'k1' })
    dialled[1]!.open()
    vi.advanceTimersByTime(15_000)
    expect([dialled[1]!.closedWith, accepted]).toEqual([1000, []])
  })

  it('is not dialled beyond as many as one sharer can have, and again once some ended', () => {
    online()
    const ask = (index: number): void => dialled[0]!.say({ t: 'open', leg: index.toString(16).padStart(32, '0'), knock: 'k1' })
    for (let index = 0; index < 60; index += 1) ask(index)
    expect(dialled).toHaveLength(1 + 50)
    // One that is paired counts too.
    dialled[1]!.open()
    dialled[1]!.say({ t: 'paired' })
    ask(60)
    expect(dialled).toHaveLength(51)
    dialled[2]!.end(1006)
    ask(61)
    expect(dialled).toHaveLength(52)
  })

  it('is not dialled for a name the relay could not have given', () => {
    online()
    for (const leg of ['../control', 'AB'.repeat(16), 5, undefined]) dialled[0]!.say({ t: 'open', leg, knock: 'k1' })
    expect(dialled).toHaveLength(1)
  })
})
