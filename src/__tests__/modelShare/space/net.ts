import type { DeviceKey } from '../../../browser/deviceKey/deviceKey'
import { openSpaceNode, type Attached, type SpaceFiles, type SpaceNode, type SpaceNodeDeps } from '../../../browser/modelShare/space/spaceNode'
import { newDeviceKey } from '../../deviceKey/memoryKeys'

/** The same numbers for the same seed. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
  }
}

export type Member = { key: DeviceKey; id: string; node: SpaceNode; files: SpaceFiles & { stored: Uint8Array | null } }

export const memoryFile = (): Member['files'] => {
  const files: Member['files'] = {
    stored: null,
    read: async () => files.stored,
    write: async bytes => void (files.stored = bytes),
  }
  return files
}

type Batch = readonly unknown[]
type Ends = { from: string; to: string; batch: Batch }
/** What the way does with one batch: those that arrive in its place. */
export type Way = (ends: Ends) => Batch[]

/** Members of one space and the connections between them. Batches wait until `settle` carries them. */
export class SpaceNet {
  readonly members = new Map<string, Member>()
  /** Every batch somebody sent, in order. */
  readonly sent: Ends[] = []
  way: Way | null = null
  /** Picks which of the connections with something to carry is next; by default the one that waited longest. */
  pick: ((count: number) => number) | null = null
  private readonly open = new Map<string, { ends: [Attached, Attached]; cut(): void }>()
  private readonly waiting: { link: string; deliver(): Promise<void> }[] = []

  constructor(
    readonly space: string,
    readonly clock: { ms: number },
  ) {}

  async join(creator: string | null, over: { key?: DeviceKey; files?: Member['files']; letIn?(member: string): boolean; onChange?(): void } & Pick<SpaceNodeDeps, 'onDial' | 'forwards'> = {}): Promise<Member> {
    const key = over.key ?? (await newDeviceKey())
    const files = over.files ?? memoryFile()
    const node = await openSpaceNode({
      space: this.space, creator: creator ?? key.fingerprint, me: key, files, now: () => this.clock.ms,
      letIn: over.letIn ?? (() => true), ...(over.onChange ? { onChange: over.onChange } : {}),
      ...(over.onDial ? { onDial: over.onDial } : {}), ...(over.forwards ? { forwards: over.forwards } : {}),
    })
    const member = { key, id: key.fingerprint, node, files }
    this.members.set(member.id, member)
    return member
  }

  connect(a: Member, b: Member): void {
    const link = [a.id, b.id].sort().join()
    if (this.open.has(link)) return
    const ends: Attached[] = []
    let isOpen = true
    const carry = (from: Member, to: Member, at: number) => (batch: Batch): void => {
      if (!isOpen) return
      const sent = { from: from.id, to: to.id, batch: JSON.parse(JSON.stringify(batch)) as Batch }
      this.sent.push(sent)
      for (const one of this.way ? this.way(sent) : [sent.batch]) {
        this.waiting.push({ link, deliver: async () => { if (isOpen) await ends[at]!.take(one) } })
      }
    }
    ends.push(a.node.attach({ peer: b.id, way: 'relay', send: carry(a, b, 1) }, true))
    ends.push(b.node.attach({ peer: a.id, way: 'relay', send: carry(b, a, 0) }, true))
    this.open.set(link, { ends: [ends[0]!, ends[1]!], cut: () => void (isOpen = false) })
  }

  cut(a: Member, b: Member): void {
    const link = [a.id, b.id].sort().join()
    const held = this.open.get(link)
    if (!held) return
    this.open.delete(link)
    held.cut()
    for (const end of held.ends) end.close()
  }

  leave(member: Member): void {
    for (const other of this.members.values()) if (other !== member) this.cut(member, other)
    this.members.delete(member.id)
  }

  /** Carries everything until nobody has anything more to say, also after the time that something only named is waited for. */
  async settle(): Promise<void> {
    for (let quiet = 0; quiet < 5; quiet += 1) {
      this.clock.ms += 500
      await Promise.all(Array.from(this.members.values(), ({ node }) => node.write([])))
      while (this.waiting.length > 0) {
        quiet = 0
        const at = this.pick ? this.pick(this.waiting.length) : 0
        await this.waiting.splice(at, 1)[0]!.deliver()
      }
    }
  }
}

/** What a member holds, as text that is equal for equal stores. `seen`: only the streams it is true for. */
export const heldBy = ({ node }: Member, seen: (stream: { by: string; peer: string | null }) => boolean = () => true): string =>
  Array.from(node.store().values()).filter(seen)
    .flatMap(({ items }) => Array.from(items.values(), ({ hash }) => hash)).sort().join('\n')
