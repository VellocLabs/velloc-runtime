/** Spreading by itself, over a clock and ways of its own: whole networks of members, by chance but the same each time. */
import { describe, expect, it } from 'vitest'

import { MISSING_MS, NAMING_MS, NEXT_MS, NO_PLUM, nextPlum, plumStep, type PlumEvent, type PlumState, type PlumView, type Upto } from '../../../browser/modelShare/space/plum'
import { writeSettings } from '../../../browser/modelShare/space/bodies'
import { KINDS } from '../../../browser/modelShare/space/item'
import { SpaceNet, heldBy, seeded, type Member } from './net'

type Said = { t: 'push' | 'answer' | 'name'; streams: readonly Upto[] } | { t: 'prune' } | { t: 'graft'; streams: readonly Upto[] }
type Node = { id: string; state: PlumState; has: Map<string, number>; looksAt: number | null }

/** Members with ways between them that take `delay` each time. */
class PlumNet {
  now = 0
  pushes = 0
  named = 0
  readonly nodes = new Map<string, Node>()
  private readonly ways = new Set<string>()
  private events: { at: number; order: number; run(): void }[] = []
  private order = 0
  /** Whether what is said gets lost. */
  loses: (said: Said) => boolean = () => false

  constructor(size: number, private readonly delay: () => number) {
    for (let index = 0; index < size; index += 1) this.nodes.set(`n${index}`, { id: `n${index}`, state: NO_PLUM, has: new Map(), looksAt: null })
  }

  private readonly way = (a: string, b: string): string => [a, b].sort().join()
  private later(ms: number, run: () => void): void {
    this.events.push({ at: this.now + ms, order: (this.order += 1), run })
  }
  private view({ has }: Node): PlumView {
    return { now: this.now, upto: by => has.get(by) ?? 0, takes: () => true, tells: (peer, by) => peer !== by }
  }
  private say(from: string, to: string, said: Said): void {
    if (said.t === 'push' || said.t === 'answer') this.pushes += 1
    if (said.t === 'name') this.named += 1
    if (this.loses(said)) return
    this.later(this.delay(), () => {
      if (this.ways.has(this.way(from, to)) && this.nodes.has(to)) this.hear(this.nodes.get(to)!, from, said)
    })
  }
  private hear(node: Node, from: string, said: Said): void {
    if (said.t === 'prune') return this.step(node, { on: 'prune', from })
    if (said.t === 'name') return this.step(node, { on: 'has', from, streams: said.streams, isNews: true })
    if (said.t === 'graft') {
      this.step(node, { on: 'graft', from })
      const streams = said.streams.flatMap(({ by, n }) => ((node.has.get(by) ?? 0) >= n ? [{ by, n: node.has.get(by)! }] : []))
      if (streams.length > 0) this.say(node.id, from, { t: 'answer', streams })
      return
    }
    const isPushed = said.t === 'push'
    const fresh = said.streams.filter(({ by, n }) => n > (node.has.get(by) ?? 0))
    for (const { by, n } of fresh) node.has.set(by, n)
    if (fresh.length > 0) this.step(node, { on: 'new', from, streams: fresh, isPushed })
    else if (isPushed) this.step(node, { on: 'again', from, streams: said.streams })
  }
  private step(node: Node, event: PlumEvent): void {
    const { state, push, name, prune, graft } = plumStep(node.state, event, this.view(node))
    node.state = state
    for (const { peer, by } of push) this.say(node.id, peer, { t: 'push', streams: by.map(one => ({ by: one, n: node.has.get(one)! })) })
    for (const { peer, streams } of name) this.say(node.id, peer, { t: 'name', streams })
    for (const peer of prune) this.say(node.id, peer, { t: 'prune' })
    for (const { peer, streams } of graft) this.say(node.id, peer, { t: 'graft', streams })
    const at = nextPlum(state)
    node.looksAt = at
    if (at !== null) this.later(Math.max(0, at - this.now), () => {
      if (node.looksAt === at && this.nodes.get(node.id) === node) this.step(node, { on: 'look' })
    })
  }

