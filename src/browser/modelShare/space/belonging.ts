/**
 * Contract: which members one member of a space knows, and what it does to be
 * one itself (F-47), over what `membership.ts` reads from the items. `learn` is
 * called after the items changed: it opens a secret that came for this member,
 * gives the record this member has to say, and tells whether who is in changed.
 * Where a link lets people in, nobody here has a secret, and only the creator
 * and whom this side let in are known.
 *
 * Security: the creator alone changes the secret and so who is in; of two who
 * did it at once neither would know whom the other took out. Only the secret is
 * taken that the rules name. Who is out is remembered, so that they are told nothing after a restart either.
 */
import { itemsOf, type ItemStore } from './itemStore'
import { KINDS, type Item } from './item'
import { newSecret, secretIdOf } from './join'
import { keyringFrom, newKeyring, type Keyring } from './keyring'
import { KNOWN_MAX, MEMBERS_MAX, NAME_BYTES_MAX, membersIn, newEpochRows, provenBy, readSealed, recordOf, writeMember, type Proven } from './membership'
import { rulesIn } from './rules'
import type { Row } from './spaceNode'

export type Belonging = {
  isIn(member: string): boolean
  /** Whether the creator took them out. */
  isOut(member: string): boolean
  /** Everyone who is in by the items, with the creator. */
  members(): ReadonlySet<string>
  /** Whether members prove themselves here, so that somebody unknown can be one. */
  takesProof(): boolean
  /** Whether this record, which just came, makes its author a member. */
  admits(store: ItemStore, record: Item): Promise<boolean>
  /** Throws when the name is too long. */
  join(epoch: number, secret: Uint8Array, name: string): Promise<void>
  /** What takes `gone` out, once it is said; `undo` when that failed. Throws when this member may not. */
  exclude(store: ItemStore, gone: readonly string[]): Promise<{ rows: Row[]; undo(): void }>
  /** `isChanged`: others can be in than before. */
  learn(store: ItemStore): Promise<{ rows: Row[]; isChanged: boolean }>
  /** What is kept of it; null: nothing. */
  text(): Promise<unknown>
  load(raw: unknown): Promise<void>
}

/** Whom the creator gave the secret of an epoch, for where the rules do not name them. */
type Given = { epoch: number; secretId: string; to: readonly string[] }
const isNames = (raw: unknown): raw is string[] => Array.isArray(raw) && raw.every(one => typeof one === 'string')
const readGiven = (raw: unknown): Given | null => {
  const { epoch, secretId, to } = (raw ?? {}) as Record<keyof Given, unknown>
  return Number.isInteger(epoch) && typeof secretId === 'string' && isNames(to) ? { epoch: epoch as number, secretId, to } : null
}

