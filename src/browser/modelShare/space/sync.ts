/**
 * Contract: how two members who are connected come to hold the same of what
 * both may see (F-47), as a pure machine: `syncStep` takes what happened and
 * gives what to send. It neither sends, waits nor checks a signature.
 *
 * Each says by a digest what it has; who lacks something asks for it, and
 * nobody is sent what they did not ask for here. A stream is asked for over
 * one link at a time, and over another when no answer came in time; one that
 * comes late is taken all the same. Equal digests end it. Where the numbers are equal and the items are not, both ask
 * for the whole stream.
 *
 * Security: a link is asked at most once for each thing it said it has, so a
 * member who says what is not so costs one question each time.
 */
import { streamKey, streamOf, type ItemStore, type StreamName } from './itemStore'
import type { DigestLine, SpaceMessage, StreamAt } from './messages'

/** An answer that takes longer is looked for elsewhere. */
export const ANSWER_MS = 10_000

/** The most streams that are remembered of one link. */
const HEARD_MAX = 1_024

/** By a name of the caller's for the link. */
type LinkId = number
type Heard = StreamAt & { sum: string | null }
type SyncLink = {
  /** What the other side has, as it said or as it sent of it; with a sum where it said one. */
  heard: ReadonlyMap<string, Heard>
  /** What it was asked for since, by stream and the line it was asked for. */
  asked: ReadonlySet<string>
  /** The streams it was asked for and did not answer yet. */
  open: ReadonlySet<string>
}
type Fetch = { link: LinkId; due: number }
export type SyncState = { links: ReadonlyMap<LinkId, SyncLink>; fetching: ReadonlyMap<string, Fetch> }
export const NO_SYNC: SyncState = { links: new Map(), fetching: new Map() }

/** What the machine may look at. */
export type SyncView = {
  space: string
  store: ItemStore
  now: number
  /** Whether this side wants a stream at all. */
  takes(stream: StreamName): boolean
  /** Whether the member at the other end may have it. */
  tells(link: LinkId, stream: StreamName): boolean
}

export type SyncEvent =
  /** `speaks`: this side says first what it has. */
  | { on: 'opened'; link: LinkId; speaks: boolean }
  | { on: 'closed'; link: LinkId }
  | { on: 'digest'; link: LinkId; streams: readonly DigestLine[]; isReply: boolean }
  /** What came in answer to `of` is in the store by now, as far as it held. */
  | { on: 'answered'; link: LinkId; of: readonly StreamName[] }
  /** What it was asked of these is not answered any more. */
  | { on: 'unanswered'; link: LinkId; of: readonly StreamName[] }
  /** Unasked, items of these streams came up to the number each says, and are in the store as far as nothing before them is missing. */
  | { on: 'told'; link: LinkId; streams: readonly StreamAt[] }
  /** It said that it has these, and is to be asked for them now, also when another was asked and did not answer yet. */
  | { on: 'named'; link: LinkId; streams: readonly StreamAt[] }
  /** The store or the rules changed, or time passed. */
  | { on: 'look' }
  /** Others are members than before: what was not taken of somebody may be now, so everything may be asked for again. */
  | { on: 'anew' }

export type SyncStep = { state: SyncState; send: readonly { link: LinkId; message: SpaceMessage }[] }

const lineOf = (store: ItemStore, name: StreamName): DigestLine => {
  const { by, peer, top, sum } = streamOf(store, name)
  return { by, peer, n: top, sum }
}
const isSame = (a: DigestLine, b: Heard): boolean => a.n === b.n && (b.sum === null || a.sum === b.sum)

const remember = (heard: Map<string, Heard>, line: Heard): void => {
  if (heard.size < HEARD_MAX || heard.has(streamKey(line))) heard.set(streamKey(line), line)
}

export const digestFor = (view: SyncView, link: LinkId): DigestLine[] =>
  Array.from(view.store.values()).filter(stream => stream.top > 0 && view.tells(link, stream)).map(stream => lineOf(view.store, stream))

