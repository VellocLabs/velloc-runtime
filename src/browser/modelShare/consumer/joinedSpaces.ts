/**
 * Contract: the spaces this computer is in as somebody who uses models
 * (F-47), one for each shared provider, and how a connection's two words come
 * together: what the sharer offers, and what the space says this person may
 * use. `offerLine` gives both as one, whenever either changed.
 *
 * Security: who created the space is known from the invite. A sharer names
 * the space of a place themselves, so another name takes the place of the
 * last, with nothing kept of it. So its file goes by the provider, which also
 * finds it when the sharer was not reached since the start. Their figures are
 * held to the bounds of any offer.
 */
import type { DeviceKey } from '../../deviceKey/deviceKey'
import { balanceTold } from '../space/ledger'
import { readBatch } from '../space/messages'
import type { KeptSpaces } from '../space/spaceFiles'
import { openSpaceNode, type Attached, type SpaceLink, type SpaceNode } from '../space/spaceNode'
import type { ModelShareOffer, ModelShareOfferSaid } from '../wire'
import { readBalance, readOfferSaid } from './offerReader'

export type JoinedSpace = { node: SpaceNode; /** Runs when what others said changed something. */ watch(listener: () => void): () => void }

/** The space that `first`, the sharer's first word on a connection, is about; null: it names none. */
export type EnterSpace = (first: unknown) => Promise<JoinedSpace | null>

export type JoinedSpaces = {
  enter(id: string, creator: string, me: DeviceKey, first: unknown): Promise<JoinedSpace | null>
  /** Nothing of the space of this provider is kept. `creator`: who shares it, by the fingerprint of their key. */
  drop(id: string, creator: string): Promise<void>
  close(): Promise<void>
}

export function createJoinedSpaces({ kept, now, log }: { kept?: KeptSpaces; now(): number; log(message: string): void }): JoinedSpaces {
  type Held = JoinedSpace & { creator: string }
  const held = new Map<string, Held>()
  /** One change of the list after the other, so that two connections that begin together are in one space. */
  let turn: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const done = turn.then(work)
    turn = done.catch(() => undefined)
    return done
  }
  const giveUp = async (id: string, creator: string): Promise<void> => {
    const last = held.get(id)
    held.delete(id)
    await last?.node.close()
    await kept?.(id, last?.creator ?? creator).remove().catch(error => log(`[sharedProviders] removing a space failed: ${String(error)}`))
  }
  return {
    enter: (id, creator, me, first) => inTurn(async () => {
      const space = readBatch(first)?.[0]?.space
      if (space === undefined) return null
      const last = held.get(id)
      if (last && last.node.space === space && last.creator === creator && last.node.me === me.fingerprint) return last
      if (last) await giveUp(id, creator)
      const listeners = new Set<() => void>()
      const files = kept?.(id, creator)
      const node = await openSpaceNode({
        space, creator, me, now, log, ...(files ? { files } : {}),
        onChange: () => Array.from(listeners).forEach(listener => listener()),
      })
      const made: Held = {
        node, creator,
        watch: listener => {
          listeners.add(listener)
          return () => void listeners.delete(listener)
        },
      }
      held.set(id, made)
      return made
    }),
    drop: (id, creator) => inTurn(() => giveUp(id, creator)),
    close: () => inTurn(async () => {
      const all = Array.from(held.values())
      held.clear()
      await Promise.all(all.map(({ node }) => node.close()))
    }),
  }
}

export type OfferLineDeps = {
  way: SpaceLink['way']
  /** Who the sharer is, by the fingerprint of their key. */
  sharer: string
  enter: EnterSpace
  now(): number
  /** Sends a batch and gives the one it is answered with. */
  say(batch: readonly unknown[]): Promise<unknown>
  onOffer(offer: ModelShareOffer): void
  /** The sharer says something this version does not understand, or not what this one needs to hear. */
  onOdd(): void
}

export type OfferLine = {
  /** A batch about the space. `isFirst`: what the sharer says when the connection begins; an empty one says nothing yet. */
  space(batch: unknown, isFirst: boolean): void
  offer(raw: unknown): void
  close(): void
}

export function offerLine(deps: OfferLineDeps): OfferLine {
  let said: ModelShareOfferSaid | null = null
  let joined: JoinedSpace | null = null
  let attached: Attached | null = null
  let isReady = false
  let isClosed = false
  /** Whether a question over `attached` got no answer. */
  let answers = { isMissing: false }
  let told = ''
  let unwatch: (() => void) | undefined
  /** What came while the space was being opened waits for it. */
  let entering: Promise<void> = Promise.resolve()

  const tell = (again = false): void => {
    if (!said || !joined || !isReady || isClosed) return
    const { node } = joined
    const balance = readBalance(balanceTold(node.store(), node.creator, node.me, deps.now()))
    // Not known for want of an answer is not the same as said in a way that is not understood.
    if (!balance) return answers.isMissing ? undefined : deps.onOdd()
    const offer = { ...said, balance }
    const text = JSON.stringify(offer)
    if (!again && text === told) return
    told = text
    deps.onOffer(offer)
  }
  const begin = async (first: unknown): Promise<void> => {
    attached?.close()
    unwatch?.()
    isReady = false
    const mine = { isMissing: false }
    answers = mine
    joined = await deps.enter(first)
    if (isClosed) return
    if (!joined) return deps.onOdd()
    const line = joined.node.attach({
      peer: deps.sharer,
      way: deps.way,
      // What is not answered is asked for on the next connection; until then what was known before holds.
      send: batch => void deps.say(batch).then(answer => line.take(answer), () => {
        mine.isMissing = true
        return line.unanswered(batch)
      }),
    }, false)
    attached = line
    unwatch = joined.watch(() => tell())
    void line.ready.then(ready => {
      if (attached !== line || isClosed) return
      isReady = ready
      if (ready) tell()
      else deps.onOdd()
    })
    await line.take(first)
  }

  return {
    space(batch, isFirst) {
      if (isFirst && Array.isArray(batch) && batch.length === 0) return
      entering = entering.then(() => (isFirst ? begin(batch) : attached?.take(batch))).catch(() => void (isClosed || deps.onOdd()))
    },
    offer(raw) {
      const read = readOfferSaid(raw)
      if (!read) return deps.onOdd()
      said = read
      tell(true)
    },
    close() {
      isClosed = true
      unwatch?.()
      attached?.close()
    },
  }
}
