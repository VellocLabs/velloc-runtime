/**
 * Contract: who is in a space (F-47), from the items one member holds of it,
 * and what an admin says to change it. Pure but for the keys.
 *
 * In are the creator, those the rules say stay until they have the secret of
 * the epoch that counts, those who proved it, and whom this side let in itself. What somebody who is not in says counts for nothing, wherever it is
 * held.
 *
 * Security: a record is its author's own word and proves nothing by itself;
 * its proof does, which only who knew the secret can have made. Who knows it
 * can bring in others, so how many can be in is bounded, and who is in by the
 * rules comes before who proved it.
 */
import type { ToldSettings } from './bodies'
import { writeSettings } from './bodies'
import { KINDS, type Item } from './item'
import { itemAt, itemsOf, type ItemStore } from './itemStore'
import { SEALED_BYTES, secretIdOf } from './join'
import type { Keyring } from './keyring'
import { LayoutReader, LayoutWriter } from './layout'
import type { Row } from './spaceNode'

const VERSION = 1
/** Longest name a member gives themselves, in bytes of UTF-8. */
export const NAME_BYTES_MAX = 160
const TIME_MAX = 2 ** 40
/** With the creator. Who proves themselves when so many are in is not taken, whenever they say they joined. */
export const MEMBERS_MAX = 16
/** And with those who were in and came back after others had taken the places. */
export const KNOWN_MAX = 2 * MEMBERS_MAX

export type MemberRecord = {
  epoch: number
  /** Base64url; empty where a link let them in, which who let them in knows. */
  proof: string
  /** The public key new secrets are sealed for; empty like the proof. */
  sealTo: string
  /** Unix seconds. */
  joined: number
  name: string
}

export const writeMember = ({ epoch, proof, sealTo, joined, name }: MemberRecord): Uint8Array =>
  new LayoutWriter().uint(VERSION, 1).uint(epoch, 4).sized(new LayoutWriter().id(proof).done(), 1).sized(new LayoutWriter().id(sealTo).done(), 1)
    .uint(joined, 6).text(name, 1).done()

export function readMember(body: Uint8Array): MemberRecord | null {
  const from = new LayoutReader(body)
  const version = from.uint(1)
  const epoch = from.uint(4)
  const proofBytes = from.uint(1)
  const proof = from.id(proofBytes)
  const keyBytes = from.uint(1)
  const sealTo = from.id(keyBytes)
  const joined = from.uint(6, TIME_MAX)
  const name = from.text(1, NAME_BYTES_MAX)
  const isSized = (proofBytes === 0 || proofBytes === 32) && (keyBytes === 0 || keyBytes === 65)
  return from.bad || version !== VERSION || !isSized ? null : { epoch, proof, sealTo, joined, name }
}

const writeSealed = (epoch: number, sealed: Uint8Array): Uint8Array => new LayoutWriter().uint(VERSION, 1).uint(epoch, 4).sized(sealed, 1).done()
export function readSealed(body: Uint8Array): { epoch: number; sealed: Uint8Array } | null {
  const from = new LayoutReader(body)
  const version = from.uint(1)
  const epoch = from.uint(4)
  const sealed = from.sized(1, SEALED_BYTES)
  return from.bad || version !== VERSION || epoch === 0 ? null : { epoch, sealed }
}

export const recordOf = (store: ItemStore, member: string): MemberRecord | null => {
  const item = itemAt(store, { by: member, peer: null }, KINDS.member, '')
  return item ? readMember(item.body) : null
}

/** Records by the hash of their item, with the epoch they prove; what does not prove one is not in it. */
export type Proven = ReadonlyMap<string, number>

export async function provenBy(items: Iterable<Item>, keyring: Keyring | null, known: Proven): Promise<Proven> {
  const proven = new Map(known)
  for (const { by, body, hash } of items) {
    const record = proven.has(hash) ? null : readMember(body)
    if (record?.proof && keyring && (await keyring.isProof(record.epoch, by, record.proof))) proven.set(hash, record.epoch)
  }
  return proven
}

/**
 * Those who are in. `epoch`: the one that counts; null while the rules are not known, when any does. `staying`: whom this
 * side gave the secret of the epoch, where the rules do not name them.
 * Security: a full space takes nobody new, and nobody loses their place to another, whatever time they say they joined:
 * those in `before`, who were in, stay, and those in `returning`, who were until the secret changed, come back beside them.
 * So two computers that met people in another order can have different ones in, until somebody goes.
 */
export function membersIn(
  store: ItemStore, creator: string, rules: Pick<ToldSettings, 'epoch' | 'kept'> | null, proven: Proven, staying: readonly string[] = [],
  before: ReadonlySet<string> = new Set(), returning: ReadonlySet<string> = new Set(),
): Set<string> {
  const rank = (member: string): number => (before.has(member) ? 0 : returning.has(member) ? 1 : 2)
  const records = Array.from(itemsOf(store, KINDS.member)).flatMap(item => {
    const epoch = item.peer === null && item.key === '' ? proven.get(item.hash) : undefined
    return epoch !== undefined && (!rules || epoch === rules.epoch) ? [{ by: item.by, joined: readMember(item.body)!.joined }] : []
  })
  records.sort((a, b) => rank(a.by) - rank(b.by) || a.joined - b.joined || (a.by < b.by ? -1 : 1))
  const members = new Set([creator, ...(rules?.kept ?? []), ...staying])
  for (const { by } of records) if (members.size < (rank(by) < 2 ? KNOWN_MAX : MEMBERS_MAX)) members.add(by)
  return members
}

/**
 * What an admin says to take somebody out, or to change the secret alone: each of `staying` gets `secret` for
 * themselves, and the rules name the new epoch. `keyring` has it already. They are named only where members see each
 * other.
 */
export async function newEpochRows(
  { store, space, creator, me }: { store: ItemStore; space: string; creator: string; me: string }, rules: ToldSettings, keyring: Keyring, secret: Uint8Array,
  staying: readonly string[],
): Promise<Row[]> {
  const epoch = rules.epoch + 1
  const rows: Row[] = []
  for (const member of staying) {
    const to = member === me ? '' : (recordOf(store, member)?.sealTo ?? '')
    const sealed = to ? await keyring.sealed(to, { space, epoch, member }) : null
    if (sealed) rows.push({ kind: KINDS.epochKey, key: '', peer: member, body: writeSealed(epoch, sealed) })
  }
  // The creator is in without being named.
  const kept = rules.rosterSeenBy === 'members' ? staying.filter(member => member !== creator) : null
  const secretId = await secretIdOf(secret, epoch)
  return [...rows, { kind: KINDS.settings, key: '', peer: null, body: writeSettings({ ...rules, version: Math.min(rules.version + 1, 0xffff_ffff), epoch, kept, secretId }) }]
}