  connect(a: string, b: string): void {
    this.ways.add(this.way(a, b))
    this.step(this.nodes.get(a)!, { on: 'opened', peer: b })
    this.step(this.nodes.get(b)!, { on: 'opened', peer: a })
  }
  /** `isSeen`: the two notice. */
  cut(a: string, b: string, isSeen = true): void {
    this.ways.delete(this.way(a, b))
    for (const [one, peer] of [[a, b], [b, a]] as const) if (isSeen && this.nodes.has(one)) this.step(this.nodes.get(one)!, { on: 'closed', peer })
  }
  neighbours(id: string): string[] {
    return Array.from(this.nodes.keys()).filter(other => this.ways.has(this.way(id, other)))
  }
  leave(id: string): void {
    const others = this.neighbours(id)
    this.nodes.delete(id)
    for (const other of others) this.cut(id, other)
  }
  write(by: string): number {
    const node = this.nodes.get(by)!
    const n = (node.has.get(by) ?? 0) + 1
    node.has.set(by, n)
    this.step(node, { on: 'new', from: null, streams: [{ by, n }], isPushed: false })
    return n
  }
  run(ms = Infinity): void {
    const end = this.now + ms
    for (;;) {
      this.events.sort((a, b) => a.at - b.at || a.order - b.order)
      if (this.events.length === 0 || this.events[0]!.at > end) break
      const { at, run } = this.events.shift()!
      this.now = at
      run()
    }
    if (ms !== Infinity) this.now = end
  }
  have = (by: string, n: number): string[] => Array.from(this.nodes.values()).filter(({ has }) => (has.get(by) ?? 0) >= n).map(({ id }) => id)
  isConnected(): boolean {
    const [first] = this.nodes.keys()
    const seen = new Set([first!])
    for (const id of seen) for (const other of this.neighbours(id)) seen.add(other)
    return seen.size === this.nodes.size
  }
}

/** Every pair connected by chance, and a way along all so that everybody is reached. */
const network = (size: number, seed: number, density: number): { net: PlumNet; random: () => number } => {
  const random = seeded(seed)
  const net = new PlumNet(size, () => 20 + Math.floor(random() * 130))
  const ids = Array.from(net.nodes.keys())
  ids.forEach((id, at) => ids.slice(at + 1).forEach((other, next) => {
    if (next === 0 || random() < density) net.connect(id, other)
  }))
  return { net, random }
}
const SEEDS = Array.from({ length: 25 }, (_, seed) => seed + 1)

