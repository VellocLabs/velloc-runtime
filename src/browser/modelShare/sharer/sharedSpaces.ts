/**
 * Contract: the spaces this computer shares in, towards the people connected
 * to it (F-47). `open` begins with a connection and gives what it is told
 * first; `take` answers what came over it; `tell` brings what those connected
 * are told up to date with the state, and sends only what changed.
 *
 * A space is opened with the first connection to it. What a person has and
 * used is signed while they are connected, and not before.
 *
 * Security: what is told is made of the state and never the other way round:
 * nothing somebody says here changes what anyone may use.
 */
import { fingerprintOf, type DeviceKey } from '../../deviceKey/deviceKey'
import { base64UrlDecode } from '../base64url'
import { keepsOrder } from '../space/messages'
import { NOTHING_SAID, saidByOthers, type SaidByOthers } from '../space/ledger'
import { membersOf, periodOf, rowsToTell, spaceOf } from '../space/ofShare'
import type { KeptSpaces } from '../space/spaceFiles'
import { openSpaceNode, type Attached, type SpaceNode } from '../space/spaceNode'
import type { ShareCredential, ShareState } from './shareState'

type Batch = readonly unknown[]

export type SharedSpaces = {
  /** Null when the person has no space here any more. Rejects when this computer's key does not sign. */
  open(connectionId: string, over: { credentialId: string; way: 'relay' | 'direct'; push(batch: Batch): void }): Promise<Batch | null>
  take(connectionId: string, batch: unknown): Promise<Batch>
  ended(connectionId: string): void
  tell(): void
  /** What others who share in the space say that this person, who is connected, used and earned. */
  saidOf(credentialId: string): SaidByOthers
  /** Resolves when everything is saved. */
  dispose(): Promise<void>
}

export type SharedSpacesDeps = {
  state(): ShareState
  key: DeviceKey
  kept?: KeptSpaces
  now(): number
  log(message: string): void
}

/** People are told again after this long when it failed. */
const AGAIN_MS = 60_000

type Space = { id: string; node: Promise<SpaceNode>; isTelling: boolean; isStale: boolean; again?: ReturnType<typeof setTimeout> }
type Line = { credentialId: string; member: string; space: Space; node: SpaceNode; attached: Attached; push(batch: Batch): void; /** Gathers what goes out while something is answered. */ answering: Batch[] | null }

