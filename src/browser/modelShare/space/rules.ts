/**
 * Contract: the rules a space goes by, from the items somebody holds of it
 * (F-47). Pure, and the same for everyone who holds the same items.
 *
 * Security: who the creator is comes with what led here, an invite or the id
 * of the space, and never from an item. Who else may change the rules, and who
 * is in, is for the creator alone to say: the epoch, its secret and who stays
 * are those of the creator's own rules. Rules of somebody the creator does not name now
 * count for nothing, also those from when they were named.
 */
import type { Audience } from './audience'
import { unknownRules } from './audience'
import { readSettings, type ToldSettings } from './bodies'
import { KINDS } from './item'
import { itemAt, itemsOf, type ItemStore } from './itemStore'

/** `newer`: they are there, and this version does not understand them. Null: there are none yet. `without`: admins whose rules do not count. */
export function rulesIn(store: ItemStore, creator: string, without: readonly string[] = []): ToldSettings | 'newer' | null {
  const first = itemAt(store, { by: creator, peer: null }, KINDS.settings, '')
  const own = first ? readSettings(first.body) : null
  if (!first || own === null || own === 'newer') return own
  let best = { told: own, hash: first.hash }
  for (const { by, peer, key, body, hash } of itemsOf(store, KINDS.settings)) {
    if (by === creator || without.includes(by) || peer !== null || key !== '' || !own.admins.includes(by)) continue
    const told = readSettings(body)
    if (told === 'newer') return told
    if (told && (told.version > best.told.version || (told.version === best.told.version && hash < best.hash))) best = { told, hash }
  }
  const { admins, epoch, secretId, kept } = own
  return { ...best.told, admins, epoch, secretId, kept }
}

/** As little as in any space while the rules are not there or not understood. */
export function audienceIn(store: ItemStore, creator: string): Audience {
  const rules = rulesIn(store, creator)
  return rules === null || rules === 'newer' ? unknownRules(creator) : { ...rules, creator }
}
