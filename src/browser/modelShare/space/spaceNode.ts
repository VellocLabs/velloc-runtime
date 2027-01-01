/**
 * Contract: one member's part in one space (F-47): the items they hold, and
 * what they say to the members they are connected to until all hold the same.
 * `attach` adds a connection to another member, `write` says something of this
 * member's own; what is the same as what is there already is not said again.
 * It does one thing after the other, and sends what one of them gave at once.
 *
 * What is written for one member goes to that member alone; what is for all
 * goes from member to member (`spreading.ts`) to those who may see it. Of two connections to
 * one member a single one carries it, and when that one ends, what went over
 * it is named again over the other.
 *
 * Security: who is at the other end of a connection is what the channel
 * proved. Nothing is taken or given that `audience.ts` does not allow for that
 * member. An item has to be signed by a member that is known here. A connection
 * that sends too much, or what nobody may send, is no longer listened to; what
 * else it carries goes on.
 */
import type { DeviceKey } from '../../deviceKey/deviceKey'
import { fingerprintOf } from '../../deviceKey/deviceKey'
import type { SocketSurface } from '../../runtimeTransport'
import { base64UrlDecode, base64UrlEncode } from '../base64url'
import { mayKnowOf, maySee, type Audience } from './audience'
import { createBelonging } from './belonging'
import { sameBody } from './bodies'
import { KINDS, nextNumber, openItem, signItem, type Item, type ItemHead } from './item'
import { EMPTY_STORE, itemAt, itemsAfter, putItems, streamKey, streamOf, type ItemStore, type StreamName } from './itemStore'
import { BATCH_CHARS_MAX, BATCH_MESSAGES_MAX, packMessage, readBatch, type SpaceMessage, type StreamAt } from './messages'
import { audienceIn, rulesIn } from './rules'
import { createSpreading } from './spreading'
import { createThroughMembers } from './throughMembers'
import { NO_SYNC, digestFor, isBehind, isOpenAt, nextLook, syncStep, type SyncEvent, type SyncState, type SyncView } from './sync'

/** What one connection may bring in a minute. */
const MESSAGES_PER_MINUTE = 120
const ITEMS_PER_MINUTE = 1_000
/** Parts of what goes through a member, which have bounds of their own on their bytes. */
const PARTS_PER_MINUTE = 3_000
/** After this many things nobody may send, a connection is not listened to. */
const STRIKES_MAX = 20
const SAVE_MS = 1_000
/** One for a secret that came, one for the record that follows, and one to see that nothing more does. */
const LEARN_ROUNDS_MAX = 4
const RANK = { member: 0, relay: 1, direct: 2 } as const
const FILE_VERSION = 1

export type SpaceFiles = { read(): Promise<Uint8Array | null>; write(bytes: Uint8Array): Promise<void> }

export type SpaceLink = {
  /** The fingerprint of the other member's key. */
  peer: string
  /** `member`: through another member, `dial` and `onDial`. */
  way: 'relay' | 'direct' | 'member'
  /** Takes one batch as it goes into a frame. */
  send(batch: readonly unknown[]): void
}

export type Attached = {
  /** What came over the connection. Resolves when it was dealt with and what it gave was sent. */
  take(batch: unknown): Promise<void>
  /** This batch, as it was sent, will get no answer: what it asked for is not waited for any longer. */
  unanswered(batch: readonly unknown[]): Promise<void>
  /** Resolves when this side has what the other said first that it has, or does not wait for it any longer; false: that will not be. */
  ready: Promise<boolean>
  /** Resolves when what opening the connection gives was sent. */
  opened: Promise<void>
  close(): void
}

/** Something to say: what about, to whom, and what. */
export type Row = Pick<ItemHead, 'kind' | 'key' | 'peer' | 'body'>

