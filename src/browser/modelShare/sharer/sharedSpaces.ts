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
import { rowsToTell, spaceOf } from '../space/ofShare'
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

type Space = { id: string; node: Promise<SpaceNode>; telling: Promise<void> | null; isStale: boolean }
type Line = { credentialId: string; member: string; space: Space; attached: Attached; push(batch: Batch): void; /** Gathers what goes out while something is answered. */ answering: Batch[] | null }

export function createSharedSpaces(deps: SharedSpacesDeps): SharedSpaces {
  const { key } = deps
  const spaces = new Map<string, Space>()
  const lines = new Map<string, Line>()
  let isDisposed = false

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
      space = { id, node, telling: null, isStale: false }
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
    const here = new Set(await Promise.all(deps.state().credentials.flatMap(({ share, deviceKey }) => (share === space.id && deviceKey ? [memberOf(deviceKey)] : []))))
    await node.forget(member => !here.has(member) && !people.has(member))
    await node.write(rowsToTell(deps.state(), settings, node.store(), node.me, [...people.values()], deps.now()))
  }

  /** Changes while it runs are told once, after it. */
  function tellIn(space: Space): void {
    space.isStale = true
    space.telling ??= (async () => {
      while (space.isStale && !isDisposed) {
        space.isStale = false
        await write(space)
      }
    })().catch(error => deps.log(`[modelShare] telling what people have left failed: ${String(error)}`)).finally(() => (space.telling = null))
  }

  const close = async (space: Space, isGone: boolean): Promise<void> => {
    spaces.delete(space.id)
    const node = await space.node
    await node.close()
    if (isGone) await deps.kept?.(space.id, key.fingerprint).remove()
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
      const line: Line = { credentialId, member, space, push, answering: [], attached: null as never }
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
      const [first = [], ...rest] = mine
      rest.forEach(line.push)
      return first
    },
    ended: end,
    tell() {
      const open = new Set(Array.from(lines.values(), line => line.space))
      for (const space of Array.from(spaces.values())) {
        if (!spaceOf(deps.state(), space.id) || deps.state().invites.find(({ id }) => id === space.id)?.cancelled) {
          void close(space, true).catch(error => deps.log(`[modelShare] closing a space failed: ${String(error)}`))
        } else if (open.has(space)) tellIn(space)
      }
    },
    async dispose() {
      isDisposed = true
      for (const connectionId of Array.from(lines.keys())) end(connectionId)
      await Promise.all(Array.from(spaces.values(), space => close(space, false).catch(error => deps.log(`[modelShare] saving a space failed: ${String(error)}`))))
    },
  }
}
