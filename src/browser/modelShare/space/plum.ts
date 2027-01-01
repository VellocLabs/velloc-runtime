/**
 * Contract: how something new reaches every member of a space who is
 * connected, over members as well as from its author (F-47), as a pure
 * machine: `plumStep` takes what happened and gives what to send.
 *
 * What is new goes whole to the eager ones among those connected, and is only
 * named to the lazy ones. Who gets something a second time tells the sender to
 * name it from then on, so that after a while each thing comes to each member
 * once. Who hears of something that does not come asks who named it, and the
 * two are eager to each other again: that is how the way round somebody who
 * went away is found. What is missed while nobody is connected is for the
 * digests (`sync.ts`).
 *
 * Only what is for all is spread so; a stream is named by its author alone.
 *
 * Security: what somebody names is believed as little as in a digest: it is
 * asked for once from each who named it. What is remembered of one member is
 * bounded.
 */

/** So long something that was named may take to come by itself. */
export const MISSING_MS = 1_000
/** And so long after it was asked for, until another is asked. */
export const NEXT_MS = 500
/** What is only named is gathered so long. */
export const NAMING_MS = 500
const AUTHORS_MAX = 64

/** An author, and the number their stream goes up to. */
export type Upto = { by: string; n: number }
type Numbers = ReadonlyMap<string, number>
type Peer = { isEager: boolean; has: Numbers }
type Missing = { from: readonly { peer: string; n: number }[]; due: number }
export type PlumState = {
  peers: ReadonlyMap<string, Peer>
  /** From whom the newest of an author came; null: this member wrote it. */
  came: ReadonlyMap<string, { n: number; from: string | null }>
  missing: ReadonlyMap<string, Missing>
  naming: { due: number; to: ReadonlyMap<string, Numbers> } | null
}
export const NO_PLUM: PlumState = { peers: new Map(), came: new Map(), missing: new Map(), naming: null }

export type PlumView = {
  now: number
  /** The number this member has the author's stream up to. */
  upto(by: string): number
  /** Whether this member wants what the author says. */
  takes(by: string): boolean
  /** Whether that member may have it from here. */
  tells(peer: string, by: string): boolean
}

export type PlumEvent =
  | { on: 'opened'; peer: string }
  | { on: 'closed'; peer: string }
  /** These are new here and kept. `isPushed`: they came without being asked for. */
  | { on: 'new'; from: string | null; streams: readonly Upto[]; isPushed: boolean }
  /** These came without being asked for and were here. */
  | { on: 'again'; from: string; streams: readonly Upto[] }
  /** The member named these as what they have. `isNews`: they are to be waited for, and asked for when they do not come. */
  | { on: 'has'; from: string; streams: readonly Upto[]; isNews: boolean }
  | { on: 'prune'; from: string }
  | { on: 'graft'; from: string }
  | { on: 'look' }

export type PlumStep = {
  state: PlumState
  /** Whole, what is new of these authors. */
  push: readonly { peer: string; by: readonly string[] }[]
  name: readonly { peer: string; streams: readonly Upto[] }[]
  prune: readonly string[]
  /** To be told that they are eager from now on, and asked for these. */
  graft: readonly { peer: string; streams: readonly Upto[] }[]
}

const raised = (numbers: Numbers, streams: readonly Upto[]): Numbers => {
  const next = new Map(numbers)
  for (const { by, n } of streams) if (n > (next.get(by) ?? 0) && (next.has(by) || next.size < AUTHORS_MAX)) next.set(by, n)
  return next
}