export type SpaceNodeDeps = {
  /** The id of the space and the fingerprint of its creator's key. */
  space: string
  creator: string
  me: Pick<DeviceKey, 'publicKey' | 'publicText' | 'fingerprint' | 'sign'>
  /** Whether this side let that member in itself. */
  letIn?(member: string): boolean
  files?: SpaceFiles
  now?(): number
  /** What is held changed by what somebody else said. */
  onChange?(): void
  /** Whether this member passes on between others, where the rules let members do that; absent: it does. */
  forwards?(): boolean
  /** Another member, as they say, reaches this one through a third. Absent: nobody can. */
  onDial?(from: string, socket: SocketSurface): void
  log?(message: string): void
}

export type SpaceNode = {
  readonly space: string
  readonly creator: string
  readonly me: string
  store(): ItemStore
  audience(): Audience
  /** `speaks`: this side says first what it has. */
  attach(link: SpaceLink, speaks: boolean): Attached
  /** Resolves when it is said to those connected. Rejects when this computer's key does not sign. */
  write(rows: readonly Row[]): Promise<void>
  /** This member proves itself with the secret of that epoch, and says so; `name`: what it calls itself. */
  join(epoch: number, secret: Uint8Array, name: string): Promise<void>
  /** Those who are in, and whether somebody is; those a link let in count for who let them in. */
  members(): ReadonlySet<string>
  isIn(member: string): boolean
  /** Takes them out, and gives those who stay another secret. With nobody named it changes the secret alone. Rejects, and nothing changed, when this member is not the creator, or it could not be saved or signed. */
  exclude(gone: readonly string[]): Promise<void>
  /** What was said between this member and those `isGone` names is not kept any longer, so that there is room for others. */
  forget(isGone: (member: string) => boolean): Promise<void>
  /** An open way to a member through another, for a channel to run over; null: there is none. */
  dial(member: string): SocketSurface | null
  /** Saves what is not saved; nothing is sent or saved after it. */
  close(): Promise<void>
}

type Link = SpaceLink & {
  id: number
  since: number
  messages: number
  items: number
  parts: number
  strikes: number
  deaf: boolean
  heard: boolean
  /** Whether the other is known to be a member. */
  isKnown: boolean
  /** The streams something was passed on of over it, unasked. */
  passed: Set<string>
  settle(isReady: boolean): void
}

