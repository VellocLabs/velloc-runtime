/**
 * Contract: what one member passes on of what is for all in a space (F-47):
 * the machine of `plum.ts` with the items it is about. `peers` gives those
 * connected now. What is asked for because it was only named goes through
 * `ask`, which has it answered like every other question.
 */
import type { Item } from './item'
import type { StreamName } from './itemStore'
import type { SpaceMessage, StreamAt } from './messages'
import { NO_PLUM, nextPlum, plumStep, type PlumEvent, type Upto } from './plum'

export type Spreading = {
  /** These are new here. `from`: who they came from, null for this member's own. */
  spread(items: readonly Item[], from: string | null, isPushed: boolean): void
  /** These came unasked and were here. */
  again(from: string, streams: readonly StreamAt[]): void
  /** `isNews`: named as new, and not in a digest. */
  has(from: string, streams: readonly StreamAt[], isNews: boolean): void
  hear(from: string, what: 'prune' | 'graft'): void
  look(): void
  /** When to look again, or null. */
  next(): number | null
}

export function createSpreading(deps: {
  space: string
  now(): number
  peers(): Iterable<string>
  upto(stream: StreamName): number
  takes(stream: StreamName): boolean
  tells(peer: string, stream: StreamName): boolean
  /** `about`: the streams it says something of. */
  send(peer: string, message: SpaceMessage, about: readonly StreamName[]): void
  ask(peer: string, streams: readonly StreamAt[]): void
}): Spreading {
  const { space } = deps
  let state = NO_PLUM
  const toAll = (by: string): StreamName => ({ by, peer: null })
  const named = (streams: readonly Upto[]): StreamAt[] => streams.map(({ by, n }) => ({ by, peer: null, n }))
  const publicOf = (streams: readonly StreamAt[]): Upto[] => streams.flatMap(({ by, peer, n }) => (peer === null ? [{ by, n }] : []))

  const one = (event: PlumEvent, items: readonly Item[] = []): void => {
    const made = plumStep(state, event, {
      now: deps.now(), upto: by => deps.upto(toAll(by)), takes: by => deps.takes(toAll(by)), tells: (peer, by) => peer !== by && deps.tells(peer, toAll(by)),
    })
    state = made.state
    for (const { peer, by } of made.push) {
      const theirs = items.filter(item => by.includes(item.by))
      deps.send(peer, { t: 'items', space, items: theirs.map(({ bytes }) => bytes), of: [] }, by.map(toAll))
    }
    for (const { peer, streams } of made.name) deps.send(peer, { t: 'have', space, streams: named(streams) }, named(streams))
    for (const peer of made.prune) deps.send(peer, { t: 'prune', space }, [])
    for (const { peer, streams } of made.graft) {
      deps.send(peer, { t: 'graft', space }, [])
      deps.ask(peer, named(streams))
    }
  }
  /** Those who came or went since the last time are seen to first. */
  const step = (event: PlumEvent, items?: readonly Item[]): void => {
    const now = new Set(deps.peers())
    for (const peer of state.peers.keys()) if (!now.has(peer)) one({ on: 'closed', peer })
    for (const peer of now) if (!state.peers.has(peer)) one({ on: 'opened', peer })
    one(event, items)
  }

  return {
    spread(items, from, isPushed) {
      const streams = new Map<string, number>()
      const sent = items.filter(({ peer, keep }) => peer === null && keep === 0)
      for (const { by, n } of sent) streams.set(by, Math.max(n, streams.get(by) ?? 0))
      if (streams.size > 0) step({ on: 'new', from, streams: Array.from(streams, ([by, n]) => ({ by, n })), isPushed }, sent)
    },
    again: (from, streams) => step({ on: 'again', from, streams: publicOf(streams) }),
    has(from, streams, isNews) {
      const all = publicOf(streams)
      if (all.length > 0) step({ on: 'has', from, streams: all, isNews })
    },
    hear: (from, what) => step({ on: what, from }),
    look: () => step({ on: 'look' }),
    next: () => nextPlum(state),
  }
}