export function syncStep(before: SyncState, event: SyncEvent, view: SyncView): SyncStep {
  const links = new Map(before.links)
  const fetching = new Map(before.fetching)
  const send: { link: LinkId; message: SpaceMessage }[] = []
  const { space, store, now } = view
  const change = (link: LinkId, patch: Partial<SyncLink>): void => {
    const held = links.get(link)
    if (held) links.set(link, { ...held, ...patch })
  }
  const stopAsking = (link: LinkId): void => {
    for (const [stream, fetch] of fetching) if (fetch.link === link) fetching.delete(stream)
  }

  switch (event.on) {
    case 'opened':
      links.set(event.link, { heard: new Map(), asked: new Set(), open: new Set() })
      if (event.speaks) send.push({ link: event.link, message: { t: 'digest', space, streams: digestFor(view, event.link), isReply: false } })
      break
    case 'closed':
      links.delete(event.link)
      stopAsking(event.link)
      break
    case 'digest': {
      const held = links.get(event.link)
      if (!held) break
      const heard = new Map(held.heard)
      // What came meanwhile can be newer than what is said.
      for (const line of event.streams) if (line.n >= (heard.get(streamKey(line))?.n ?? 0)) remember(heard, line)
      change(event.link, { heard, ...(event.isReply ? {} : { asked: new Set<string>() }) })
      if (event.isReply) break
      const theirs = new Map(event.streams.map(line => [streamKey(line), line]))
      const more = digestFor(view, event.link).filter(line => {
        const other = theirs.get(streamKey(line))
        return !other || line.n > other.n || (line.n === other.n && line.sum !== other.sum)
      })
      if (more.length > 0) send.push({ link: event.link, message: { t: 'digest', space, streams: more, isReply: true } })
      break
    }
    case 'answered':
    case 'unanswered': {
      const open = new Set(links.get(event.link)?.open)
      for (const stream of event.of) {
        open.delete(streamKey(stream))
        if (fetching.get(streamKey(stream))?.link === event.link) fetching.delete(streamKey(stream))
      }
      change(event.link, { open })
      break
    }
    case 'told':
    case 'named': {
      const held = links.get(event.link)
      if (!held) break
      const heard = new Map(held.heard)
      for (const { by, peer, n } of event.streams) {
        if (n > (heard.get(streamKey({ by, peer }))?.n ?? 0)) remember(heard, { by, peer, n, sum: null })
        if (event.on === 'named' && fetching.get(streamKey({ by, peer }))?.link !== event.link) fetching.delete(streamKey({ by, peer }))
      }
      change(event.link, { heard })
      break
    }
    case 'look':
      break
    case 'anew':
      for (const link of links.keys()) change(link, { asked: new Set() })
      break
  }

  for (const [stream, { due }] of fetching) if (due <= now) fetching.delete(stream)
  // What somebody has that is not here is asked for, each stream of one of them.
  const wants = new Map<LinkId, StreamAt[]>()
  for (const [link, { heard, asked, open }] of links) {
    const askedNow = new Set(asked)
    const openNow = new Set(open)
    for (const [key, line] of heard) {
      const mine = lineOf(store, line)
      if (fetching.has(key) || isSame(mine, line) || line.n < mine.n || !view.takes(line)) continue
      // With equal numbers, or after what is beyond this side's number came and the two still differ, all of it is compared.
      const n = line.n > mine.n ? mine.n : 0
      const question = `${key}|${n}|${line.n}`
      if (askedNow.has(question)) continue
      askedNow.add(question)
      openNow.add(key)
      fetching.set(key, { link, due: now + ANSWER_MS })
      wants.set(link, [...(wants.get(link) ?? []), { by: line.by, peer: line.peer, n }])
    }
    change(link, { asked: askedNow, open: openNow })
  }
  for (const [link, streams] of wants) send.push({ link, message: { t: 'want', space, streams } })
  return { state: { links, fetching }, send }
}

/** Whether this link was asked for the stream and did not answer yet. */
export const isOpenAt = (state: SyncState, link: LinkId, stream: StreamName): boolean => state.links.get(link)?.open.has(streamKey(stream)) === true

/** Whether something that this link said it has is still to come, over it or another. */
export const isBehind = ({ links, fetching }: SyncState, link: LinkId, { store, takes }: Pick<SyncView, 'store' | 'takes'>): boolean => {
  const held = links.get(link)
  return held !== undefined && Array.from(held.heard).some(([key, line]) => {
    const mine = lineOf(store, line)
    return (held.open.has(key) || fetching.has(key)) && !isSame(mine, line) && line.n >= mine.n && takes(line)
  })
}

/** When the machine is to look again, or null. */
export const nextLook = ({ fetching }: SyncState): number | null =>
  fetching.size === 0 ? null : Math.min(...Array.from(fetching.values(), ({ due }) => due))