export async function openSpaceNode(deps: SpaceNodeDeps): Promise<SpaceNode> {
  const { space, creator, me } = deps
  const now = deps.now ?? (() => Date.now())
  const log = deps.log ?? (() => {})
  let store: ItemStore = EMPTY_STORE
  let audience = audienceIn(store, creator)
  let hasSecret: boolean | null = null
  const readRules = (): void => {
    audience = audienceIn(store, creator)
    const rules = rulesIn(store, creator)
    hasSecret = rules === null || rules === 'newer' ? null : Boolean(rules.secretId)
  }
  let sync: SyncState = NO_SYNC
  const links = new Map<number, Link>()
  const out = new Map<number, SpaceMessage[]>()
  let linkIds = 0
  let isClosed = false
  let isUnsaved = false
  let writing: Promise<void> = Promise.resolve()
  let saving: ReturnType<typeof setTimeout> | undefined
  let looking: ReturnType<typeof setTimeout> | undefined
  let queue: Promise<unknown> = Promise.resolve()

  const belonging = createBelonging({ space, creator, me: me.fingerprint, now, hasSecret: () => hasSecret, ...(deps.letIn ? { letIn: deps.letIn } : {}) })

  const isMember = belonging.isIn
  /** Before the rules are here, two who have the secret get to know each other, or neither could bring the other the rules. */
  const isMeeting = ({ peer }: StreamName): boolean => peer === null && belonging.takesProof() && rulesIn(store, creator) === null
  /** Somebody unknown can have a record that proves them, where members do that. */
  const mayProve = (stream: StreamName): boolean =>
    belonging.takesProof() && stream.peer === null && (mayKnowOf(audience, me.fingerprint, stream.by) || isMeeting(stream))
  const takes = (stream: StreamName): boolean =>
    (isMember(stream.by) || mayProve(stream)) && (maySee(audience, me.fingerprint, stream) || isMeeting(stream))
  /**
   * Security: who is not known to be a member is told this member's own word to all, by which they can come to know each
   * other as members, and nothing more; who is out is told nothing.
   */
  const tells = (peer: string, stream: StreamName): boolean =>
    isMember(peer)
      ? maySee(audience, peer, stream) || (isOwn(stream) && isMeeting(stream))
      : isOwn(stream) && belonging.takesProof() && !belonging.isOut(peer) && (maySee(audience, peer, stream) || isMeeting(stream))
  const isOwn = ({ by, peer }: StreamName): boolean => by === me.fingerprint && peer === null
  const post = (link: number, message: SpaceMessage): void => void out.set(link, [...(out.get(link) ?? []), message])

  // ---- keeping -----------------------------------------------------------------

  const hold = (next: ItemStore): void => {
    if (next === store) return
    store = next
    const before = audience
    readRules()
    nameMore(before)
    keep()
  }
  function keep(): void {
    isUnsaved = true
    if (deps.files && !isClosed) saving ??= setTimeout(() => void save(), SAVE_MS)
  }
  /** Resolves when nothing is being written any more: whether what there was to save now is saved. */
  function save(): Promise<boolean> {
    clearTimeout(saving)
    saving = undefined
    const { files } = deps
    if (!isUnsaved || !files) return writing.then(() => true)
    isUnsaved = false
    const items = Array.from(store.values()).flatMap(stream => Array.from(stream.items.values(), ({ bytes }) => base64UrlEncode(bytes)))
    const keys = belonging.text()
    const saved = writing.then(async () => files.write(new TextEncoder().encode(JSON.stringify({ version: FILE_VERSION, space, creator, items, keys: await keys })))).then(() => true, error => {
      isUnsaved = true
      log(`[space] saving what members said failed: ${String(error)}`)
      return false
    })
    writing = saved.then(() => undefined)
    return saved
  }
  /** What cannot be read is asked for again. */
  const load = async (): Promise<void> => {
    const bytes = await deps.files?.read().catch(() => null)
    if (!bytes) return
    let raw: unknown
    try {
      raw = JSON.parse(new TextDecoder().decode(bytes))
    } catch {
      return
    }
    const { version, space: of, creator: by, items, keys } = (raw ?? {}) as Record<string, unknown>
    if (version !== FILE_VERSION || of !== space || by !== creator || !Array.isArray(items)) return
    await belonging.load(keys)
    const opened = await Promise.all((items as unknown[]).map(async text => {
      const item = typeof text === 'string' ? base64UrlDecode(text) : null
      return item && openItem(item)
    }))
    for (const [name, group] of byStream(opened.filter((item): item is Item => item !== null && item !== 'newer' && item.space === space))) store = putItems(store, name, group, true, me.fingerprint).store
    readRules()
  }

  // ---- sending -----------------------------------------------------------------

  /** One connection for each other member, the best there is. */
  const reached = (): Link[] => {
    const best = new Map<string, Link>()
    for (const link of links.values()) {
      const other = best.get(link.peer)
      if (!link.deaf && (!other || RANK[link.way] >= RANK[other.way])) best.set(link.peer, link)
    }
    return Array.from(best.values())
  }
  const linkTo = (peer: string): Link | undefined => reached().find(link => link.peer === peer)
  const spreading = createSpreading({
    space, now, takes, tells,
    upto: stream => streamOf(store, stream).top,
    peers: () => reached().map(({ peer }) => peer),
    send(peer, message, about) {
      const link = linkTo(peer)
      if (!link) return
      for (const stream of about) link.passed.add(streamKey(stream))
      post(link.id, message)
    },
    ask(peer, streams) {
      const link = linkTo(peer)
      if (link) step({ on: 'named', link: link.id, streams })
    },
  })
  const through = createThroughMembers({
    space, me: me.fingerprint, now, isMember,
    isOn: () => audience.forwarding === 'members' && audience.rosterSeenBy === 'members' && !isClosed,
    forwards: () => deps.forwards?.() !== false,
    neighbours: () => reached().flatMap(({ id, peer, way }) => (way === 'member' ? [] : [{ member: peer, isDirect: way === 'direct', link: id }])),
    isOpen: link => links.has(link),
    send(to, message) {
      const link = linkTo(to)
      if (!link) return
      post(link.id, message)
      // What a socket is given to send comes at any time; it goes out with the others.
      later()
    },
    ...(deps.onDial ? { onDial: deps.onDial } : {}),
  })
  let isLater = false
  const later = (): void => {
    if (isLater) return
    isLater = true
    void run(async () => void (isLater = false))
  }
  /** Passes on what is new here to those who may see it. `from`: who it came from. `isPushed`: without being asked. */
  const spread = (items: readonly Item[], from: string | null, isPushed = false): void => {
    for (const link of reached()) {
      if (link.peer === from) continue
      const theirs = items.filter(item => item.peer !== null && item.keep === 0 && item.by !== link.peer && tells(link.peer, item))
      if (theirs.length === 0) continue
      for (const item of theirs) link.passed.add(streamKey(item))
      post(link.id, { t: 'items', space, items: theirs.map(({ bytes }) => bytes), of: [] })
    }
    spreading.spread(items, from, isPushed)
  }
  /** Rules that came, or others than before, can let somebody see more than they were told is here. */
  function nameMore(before: Audience): void {
    for (const link of reached()) {
      const streams = digestFor(view(), link.id).filter(stream => !maySee(before, link.peer, stream))
      if (streams.length > 0) post(link.id, { t: 'digest', space, streams, isReply: true })
    }
  }
  /** Who turned out to be a member is told what is here beyond what anybody is. */
  const nameToNew = (): void => {
    for (const link of reached()) {
      const wasKnown = link.isKnown
      link.isKnown = isMember(link.peer)
      if (wasKnown || !link.isKnown) continue
      // Also this member's own: who was out meanwhile was not told it.
      const streams = digestFor(view(), link.id)
      if (streams.length > 0) post(link.id, { t: 'digest', space, streams, isReply: true })
    }
  }
  /** What was sent as `ended` broke off may not have arrived. */
  const nameAgain = (ended: Link): void => {
    const other = reached().find(({ peer }) => peer === ended.peer)
    const streams = other ? digestFor(view(), other.id).filter(stream => ended.passed.has(streamKey(stream))) : []
    if (other && streams.length > 0) post(other.id, { t: 'digest', space, streams, isReply: true })
  }
  const flush = (): void => {
    for (const [id, messages] of out) {
      const link = links.get(id)
      if (!link) continue
      let batch: unknown[] = []
      let size = 0
      for (const message of messages) {
        const packed = packMessage(message)
        const length = JSON.stringify(packed).length
        if (batch.length === BATCH_MESSAGES_MAX || (batch.length > 0 && size + length > BATCH_CHARS_MAX / 2)) {
          link.send(batch)
          batch = []
          size = 0
        }
        batch.push(packed)
        size += length
      }
      if (batch.length > 0) link.send(batch)
    }
    out.clear()
  }

  const view = (): SyncView => ({ space, store, now: now(), takes, tells: (link, stream) => tells(links.get(link)!.peer, stream) })
  const step = (event: SyncEvent): void => {
    const result = syncStep(sync, event, view())
    sync = result.state
    for (const { link, message } of result.send) post(link, message)
  }
  /** The end of everything that is done. */
  const settle = (): void => {
    nameToNew()
    if ((spreading.next() ?? Infinity) <= now()) spreading.look()
    through.tell()
    flush()
    for (const link of links.values()) if (link.heard && !isBehind(sync, link.id, view())) link.settle(true)
    clearTimeout(looking)
    const at = Math.min(nextLook(sync) ?? Infinity, spreading.next() ?? Infinity)
    if (at !== Infinity && !isClosed) {
      looking = setTimeout(() => void run(async () => {
        spreading.look()
        step({ on: 'look' })
      }), Math.max(0, at - now()) + 1)
    }
  }
  function run<T>(work: () => Promise<T>): Promise<T> {
    const done = queue.then(async () => {
      try {
        return await work()
      } finally {
        settle()
      }
    })
    queue = done.catch(() => undefined)
    return done
  }

  // ---- what others say -----------------------------------------------------------

  const strike = (link: Link, why: string): void => {
    link.strikes += 1
    if (link.strikes === 1) log(`[space] a member sent what does not count: ${why}`)
    if (link.strikes < STRIKES_MAX || link.deaf) return
    link.deaf = true
    log('[space] a member sent too much that does not count and is not listened to')
    step({ on: 'closed', link: link.id })
    link.settle(false)
  }

  /** Security: `asked`, everything one batch asks for, has each stream once, or the answer could be many times as large as what is here. */
  const answer = (link: Link, asked: Iterable<StreamAt>): void => {
    const of = Array.from(asked).filter(stream => tells(link.peer, stream))
    spreading.has(link.peer, of.map(stream => ({ ...stream, n: streamOf(store, stream).top })), false)
    // One message for each stream, so that a batch can be cut between two.
    const parts = of.map(stream => ({ stream, items: itemsAfter(streamOf(store, stream), stream.n) }))
    let message: { items: Uint8Array[]; of: StreamAt[]; size: number } = { items: [], of: [], size: 0 }
    const post1 = (): void => {
      if (message.of.length > 0) post(link.id, { t: 'items', space, items: message.items, of: message.of })
      message = { items: [], of: [], size: 0 }
    }
    for (const part of parts) {
      const size = part.items.reduce((sum, { bytes }) => sum + bytes.byteLength * 1.4, 0)
      if (message.size + size > BATCH_CHARS_MAX / 2) post1()
      message.items.push(...part.items.map(({ bytes }) => bytes))
      message.of.push(part.stream)
      message.size += size
    }
    post1()
  }

  /** Whether the author of these, of whom nothing is known, proves with them to be a member. */
  const admits = async (stream: StreamName, items: readonly Item[]): Promise<boolean> => {
    const record = mayProve(stream) ? items.findLast(({ kind, key }) => kind === KINDS.member && key === '') : undefined
    return record !== undefined && belonging.admits(store, record)
  }
  /**
   * After something came or was said: a new secret is opened, this member's record follows it, and what those said who
   * are not in any longer is let go of. `onLearnt`: who is in is known, and nothing was said yet.
   */
  const learn = async (onLearnt: () => void = () => {}): Promise<void> => {
    if (!belonging.takesProof()) return onLearnt()
    for (let round = 0; round < LEARN_ROUNDS_MAX; round += 1) {
      const { rows, isChanged } = await belonging.learn(store)
      const rules = rulesIn(store, creator)
      if (rules !== null && rules !== 'newer') {
        const mine = Array.from(store).filter(([, name]) => isMember(name.by) && (name.peer === null || isMember(name.peer)) && maySee(audience, me.fingerprint, name))
        if (mine.length < store.size) hold(new Map(mine))
      }
      if (isChanged) {
        // Who is in is saved with the items, also when none of them changed.
        keep()
        step({ on: 'anew' })
      }
      if (round === 0) onLearnt()
      if ((await say(rows)) === 0 && !isChanged) return
    }
  }

  const receive = async (link: Link, packed: readonly Uint8Array[], of: readonly StreamAt[]): Promise<void> => {
    const held = new Map(Array.from(store.values()).flatMap(stream => Array.from(stream.items.values(), item => [item.hash, item] as const)))
    const items: Item[] = []
    const again: Item[] = []
    for (const bytes of packed) {
      const there = held.get(await fingerprintOf(bytes))
      if (there) {
        again.push(there)
        continue
      }
      const item = await openItem(bytes)
      if (item === 'newer') continue
      if (item?.space === space) items.push(item)
      else strike(link, 'an item that is not signed or of another space')
    }
    const isAsked = (stream: StreamName): boolean =>
      of.some(one => streamKey(one) === streamKey(stream)) && isOpenAt(sync, link.id, stream)
    const fresh: Item[] = []
    // What is for all first: it can have the record of who wrote the rest.
    for (const [name, group] of byStream(items).sort(([a], [b]) => Number(a.peer !== null) - Number(b.peer !== null))) {
      if (!isMember(name.by) && mayProve(name) && !(await admits(name, group))) continue
      if (!takes(name)) {
        // Before the rules are here, they may come to allow it; it is asked for then.
        if (rulesIn(store, creator) !== null) strike(link, 'an item that is not for this member')
        continue
      }
      const put = putItems(store, name, group, isAsked(name), me.fingerprint)
      hold(put.store)
      fresh.push(...put.taken)
      if (put.lacks === 'full') strike(link, 'more than a member may say')
    }
    if (of.length > 0) step({ on: 'answered', link: link.id, of })
    else step({ on: 'told', link: link.id, streams: byStream(items).map(([name, group]) => ({ ...name, n: Math.max(...group.map(({ n }) => n)) })) })
    // Something newer in place of it can be here by now.
    again.push(...items.filter(item => !fresh.includes(item) && item.n <= streamOf(store, item).top))
    if (of.length === 0 && again.length > 0 && again.length === packed.length) spreading.again(link.peer, again)
    if (fresh.length === 0) return
    try {
      // To those who are in by it, and before what this member says to it, which the others understand by it.
      await learn(() => spread(fresh.filter(({ by }) => isMember(by)), link.peer, of.length === 0))
    } finally {
      deps.onChange?.()
    }
  }

  const mayBring = (link: Link, batch: readonly SpaceMessage[]): boolean => {
    if (now() - link.since >= 60_000 || now() < link.since) Object.assign(link, { since: now(), messages: 0, items: 0, parts: 0 })
    const parts = batch.filter(({ t }) => t === 'via').length
    link.parts += parts
    link.messages += batch.length - parts
    link.items += batch.reduce((sum, message) => sum + (message.t === 'items' ? message.items.length : 0), 0)
    return link.messages <= MESSAGES_PER_MINUTE && link.items <= ITEMS_PER_MINUTE && link.parts <= PARTS_PER_MINUTE
  }

  const hear = async (link: Link, raw: unknown): Promise<void> => {
    if (!links.has(link.id) || link.deaf) return
    const batch = readBatch(raw)
    if (!batch) return strike(link, 'what cannot be read')
    if (!mayBring(link, batch)) return strike(link, 'too much in a minute')
    /** Of two questions about one stream the one from the lower number has the other's answer in it. */
    const asked = new Map<string, StreamAt>()
    for (const message of batch) {
      if (link.deaf) return
      if (message.space !== space) strike(link, 'something of another space')
      else if (message.t === 'digest') {
        step({ on: 'digest', link: link.id, streams: message.streams, isReply: message.isReply })
        spreading.has(link.peer, message.streams, false)
        link.heard = true
      } else if (message.t === 'want') {
        for (const stream of message.streams) if (stream.n < (asked.get(streamKey(stream))?.n ?? Infinity)) asked.set(streamKey(stream), stream)
      } else if (message.t === 'items') await receive(link, message.items, message.of)
      else if (message.t === 'have') spreading.has(link.peer, message.streams, true)
      else if (message.t === 'prune' || message.t === 'graft') spreading.hear(link.peer, message.t)
      // A way through a member is no part of another: nothing goes over more than one.
      else if (link.way === 'member') strike(link, 'something for another over a way through a member')
      else if (message.t === 'peers') through.hearPeers(link.peer, link.id, message.peers)
      else through.hearVia(link.peer, message)
    }
    answer(link, asked.values())
  }

  /** Signs, keeps and passes on what is not the same as what is there; gives how much that was. */
  const say = async (rows: readonly Row[]): Promise<number> => {
    const written: Item[] = []
    try {
      for (const row of rows) {
        const name = { by: me.fingerprint, peer: row.peer }
        const there = itemAt(store, name, row.kind, row.key)
        if (there && sameBody(there.body, row.body)) continue
        const { head } = streamOf(store, name)
        const item = await signItem(me, { ...row, space, n: nextNumber(head, now()), prev: head, keep: 0, at: now() })
        const put = putItems(store, name, [item], false, me.fingerprint)
        if (put.lacks) log(`[space] there is no room for what this member says (${row.kind})`)
        hold(put.store)
        written.push(...put.taken)
      }
    } finally {
      // What is held counts as said, also when a later one could not be signed.
      if (written.length > 0) spread(written, null)
    }
    return written.length
  }

  await load()
  try {
    await learn()
  } catch (error) {
    // Nobody gets this node, so nobody could stop it from saving.
    isClosed = true
    clearTimeout(saving)
    throw error
  }

  return {
    space,
    creator,
    me: me.fingerprint,
    store: () => store,
    audience: () => audience,
    attach(over, speaks) {
      linkIds += 1
      let settleReady!: (isReady: boolean) => void
      const ready = new Promise<boolean>(resolve => (settleReady = resolve))
      const link: Link = { ...over, id: linkIds, since: now(), messages: 0, items: 0, parts: 0, strikes: 0, deaf: false, heard: false, isKnown: false, passed: new Set(), settle: settleReady }
      const opened = run(async () => {
        if (isClosed) return
        links.set(link.id, link)
        link.isKnown = isMember(link.peer)
        step({ on: 'opened', link: link.id, speaks })
      })
      return {
        ready,
        opened,
        take: batch => run(() => hear(link, batch)),
        unanswered: batch => run(async () => {
          const of = (readBatch(batch) ?? []).flatMap(message => (message.t === 'want' ? message.streams : []))
          step({ on: 'unanswered', link: link.id, of })
        }),
        close() {
          settleReady(false)
          void run(async () => {
            if (!links.delete(link.id)) return
            step({ on: 'closed', link: link.id })
            nameAgain(link)
          })
        },
      }
    },
    write: rows => run(async () => {
      if (isClosed) return
      if ((await say(rows)) > 0) await learn()
    }),
    join: (epoch, secret, name) => run(async () => {
      if (isClosed) throw new Error('the space is closed')
      await belonging.join(epoch, secret, name)
      keep()
      await save()
      await learn()
    }),
    members: belonging.members,
    isIn: belonging.isIn,
    exclude: gone => run(async () => {
      if (isClosed) throw new Error('the space is closed')
      const { rows, undo } = await belonging.exclude(store, gone)
      try {
        // Nobody has the new secret before it is kept here, as nobody else could give it back.
        keep()
        if (!(await save())) throw new Error('the new secret could not be saved')
        await say(rows)
      } catch (error) {
        undo()
        keep()
        throw error
      }
      await learn()
      keep()
      await save()
    }),
    forget: isGone => run(async () => {
      const left = Array.from(store).filter(([, { by, peer }]) => ![by, peer].some(who => who !== null && who !== me.fingerprint && who !== creator && isGone(who)))
      if (left.length < store.size) hold(new Map(left))
    }),
    dial: member => through.dial(member),
    async close() {
      if (isClosed) return
      through.close()
      flush()
      isClosed = true
      clearTimeout(looking)
      await queue
      for (const link of links.values()) link.settle(false)
      links.clear()
      clearTimeout(looking)
      // One that is being written and fails is tried once more.
      await writing
      await save()
    },
  }
}

function byStream(items: readonly Item[]): (readonly [StreamName, Item[]])[] {
  const groups = new Map<string, readonly [StreamName, Item[]]>()
  for (const item of items) {
    const key = streamKey(item)
    const group = groups.get(key) ?? [{ by: item.by, peer: item.peer }, []]
    group[1].push(item)
    groups.set(key, group)
  }
  return Array.from(groups.values())
}