describe('something new', () => {
  it.each([0, 0.3, 1])('reaches everybody however they are connected, density %d', density => {
    for (const seed of SEEDS) {
      const { net, random } = network(3 + (seed % 6), seed, density)
      for (let round = 0; round < 15; round += 1) {
        const by = `n${Math.floor(random() * net.nodes.size)}`
        const n = net.write(by)
        net.run()
        expect(net.have(by, n)).toHaveLength(net.nodes.size)
      }
    }
  })

  it('comes to each once after a while: one less than there are members, whoever wrote it', () => {
    for (const seed of SEEDS) {
      const { net, random } = network(8, seed, 1)
      for (let round = 0; round < 40; round += 1) {
        net.write(`n${Math.floor(random() * 8)}`)
        net.run()
      }
      net.pushes = 0
      for (let round = 0; round < 8; round += 1) {
        net.write(`n${round}`)
        net.run()
      }
      expect(net.pushes).toBe(8 * 7)
    }
  })

  it('is sent once to each and named to nobody where all are connected to one alone', () => {
    const net = new PlumNet(6, () => 50)
    for (let index = 1; index < 6; index += 1) net.connect('n0', `n${index}`)
    for (let round = 0; round < 10; round += 1) {
      net.write('n0')
      net.write(`n${1 + (round % 5)}`)
      net.run()
    }
    expect([net.pushes, net.named]).toEqual([10 * 5 + 10 * 5, 0])
  })

  it('finds its way round whoever went away, in the time that what is named is waited for', () => {
    for (const seed of SEEDS) {
      for (let gone = 1; gone < 8; gone += 1) {
        const { net } = network(8, seed, 0.6)
        for (let round = 0; round < 12; round += 1) {
          net.write(`n${round % 8}`)
          net.run()
        }
        net.leave(`n${gone}`)
        if (!net.isConnected()) continue
        const n = net.write('n0')
        // Each who lost the way waits once; the longest row of them is as long as there are members.
        net.run((NAMING_MS + MISSING_MS + NEXT_MS + 300) * 2)
        expect(net.have('n0', n), `seed ${seed}, without n${gone}`).toHaveLength(7)
      }
    }
  })

  it('comes from another when who named it does not answer, and is asked of each once', () => {
    const view: PlumView = { now: 0, upto: () => 0, takes: () => true, tells: () => true }
    let state = NO_PLUM
    const at = (now: number, event: PlumEvent) => {
      const made = plumStep(state, event, { ...view, now })
      state = made.state
      return made.graft
    }
    for (const peer of ['a', 'b']) at(0, { on: 'opened', peer })
    for (const from of ['a', 'b', 'a']) at(0, { on: 'has', from, streams: [{ by: 'x', n: 3 }], isNews: true })
    expect(at(MISSING_MS - 1, { on: 'look' })).toEqual([])
    expect(at(MISSING_MS, { on: 'look' })).toEqual([{ peer: 'b', streams: [{ by: 'x', n: 3 }] }])
    expect(at(MISSING_MS + NEXT_MS, { on: 'look' })).toEqual([{ peer: 'a', streams: [{ by: 'x', n: 3 }] }])
    expect(nextPlum(state)).toBeNull()
  })

  it('goes on reaching all when the two that came twice are each other\u2019s only way', () => {
    const view: PlumView = { now: 0, upto: () => 1, takes: () => true, tells: () => true }
    let { state } = plumStep(NO_PLUM, { on: 'opened', peer: 'a' }, view)
    state = plumStep(state, { on: 'new', from: null, streams: [{ by: 'me', n: 1 }], isPushed: false }, view).state
    const again = plumStep(state, { on: 'again', from: 'a', streams: [{ by: 'me', n: 1 }] }, view)
    expect(again.prune).toEqual([])
    expect(again.state.peers.get('a')!.isEager).toBe(true)
  })

  it('that was lost, out of order or late stops nothing that comes after it', () => {
    for (const seed of SEEDS) {
      const { net, random } = network(7, seed, 0.5)
      net.loses = () => random() < 0.2
      for (let round = 0; round < 30; round += 1) net.write(`n${round % 7}`)
      net.run()
      net.loses = () => false
      // A few more of each: they go whole to some and by name to others, and what lags is asked for.
      for (let round = 0; round < 21; round += 1) {
        net.write(`n${round % 7}`)
        net.run()
      }
      for (let index = 0; index < 7; index += 1) {
        const by = `n${index}`
        expect(net.have(by, net.nodes.get(by)!.has.get(by)!), `seed ${seed}`).toHaveLength(7)
      }
    }
  })

  it('is waited for also when another names much that is not there', () => {
    const view: PlumView = { now: 0, upto: () => 0, takes: () => true, tells: () => true }
    let state = NO_PLUM
    for (const peer of ['odd', 'b']) state = plumStep(state, { on: 'opened', peer }, view).state
    state = plumStep(state, { on: 'has', from: 'odd', isNews: true, streams: Array.from({ length: 64 }, (_, at) => ({ by: `none${at}`, n: 1 })) }, view).state
    state = plumStep(state, { on: 'has', from: 'b', isNews: true, streams: [{ by: 'x', n: 1 }] }, view).state
    expect(plumStep(state, { on: 'look' }, { ...view, now: MISSING_MS }).graft.find(({ peer }) => peer === 'b')!.streams).toEqual([{ by: 'x', n: 1 }])
  })

  it('remembers so much of a member and no more', () => {
    const view: PlumView = { now: 0, upto: () => 0, takes: () => true, tells: () => true }
    let { state } = plumStep(NO_PLUM, { on: 'opened', peer: 'a' }, view)
    state = plumStep(state, { on: 'has', from: 'a', isNews: true, streams: Array.from({ length: 1_000 }, (_, at) => ({ by: `x${at}`, n: 1 })) }, view).state
    expect([state.missing.size, state.peers.get('a')!.has.size]).toEqual([64, 64])
    for (let at = 0; at < 100; at += 1) state = plumStep(state, { on: 'new', from: 'a', streams: [{ by: `y${at}`, n: 1 }], isPushed: true }, view).state
    expect(state.came.size).toBe(64)
  })
})