export function createSharedSpaces(deps: SharedSpacesDeps): SharedSpaces {
  const { key } = deps
  const spaces = new Map<string, Space>()
  const lines = new Map<string, Line>()
  let isDisposed = false
  /** The shares there are; the file of one that is gone goes with it. */
  const sharesNow = (): Set<string> => new Set(deps.state().invites.flatMap(({ id, rules, cancelled }) => (rules && !cancelled ? [id] : [])))
  let shares = sharesNow()

  const credentialOf = (id: string): ShareCredential | undefined => deps.state().credentials.find(credential => credential.id === id)

  const members = new Map<string, Promise<string>>()
  /** The fingerprint of a person's key. */
  const memberOf = (deviceKey: string): Promise<string> => {
    const known = members.get(deviceKey) ?? fingerprintOf(base64UrlDecode(deviceKey)!)
    members.set(deviceKey, known)
    return known
  }

  const spaceWith = (id: string): Space => {
    let space = spaces.get(id)
    if (!space) {
      const files = deps.kept?.(id, key.fingerprint)
      const node = openSpaceNode({
        space: id, creator: key.fingerprint, me: key, now: deps.now, log: deps.log,
        ...(files ? { files } : {}),
        letIn: member => Array.from(lines.values()).some(line => line.space.id === id && line.member === member),
        // What this computer said before and had lost came back: what holds now is said after it.
        onChange: () => tellIn(space!),
      })
      space = { id, node, isTelling: false, isStale: false }
      spaces.set(id, space)
    }
    return space
  }

  const write = async (space: Space, also: readonly { member: string; person: ShareCredential }[] = []): Promise<void> => {
    const node = await space.node
    const settings = spaceOf(deps.state(), space.id)
    if (!settings || isDisposed) return
    const people = new Map(also.map(one => [one.member, one]))
    for (const { space: at, member, credentialId } of lines.values()) {
      const person = at === space ? credentialOf(credentialId) : undefined
      if (person) people.set(member, { member, person })
    }
    // Those who came and went would take up all the room in time.
    const here = new Set(await Promise.all(Array.from(membersOf(deps.state(), space.id).keys(), memberOf)))
    await node.forget(member => !here.has(member) && !people.has(member) && !node.isIn(member))
    await node.write(rowsToTell(deps.state(), settings, node.store(), node.me, [...people.values()], deps.now()))
  }

  /** Changes while it runs are told once, after it. */
  function tellIn(space: Space): void {
    space.isStale = true
    if (!space.isTelling) void tellAll(space)
  }
  async function tellAll(space: Space): Promise<void> {
    space.isTelling = true
    clearTimeout(space.again)
    try {
      while (space.isStale && !isDisposed && spaces.get(space.id) === space) {
        space.isStale = false
        await write(space)
      }
    } catch (error) {
      deps.log(`[modelShare] telling what people have left failed: ${String(error)}`)
      space.again = setTimeout(() => {
        if (Array.from(lines.values()).some(line => line.space === space)) tellIn(space)
      }, AGAIN_MS)
    } finally {
      // Within the step that found nothing more to tell, so that what changes next begins anew.
      space.isTelling = false
    }
  }

  const close = async (space: Space): Promise<void> => {
    spaces.delete(space.id)
    clearTimeout(space.again)
    await (await space.node).close()
  }
  const remove = async (id: string): Promise<void> => {
    const space = spaces.get(id)
    if (space) await close(space)
    await deps.kept?.(id, key.fingerprint).remove()
  }

  const end = (connectionId: string): void => {
    lines.get(connectionId)?.attached.close()
    lines.delete(connectionId)
  }

  return {
    async open(connectionId, { credentialId, way, push }) {
      end(connectionId)
      const person = credentialOf(credentialId)
      if (isDisposed || !person?.deviceKey || !spaceOf(deps.state(), person.share)) return null
      const space = spaceWith(person.share)
      const member = await memberOf(person.deviceKey)
      const node = await space.node
      // Before the first word, which then has it all.
      await write(space, [{ member, person }])
      if (isDisposed) return null
      const line: Line = { credentialId, member, space, node, push, answering: [], attached: null as never }
      line.attached = node.attach({ peer: member, way, send: batch => void (line.answering ? line.answering.push(batch) : push(batch)) }, true)
      lines.set(connectionId, line)
      await line.attached.opened
      const first = line.answering ?? []
      line.answering = null
      return first.flat()
    },
    async take(connectionId, batch) {
      const line = lines.get(connectionId)
      if (!line) return []
      const mine: Batch[] = []
      line.answering ??= mine
      await line.attached.take(batch)
      if (line.answering !== mine) return []
      line.answering = null
      // An answer and what is pushed do not come in the order they were sent in.
      if (mine.some(keepsOrder)) {
        mine.forEach(line.push)
        return []
      }
      const [first = [], ...rest] = mine
      rest.forEach(line.push)
      return first
    },
    ended: end,
    tell() {
      const now = sharesNow()
      for (const id of new Set([...shares, ...spaces.keys()])) {
        if (!now.has(id)) void remove(id).catch(error => deps.log(`[modelShare] removing a space failed: ${String(error)}`))
      }
      shares = now
      for (const space of new Set(Array.from(lines.values(), line => line.space))) if (now.has(space.id)) tellIn(space)
    },
    saidOf(credentialId) {
      const line = Array.from(lines.values()).find(one => one.credentialId === credentialId)
      const settings = line && spaceOf(deps.state(), line.space.id)
      if (!settings) return NOTHING_SAID
      const { node, member } = line
      return saidByOthers(node.store(), node.creator, node.me, member, periodOf(deps.state(), settings, deps.now()).id)
    },
    async dispose() {
      isDisposed = true
      for (const connectionId of Array.from(lines.keys())) end(connectionId)
      await Promise.all(Array.from(spaces.values(), space => close(space).catch(error => deps.log(`[modelShare] saving a space failed: ${String(error)}`))))
    },
  }
}