export function createBelonging({ space, creator, me, letIn, hasSecret, now }: {
  space: string
  creator: string
  me: string
  letIn?(member: string): boolean
  /** Whether the rules name a secret; null while they are not known. */
  hasSecret(): boolean | null
  now(): number
}): Belonging {
  let keyring: Keyring | null = null
  let name = ''
  /** The epoch this member was given the secret of when it joined. */
  let joined = 0
  let given: Given | null = null
  let proven: Proven = new Map()
  let members = new Set([creator])
  /** The rules that held when it looked last. */
  let seen = { epoch: 0, secretId: '' }
  /** Whom the creator took out, with the epoch that began with it. */
  const out = new Map<string, number>()
  /**
   * Security: who was in until the secret changed and has not proven the new one, for whom a full space has room therefore.
   * The creator has none: they know who stays. Who went in any other way comes back like anybody new.
   */
  const returning = new Set<string>()
  /** Who proves a secret that the rules here do not name yet. */
  const ahead = new Set<string>()
  /** With who went last, and no more than there is room for. */
  const remember = (names: Set<string>, member: string): void => {
    names.delete(member)
    names.add(member)
    for (const oldest of names) if (names.size > KNOWN_MAX) names.delete(oldest)
  }
  const isOutIn = (member: string, epoch: number): boolean => (out.get(member) ?? 0) > epoch

  /** Looks for the secret the rules name among those that were sealed for this member. */
  const openSecret = async (store: ItemStore, ring: Keyring): Promise<boolean> => {
    const rules = rulesIn(store, creator)
    if (!rules || rules === 'newer' || !rules.secretId || (await ring.has(rules.epoch, rules.secretId))) return false
    for (const { by, peer, body } of itemsOf(store, KINDS.epochKey)) {
      const sent = peer === me && by === creator ? readSealed(body) : null
      if (sent?.epoch !== rules.epoch || !(await ring.open(sent.sealed, { space, epoch: sent.epoch, member: me }, rules.secretId))) continue
      // Proofs of another secret of the same epoch are none.
      proven = new Map()
      return true
    }
    return false
  }
  const recordToSay = async (store: ItemStore, ring: Keyring): Promise<Row[]> => {
    const rules = rulesIn(store, creator)
    if (rules === 'newer') return []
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
    // Where there is a secret, only its proof counts, also for who was let in here.
    isIn: member => member === me || (!out.has(member) && (members.has(member) || (!(hasSecret() ?? keyring !== null) && letIn?.(member) === true))),
    isOut: member => out.has(member),
    members: () => members,
    takesProof: () => keyring !== null,
    async admits(store, record) {
      const found = await provenBy([record], keyring, new Map())
      const epoch = found.get(record.hash)
      const rules = rulesIn(store, creator)
      if (epoch === undefined || rules === 'newer' || (rules && epoch !== rules.epoch) || isOutIn(record.by, epoch) || members.size >= (returning.has(record.by) ? KNOWN_MAX : MEMBERS_MAX)) return false
      proven = new Map([...proven, ...found])
      members = new Set([...members, record.by])
      out.delete(record.by)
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
      // What those who go have set goes with them.
      const rules = rulesIn(store, creator, gone)
      if (!rules || rules === 'newer' || !keyring || me !== creator || gone.includes(creator)) throw new Error('this member may not change who is in')
      const secret = newSecret()
      const epoch = rules.epoch + 1
      const staying = Array.from(members).filter(member => !gone.includes(member))
      keyring.add(epoch, secret)
      const rows = await newEpochRows({ store, space, creator, me }, { ...rules, admins: rules.admins.filter(member => !gone.includes(member)) }, keyring, secret, staying)
      const [givenBefore, outBefore] = [given, new Map(out)]
      given = { epoch, secretId: await secretIdOf(secret, epoch), to: staying }
      for (const member of gone) out.set(member, epoch)
      return {
        rows,
        undo() {
          given = givenBefore
          out.clear()
          for (const [member, since] of outBefore) out.set(member, since)
        },
      }
    },
    async learn(store) {
      const rules = rulesIn(store, creator)
      // By rules this version does not understand, nobody comes in or goes out.
      if (!keyring || rules === 'newer') return { rows: [], isChanged: false }
      const isOpened = await openSecret(store, keyring)
      proven = await provenBy(itemsOf(store, KINDS.member), keyring, proven)
      const before = members
      members = membersIn(store, creator, rules, proven, given && given.epoch === rules?.epoch && given.secretId === rules.secretId ? given.to : [], before, returning)
      for (const member of Array.from(members)) if (isOutIn(member, rules?.epoch ?? 0)) members.delete(member)
      // Where the rules name who stays, a new epoch says whom the creator took out.
      const isTakenOut = rules !== null && rules.kept !== null && seen.epoch > 0 && rules.epoch > seen.epoch
      const isOtherSecret = rules !== null && seen.epoch > 0 && (rules.epoch !== seen.epoch || (seen.secretId !== '' && rules.secretId !== seen.secretId))
      for (const member of new Set([...(isTakenOut ? returning : []), ...(isOtherSecret ? ahead : []), ...before])) {
        if (members.has(member)) continue
        if (isTakenOut) {
          out.set(member, rules.epoch)
          returning.delete(member)
          continue
        }
        if (me === creator) continue
        if (isOtherSecret) remember(returning, member)
        else if ((recordOf(store, member)?.epoch ?? 0) > (rules?.epoch ?? 0)) remember(ahead, member)
      }
      if (isOtherSecret) ahead.clear()
      for (const member of members) {
        out.delete(member)
        returning.delete(member)
        ahead.delete(member)
      }
      const isSame = before.size === members.size && Array.from(before).every(member => members.has(member))
      const named = { epoch: rules?.epoch ?? 0, secretId: rules?.secretId ?? '' }
      const isChanged = !isSame || isOpened || named.epoch !== seen.epoch || named.secretId !== seen.secretId
      seen = named
      return { rows: await recordToSay(store, keyring), isChanged }
    },
    text: async () => (keyring ? { ring: await keyring.text(), name, joined, out: Array.from(out), returning: Array.from(returning), ahead: Array.from(ahead), given, members: Array.from(members), epoch: seen.epoch } : null),
    async load(raw) {
      const kept = (raw ?? {}) as Record<string, unknown>
      keyring = await keyringFrom(kept.ring)
      name = typeof kept.name === 'string' ? kept.name : ''
      joined = Number.isInteger(kept.joined) ? (kept.joined as number) : 0
      given = readGiven(kept.given)
      if (isNames(kept.members)) members = new Set([creator, ...kept.members])
      if (isNames(kept.returning)) for (const member of kept.returning) returning.add(member)
      if (isNames(kept.ahead)) for (const member of kept.ahead) ahead.add(member)
      if (Number.isInteger(kept.epoch)) seen = { epoch: kept.epoch as number, secretId: '' }
      for (const [member, since] of Array.isArray(kept.out) ? (kept.out as [unknown, unknown][]) : []) {
        if (typeof member === 'string' && Number.isInteger(since)) out.set(member, since as number)
      }
    },
  }
}
