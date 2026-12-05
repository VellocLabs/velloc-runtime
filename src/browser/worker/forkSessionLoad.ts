/**
 * The person's fork or rewind of a session, raised as `session.load` on that
 * session's mods first (F-25): `{ messages }` for a fork, `{ id, messages }`
 * for a rewind, the kept rows by handle. `{ skip }` from a hook means no fork.
 */

import { keptMessagesOf } from '../../mods/sessionLoadEvent'
import type { ModSlot } from '../../mods/modSlotRegistry'

export type ForkCut = {
  cutUuid?: string
  /** The cut row goes to the composer, so the copy ends before it. */
  moveCutMessageToDraft?: boolean
  /** A rewind: the copy replaces the source. */
  replacesSource?: boolean
}

/**
 * `fork()` as the source session's mods allow it; undefined when a hook
 * skipped it or the fork made nothing. Without a live slot, or before the
 * slot's engine binds, the fork runs unasked.
 */
export async function forkThroughSessionLoad<T extends { newSessionId: string }>(
  slot: Pick<ModSlot, 'sessionLoad' | 'conversationRows'> | undefined,
  fromSessionId: string,
  cut: ForkCut,
  fork: () => Promise<T | undefined>,
): Promise<T | undefined> {
  const rows = slot?.sessionLoad ? slot.conversationRows?.() : undefined
  if (!slot?.sessionLoad || !rows) return fork()
  const at = cut.cutUuid === undefined ? rows.length - 1 : rows.findIndex(row => row.uuid === cut.cutUuid)
  if (at < 0) return fork()
  const kept = rows.slice(0, cut.moveCutMessageToDraft ? at : at + 1)
  const messages = keptMessagesOf(kept)
  // A copy that keeps no message is neither a clear nor a rewind of this one.
  if (messages.length === 0) return fork()
  let forked: T | undefined
  const settled = await slot.sessionLoad(cut.replacesSource ? { id: fromSessionId, messages } : { messages }, async () => {
    forked = await fork()
    return forked ? { id: forked.newSessionId } : { skip: 'the copy could not be made' }
  })
  return 'skip' in settled ? undefined : forked
}