describe('members who pass it on', () => {
  const SPACE = 'AAECAwQFBgcICQoLDA0ODw'
  const room = async (size: number): Promise<{ net: SpaceNet; members: Member[] }> => {
    const net = new SpaceNet(SPACE, { ms: 1_800_000_000_000 })
    const creator = await net.join(null)
    await creator.node.write([{ kind: KINDS.settings, key: '', peer: null, body: writeSettings({
      version: 1, epoch: 1, ledgerPeriod: 1, name: '', whoShares: 'members', rosterSeenBy: 'members', ledgerSeenBy: 'members', forwarding: 'members',
      join: 'linkSecret', approval: false, admins: [creator.id], kept: null, secretId: '', balance: { period: 'none', floor: 0, adders: 'none', start: 0 },
    }) }])
    const members = [creator]
    while (members.length < size) members.push(await net.join(creator.id))
    members.forEach((one, at) => members.slice(at + 1).forEach(other => net.connect(one, other)))
    await net.settle()
    return { net, members }
  }
  const says = ({ node }: Member, what: number): Promise<void> => node.write([{ kind: KINDS.card, key: '', peer: null, body: new Uint8Array([what]) }])

  it('send each thing whole once to each, after a while', async () => {
    const { net, members } = await room(6)
    for (let round = 0; round < 24; round += 1) {
      await says(members[round % 6]!, round)
      await net.settle()
    }
    const before = net.sent.length
    for (const [at, member] of members.entries()) {
      await says(member, 100 + at)
      await net.settle()
    }
    const whole = net.sent.slice(before).flatMap(({ batch }) => batch as { t: string; items?: unknown[] }[]).reduce((sum, { t, items }) => sum + (t === 'items' ? items!.length : 0), 0)
    expect(whole).toBe(6 * 5)
    for (const { node } of members) await node.close()
  })

  it('ask who named something for it when it does not come, and have it then', async () => {
    const { net, members } = await room(3)
    const [a, b, c] = members
    // After this each of two has one who sends things whole, and one who names them.
    for (let round = 0; round < 9; round += 1) {
      await says(members[round % 3]!, round)
      await net.settle()
    }
    const before = net.sent.length
    // What goes whole is lost once, whoever sends it.
    const lost = new Set<string>()
    net.way = ({ from, to, batch }) => {
      const isWhole = (batch as { t: string; of?: unknown[] }[]).some(({ t, of }) => t === 'items' && (of?.length ?? 0) === 0)
      if (!isWhole || to !== c!.id || lost.has(from)) return [batch]
      lost.add(from)
      return []
    }
    await says(a!, 50)
    await net.settle()
    expect(heldBy(c!)).toBe(heldBy(a!))
    const toldBy = net.sent.slice(before).filter(({ from }) => from === c!.id).flatMap(({ batch }) => (batch as { t: string }[]).map(({ t }) => t))
    expect([toldBy.includes('graft'), toldBy.includes('want'), heldBy(b!) === heldBy(a!)]).toEqual([true, true, true])
    for (const { node } of members) await node.close()
  })

  it('hold the same again after they were in two halves', async () => {
    const { net, members } = await room(6)
    const halves = [members.slice(0, 3), members.slice(3)]
    for (const one of halves[0]!) for (const other of halves[1]!) net.cut(one, other)
    for (let round = 0; round < 12; round += 1) {
      await says(members[round % 6]!, round)
      await net.settle()
    }
    expect(heldBy(members[0]!)).not.toBe(heldBy(members[3]!))
    // One way between the two halves is enough.
    net.connect(members[1]!, members[4]!)
    await net.settle()
    for (const member of members) expect(heldBy(member)).toBe(heldBy(members[0]!))
    for (const { node } of members) await node.close()
  })
})
