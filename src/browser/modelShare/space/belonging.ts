/**
 * Contract: which members one member of a space knows, and what it does to be
 * one itself (F-47), over what `membership.ts` reads from the items. `learn` is
 * called after the items changed: it opens a secret that came for this member,
 * gives the record this member has to say, and tells whether who is in changed.
 * Where a link lets people in, nobody here has a secret, and only the creator
 * and whom this side let in are known.
 *
 * Security: a secret is taken only from who may change the rules, and only the
 * one that the rules name. Who is out is remembered, so that they are told nothing after a restart either.
 */
import type { ToldSettings } from './bodies'
import { itemsOf, type ItemStore } from './itemStore'
import { KINDS, type Item } from './item'
import { newSecret, secretIdOf } from './join'
import { keyringFrom, newKeyring, type Keyring } from './keyring'
import { MEMBERS_MAX, NAME_BYTES_MAX, membersIn, newEpochRows, provenBy, readSealed, recordOf, writeMember, type Proven } from './membership'
import { rulesIn } from './rules'
import type { Row } from './spaceNode'

export type Belonging = {
  isIn(member: string): boolean
  /** Whether they were in and are not any more. */
  isOut(member: string): boolean
  /** Everyone who is in by the items, with the creator. */
  members(): ReadonlySet<string>
  /** Whether members prove themselves here, so that somebody unknown can be one. */
  takesProof(): boolean
  /** Whether this record, which just came, makes its author a member. */
  admits(store: ItemStore, record: Item): Promise<boolean>
  /** Throws when the name is too long. */
  join(epoch: number, secret: Uint8Array, name: string): Promise<void>
  /** What takes `gone` out. Throws when this member may not. */
  exclude(store: ItemStore, gone: readonly string[]): Promise<Row[]>
  /** `isChanged`: others can be in than before. `again`: whom this member took out and another's rules have in again. */
  learn(store: ItemStore): Promise<{ rows: Row[]; isChanged: boolean; again: readonly string[] }>
  /** What is kept of it; null: nothing. */
  text(): Promise<unknown>
  load(raw: unknown): Promise<void>
}

/** The last change of the secret by this member: who was given it, and who was taken out. */
type Change = { epoch: number; secretId: string; staying: readonly string[]; gone: readonly string[] }
const isNames = (raw: unknown): raw is string[] => Array.isArray(raw) && raw.every(one => typeof one === 'string')
const readChange = (raw: unknown): Change | null => {
  const { epoch, secretId, staying, gone } = (raw ?? {}) as Record<keyof Change, unknown>
  return Number.isInteger(epoch) && typeof secretId === 'string' && isNames(staying) && isNames(gone) ? { epoch: epoch as number, secretId, staying, gone } : null
}

