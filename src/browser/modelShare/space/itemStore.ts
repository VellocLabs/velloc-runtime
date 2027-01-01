/**
 * Contract: the items one member holds of a space (F-47), as pure functions
 * from one store to the next. Of each stream it has every item that still
 * counts up to the number `head`, which is that of its newest.
 *
 * Two stores that hold the same items are equal whatever order they came in:
 * of two items about the same thing the one with the higher number counts, and
 * of two with one number, which only an author who lost their own can have
 * signed, the one with the lower hash.
 *
 * Security: a stream holds no more than one message can carry, and a store no
 * more than `STORE_BYTES_MAX` of what others said; what is beyond is not
 * taken. What they said never takes the room of what this member says.
 */
import { base64UrlDecode, base64UrlEncode } from '../base64url'
import type { Item } from './item'

/** Who wrote the stream, and the one member it is for; null: for all. */
export type StreamName = { by: string; peer: string | null }

export type Stream = StreamName & {
  head: number
  /** The same of those everyone keeps, which are all that members compare. */
  top: number
  /** By `slotOf`. */
  items: ReadonlyMap<string, Item>
  bytes: number
  /** 8 bytes that are the same exactly when the items everyone keeps are, base64url. */
  sum: string
}
/** By `streamKey`. */
export type ItemStore = ReadonlyMap<string, Stream>

export const EMPTY_STORE: ItemStore = new Map()

export const STREAM_BYTES_MAX = 20 * 1024
export const STREAM_ITEMS_MAX = 64
/** Room for both streams of each of the most who can be in beside this member. */
export const STORE_BYTES_MAX = 2 * 31 * STREAM_BYTES_MAX

export const streamKey = ({ by, peer }: StreamName): string => `${by}>${peer ?? ''}`
export const slotOf = ({ kind, key }: Pick<Item, 'kind' | 'key'>): string => `${kind}:${key}`

const NO_SUM = base64UrlEncode(new Uint8Array(8))
/** The order of the items does not matter to it. */
function sumOf(items: Iterable<Item>): string {
  const sum = new Uint8Array(8)
  for (const { hash, keep } of items) {
    if (keep !== 0) continue
    const bytes = base64UrlDecode(hash)!
    for (let at = 0; at < sum.length; at += 1) sum[at] ^= bytes[at]!
  }
  return base64UrlEncode(sum)
}

const emptyStream = ({ by, peer }: StreamName): Stream => ({ by, peer, head: 0, top: 0, items: new Map(), bytes: 0, sum: NO_SUM })
export const streamOf = (store: ItemStore, name: StreamName): Stream => store.get(streamKey(name)) ?? emptyStream(name)

const counts = (one: Item, over: Item | undefined): boolean =>
  !over || one.n > over.n || (one.n === over.n && one.hash < over.hash)

/** Of everything but what `me` said. */
const sizeWithout = (store: ItemStore, me: string): number =>
  Array.from(store.values()).reduce((sum, { by, bytes }) => (by === me ? sum : sum + bytes), 0)

export type Put = {
  store: ItemStore
  /** What was taken, in the order of the numbers. */
  taken: readonly Item[]
  /** `gap`: something before it is missing here, and nothing was taken. `full`: there is no room. */
  lacks: 'gap' | 'full' | null
}

/**
 * Every item of `stream` in `items` that counts is taken. `whole`: they are all that the one who sent them has beyond
 * the number they were asked from. Else an item is taken only when nothing between it and what is here can be missing.
 * `me`: whose store it is.
 */
export function putItems(store: ItemStore, name: StreamName, items: readonly Item[], whole: boolean, me: string): Put {
  const before = streamOf(store, name)
  const held = new Map(before.items)
  const taken: Item[] = []
  let { head } = before
  let lacks: Put['lacks'] = null
  for (const item of [...items].sort((a, b) => a.n - b.n)) {
    if (!whole && item.n <= head) continue
    if (!whole && item.prev > head) {
      lacks = 'gap'
      break
    }
    if (!counts(item, held.get(slotOf(item)))) continue
    held.set(slotOf(item), item)
    head = Math.max(head, item.n)
    taken.push(item)
  }
  if (taken.length === 0) return { store, taken, lacks }
  const left = taken.filter(item => held.get(slotOf(item)) === item)
  const bytes = Array.from(held.values()).reduce((sum, item) => sum + item.bytes.byteLength, 0)
  const isOver = name.by !== me && sizeWithout(store, me) - before.bytes + bytes > STORE_BYTES_MAX
  if (held.size > STREAM_ITEMS_MAX || bytes > STREAM_BYTES_MAX || isOver) {
    return { store, taken: [], lacks: 'full' }
  }
  const top = Math.max(0, ...Array.from(held.values(), ({ n, keep }) => (keep === 0 ? n : 0)))
  const next = new Map(store)
  next.set(streamKey(name), { by: name.by, peer: name.peer, head, top, items: held, bytes, sum: sumOf(held.values()) })
  return { store: next, taken: left, lacks }
}

/** What of a stream somebody does not have who has it up to `after`, in the order of the numbers. */
export const itemsAfter = (stream: Stream, after: number): Item[] =>
  Array.from(stream.items.values()).filter(({ n, keep }) => n > after && keep === 0).sort((a, b) => a.n - b.n)

export const itemAt = (store: ItemStore, name: StreamName, kind: number, key: string): Item | undefined =>
  streamOf(store, name).items.get(slotOf({ kind, key }))

/** Every item of one kind, whoever wrote it. */
export function* itemsOf(store: ItemStore, kind: number): Generator<Item> {
  for (const { items } of store.values()) for (const item of items.values()) if (item.kind === kind) yield item
}