export function plumStep(before: PlumState, event: PlumEvent, view: PlumView): PlumStep {
  const peers = new Map(before.peers)
  const came = new Map(before.came)
  const missing = new Map(before.missing)
  const naming = new Map(before.naming?.to)
  let namingDue = before.naming?.due ?? view.now + NAMING_MS
  const push: { peer: string; by: string[] }[] = []
  const name: { peer: string; streams: Upto[] }[] = []
  const prune: string[] = []
  const graft: { peer: string; streams: Upto[] }[] = []
  const change = (peer: string, patch: Partial<Peer>): void => {
    const held = peers.get(peer)
    if (held) peers.set(peer, { ...held, ...patch })
  }
  const heardFrom = (peer: string, streams: readonly Upto[]): void => change(peer, { has: raised(peers.get(peer)?.has ?? new Map(), streams) })

  switch (event.on) {
    case 'opened':
      if (!peers.has(event.peer)) peers.set(event.peer, { isEager: true, has: new Map() })
      break
    case 'closed':
      peers.delete(event.peer)
      naming.delete(event.peer)
      for (const [by, { from, due }] of missing) {
        const left = from.filter(({ peer }) => peer !== event.peer)
        if (left.length === 0) missing.delete(by)
        else missing.set(by, { from: left, due })
      }
      break
    case 'new': {
      const { from, streams } = event
      for (const { by, n } of streams) {
        came.delete(by)
        came.set(by, { n, from })
      }
      for (const oldest of came.keys()) if (came.size > AUTHORS_MAX) came.delete(oldest)
      if (from !== null) {
        heardFrom(from, streams)
        // Who sends something whole takes this side for eager.
        if (event.isPushed) change(from, { isEager: true })
      }
      for (const [peer, { isEager, has }] of peers) {
        const theirs = streams.filter(({ by, n }) => peer !== from && n > (has.get(by) ?? 0) && view.tells(peer, by))
        if (theirs.length === 0) continue
        if (isEager) {
          push.push({ peer, by: theirs.map(({ by }) => by) })
          heardFrom(peer, theirs)
        } else naming.set(peer, raised(naming.get(peer) ?? new Map(), theirs))
      }
      break
    }
    case 'again': {
      heardFrom(event.from, event.streams)
      // Only where it came before by a way that stays: without another one this is the way.
      const isOther = (from: string | null): boolean =>
        from === null ? Array.from(peers).some(([peer, { isEager }]) => peer !== event.from && isEager) : from !== event.from && peers.get(from)?.isEager === true
      const isTwice = event.streams.length > 0 && event.streams.every(({ by }) => {
        const first = came.get(by)
        return first !== undefined && isOther(first.from)
      })
      if (!isTwice || !peers.get(event.from)?.isEager) break
      change(event.from, { isEager: false })
      prune.push(event.from)
      break
    }
    case 'has':
      if (!peers.has(event.from)) break
      heardFrom(event.from, event.streams)
      if (!event.isNews) break
      for (const { by, n } of event.streams) {
        // Each has room of their own, so that nobody takes that of the others with names that are none.
        const isFull = Array.from(missing.values()).filter(({ from }) => from.some(({ peer }) => peer === event.from)).length >= AUTHORS_MAX
        if (n <= view.upto(by) || !view.takes(by) || (isFull && !missing.get(by)?.from.some(({ peer }) => peer === event.from))) continue
        const { from, due } = missing.get(by) ?? { from: [], due: view.now + MISSING_MS }
        missing.set(by, { from: [...from.filter(({ peer }) => peer !== event.from), { peer: event.from, n }], due })
      }
      break
    case 'prune':
      change(event.from, { isEager: false })
      break
    case 'graft':
      change(event.from, { isEager: true })
      break
    case 'look':
      break
  }

  for (const [by, { from, due }] of missing) {
    const left = from.filter(({ n }) => n > view.upto(by))
    const [next, ...others] = left
    if (!next) missing.delete(by)
    else if (due > view.now) missing.set(by, { from: left, due })
    else {
      change(next.peer, { isEager: true })
      const asked = graft.find(({ peer }) => peer === next.peer)
      if (asked) asked.streams.push({ by, n: next.n })
      else graft.push({ peer: next.peer, streams: [{ by, n: next.n }] })
      if (others.length > 0) missing.set(by, { from: others, due: view.now + NEXT_MS })
      else missing.delete(by)
    }
  }
  if (naming.size > 0 && namingDue <= view.now) {
    for (const [peer, numbers] of naming) {
      const streams = Array.from(numbers, ([by, n]) => ({ by, n })).filter(({ by, n }) => n > (peers.get(peer)?.has.get(by) ?? 0) && view.tells(peer, by))
      if (streams.length > 0) name.push({ peer, streams })
    }
    naming.clear()
    namingDue = 0
  }
  return { state: { peers, came, missing, naming: naming.size > 0 ? { due: namingDue, to: naming } : null }, push, name, prune, graft }
}

/** When the machine is to look again, or null. */
export const nextPlum = ({ missing, naming }: PlumState): number | null => {
  const dues = [...Array.from(missing.values(), ({ due }) => due), ...(naming ? [naming.due] : [])]
  return dues.length > 0 ? Math.min(...dues) : null
}