export function createBelonging({ space, creator, me, letIn, now }: {
  space: string
  creator: string
  me: string
  letIn?(member: string): boolean
  now(): number
}): Belonging {
  let keyring: Keyring | null = null
  let name = ''
  /** The epoch this member was given the secret of when it joined. */
  let joined = 0
  let change: Change | null = null
  let proven: Proven = new Map()
  let members: ReadonlySet<string> = new Set([creator])
  /** The rules that held when it looked last. */
  let seen = ''
  const out = new Set<string>()

  const rulesOf = (store: ItemStore): ToldSettings | null => {
    const rules = rulesIn(store, creator)
    return rules === 'newer' ? null : rules
  }
  /** Where members do not see each other, two who did it at once could not tell whom the other took out: there the creator does it. */
  const mayChange = (rules: ToldSettings): boolean => me === creator || (rules.admins.includes(me) && rules.rosterSeenBy === 'members')
  const isOwn = (rules: ToldSettings): boolean => change?.epoch === rules.epoch && change.secretId === rules.secretId
  /** Looks for the secret the rules name among those that were sealed for this member. */
  const openSecret = async (store: ItemStore, ring: Keyring): Promise<boolean> => {
    const rules = rulesOf(store)
    if (!rules?.secretId || (await ring.has(rules.epoch, rules.secretId))) return false
    for (const { by, peer, body } of itemsOf(store, KINDS.epochKey)) {
      const sent = peer === me && (by === creator || rules.admins.includes(by)) ? readSealed(body) : null
      if (sent?.epoch !== rules.epoch || !(await ring.open(sent.sealed, { space, epoch: sent.epoch, member: me }, rules.secretId))) continue
      // Proofs of another secret of the same epoch are none.
      proven = new Map()
      return true
    }
    return false
  }
  /** Of two who change the secret at once one counts, and that one does not know whom the other took out. */
  const undone = (rules: ToldSettings | null): readonly string[] => {
    if (!change || !rules || rules.epoch < change.epoch || isOwn(rules) || !mayChange(rules)) return []
    return change.gone.filter(member => rules.kept?.includes(member) && (me === creator || !rules.admins.includes(member)))
  }
  const recordToSay = async (store: ItemStore, ring: Keyring): Promise<Row[]> => {
    const rules = rulesOf(store)
    // Who was let in again has the secret before the rules that name it.
    const isAhead = !rules || joined > rules.epoch
    const epoch = isAhead ? joined : rules.epoch
    const before = recordOf(store, me)
    const proof = isAhead || (await ring.has(epoch, rules.secretId)) ? await ring.proofOf(epoch, me) : null
    if (proof === null) return []
    const record = { epoch, proof, sealTo: ring.sealTo, joined: before?.joined ?? Math.floor(now() / 1000), name: before?.name ?? name }
    return [{ kind: KINDS.member, key: '', peer: null, body: writeMember(record) }]
  }

  return {
    isIn: member => member === me || (!out.has(member) && (members.has(member) || letIn?.(member) === true)),
    isOut: member => out.has(member),
    members: () => members,
    takesProof: () => keyring !== null,
    async admits(store, record) {
      const found = await provenBy([record], keyring, new Map())
      const epoch = found.get(record.hash)
      const rules = rulesOf(store)
      if (epoch === undefined || (rules && epoch !== rules.epoch) || members.size >= MEMBERS_MAX) return false
      proven = new Map([...proven, ...found])
      members = new Set([...members, record.by])
      out.delete(record.by)
      // They were given the secret that they were taken out with: they are to be in again.
      if (change && rules && isOwn(rules)) change = { ...change, gone: change.gone.filter(member => member !== record.by) }
      return true
    },
    async join(epoch, secret, own) {
      if (new TextEncoder().encode(own).byteLength > NAME_BYTES_MAX) throw new RangeError('the name is too long')
      keyring ??= await newKeyring()
      keyring.add(epoch, secret)
      // What another secret proved is no proof.
      proven = new Map()
      joined = epoch
      name = own
    },
    async exclude(store, gone) {
      const rules = rulesOf(store)
      // Who is an admin is for the creator alone to say.
      const isAllowed = rules && mayChange(rules) && !gone.includes(creator) && (me === creator || !gone.some(member => rules.admins.includes(member)))
      if (!isAllowed || !keyring) throw new Error('this member may not change who is in')
      const secret = newSecret()
      const epoch = rules.epoch + 1
      const staying = Array.from(members).filter(member => !gone.includes(member))
      keyring.add(epoch, secret)
      const admins = rules.admins.filter(member => !gone.includes(member))
      const rows = await newEpochRows({ store, space, creator, me }, { ...rules, admins }, keyring, secret, staying)
      change = { epoch, secretId: await secretIdOf(secret, epoch), staying, gone }
      for (const member of gone) out.add(member)
      return rows
    },
    async learn(store) {
      if (!keyring) return { rows: [], isChanged: false, again: [] }
      const isOpened = await openSecret(store, keyring)
      const rules = rulesOf(store)
      proven = await provenBy(itemsOf(store, KINDS.member), keyring, proven)
      const before = members
      members = membersIn(store, creator, rules, proven, rules && isOwn(rules) ? change!.staying : [])
      for (const member of before) if (!members.has(member)) out.add(member)
      for (const member of members) out.delete(member)
      const isSame = before.size === members.size && Array.from(before).every(member => members.has(member))
      const named = rules ? `${rules.epoch} ${rules.secretId}` : ''
      const isChanged = !isSame || isOpened || named !== seen
      seen = named
      return { rows: await recordToSay(store, keyring), isChanged, again: undone(rules) }
    },
    text: async () => (keyring ? { ring: await keyring.text(), name, joined, out: Array.from(out), change } : null),
    async load(raw) {
      const kept = (raw ?? {}) as Record<string, unknown>
      keyring = await keyringFrom(kept.ring)
      name = typeof kept.name === 'string' ? kept.name : ''
      joined = Number.isInteger(kept.joined) ? (kept.joined as number) : 0
      change = readChange(kept.change)
      if (isNames(kept.out)) for (const member of kept.out) out.add(member)
    },
  }
}
